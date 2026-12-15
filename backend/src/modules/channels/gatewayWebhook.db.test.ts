import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { assinarCaminho } from "../webhooks/pathSignature.js";

test("webhooks: auth do app, lookup e persistência reais", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.WEBHOOK_PATH_KEY = "x".repeat(32);
  process.env.WHATSAPP_EVOLUTION_WEBHOOK_SECRET = "s".repeat(32);
  const { prisma } = await import("../../services/db.js");
  const { buildApp } = await import("../../app.js");
  const { setPublicIngestForTests } = await import("../../middlewares/auth.js");
  const { chipTokenKey } = await import("../whatsapp/chipToken.js");
  const f = novaFabrica(); const org = await f.organizacao(); const cli = await f.cliente(org);
  const server = buildApp().listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try {
    for (const provider of ["evogo", "evolution"] as const) {
      const id = `${f.prefixo}-${provider}`, instance = `${id}-chip`;
      await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, status, meta_app_key, login_type) VALUES (${id}, 'whatsapp', ${id}, ${cli.id}, ${org.id}, 'CLIENT', 'active', 'nenhum', 'evolution')`;
      await prisma.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, provider, organization_id, channel_account_id, scope) VALUES (${instance}, ${cli.id}, ${instance}, ${instance}, ${provider}, ${org.id}, ${id}, 'CLIENT')`;
      if (provider === "evogo") await prisma.appSetting.create({ data: { organizationId: org.id, key: chipTokenKey(instance), value: { token: "chip-secret" } } });
      const sig = assinarCaminho(provider === "evogo" ? id : `evolution:${id}`, process.env.WEBHOOK_PATH_KEY!);
      const url: string = `http://127.0.0.1:${address.port}/api/webhooks/whatsapp/${provider}/${id}/${sig}`;
      const post = (body: unknown): Promise<Response> => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-webhook-secret": "s".repeat(32) }, body: JSON.stringify(body) });
      const flag = provider === "evogo" ? "WHATSAPP_EVOGO_WEBHOOK_ENABLED" : "WHATSAPP_EVOLUTION_WEBHOOK_ENABLED";
      process.env[flag] = "1"; setPublicIngestForTests(""); assert.equal((await post({})).status, 401);
      setPublicIngestForTests("meta_webhooks"); process.env[flag] = "0"; assert.equal((await post({})).status, 404);
      process.env[flag] = "1";
      const base = provider === "evogo" ? { instanceName: instance, instanceToken: "chip-secret" } : { instance };
      assert.equal((await post({ ...base, event: "Presence", marker: id })).status, 200);
      const body = provider === "evogo" ? { ...base, marker: id, event: "Message", data: { Info: { Chat: "5511988887777@s.whatsapp.net", ID: "m1", IsFromMe: false }, Message: { conversation: "oi", apikey: "hidden", "to\u0000ken": "hidden2" } } } : { ...base, marker: id, event: "messages.upsert", data: { key: { remoteJid: "5511988887777@s.whatsapp.net", id: "m1", fromMe: false }, message: { conversation: "oi", apikey: "hidden", "to\u0000ken": "hidden2" } } };
      assert.equal((await post(body)).status, 200); assert.equal((await post(body)).status, 200);
      const events = await prisma.$queryRaw<Array<{ body: any }>>`SELECT body FROM inbound_events WHERE body->>'marker' = ${id}`;
      const items = await prisma.$queryRaw<Array<{ client_id: string; organization_id: string }>>`SELECT client_id, organization_id FROM inbound_items WHERE channel_account_id = ${id}`;
      assert.equal(events.length, 1); assert.equal(items.length, 1); assert.equal(items[0].client_id, cli.id); assert.equal(items[0].organization_id, org.id);
      assert.doesNotMatch(JSON.stringify(events[0].body), /chip-secret|hidden|apikey|token/i);
      if (provider === "evogo") {
        process.env.WHATSAPP_EVOGO_QUARANTINE_ENABLED = "1";
        for (const event of ["TemporaryBan", "LoggedOut"]) {
          await prisma.whatsAppInstance.update({ where: { instanceKey: instance }, data: { status: "CONNECTED" } });
          const started = Date.now();
          assert.equal((await post({ ...base, event, marker: id })).status, 200);
          assert.ok(Date.now() - started < 10_000);
          assert.equal((await post({ ...base, event, marker: id })).status, 200);
          assert.equal((await prisma.whatsAppInstance.findUniqueOrThrow({ where: { instanceKey: instance } })).status, "QUARANTINED");
          const tasks = await prisma.task.findMany({ where: { sourceRef: `instance-quarantine:${instance}`, status: { not: "DONE" } } });
          assert.equal(tasks.length, 1); assert.equal(tasks[0].organizationId, org.id); assert.equal(tasks[0].priority, "URGENT");
        }
        delete process.env.WHATSAPP_EVOGO_QUARANTINE_ENABLED;
      }
      await prisma.$executeRaw`UPDATE channel_accounts SET status = 'released', released_at = now() WHERE id = ${id}`;
      assert.equal((await post(body)).status, 401);
    }
    const id = `${f.prefixo}-shared`, instance = `${id}-chip`;
    await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, status, meta_app_key, login_type) VALUES (${id}, 'whatsapp', ${id}, NULL, ${org.id}, 'MASTER', 'active', 'nenhum', 'evolution')`;
    await prisma.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, provider, organization_id, channel_account_id, scope) VALUES (${instance}, NULL, ${instance}, ${instance}, 'evogo', ${org.id}, ${id}, 'AGENCY_SHARED')`;
    await prisma.appSetting.create({ data: { organizationId: org.id, key: chipTokenKey(instance), value: { token: "chip-secret" } } });
    const sig = assinarCaminho(id, process.env.WEBHOOK_PATH_KEY!);
    process.env.WHATSAPP_EVOGO_WEBHOOK_ENABLED = "1";
    const postShared = (event: string) => fetch(`http://127.0.0.1:${address.port}/api/webhooks/whatsapp/evogo/${id}/${sig}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instanceName: instance, instanceToken: "chip-secret", event, marker: id }) });
    delete process.env.WHATSAPP_EVOGO_QUARANTINE_ENABLED;
    for (const event of ["TemporaryBan", "LoggedOut", "Message"]) assert.equal((await postShared(event)).status, 401);
    assert.equal((await prisma.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM inbound_events WHERE body->>'marker' = ${id}`).length, 0);
    process.env.WHATSAPP_EVOGO_QUARANTINE_ENABLED = "1";
    assert.equal((await postShared("Message")).status, 401);
    assert.equal((await postShared("Presence")).status, 401);
    // Falha após persistir o item: a nova entrega deve concluir o processamento.
    const updateMany = prisma.whatsAppInstance.updateMany;
    (prisma.whatsAppInstance as any).updateMany = () => { throw new Error("falha simulada"); };
    try { assert.equal((await postShared("TemporaryBan")).status, 500); }
    finally { (prisma.whatsAppInstance as any).updateMany = updateMany; }
    assert.equal((await postShared("TemporaryBan")).status, 200);
    assert.equal((await postShared("TemporaryBan")).status, 200);
    assert.equal((await prisma.task.findMany({ where: { sourceRef: `instance-quarantine:${instance}`, status: { not: "DONE" } } })).length, 1);
    assert.equal((await postShared("LoggedOut")).status, 200);
    assert.equal((await prisma.whatsAppInstance.findUniqueOrThrow({ where: { instanceKey: instance } })).status, "QUARANTINED");
    const task = await prisma.task.findFirstOrThrow({ where: { sourceRef: `instance-quarantine:${instance}` } });
    assert.equal(task.organizationId, org.id); assert.equal(task.clientId, null); assert.equal(task.priority, "URGENT");
    delete process.env.WHATSAPP_EVOGO_QUARANTINE_ENABLED;
  } finally {
    server.closeAllConnections(); await new Promise<void>(r => server.close(() => r()));
    const like = `${f.prefixo}%`;
    await prisma.$executeRaw`DELETE FROM inbound_items WHERE channel_account_id LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM inbound_events WHERE body->>'marker' LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM whatsapp_instances WHERE id LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${like}`;
    await prisma.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${org.id}`;
    await f.limpar(); await prisma.$disconnect(); setPublicIngestForTests(undefined);
  }
});
