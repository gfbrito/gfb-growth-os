import { BROWSER_EVENT_ALLOWLIST, UTM_KEYS } from "../tracking.ingest.js";

/**
 * JS do snippet (/s/<pixelKey>.js). `apiBaseUrl` = base pública da coleta (PUBLIC_BASE_URL ou API_BASE_URL).
 * v3.1 (D-6): beacon em text/plain (sem preflight de CORS), _fbc regravado quando o fbclid muda,
 * UTMs + gclid + fbclid enviados, envio imediato quando o _fbp já existe, só eventos da allowlist
 * vão ao servidor (Purchase nunca: a venda chega pelo webhook da plataforma).
 * `firePageView: false` (TRK-10): o site já tem o pixel base da Meta, que faz o init e o PageView;
 * o snippet não chama fbq('init') nem dispara PageView (nem ao navegador nem ao servidor, para não
 * contar em dobro sem dedupe) e só cuida dos demais eventos, do _fbc e do checkout.
 */
export function generateSnippet(pixelKey: string, pixelId: string, apiBaseUrl: string, opts: { firePageView?: boolean } = {}): string {
  const firePageView = opts.firePageView !== false;
  const allow = JSON.stringify(BROWSER_EVENT_ALLOWLIST);
  const utmKeys = JSON.stringify(UTM_KEYS);

  return `/* GFB Digital CAPI Gateway Snippet v3.1.0 — Pixel: ${pixelKey} */
(function(window, document) {
  'use strict';

  var PIXEL_KEY = "${pixelKey}";
  var PIXEL_ID = "${pixelId}";
  var ENDPOINT_EVENTS = "${apiBaseUrl}/api/events";
  var ENDPOINT_INTENT = "${apiBaseUrl}/api/checkout-intent";
  var SNIPPET_WAIT_FBP_MS = 2000;
  var SERVER_EVENTS = ${allow};
  var UTM_KEYS = ${utmKeys};
  var FIRE_PAGE_VIEW = ${firePageView ? "true" : "false"};

  // 1. Storage Helpers
  function getCookie(name) {
    var v = document.cookie.match('(^|;) ?' + name + '=([^;]*)(;|$)');
    return v ? decodeURIComponent(v[2]) : null;
  }

  function setCookie(name, value, days) {
    var d = new Date();
    d.setTime(d.getTime() + 24 * 60 * 60 * 1000 * (days || 90));
    document.cookie = name + "=" + encodeURIComponent(value) + ";path=/;expires=" + d.toUTCString() + ";SameSite=Lax";
  }

  function generateId(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 9);
  }

  // 2. Identity Resolution (_fbp, _fbc, capi_idx, external_id)
  var capiIdx = sessionStorage.getItem('capi_idx') || getCookie('capi_idx');
  if (!capiIdx) {
    capiIdx = generateId('cidx');
    sessionStorage.setItem('capi_idx', capiIdx);
    setCookie('capi_idx', capiIdx, 30);
  }

  var externalId = localStorage.getItem('capi_ext_id') || getCookie('capi_ext_id');
  if (!externalId) {
    externalId = generateId('uid');
    localStorage.setItem('capi_ext_id', externalId);
    setCookie('capi_ext_id', externalId, 180);
  }

  function getParam(name) {
    var m = window.location.search.match(new RegExp('[?&]' + name + '=([^&#]*)'));
    if (!m || !m[1]) return null;
    try { return decodeURIComponent(m[1].replace(/\\+/g, ' ')); } catch (e) { return m[1]; }
  }

  // _fbc: regrava quando chega um fbclid novo (dois anúncios no mesmo navegador)
  function getFbc() {
    var existing = getCookie('_fbc');
    var fbclid = getParam('fbclid');
    if (fbclid) {
      var current = existing ? existing.split('.').slice(3).join('.') : null;
      if (current !== fbclid) {
        var fbcVal = 'fb.1.' + Date.now() + '.' + fbclid;
        setCookie('_fbc', fbcVal, 90);
        return fbcVal;
      }
    }
    return existing || null;
  }

  // UTMs, gclid e fbclid: os da URL atual; senão os guardados nesta sessão
  function getUtms() {
    var found = {}, any = false;
    for (var i = 0; i < UTM_KEYS.length; i++) {
      var v = getParam(UTM_KEYS[i]);
      if (v) { found[UTM_KEYS[i]] = v.substring(0, 300); any = true; }
    }
    try {
      if (any) sessionStorage.setItem('gfb_utms', JSON.stringify(found));
      else found = JSON.parse(sessionStorage.getItem('gfb_utms') || '{}') || {};
    } catch (e) {}
    return found;
  }

  function waitForFbp(callback, maxWaitMs) {
    var now = getCookie('_fbp');
    if (now) { callback(now); return; }
    var start = Date.now();
    var interval = setInterval(function() {
      var fbp = getCookie('_fbp');
      if (fbp || (Date.now() - start) >= maxWaitMs) {
        clearInterval(interval);
        callback(fbp || null);
      }
    }, 100);
  }

  // text/plain: requisição simples, sem preflight; o servidor faz o JSON.parse
  function post(url, payload) {
    var body = JSON.stringify(payload);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }))) return;
    } catch (e) {}
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.setRequestHeader('Content-Type', 'text/plain');
      xhr.send(body);
    } catch (e) {}
  }

  // 3. Meta Pixel Initialization Stub (if not present)
  if (!window.fbq) {
    var n = window.fbq = function() {
      n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
    };
    if (!window._fbq) window._fbq = n;
    n.push = n; n.loaded = true; n.version = '2.0'; n.queue = [];
    var t = document.createElement('script'); t.async = true;
    t.src = 'https://connect.facebook.net/en_US/fbevents.js';
    var s = document.getElementsByTagName('script')[0];
    if (s && s.parentNode) s.parentNode.insertBefore(t, s);
  }

  if (FIRE_PAGE_VIEW) window.fbq('init', PIXEL_ID, { external_id: externalId });

  // 4. Send Event to Browser Pixel and CAPI Server-Side Simultaneously
  function sendEvent(eventName, customData, userParams) {
    var eventId = generateId('ev');
    var eventTime = Date.now();
    var fbc = getFbc();

    // A. Fire Browser Pixel with eventID for deduplication
    window.fbq('track', eventName, customData || {}, { eventID: eventId });

    // B. Só eventos da allowlist vão ao servidor (Purchase vem do webhook da plataforma)
    if (SERVER_EVENTS.indexOf(eventName) === -1) {
      if (window.console && console.warn) console.warn('[GFB] evento "' + eventName + '" não é enviado pelo servidor');
      return eventId;
    }

    // C. _fbp já existe: envia na hora; senão espera até 2 s
    waitForFbp(function(fbp) {
      post(ENDPOINT_EVENTS, {
        pixelKey: PIXEL_KEY,
        eventName: eventName,
        eventId: eventId,
        eventTime: eventTime,
        url: window.location.href,
        referrer: document.referrer || null,
        fbp: fbp,
        fbc: fbc,
        capiIdx: capiIdx,
        externalId: externalId,
        utms: getUtms(),
        customData: customData || {},
        userData: userParams || {}
      });
    }, SNIPPET_WAIT_FBP_MS);

    return eventId;
  }

  // Global helper for manual dispatch
  window.gfbSendConversion = sendEvent;

  // 5. Fire Initial PageView (desligado quando o pixel base do site já dispara)
  if (FIRE_PAGE_VIEW) sendEvent('PageView');

  // 6. Checkout Link Decorator & Intent Tracker
  function decorateCheckoutLinks() {
    var checkoutDomains = [
      'pay.kiwify.com.br',
      'pay.hotmart.com',
      'sun.eduzz.com',
      'checkout.asaas.com',
      'pagar.me'
    ];

    var anchors = document.querySelectorAll('a[href]');
    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      var href = a.getAttribute('href') || '';
      var isCheckout = false;

      for (var d = 0; d < checkoutDomains.length; d++) {
        if (href.indexOf(checkoutDomains[d]) !== -1) {
          isCheckout = true;
          break;
        }
      }

      if (isCheckout && href.indexOf('capi_idx=') === -1 && href.indexOf('s2=') === -1) {
        var sep = href.indexOf('?') !== -1 ? '&' : '?';
        // s2 carries capi_idx, s3 carries external_id
        var decorated = href + sep + 's2=' + encodeURIComponent(capiIdx) + '&s3=' + encodeURIComponent(externalId) + '&src=gfb_capi';
        a.setAttribute('href', decorated);

        // Track Checkout Intent when clicked
        a.addEventListener('click', function(ev) {
          var targetHref = this.getAttribute('href');
          sendEvent('InitiateCheckout');

          post(ENDPOINT_INTENT, {
            capiIdx: capiIdx,
            pixelKey: PIXEL_KEY,
            fbp: getCookie('_fbp'),
            fbc: getFbc(),
            externalId: externalId,
            landingUrl: window.location.href,
            checkoutUrl: targetHref,
            utms: getUtms()
          });
        });
      }
    }
  }

  // 7. Declarative Event Listener [data-capi-event="AddToCart"]
  document.addEventListener('click', function(e) {
    var target = e.target;
    while (target && target !== document) {
      var attr = target.getAttribute && target.getAttribute('data-capi-event');
      if (attr) {
        sendEvent(attr);
        break;
      }
      target = target.parentNode;
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', decorateCheckoutLinks);
  } else {
    decorateCheckoutLinks();
  }
})(window, document);
`;
}
