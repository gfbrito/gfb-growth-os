import { test } from "node:test";
import assert from "node:assert/strict";
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { prisma } = await import("../../services/db.js");
const { evolutionDeps, itensEvolution } = await import("./evolution.webhook.js");
const { evogoDeps } = await import("./evogo.webhook.js");

const conta = { id: "conta", external_id: "ext", client_id: "cliente", organization_id: "org", scope: "CLIENT" };
const individual = { key: { remoteJid: "5511999999999@s.whatsapp.net", id: "individual" }, message: { conversation: "oi" }, status: "READ" };
const grupo = { key: { remoteJid: "123@G.US", id: "grupo" }, message: { conversation: "grupo" }, status: "READ" };

test("persistência filtra grupos Evolution e EvoGo somente com a chave ligada", async () => {
  const anterior = process.env.WHATSAPP_FILTER_GROUPS_ENABLED;
  const transaction = prisma.$transaction;
  const events: any[] = []; let items = 0;
  (prisma as any).$transaction = async (fn: any) => fn({
    $queryRaw: async (_sql: TemplateStringsArray, body: string) => { events.push(JSON.parse(body)); return [{ id: 1n }]; },
    $executeRaw: async () => { items++; return 1; },
  });
  const evoChip = { instanceKey: "chip", conta };
  const goChip = { ...evoChip, providerInstanceId: "ext", token: "token" };
  const goGroup = { event: "Message", data: { Info: { Chat: "123@g.us", ID: "g" }, Message: { conversation: "oi" } } };
  const goReceipt = { event: "Receipt", state: "Read", data: { Chat: "123@g.us", MessageIDs: ["g"] } };
  try {
    for (const flag of [undefined, "1"]) {
      if (flag === undefined) delete process.env.WHATSAPP_FILTER_GROUPS_ENABLED;
      else process.env.WHATSAPP_FILTER_GROUPS_ENABLED = flag;
      for (const event of ["messages.upsert", "messages.update"]) {
        const body = { event, data: [grupo, individual] };
        assert.equal(itensEvolution({ event, data: grupo }, conta).length, flag ? 0 : 1);
        assert.equal(itensEvolution(body, conta).length, flag ? 1 : 2);
        events.length = 0; items = 0;
        await evolutionDeps().save(body, 42, evoChip);
        assert.deepEqual(events[0].data, flag ? [individual] : [grupo, individual]);
        assert.equal(items, flag ? 1 : 2);
        events.length = 0;
        await evolutionDeps().save({ event, data: grupo }, 42, evoChip);
        assert.equal(events.length, flag ? 0 : 1);
      }
      for (const body of [goGroup, goReceipt]) {
        events.length = 0; items = 0;
        await evogoDeps().save(body, 42, goChip);
        assert.equal(events.length, flag ? 0 : 1);
        assert.equal(items, flag ? 0 : 1);
      }
    }
  } finally {
    (prisma as any).$transaction = transaction;
    if (anterior === undefined) delete process.env.WHATSAPP_FILTER_GROUPS_ENABLED;
    else process.env.WHATSAPP_FILTER_GROUPS_ENABLED = anterior;
  }
});
