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

const { newWebhookSecret, signPayload, isPrivateAddress, webhookUrlProblem, checkWebhookUrl, pinnedLookup, deliveryView } = await import("./launch.webhooks.js");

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

test("SSRF: IPv4 mapeado em IPv6, NAT64, faixas reservadas e IPv6 não global bloqueados", () => {
  for (const ip of [
    "::ffff:7f00:1", "::ffff:127.0.0.1", "::ffff:a00:1", "::ffff:ac11:1", "::ffff:a9fe:a9fe", "::ffff:8.8.8.8",
    "64:ff9b::a00:1", "64:ff9b::8.8.8.8", "198.18.0.1", "198.19.255.255", "192.0.0.8", "0.0.0.0",
    "255.255.255.255", "224.0.0.1", "fe80::1", "fc00::1", "fd12:3456::1", "::", "ff02::1",
    "2002:7f00:1::1", "2001:0:4136:e378::1", "2001:db8::1", "[::1]", "fe80::1%eth0", "não-é-ip",
  ]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2a03:2880:f12f:83:face:b00c:0:25de"]) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test("URL com IP mapeado literal é recusada", async () => {
  assert.match(String(await webhookUrlProblem("https://[::ffff:127.0.0.1]:3001/")), /privada/);
  assert.match(String(await webhookUrlProblem("https://[::ffff:a9fe:a9fe]/")), /privada/);
  assert.match(String(await webhookUrlProblem("https://app.localhost/x", async () => ["93.184.216.34"])), /interno/);
});

test("conexão usa só o IP validado (sem nova resolução) e recusa privado na hora de conectar", async () => {
  const ok = await checkWebhookUrl("https://hooks.exemplo.com/x", async () => ["93.184.216.34"]);
  assert.equal(ok.problem, null);
  assert.deepEqual(ok.ips, ["93.184.216.34"]);
  const one = await new Promise<[unknown, unknown, unknown]>((r) =>
    pinnedLookup("93.184.216.34")("hooks.exemplo.com", {}, (e, a, f) => r([e, a, f])),
  );
  assert.deepEqual(one, [null, "93.184.216.34", 4]);
  const all = await new Promise<[unknown, unknown]>((r) =>
    pinnedLookup("2606:4700:4700::1111")("hooks.exemplo.com", { all: true }, (e, a) => r([e, a])),
  );
  assert.deepEqual(all, [null, [{ address: "2606:4700:4700::1111", family: 6 }]]);
  const blocked = await new Promise<unknown>((r) => pinnedLookup("10.0.0.5")("x", {}, (e) => r(e)));
  assert.ok(blocked instanceof Error);
});

test("usuário vê só entregue/falhou, sem status HTTP nem erro de rede", () => {
  const base = { id: "d", webhookId: "w", launchId: "l", event: "test", occurredAt: new Date("2026-11-20T12:00:00.000Z") };
  const fail = deliveryView({ ...base, status: 502, payload: { event: "test", deliveryError: "connect ECONNREFUSED 10.0.0.5:5432" } });
  assert.equal(fail.ok, false);
  assert.ok(!("status" in fail));
  // Contrato da API: occurredAt sai em ISO mesmo com a coluna em timestamptz (DB-10)
  assert.equal(fail.occurredAt, "2026-11-20T12:00:00.000Z");
  assert.ok(!JSON.stringify(fail).includes("ECONNREFUSED"));
  assert.equal(deliveryView({ ...base, status: 204, payload: {} }).ok, true);
});
