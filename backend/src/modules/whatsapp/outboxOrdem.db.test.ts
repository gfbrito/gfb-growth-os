import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

test("prioridade ordena vencidos em ambos os tamanhos de lote", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { findDueOutboxRows, BATCH } = await import("./outbox.executor.js");
  const { LOTE_TAMANHO } = await import("./outboxLote.js");
  const f = novaFabrica();
  const previous = process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
  try {
    const cli = await f.cliente();
    const now = new Date();
    for (let i = 0; i < 200; i++) await f.linhaFila(cli, { sourceType: "LAUNCH_MESSAGE", priority: 2, nextAttemptAt: new Date(+now - 3600000) });
    const chat = await f.linhaFila(cli, { sourceType: "CHAT", priority: 0, nextAttemptAt: now });
    const auto = await f.linhaFila(cli, { sourceType: "AUTOMATION", priority: 1, nextAttemptAt: now });
    const antiga = await f.linhaFila(cli, { priority: null, nextAttemptAt: new Date(+now - 7200000) });
    for (const take of [BATCH, LOTE_TAMANHO]) {
      process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = "1";
      const ordered = await findDueOutboxRows(now, take);
      assert.equal(ordered[0].id, chat.id);
      assert.equal(ordered[1].id, auto.id);
      assert.ok(!ordered.some(row => row.id === antiga.id));
      delete process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
      const legacy = await findDueOutboxRows(now, take);
      assert.equal(legacy[0].id, antiga.id);
      assert.ok(!legacy.some(row => row.id === chat.id));
    }
  } finally {
    if (previous === undefined) delete process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED; else process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = previous;
    await f.limpar();
    await prisma.$disconnect();
  }
});
