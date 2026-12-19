import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import express from "express";
import type { AddressInfo } from "node:net";
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { createWhatsAppCloudRouter, splitWhatsAppBody, WHATSAPP_CLOUD_PATH } = await import("./whatsappCloud.webhook.js");
const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "waba", changes: [{ field: "messages", value: { metadata: { phone_number_id: "123" }, messages: [{ id: "wamid.1", from: "55", timestamp: "1700000000" }], statuses: [{ id: "wamid.1", status: "sent" }, { id: "wamid.1", status: "read" }] } }] }] });
const signature = "sha256=" + createHmac("sha256", "fake-secret").update(body).digest("hex");
test("itens usam conta, id e estado na deduplicação", () => {
  assert.deepEqual(splitWhatsAppBody(JSON.parse(body)).items.map(i => i.key), ["message:wamid.1", "status:wamid.1:sent", "status:wamid.1:read"]);
});
test("smb_message_echoes com metadata.phone_number_id não gera item (comportamento original preservado)", () => {
  const echoBody = {
    object: "whatsapp_business_account",
    entry: [{
      id: "waba",
      changes: [{
        field: "smb_message_echoes",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "5511999990000", phone_number_id: "123" },
          message_echoes: [{ id: "wamid.echo1", from: "5511999990000", to: "5511888887777", timestamp: "1700000000", type: "text" }],
        },
      }],
    }],
  };
  const parsed = splitWhatsAppBody(echoBody);
  assert.equal(parsed.invalidos, 0);
  assert.deepEqual(parsed.items, []);
});
test("flag, HMAC, verificação e gravação antes da resposta", async () => {
  let enabled = false, calls = 0, release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(createWhatsAppCloudRouter({ enabled: () => enabled, secrets: () => ["fake-secret"], token: () => "fake-token", save: async () => { calls++; await gate; return 3; } }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`;
  const post = (sig: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sig }, body });
  try {
    assert.equal((await post(signature)).status, 404);
    enabled = true;
    assert.equal((await post("invalid")).status, 401);
    const wrongBody = JSON.stringify({ object: "instagram", entry: [] });
    const wrongSig = "sha256=" + createHmac("sha256", "fake-secret").update(wrongBody).digest("hex");
    const wrong = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": wrongSig }, body: wrongBody });
    assert.equal(wrong.status, 400);
    assert.equal((await wrong.json() as { code: string }).code, "WRONG_OBJECT");
    assert.equal(calls, 0);
    assert.equal(await (await fetch(url + "?hub.mode=subscribe&hub.verify_token=fake-token&hub.challenge=123")).text(), "123");
    let answered = false;
    const response = post(signature).then(r => { answered = true; return r; });
    while (!calls) await new Promise(r => setTimeout(r, 5));
    assert.equal(answered, false);
    release();
    assert.equal((await response).status, 200);
  } finally { release(); await new Promise<void>(r => server.close(() => r())); }
});

test("segredo anterior exige atual; recusas de verificação têm limite por IP", async () => {
  let current: string | undefined;
  const { logger } = await import("../../utils/logger.js");
  const originalWarn = logger.warn;
  const warnings: unknown[][] = [];
  logger.warn = ((...args: unknown[]) => { warnings.push(args); }) as typeof logger.warn;
  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(createWhatsAppCloudRouter({ enabled: () => true, secrets: () => [current, "fake-secret"], token: () => "fake-token", save: async () => 0 }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`;
  const post = () => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": signature }, body });
  try {
    assert.equal((await post()).status, 401);
    current = "novo";
    assert.equal((await post()).status, 200);
    assert.equal((await fetch(url + "?hub.mode=subscribe&hub.verify_token=fake-token&hub.challenge=%20")).status, 400);
    for (let i = 0; i < 59; i++) assert.equal((await fetch(url + "?hub.verify_token=incorreto")).status, 403);
    const limited = await fetch(url + "?hub.verify_token=incorreto");
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("retry-after"));
    for (let i = 0; i < 3; i++) assert.equal((await fetch(url + "?hub.verify_token=incorreto")).status, 429);
    assert.equal(warnings.filter(w => JSON.stringify(w).includes("whatsapp_cloud_verificacao_recusada")).length, 61);
    assert.ok(warnings.some(w => JSON.stringify(w).includes("whatsapp_cloud_verificacao_recusada")));
    assert.ok(!JSON.stringify(warnings).includes("incorreto"));
    assert.equal((await fetch(url + "?hub.mode=subscribe&hub.verify_token=fake-token&hub.challenge=ok")).status, 200);
  } finally { logger.warn = originalWarn; await new Promise<void>(r => server.close(() => r())); }
});

test("corpo entregue à gravação não contém credenciais em nenhum nível", async () => {
  const payload = JSON.stringify({ object: "whatsapp_business_account", instanceToken: "secret-a", entry: [{ id: "waba", changes: [], nested: [{ APIKEY: "secret-b", token: "secret-c", ok: 1 }] }] });
  const sig = "sha256=" + createHmac("sha256", "fake-secret").update(payload).digest("hex");
  let saved: unknown;
  const app = express();
  app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks }));
  app.use(createWhatsAppCloudRouter({ enabled: () => true, secrets: () => ["fake-secret"], token: () => "fake-token", save: async b => { saved = b; return 0; } }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sig }, body: payload });
    assert.equal(response.status, 200);
    assert.doesNotMatch(JSON.stringify(saved), /secret-[abc]/);
    assert.match(JSON.stringify(saved), /"ok":1/);
  } finally { await new Promise<void>(r => server.close(() => r())); }
});

