import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";

test("aceite: versão provisória, cliente RESTRICT, usuário SET NULL, papel e ip_hash em hex", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  try {
    const columns = await prisma.$queryRaw<{ column_name: string; is_nullable: string; column_default: string | null }[]>`SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'terms_acceptances'`;
    for (const name of ['client_id', 'user_role', 'accepted_at', 'terms_version', 'ip_hash']) assert.equal(columns.find(c => c.column_name === name)?.is_nullable, 'NO', name);
    assert.equal(columns.find(c => c.column_name === 'user_id')?.is_nullable, 'YES', 'user_id');
    assert.match(columns.find(c => c.column_name === 'terms_version')?.column_default ?? '', /2026-12-13/);
    const fks = await prisma.$queryRaw<{ conname: string; confdeltype: string }[]>`SELECT conname, confdeltype::text AS confdeltype FROM pg_constraint WHERE conrelid = 'terms_acceptances'::regclass AND contype = 'f' ORDER BY conname`;
    assert.deepEqual(fks, [
      { conname: 'terms_acceptances_client_id_fkey', confdeltype: 'r' },
      { conname: 'terms_acceptances_user_id_fkey', confdeltype: 'n' },
    ]);
    const c = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'terms_acceptances'::regclass AND conname = 'terms_acceptances_ip_hash_chk' AND contype = 'c'`;
    assert.equal(c[0].n, 1);
  } finally { await prisma.$disconnect(); }
});
