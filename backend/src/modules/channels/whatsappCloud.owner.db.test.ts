import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { novaFabrica } from "../../test/factory.js";
import { assertTestDatabase } from "../../test/dbGuard.js";

const skip = !process.env.DATABASE_URL || !process.env.DATABASE_URL.includes("_test");
test("roteia donos por WABA e número, preserva entrada e deduplica por conta e estado", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = "1";
  process.env.META_APP_SECRET_WHATSAPP = "segredo-teste";
  const { prisma } = await import("../../services/db.js");
  const { createWhatsAppCloudRouter, whatsappCloudDeps, WHATSAPP_CLOUD_PATH } = await import("./whatsappCloud.webhook.js");
  const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
  const f = novaFabrica();
  const a = await f.cliente(), b = await f.cliente();
  const pre = f.prefixo, phone = (n: string) => `${pre}-${n}`;
  async function account(n: string, waba: string, client: any, scope = "CLIENT", key = "whatsapp_cloud") {
    const ca = phone(`ca-${n}`);
    await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type) VALUES (${ca}, 'whatsapp', ${phone(n)}, ${scope === "MASTER" ? null : client.id}, ${client.organizationId}, ${scope}, ${key}, 'whatsapp')`;
    await prisma.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, updated_at) VALUES (${phone(`wa-${n}`)}, ${ca}, ${phone(waba)}, now())`;
  }
  await account("a", "wa", a); await account("b", "wb", b); await account("master", "wm", a, "MASTER");
  await account("shared", "ws", a, "AGENCY_SHARED"); await account("other", "wo", a, "CLIENT", "other");
  const app = express(); app.use(WHATSAPP_CLOUD_PATH, express.json({ verify: keepRawBodyForWebhooks })); app.use(createWhatsAppCloudRouter(whatsappCloudDeps()));
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>(r => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WHATSAPP_CLOUD_PATH}`;
  const change = (w: string, n: string, events: any[] = [{ id: "same", from: "55" }]) => ({ id: phone(w), changes: [{ field: "messages", value: { metadata: { phone_number_id: phone(n) }, messages: events } }] });
  const entry = [change("wa", "a"), change("wb", "b"), change("wm", "master"), change("ws", "shared"), change("wo", "other"), change("wa", "unknown"), change("wb", "a", [{ id: "fake-waba", from: "55" }]), { id: phone("wa"), changes: [{ field: "account_update", value: { event: "changed" } }] }, { id: phone("wa"), changes: [{ field: "messages", value: { metadata: { phone_number_id: phone("a") }, statuses: ["sent", "delivered", "read"].map(status => ({ id: "same", status })) , messages: [{ id: "bad id" }] } }] }];
  const body = JSON.stringify({ object: "whatsapp_business_account", entry });
  const signature = "sha256=" + createHmac("sha256", "segredo-teste").update(body).digest("hex");
  const post = (data: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": signature }, body: data });
  try {
    assert.equal((await post(body + " ")).status, 401);
    process.env.WHATSAPP_CLOUD_WEBHOOK_DISABLED = "1";
    assert.equal((await post(body)).status, 200);
    const rows = await prisma.$queryRaw<Array<{external_account_id: string; client_id: string | null; organization_id: string | null; state: string; kind: string; dedupe_key: string}>>`SELECT external_account_id, client_id, organization_id, state, kind, dedupe_key FROM inbound_items WHERE external_account_id LIKE ${pre + "%"}`;
    assert.equal(rows.filter(r => r.external_account_id === phone("a") && r.state === "recebido").length, 4);
    assert.equal(rows.find(r => r.external_account_id === phone("b"))?.client_id, b.id);
    assert.equal(rows.find(r => r.external_account_id === phone("a") && r.state === "recebido")?.client_id, a.id);
    assert.equal(rows.find(r => r.external_account_id === phone("master"))?.organization_id, a.organizationId);
    for (const n of ["shared", "other", "unknown"]) assert.equal(rows.find(r => r.external_account_id === phone(n))?.state, "ignorado");
    assert.equal(rows.find(r => r.kind === "account_update")?.client_id, a.id);
    const fakeWaba = rows.find(r => r.dedupe_key === "message:fake-waba");
    assert.equal(fakeWaba?.state, "ignorado");
    assert.equal(fakeWaba?.client_id, null);
    await prisma.$executeRaw`UPDATE inbound_items SET created_at = now() - interval '25 hours' WHERE external_account_id = ${phone("b")} AND state = 'recebido'`;
    const cycle = await import("./inbound.cycle.js");
    let processed = 0;
    cycle.registerInboundHandler("whatsapp", async () => { processed++; return "feito"; });
    await cycle.runInboundCycleOnce();
    assert.equal(processed, 0);
    const stateB = async () => (await prisma.$queryRaw<Array<{state: string}>>`SELECT state FROM inbound_items WHERE external_account_id = ${phone("b")}`)[0].state;
    assert.equal(await stateB(), "recebido");
    delete process.env.WHATSAPP_CLOUD_WEBHOOK_DISABLED;
    await cycle.runInboundCycleOnce();
    assert.equal(await stateB(), "falhou");
    assert.ok(processed > 0);
    cycle.resetInboundHandlersForTest();
    assert.equal((await post(body)).status, 200);
    const events = await prisma.$queryRaw<Array<{n: number}>>`SELECT count(*)::int n FROM inbound_events WHERE body::text LIKE ${"%" + pre + "%"}`;
    assert.equal(events[0].n, 2);
  } finally {
    delete process.env.WHATSAPP_CLOUD_WEBHOOK_DISABLED;
    (await import("./inbound.cycle.js")).resetInboundHandlersForTest();
    await new Promise<void>(r => server.close(() => r()));
    await prisma.$executeRaw`DELETE FROM inbound_items WHERE external_account_id LIKE ${pre + "%"}`;
    await prisma.$executeRaw`DELETE FROM inbound_events WHERE body::text LIKE ${"%" + pre + "%"}`;
    await prisma.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${pre + "%"}`;
    await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre + "%"}`;
    await f.limpar(); await prisma.$disconnect();
  }
});
