/**
 * V3.7: coluna priority da whatsapp_outbox e CHECK whatsapp_outbox_priority_chk.
 * Só SQL cru: o cliente Prisma gerado é compartilhado e ainda não tem a coluna.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = enabled ? novaFabrica() : null;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await p.$disconnect();
});

let n = 0;
async function filaCom(cli: string, priority: number | null): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-v37ob-${++n}`;
  await p.$executeRaw`INSERT INTO whatsapp_outbox (id, client_id, source_type, source_id, recipient, recipient_kind, text, expires_at, priority)
    VALUES (${id}, ${cli}, 'CHAT', ${id}, '5511900000000', 'CONTACT', 'oi', now() + interval '1 hour', ${priority}::smallint)`;
  return id;
}

test("priority: 3 e -1 recusados; 0, 1, 2 e nulo aceitos", { skip }, async () => {
  const cli = await f!.cliente();
  await assert.rejects(filaCom(cli.id, 3), /whatsapp_outbox_priority_chk/);
  await assert.rejects(filaCom(cli.id, -1), /whatsapp_outbox_priority_chk/);
  for (const v of [0, 1, 2, null]) await filaCom(cli.id, v);
});

test("N-1: linha só com as colunas de hoje entra e fica com priority nulo", { skip }, async () => {
  const cli = await f!.cliente();
  const p = await db();
  const id = `${f!.prefixo}-v37ob-${++n}`;
  await p.$executeRaw`INSERT INTO whatsapp_outbox (id, client_id, source_type, source_id, recipient, recipient_kind, text, expires_at)
    VALUES (${id}, ${cli.id}, 'LAUNCH_MESSAGE', ${id}, '5511900000000', 'CONTACT', 'oi', now() + interval '1 hour')`;
  const r = await p.$queryRaw<Array<{ priority: number | null }>>`SELECT priority FROM whatsapp_outbox WHERE id = ${id}`;
  assert.deepEqual(r, [{ priority: null }]);
});

test("coluna smallint anulável sem padrão e CHECK NOT VALID", { skip }, async () => {
  const p = await db();
  const col = await p.$queryRaw<Array<{ data_type: string; is_nullable: string; column_default: string | null }>>`
    SELECT data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_name = 'whatsapp_outbox' AND column_name = 'priority'`;
  assert.deepEqual(col, [{ data_type: "smallint", is_nullable: "YES", column_default: null }]);
  const ks = await p.$queryRaw<Array<{ convalidated: boolean }>>`
    SELECT convalidated FROM pg_constraint WHERE conname = 'whatsapp_outbox_priority_chk'`;
  assert.deepEqual(ks, [{ convalidated: false }]);
});
