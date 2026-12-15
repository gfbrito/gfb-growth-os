import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
process.env.DATABASE_URL ||= "postgresql://u:p@localhost:5432/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { createEvolutionRouter, itensEvolution } = await import("./evolution.webhook.js");
import { assinarCaminho } from "../webhooks/pathSignature.js";

const conta = { id: "conta", external_id: "ext", client_id: "cliente", organization_id: "org", scope: "CLIENT", active_since: new Date("2024-01-01") };
test("Evolution exige os dois segredos e identidade, limpa o corpo e usa dono da conta", async () => {
  process.env.WEBHOOK_PATH_KEY = "x".repeat(32);
  const secret = "s".repeat(32); let lookups = 0; let saved: any;
  const app = express(); app.use(express.json());
  app.use(createEvolutionRouter({ enabled: () => true, secret: () => secret, lookup: async () => { lookups++; return { instanceKey: "chip", conta }; }, save: async body => { saved = body; } }));
  const server = app.listen(0);
  try {
    const addr = server.address(); assert.ok(addr && typeof addr !== "string");
    const sig = assinarCaminho("evolution:conta", process.env.WEBHOOK_PATH_KEY!);
    const url = `http://127.0.0.1:${addr.port}/api/webhooks/whatsapp/evolution/conta/${sig}`;
    const post = (body: unknown, key = secret) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-webhook-secret": key }, body: JSON.stringify(body) });
    assert.equal((await post({}, "errado")).status, 401); assert.equal(lookups, 0);
    assert.equal((await fetch(url.replace(sig, "a".repeat(43)), { method: "POST", headers: { "content-type": "application/json", "x-webhook-secret": secret }, body: "{}" })).status, 401); assert.equal(lookups, 0);
    assert.equal((await post({ instance: "outro" })).status, 401);
    const body = { instance: "chip", event: "messages.upsert", clientId: "fraude", apikey: "a", data: { key: { remoteJid: "5511999999999@s.whatsapp.net", id: "m1", fromMe: false }, messageTimestamp: 1735689600, message: { conversation: "SAIR", nested: { TOKEN: "b" } } } };
    assert.equal((await post(body)).status, 200);
    for (let i = 0; i < 65; i++) assert.equal((await post(body)).status, 200);
    for (let i = 0; i < 57; i++) assert.equal((await post({}, "errado")).status, 401);
    assert.equal((await post({}, "errado")).status, 429);
    assert.equal((await post(body)).status, 200);
    assert.equal(saved.apikey, undefined); assert.equal(saved.data.message.nested.TOKEN, undefined);
    const [item] = itensEvolution(saved, conta);
    assert.equal(item.clientId, "cliente"); assert.equal(item.organizationId, "org"); assert.equal(item.optoutCandidate, true); assert.equal(item.state, "recebido");
    assert.equal(itensEvolution(saved, { ...conta, active_since: new Date("2026-01-01") })[0].state, "ignorado");
    const [receipt] = itensEvolution({ event: "messages.update", data: { key: { remoteJid: "5511999999999@s.whatsapp.net", id: "m1" }, status: "READ" } }, conta);
    assert.equal(receipt.kind, "status"); assert.equal(receipt.dedupeKey, "status:m1:READ");
  } finally { server.close(); delete process.env.WEBHOOK_PATH_KEY; }
});
test("Evolution desligada não consulta banco", async () => {
  let calls = 0; const app = express(); app.use(createEvolutionRouter({ enabled: () => false, secret: () => undefined, lookup: async () => { calls++; return null; }, save: async () => { calls++; } }));
  const server = app.listen(0);
  try { const a = server.address(); assert.ok(a && typeof a !== "string"); assert.equal((await fetch(`http://127.0.0.1:${a.port}/api/webhooks/whatsapp/evolution/a/b`, { method: "POST" })).status, 404); assert.equal(calls, 0); } finally { server.close(); }
});

test("lote de atualizações cria um item por mudança válida, mesmo com item inválido", () => {
  const body = { event: "messages.update", data: [
    { remoteJid: "5511999999999@s.whatsapp.net", keyId: "m1", status: "READ" },
    { remoteJid: "5511999999999@s.whatsapp.net", status: "READ" },
    { remoteJid: "5511888888888@s.whatsapp.net", keyId: "m2", status: "DELIVERY_ACK" },
  ] };
  assert.deepEqual(itensEvolution(body, conta).map(i => i.dedupeKey), ["status:m1:READ", "status:m2:DELIVERY_ACK"]);
});
