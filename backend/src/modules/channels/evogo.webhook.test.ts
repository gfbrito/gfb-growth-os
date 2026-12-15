import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { createEvogoRouter } = await import("./evogo.webhook.js");
import { assinarCaminho } from "../webhooks/pathSignature.js";

test("porta EvoGo autentica antes de consultar e remove segredos antes de gravar", async () => {
  process.env.WEBHOOK_PATH_KEY = "x".repeat(32);
  let consultas = 0, salvo: any;
  const chip = { instanceKey: "chip", providerInstanceId: "ext", token: "segredo", conta: { id: "conta", external_id: "ext", client_id: "cliente", organization_id: "org", scope: "CLIENT" } };
  const app = express(); app.use(express.json());
  app.use(createEvogoRouter({ enabled: () => true, lookup: async () => { consultas++; return chip; }, save: async body => { salvo = body; } }));
  const server = app.listen(0);
  try {
    const addr = server.address(); assert.ok(addr && typeof addr !== "string");
    const url = `http://127.0.0.1:${addr.port}/api/webhooks/whatsapp/evogo/conta/`;
    const post = (sig: string, body: unknown) => fetch(url + sig, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post("a".repeat(43), {})).status, 401); assert.equal(consultas, 0);
    const sig = assinarCaminho("conta", process.env.WEBHOOK_PATH_KEY!);
    assert.equal((await post(sig, { instanceName: "chip", instanceToken: "errado" })).status, 401);
    assert.equal((await post(sig, { instanceName: "outro", instanceToken: "segredo" })).status, 401);
    assert.equal((await post(sig, { instanceName: "chip", instanceToken: "segredo", data: { apikey: "a", nested: { TOKEN: "b" } } })).status, 200);
    assert.deepEqual(salvo, { instanceName: "chip", data: { nested: {} } });
    for (let i = 0; i < 65; i++) assert.equal((await post(sig, { instanceName: "chip", instanceToken: "segredo" })).status, 200);
    for (let i = 0; i < 57; i++) assert.equal((await post("a".repeat(43), {})).status, 401);
    assert.equal((await post("a".repeat(43), {})).status, 429);
    assert.equal((await post(sig, { instanceName: "chip", instanceToken: "segredo" })).status, 200); assert.equal(consultas, 69);
  } finally { server.close(); delete process.env.WEBHOOK_PATH_KEY; }
});

test("porta desligada não consulta nem grava", async () => {
  let chamadas = 0;
  const app = express();
  app.use(express.json());
  app.use(createEvogoRouter({ enabled: () => false, lookup: async () => { chamadas++; return null; }, save: async () => { chamadas++; } }));
  const server = app.listen(0);
  try {
    const addr = server.address(); assert.ok(addr && typeof addr !== "string");
    const response = await fetch(`http://127.0.0.1:${addr.port}/api/webhooks/whatsapp/evogo/conta/assinatura`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(response.status, 404);
    assert.equal(chamadas, 0);
  } finally { server.close(); }
});
