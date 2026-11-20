/**
 * Coleta do snippet (D-6): allowlist, custom_data, UTMs, hash de PII. Puro, sem banco.
 *   cd backend && node --import tsx --test src/modules/tracking/tracking.ingest.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseBrowserEvent,
  parseCheckoutIntent,
  sanitizeCustomData,
  pickUtms,
  clampEventTime,
  hashIp,
  hashedUserData,
  maskToken,
  generatePixelKey,
  snippetTag,
  trackingBaseUrl,
  cleanFbc,
} from "./tracking.ingest.js";

const now = new Date("2026-11-20T12:00:00Z");
const base = { pixelKey: "px_abc", eventName: "PageView", eventId: "ev_1_abc" };

test("Purchase e eventos fora da allowlist são recusados (422)", () => {
  for (const name of ["Purchase", "Subscribe", "StartTrial", "Qualquer"]) {
    const r = parseBrowserEvent({ ...base, eventName: name }, now);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.status, 422);
      assert.equal(r.code, "EVENT_NOT_ALLOWED");
    }
  }
  assert.equal(parseBrowserEvent({ ...base, eventName: "InitiateCheckout" }, now).ok, true);
});

test("campos obrigatórios e formato do pixelKey/eventId", () => {
  assert.equal((parseBrowserEvent({ eventName: "PageView", eventId: "x" }, now) as any).status, 400);
  assert.equal((parseBrowserEvent({ ...base, pixelKey: "a b" }, now) as any).status, 400);
  assert.equal((parseBrowserEvent({ ...base, eventId: "<script>" }, now) as any).status, 400);
});

test("custom_data: só chaves conhecidas, value com teto", () => {
  const ok = sanitizeCustomData({ value: "19,90", content_name: "Curso", hack: "x", content_ids: [1, "a"] });
  assert.deepEqual(ok, { ok: true, data: { value: 19.9, currency: "BRL", content_name: "Curso", content_ids: ["1", "a"] } });
  assert.equal(sanitizeCustomData({ value: 1_000_000 }).ok, false);
  assert.equal(sanitizeCustomData({ value: -1 }).ok, false);
  const r = parseBrowserEvent({ ...base, eventName: "AddToCart", customData: { value: 999999 } }, now);
  assert.equal(r.ok, false);
});

test("UTMs, gclid e fbclid: do corpo e, se faltar, da URL", () => {
  const u = pickUtms({ utm_source: "fb", outro: "x" }, "https://site.com/?utm_campaign=bf&gclid=G1&utm_source=ig");
  assert.deepEqual(u, { utm_source: "fb", utm_campaign: "bf", gclid: "G1" });
  const r = parseBrowserEvent({ ...base, url: "https://site.com/p?fbclid=ABC" }, now);
  assert.ok(r.ok && r.event.utms.fbclid === "ABC");
});

test("URL não http, fbp/fbc malformados são descartados", () => {
  const r = parseBrowserEvent({ ...base, url: "javascript:alert(1)", fbp: "lixo", fbc: "fb.1.1732100000000.IwAR_x" }, now);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.event.url, null);
    assert.equal(r.event.fbp, null);
    assert.equal(r.event.fbc, "fb.1.1732100000000.IwAR_x");
  }
  assert.equal(cleanFbc("fb.1.123.x y"), null);
});

test("event_time do navegador só dentro da janela", () => {
  const t = now.getTime();
  assert.equal(clampEventTime(t - 60_000, now).getTime(), t - 60_000);
  assert.equal(clampEventTime(t - 3 * 86400_000, now).getTime(), t);
  assert.equal(clampEventTime(t + 3600_000, now).getTime(), t);
  assert.equal(clampEventTime("abc", now).getTime(), t);
});

test("PII: IP e e-mail/telefone gravados só como hash", () => {
  const h = hashIp("200.1.2.3");
  assert.match(h!, /^[0-9a-f]{64}$/);
  assert.equal(hashIp(h), h);
  assert.equal(hashIp(""), null);
  const ud = hashedUserData({ email: " Ana@X.com ", phone: "(11) 98888-7777", cpf: "123" });
  assert.deepEqual(Object.keys(ud).sort(), ["em", "ph"]);
  assert.ok(!JSON.stringify(ud).includes("ana@x.com"));
  assert.deepEqual(hashedUserData({}), {});
});

test("checkout-intent: valida chaves e lê UTMs da landing", () => {
  assert.equal(parseCheckoutIntent({ capiIdx: "cidx_1" }).ok, false);
  const r = parseCheckoutIntent({ capiIdx: "cidx_1", pixelKey: "px_a", landingUrl: "https://s.com/?utm_source=fb", checkoutUrl: "https://pay.kiwify.com.br/x" });
  assert.ok(r.ok && r.intent.utms.utm_source === "fb" && r.intent.checkoutUrl === "https://pay.kiwify.com.br/x");
});

test("helpers da tela: máscara, chave, tag", () => {
  assert.equal(maskToken("EAAGabcdef1234"), "••••1234");
  assert.equal(maskToken("abc"), "••••");
  assert.equal(maskToken(null), null);
  assert.match(generatePixelKey(), /^px_[A-Za-z0-9_-]{18}$/);
  assert.notEqual(generatePixelKey(), generatePixelKey());
  assert.equal(trackingBaseUrl({ PUBLIC_BASE_URL: "https://c.com/", API_BASE_URL: "http://x" }), "https://c.com");
  assert.equal(snippetTag("https://c.com", "px_1"), '<script async src="https://c.com/s/px_1.js"></script>');
});
