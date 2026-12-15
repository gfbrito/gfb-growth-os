import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

test("chip lento segura apenas linhas vencidas e não altera aluguel", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { holdOutboxRest, MAX_ATTEMPTS } = await import("./outbox.executor.js");
  const { CHIP_LENTO_HOLD } = await import("./outboxLote.js");
  const f = novaFabrica();
  try {
    const client = await f.cliente();
    const a = await f.chip(client, { status: "CONNECTED" });
    const b = await f.chip(client, { status: "CONNECTED" });
    const now = new Date(); const future = new Date(now.getTime() + 120_000);
    const leased = await f.linhaFila(client, { instanceKey: a.instanceKey, status: "SENDING", nextAttemptAt: future });
    const orphan = await f.linhaFila(client, { instanceKey: a.instanceKey, status: "SENDING", nextAttemptAt: now });
    const lastTry = await f.linhaFila(client, { instanceKey: a.instanceKey, status: "SENDING", nextAttemptAt: now });
    await prisma.whatsAppOutbox.update({ where: { id: lastTry.id }, data: { attempts: MAX_ATTEMPTS } });
    const waiting = await f.linhaFila(client, { instanceKey: a.instanceKey, nextAttemptAt: now });
    const other = await f.linhaFila(client, { instanceKey: b.instanceKey, nextAttemptAt: now });
    const until = new Date(now.getTime() + 60_000);
    await holdOutboxRest([leased.id, waiting.id, orphan.id, lastTry.id], CHIP_LENTO_HOLD, until, now);
    const got = await prisma.whatsAppOutbox.findMany({ where: { id: { in: [leased.id, waiting.id, orphan.id, other.id, lastTry.id] } } });
    const byId = new Map(got.map(row => [row.id, row]));
    assert.equal(byId.get(orphan.id)?.status, "RETRY");
    assert.equal(byId.get(orphan.id)?.nextAttemptAt.getTime(), until.getTime());
    assert.equal(byId.get(waiting.id)?.statusReason, CHIP_LENTO_HOLD);
    assert.equal(byId.get(waiting.id)?.nextAttemptAt.getTime(), until.getTime());
    assert.equal(byId.get(leased.id)?.nextAttemptAt.getTime(), future.getTime());
    assert.equal(byId.get(leased.id)?.status, "SENDING");
    assert.equal(byId.get(other.id)?.nextAttemptAt.getTime(), now.getTime());
    // última tentativa caída: continua SENDING vencida, para ser encerrada sem 5ª tentativa
    assert.equal(byId.get(lastTry.id)?.status, "SENDING");
    assert.equal(byId.get(lastTry.id)?.nextAttemptAt.getTime(), now.getTime());
    assert.equal(byId.get(other.id)?.statusReason, other.statusReason);
  } finally { await f.limpar(); await prisma.$disconnect(); }
});
