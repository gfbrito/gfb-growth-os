/**
 * Webhooks de saída (puros).
 *   cd backend && node --import tsx --test src/modules/launches/launch.webhooks.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { newWebhookSecret, signPayload, isPrivateAddress, webhookUrlProblem } = await import("./launch.webhooks.js");

test("segredo forte e diferente a cada criação", () => {
  const a = newWebhookSecret();
  assert.match(a, /^whsec_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, newWebhookSecret());
});

test("assinatura HMAC-SHA256 de timestamp.corpo", () => {
  const expected = createHmac("sha256", "s").update('1700000000.{"a":1}').digest("hex");
  assert.equal(signPayload("s", 1700000000, '{"a":1}'), `sha256=${expected}`);
});

test("endereços privados bloqueados", () => {
  for (const ip of ["10.0.0.1", "127.0.0.1", "172.20.1.1", "192.168.0.10", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "::ffff:10.1.1.1"]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  assert.equal(isPrivateAddress("8.8.8.8"), false);
});

test("URL: só https público", async () => {
  const pub = async () => ["93.184.216.34"];
  assert.equal(await webhookUrlProblem("https://hooks.exemplo.com/x", pub), null);
  assert.equal(await webhookUrlProblem("http://hooks.exemplo.com/x", pub), "Use uma URL https://");
  assert.match(String(await webhookUrlProblem("https://grupos_evogo:8080/x", async () => ["10.0.1.5"])), /privada/);
  assert.match(String(await webhookUrlProblem("https://localhost/x", pub)), /interno/);
});
