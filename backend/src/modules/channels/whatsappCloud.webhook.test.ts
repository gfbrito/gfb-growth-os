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