test("filtro de grupos não altera mensagens nem status da Cloud", () => {
  const anterior = process.env.WHATSAPP_FILTER_GROUPS_ENABLED;
  try {
    delete process.env.WHATSAPP_FILTER_GROUPS_ENABLED;
    const original = splitWhatsAppBody(JSON.parse(body));
    process.env.WHATSAPP_FILTER_GROUPS_ENABLED = "1";
    assert.deepEqual(splitWhatsAppBody(JSON.parse(body)), original);
    assert.deepEqual(original.items.map(i => i.key), ["message:wamid.1", "status:wamid.1:sent", "status:wamid.1:read"]);
  } finally {
    if (anterior === undefined) delete process.env.WHATSAPP_FILTER_GROUPS_ENABLED;
    else process.env.WHATSAPP_FILTER_GROUPS_ENABLED = anterior;
  }
});
test("FIX-cloud-sair: SAIR/PARAR/CANCELAR no texto marca o item; texto comum não; SIM/ENTRAR só com a chave da 1.10b-1", () => {
  const msg = (m: Record<string, unknown>) => ({ object: "whatsapp_business_account", entry: [{ id: "waba1", changes: [{ field: "messages", value: {
    metadata: { phone_number_id: "pn1" }, messages: [{ id: "wamid.T", from: "5511999990000", timestamp: "1765000000", ...m }] } }] }] });
  const um = (m: Record<string, unknown>) => {
    const { items } = splitWhatsAppBody(msg(m));
    assert.equal(items.length, 1);
    return items[0];
  };
  for (const t of ["SAIR", "sair", "Parar", "CANCELAR.", " Sair! "]) {
    const it = um({ type: "text", text: { body: t } });
    assert.equal(it.optout, true, t);
    assert.equal(it.kind, "message");
    assert.equal(it.key, "message:wamid.T", "mesma chave: webhook repetido não duplica");
  }
  // resposta rápida de modelo com o texto SAIR também é pedido de saída (o mestre já lia assim)
  assert.equal(um({ type: "button", button: { text: "SAIR", payload: "x" } }).optout, true);
  assert.equal(um({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "b", title: "Parar" } } }).optout, true);
  for (const t of ["quero sair", "Oi", "sair agora", "sairr", "Parar promoções", ""]) {
    const it = um({ type: "text", text: { body: t } });
    assert.equal(it.optout, undefined, t);
    assert.equal(it.tipo, undefined, t);
  }
  assert.equal(um({ type: "image", image: { id: "m1" } }).optout, undefined);
  const antes = { s: process.env.WHATSAPP_SUPPRESSIONS_ENABLED, r: process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED };
  try {
    delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED;
    assert.equal(um({ type: "text", text: { body: "SIM" } }).tipo, undefined);
    process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
    process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
    assert.equal(um({ type: "text", text: { body: "Sim" } }).tipo, "message_sim");
    assert.equal(um({ type: "text", text: { body: "ENTRAR" } }).tipo, "message_entrar");
    assert.equal(um({ type: "text", text: { body: "Sim" } }).kind, "message", "o tipo só vale em conta CLIENT, na gravação");
    assert.equal(um({ type: "text", text: { body: "SAIR" } }).tipo, undefined);
  } finally {
    if (antes.s === undefined) delete process.env.WHATSAPP_SUPPRESSIONS_ENABLED; else process.env.WHATSAPP_SUPPRESSIONS_ENABLED = antes.s;
    if (antes.r === undefined) delete process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED; else process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = antes.r;
  }
});
