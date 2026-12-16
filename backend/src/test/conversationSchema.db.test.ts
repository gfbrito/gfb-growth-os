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

test("situação, notas e marcos de resposta têm esquema aditivo", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  try {
    const columns = await prisma.$queryRaw<{ column_name: string; is_nullable: string }[]>`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'chat_conversations' AND column_name IN ('situation', 'first_inbound_at', 'first_response_at')`;
    assert.deepEqual(columns.map(c => [c.column_name, c.is_nullable]).sort(), [['first_inbound_at', 'YES'], ['first_response_at', 'YES'], ['situation', 'YES']]);
    const constraints = await prisma.$queryRaw<{ conname: string; definition: string }[]>`SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid IN ('chat_conversations'::regclass, 'chat_conversation_notes'::regclass) AND conname IN ('chat_conversations_situation_chk', 'chat_conversation_notes_client_id_fkey', 'chat_conversation_notes_organization_id_fkey', 'chat_conversation_notes_conversation_id_fkey', 'chat_conversation_notes_author_id_fkey')`;
    assert.equal(constraints.length, 5);
    const check = constraints.find(c => c.conname === 'chat_conversations_situation_chk')!.definition;
    for (const value of ['OPEN', 'PENDING', 'RESOLVED']) assert.match(check, new RegExp(value));
    for (const c of constraints.filter(c => c.conname.endsWith('_fkey'))) assert.match(c.definition, c.conname.includes('author') ? /ON DELETE SET NULL/ : /ON DELETE RESTRICT/);
    await assert.rejects(prisma.$executeRaw`INSERT INTO chat_conversations (id, client_id, phone, contact_name, contact_phone, chip_key, stage, situation) VALUES ('schema-invalid-situation', 'x', 'x', 'x', 'x', 'x', 'x', 'INVALID')`);
  } finally { await prisma.$disconnect(); }
});
