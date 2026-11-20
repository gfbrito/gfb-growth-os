/**
 * Testes unitários (puros) da página pública /l/:slug: escape e validação.
 *   cd backend && node --import tsx --test src/modules/launches/launch.publicPage.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  escapeHtml,
  isSafeHttpsUrl,
  isValidMetaPixelId,
  isWhatsAppInviteUrl,
  jsString,
  optionalField,
  publicPageCsp,
  renderPausedPage,
  renderRedirectPage,
} from "./launch.publicPage.js";

const EVIL_NAME = "</title><script>alert(1)</script>";

test("escapeHtml neutraliza tags e aspas", () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&`), "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;");
  assert.equal(escapeHtml(null), "");
});

test("jsString não deixa fechar o <script> nem a string", () => {
  const out = jsString(`"</script><script>alert(1)//\u2028`);
  assert.ok(!out.includes("</script"));
  assert.ok(!out.includes("<"));
  assert.ok(out.includes("\\u2028"));
  assert.equal(JSON.parse(out.replace(/\\u003c/g, "<").replace(/\\u003e/g, ">")), `"</script><script>alert(1)//\u2028`);
});

test("página pausada escapa nome e descarta logo que não é https", () => {
  const html = renderPausedPage({ name: EVIL_NAME, logoUrl: `javascript:alert(1)` });
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;/title&gt;&lt;script&gt;"));
  assert.ok(!html.includes("javascript:"));
  const withLogo = renderPausedPage({ name: "Ok", logoUrl: `https://x.com/a.png?"onerror="alert(1)` });
  assert.ok(withLogo.includes(`src="https://x.com/a.png?&quot;onerror=&quot;alert(1)"`) || !withLogo.includes("onerror=\""));
  assert.ok(!/src="[^"]*"onerror=/.test(withLogo));
});

test("página de redirect: pixel inválido não entra, nome do grupo e URL escapados", () => {
  const html = renderRedirectPage({
    nonce: "abc",
    metaPixelId: "1');x('",
    groupName: EVIL_NAME,
    targetUrl: "https://chat.whatsapp.com/AbC",
  });
  assert.ok(!html.includes("fbq("), "pixel inválido não gera snippet");
  assert.ok(!html.includes("x('"));
  assert.ok(html.includes("&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes(`window.location.href = "https://chat.whatsapp.com/AbC"`));
  // todo <script> leva o nonce
  for (const m of html.matchAll(/<script\b[^>]*>/g)) assert.ok(m[0].includes(`nonce="abc"`), m[0]);
});

test("página de redirect: pixel válido entra como literal JS; destino não-https não redireciona", () => {
  const ok = renderRedirectPage({ nonce: "n", metaPixelId: "123456789012345", targetUrl: "https://chat.whatsapp.com/x" });
  assert.ok(ok.includes(`fbq('init', "123456789012345")`));
  const bad = renderRedirectPage({ nonce: "n", targetUrl: `javascript:alert(1)` });
  assert.ok(!bad.includes("javascript:"));
  assert.ok(!bad.includes("location.href"));
  const quote = renderRedirectPage({ nonce: "n", targetUrl: `https://chat.whatsapp.com/x";alert(1);"` });
  assert.ok(!quote.includes(`x";alert`));
});

test("validadores de escrita", () => {
  assert.equal(isValidMetaPixelId("123456789012345"), true);
  assert.equal(isValidMetaPixelId("1');x('"), false);
  assert.equal(isValidMetaPixelId("1234"), false);
  assert.equal(isSafeHttpsUrl("https://cdn.x.com/logo.png"), true);
  assert.equal(isSafeHttpsUrl("http://cdn.x.com/logo.png"), false);
  assert.equal(isSafeHttpsUrl("javascript:alert(1)"), false);
  assert.equal(isSafeHttpsUrl("https://user:pw@x.com/"), false);
  assert.equal(isSafeHttpsUrl("/relativo.png"), false);
  assert.equal(isWhatsAppInviteUrl("https://chat.whatsapp.com/AbCdEf"), true);
  assert.equal(isWhatsAppInviteUrl("https://chat.whatsapp.com.evil.com/x"), false);
  assert.equal(isWhatsAppInviteUrl("https://evil.com/?https://chat.whatsapp.com/"), false);
});

test("optionalField: undefined não mexe, vazio limpa, inválido recusa", () => {
  assert.deepEqual(optionalField(undefined, isValidMetaPixelId), { ok: true, value: undefined });
  assert.deepEqual(optionalField(null, isValidMetaPixelId), { ok: true, value: null });
  assert.deepEqual(optionalField("  ", isValidMetaPixelId), { ok: true, value: null });
  assert.deepEqual(optionalField(" 1234567 ", isValidMetaPixelId), { ok: true, value: "1234567" });
  assert.deepEqual(optionalField("abc", isValidMetaPixelId), { ok: false });
  assert.deepEqual(optionalField(123456, isValidMetaPixelId), { ok: false });
});

test("CSP da página pública usa nonce e bloqueia iframe", () => {
  const csp = publicPageCsp("N1");
  assert.ok(csp.includes("script-src 'nonce-N1' https://connect.facebook.net"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes("default-src 'none'"));
});
