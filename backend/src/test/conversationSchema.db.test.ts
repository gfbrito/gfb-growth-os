import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";

test("conversas têm campos novos anuláveis", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  try {
    const columns = await prisma.$queryRaw<{ column_name: string; is_nullable: string }[]>`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'chat_conversations' AND column_name IN ('last_message_at', 'last_inbound_at', 'contact_key')`;
    assert.deepEqual(columns.map(c => [c.column_name, c.is_nullable]).sort(), [['contact_key', 'YES'], ['last_inbound_at', 'YES'], ['last_message_at', 'YES']]);
  } finally { await prisma.$disconnect(); }
});
