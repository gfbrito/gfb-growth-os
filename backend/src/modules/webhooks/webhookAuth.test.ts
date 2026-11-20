/**
 * T1 (contrato do webhook): autenticação por segredo do cliente + verificação oficial da plataforma.
 *   cd backend && node --import tsx --test src/modules/webhooks/webhookAuth.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { decideWebhookAuth, verifyKiwifySignature, verifyHotmartHottok, verifyEduzzKey, safeEqual, generateWebhookSecret } = await import("./webhookAuth.js");

const client = {
  id: "cli_1",
  isActive: true,
  salesWebhookSecret: "segredo-do-cliente",
  kiwifyWebhookToken: "tok-kiwify",
  hotmartHottok: "hottok-123",
  eduzzWebhookKey: "chave-eduzz",
};
const kiwiBody = { order_id: "abc", order_status: "paid", Commissions: { charge_amount: 9700 } };
const kiwiSig = createHmac("sha1", "tok-kiwify").update(JSON.stringify(kiwiBody)).digest("hex");

test("safeEqual: iguais, diferentes, tamanhos distintos e tipos errados", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
  assert.equal(safeEqual(undefined, "abc"), false);
  assert.equal(safeEqual("", ""), false);
});

test("generateWebhookSecret: aleatório, base64url, 43 caracteres", () => {
  const a = generateWebhookSecret();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, generateWebhookSecret());
});

test("Kiwify: assinatura HMAC-SHA1 do corpo com o token", () => {
  assert.equal(verifyKiwifySignature(kiwiBody, null, kiwiSig, "tok-kiwify"), true);
  assert.equal(verifyKiwifySignature(kiwiBody, null, kiwiSig.toUpperCase(), "tok-kiwify"), true);
  assert.equal(verifyKiwifySignature(kiwiBody, null, kiwiSig, "outro-token"), false);
  assert.equal(verifyKiwifySignature({ ...kiwiBody, order_status: "refunded" }, null, kiwiSig, "tok-kiwify"), false);
  assert.equal(verifyKiwifySignature(kiwiBody, null, undefined, "tok-kiwify"), false);
  assert.equal(verifyKiwifySignature(kiwiBody, null, kiwiSig, null), false);
  // corpo cru com espaços diferentes também vale
  const raw = '{ "order_id": "abc" }';
  const rawSig = createHmac("sha1", "tok-kiwify").update(raw).digest("hex");
  assert.equal(verifyKiwifySignature({ order_id: "abc" }, raw, rawSig, "tok-kiwify"), true);
});

test("Hotmart: hottok no cabeçalho ou no corpo", () => {
  assert.equal(verifyHotmartHottok("hottok-123", {}, "hottok-123"), true);
  assert.equal(verifyHotmartHottok(undefined, { hottok: "hottok-123" }, "hottok-123"), true);
  assert.equal(verifyHotmartHottok("errado", {}, "hottok-123"), false);
  assert.equal(verifyHotmartHottok("hottok-123", {}, null), false);
});

test("Eduzz: api_key ou origin_secret", () => {
  assert.equal(verifyEduzzKey({ api_key: "chave-eduzz" }, "chave-eduzz"), true);
  assert.equal(verifyEduzzKey({ origin_secret: "chave-eduzz" }, "chave-eduzz"), true);
  assert.equal(verifyEduzzKey({ api_key: "x" }, "chave-eduzz"), false);
  assert.equal(verifyEduzzKey({}, null), false);
});

test("decideWebhookAuth: exige o segredo da URL E a verificação da plataforma", () => {
  const ok = decideWebhookAuth("KIWIFY", client, { key: "segredo-do-cliente", body: kiwiBody, signature: kiwiSig });
  assert.deepEqual(ok, { ok: true, clientId: "cli_1" });
  // sem segredo, segredo errado, cliente inexistente ou inativo → 401 com a mesma mensagem
  for (const r of [
    decideWebhookAuth("KIWIFY", client, { key: undefined, body: kiwiBody, signature: kiwiSig }),
    decideWebhookAuth("KIWIFY", client, { key: "errado", body: kiwiBody, signature: kiwiSig }),
    decideWebhookAuth("KIWIFY", null, { key: "segredo-do-cliente", body: kiwiBody, signature: kiwiSig }),
    decideWebhookAuth("KIWIFY", { ...client, isActive: false }, { key: "segredo-do-cliente", body: kiwiBody, signature: kiwiSig }),
    decideWebhookAuth("KIWIFY", { ...client, salesWebhookSecret: null }, { key: "", body: kiwiBody, signature: kiwiSig }),
  ]) {
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.status, 401);
      assert.match(r.error, /URL copiada/);
    }
  }
  // segredo certo, mas assinatura errada ou token da plataforma não cadastrado → 401
  const badSig = decideWebhookAuth("KIWIFY", client, { key: "segredo-do-cliente", body: kiwiBody, signature: "0".repeat(40) });
  assert.equal(badSig.ok, false);
  const noTok = decideWebhookAuth("KIWIFY", { ...client, kiwifyWebhookToken: null }, { key: "segredo-do-cliente", body: kiwiBody, signature: kiwiSig });
  assert.equal(noTok.ok, false);
  assert.equal(decideWebhookAuth("HOTMART", client, { key: "segredo-do-cliente", body: {}, hottokHeader: "hottok-123" }).ok, true);
  assert.equal(decideWebhookAuth("HOTMART", client, { key: "segredo-do-cliente", body: {}, hottokHeader: "x" }).ok, false);
  assert.equal(decideWebhookAuth("EDUZZ", client, { key: "segredo-do-cliente", body: { api_key: "chave-eduzz" } }).ok, true);
  assert.equal(decideWebhookAuth("EDUZZ", client, { key: "segredo-do-cliente", body: {} }).ok, false);
});
