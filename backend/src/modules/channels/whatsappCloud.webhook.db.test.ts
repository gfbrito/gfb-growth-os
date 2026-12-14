import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import express from "express";
import type { AddressInfo } from "node:net";
const skip = !process.env.DATABASE_URL || !process.env.DATABASE_URL.includes("_test");
test("porta persiste antes do 200 e reentrega não duplica", { skip }, async () => {
  process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = "1";
  process.env.META_APP_SECRET_WHATSAPP = "fixture-secret";
  const { prisma } = await import("../../services/db.js");
  const { createWhatsAppCloudRouter, whatsappCloudDeps, WHATSAPP_CLOUD_PATH } = await import("./whatsappCloud.webhook.js");
  const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
  const account = `v34-${Date.now()}`;
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "waba-fixture", changes: [{ field: "messages", value: { metadata: { phone_number_id: account }, messages: [{ id: "wamid.fixture", from: "55" }] } }] }] });
  const sig = "sha256=" + createHmac("sha256", "fixture-secret").update(body).digest("hex");
  const app = express(); app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks })); app.use(createWhatsAppCloudRouter(whatsappCloudDeps()));
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>(r => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`;
  const post = (signature: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": signature }, body });
  try {
    assert.equal((await post("invalid")).status, 401);
    assert.equal((await post(sig)).status, 200);
    const rows = await prisma.$queryRaw<Array<{n: number}>>`SELECT count(*)::int AS n FROM inbound_items WHERE external_account_id = ${account}`;
    assert.equal(rows[0].n, 1);
    assert.equal((await post(sig)).status, 200);
    const events = await prisma.$queryRaw<Array<{n: number}>>`SELECT count(*)::int AS n FROM inbound_events WHERE body::text LIKE ${`%${account}%`}`;
    assert.equal(events[0].n, 1);
    process.env.WHATSAPP_CLOUD_WEBHOOK_DISABLED = "1";
    assert.equal((await post(sig)).status, 200);
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    await prisma.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ${account}`;
    await prisma.$executeRaw`DELETE FROM inbound_events WHERE body::text LIKE ${`%${account}%`}`;
    delete process.env.WHATSAPP_CLOUD_WEBHOOK_DISABLED;
    await prisma.$disconnect();
  }
});
