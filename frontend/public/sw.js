/* GFB Growth OS — service worker (escrito à mão, sem dependências).
 *
 * O que faz:
 *  - Guarda só o "casco" do app: offline.html, ícones e os arquivos /assets/* (nome com hash).
 *  - Páginas (navegação): sempre da rede; sem conexão mostra offline.html.
 *  - NUNCA guarda nem intercepta /api/, /l/, /s/, /health, /socket.io (sempre direto na rede).
 *  - Recebe Web Push, mostra a notificação e abre o app no link certo ao tocar.
 *
 * BUILD_ID e SHELL_ASSETS são preenchidos no `vite build` (plugin pwaBuildStamp em vite.config.ts).
 * Em desenvolvimento ficam os valores abaixo.
 */
const BUILD_ID = '__GFB_BUILD_ID__';
const SHELL_ASSETS = /* __GFB_SHELL_ASSETS__ */ [];

const CACHE_PREFIX = 'gfb-';
const SHELL_CACHE = `${CACHE_PREFIX}shell-${BUILD_ID}`;
const ASSET_CACHE = `${CACHE_PREFIX}assets-${BUILD_ID}`;
const OFFLINE_URL = '/offline.html';
const PRECACHE = [
  OFFLINE_URL,
  '/offline.js',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/badge-96.png',
  ...SHELL_ASSETS,
];

/** Caminhos que vão sempre direto para o servidor (API, links públicos, saúde, tempo real). /conectar (1C.2) tem política de segurança própria e nunca entra no cache. */
const BYPASS = /^\/(api|l|s|socket\.io)(\/|$)|^\/health(\/|$)|^\/conectar(\.html)?$/;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      // cache: 'reload' evita pegar uma cópia velha do cache HTTP
      Promise.all(
        PRECACHE.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => {
            /* um arquivo que falhar não impede a instalação */
          }),
        ),
      ),
    ),
  );
  // Não chama skipWaiting aqui: a versão nova espera o usuário tocar em "Atualizar"
  // (na primeira instalação não há versão antiga e ela já assume na hora).
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith(CACHE_PREFIX) && k !== SHELL_CACHE && k !== ASSET_CACHE)
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (BYPASS.test(url.pathname)) return;

  // Navegação (abrir/recarregar uma página do app): rede primeiro, página offline se cair
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => {
        const cached = await caches.match(OFFLINE_URL);
        return (
          cached ||
          new Response('<h1>Sem conexão</h1>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
        );
      }),
    );
    return;
  }

  // Arquivos com hash no nome: nunca mudam, então cache primeiro
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(ASSET_CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })(),
    );
    return;
  }

  // Ícones e página offline guardados na instalação; o resto vai para a rede normalmente
  if (PRECACHE.includes(url.pathname) && url.pathname !== '/manifest.webmanifest') {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
  }
});

// ---------------------------------------------------------------------------
// Web Push
// ---------------------------------------------------------------------------

/** Só abre links do próprio app (evita abrir site de fora por um payload estranho). */
function safeUrl(raw) {
  try {
    const u = new URL(raw || '/', self.location.origin);
    if (u.origin !== self.location.origin) return '/';
    return u.pathname + u.search + u.hash;
  } catch {
    return '/';
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json() || {};
    } catch {
      data = { body: event.data.text() };
    }
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'GFB Growth OS';
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    data: { url: safeUrl(data.url) },
  };
  if (typeof data.tag === 'string' && data.tag) {
    options.tag = data.tag;
    // mesma tag: substitui a anterior, mas avisa de novo
    options.renotify = true;
  }
  const tasks = [self.registration.showNotification(title, options)];
  const badge = Number(data.badge);
  if (data.badge !== undefined && data.badge !== null && Number.isFinite(badge) && 'setAppBadge' in navigator) {
    tasks.push((badge > 0 ? navigator.setAppBadge(badge) : navigator.clearAppBadge()).catch(() => {}));
  }
  event.waitUntil(Promise.all(tasks));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = safeUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const mine = all.filter((c) => new URL(c.url).origin === self.location.origin);
      // Prefere a janela que já está em primeiro plano
      const client = mine.find((c) => c.focused) || mine.find((c) => c.visibilityState === 'visible') || mine[0];
      if (client) {
        await client.focus().catch(() => {});
        const current = new URL(client.url);
        if (current.pathname + current.search + current.hash !== target) {
          try {
            await client.navigate(target);
          } catch {
            // Janela não controlada por este SW: o app recebe o link e navega sozinho
            client.postMessage({ type: 'NOTIFICATION_CLICK', url: target });
          }
        }
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

// ---------------------------------------------------------------------------
// Assinatura trocada pelo navegador: assina de novo e avisa o servidor
// ---------------------------------------------------------------------------

function base64UrlToBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Mesmo rótulo do app (src/pwa/push.ts > deviceLabel). */
function deviceLabel() {
  const ua = navigator.userAgent || '';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  const os = /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux|CrOS/.test(ua) ? 'Linux' : 'Computador';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
  return `${os} · ${br}`;
}

/** fetch na API com uma tentativa de renovar a sessão (cookies httpOnly vão junto). */
async function apiFetch(path, init) {
  const opts = Object.assign({ credentials: 'same-origin' }, init || {});
  let res = await fetch(path, opts);
  if (res.status === 401) {
    const r = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    if (r && r.ok) res = await fetch(path, opts);
  }
  return res;
}

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      let sub = event.newSubscription || null;
      if (!sub) {
        const keyRes = await apiFetch('/api/push/public-key');
        if (!keyRes.ok) return;
        const { publicKey } = await keyRes.json();
        if (!publicKey) return;
        sub = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToBytes(publicKey),
        });
      }
      await apiFetch('/api/push/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: sub.toJSON(), deviceLabel: deviceLabel() }),
      });
      const old = event.oldSubscription;
      if (old && old.endpoint && old.endpoint !== sub.endpoint) {
        await apiFetch('/api/push/subscriptions', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: old.endpoint }),
        }).catch(() => {});
      }
    })().catch(() => {
      /* sem sessão ou sem rede: o app assina de novo quando a pessoa abrir a tela de Notificações */
    }),
  );
});
