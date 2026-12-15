import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";

test("mensagem nova sem origem fica com origin e data real nulas (D18 provisória)", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  try {
    const rows = await prisma.$queryRaw<{ origin: string | null; message_at: Date | null }[]>`INSERT INTO chat_messages (id, conversation_id, sender, text, status) VALUES ('schema_18_test', 'schema_18_conversation', 'CONTACT', '', 'RECEIVED') RETURNING origin, message_at`;
    assert.deepEqual(rows, [{ origin: null, message_at: null }]);
    const idx = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_index x JOIN pg_class c ON c.oid = x.indexrelid WHERE c.relname = 'chat_messages_conversation_id_created_at_id_idx' AND x.indisvalid`;
    assert.equal(idx[0].n, 1);
  } finally {
    await prisma.$executeRaw`DELETE FROM chat_messages WHERE id = 'schema_18_test'`;
    await prisma.$disconnect();
  }
});
