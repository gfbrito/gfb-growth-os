/**
 * V3.2-i: índice da fila por conta de canal, criado com CREATE INDEX CONCURRENTLY numa migração só dele.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const NOME = "whatsapp_outbox_channel_account_id_idx";

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (enabled) await (await db()).$disconnect();
});

test("índice da fila por channel_account_id existe, cobre só a coluna e está válido", { skip }, async () => {
  const p = await db();
  const linhas = await p.$queryRaw<Array<{ indexdef: string; indisvalid: boolean; colunas: string[] }>>`
    SELECT i.indexdef, x.indisvalid,
      ARRAY(SELECT a.attname::text FROM unnest(x.indkey) k JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k) AS colunas
    FROM pg_indexes i JOIN pg_index x ON x.indexrelid = format('%I', i.indexname)::regclass
    WHERE i.tablename = 'whatsapp_outbox' AND i.indexname = ${NOME}`;
  assert.equal(linhas.length, 1, "índice não existe");
  assert.deepEqual(linhas[0]!.colunas, ["channel_account_id"]);
  assert.equal(linhas[0]!.indisvalid, true);
  assert.doesNotMatch(linhas[0]!.indexdef, /UNIQUE|WHERE/);
});

test("busca da fila por channel_account_id usa o índice", { skip }, async () => {
  const p = await db();
  const plano = await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
    return tx.$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(
      "EXPLAIN SELECT id FROM whatsapp_outbox WHERE channel_account_id = $1",
      "conta-qualquer",
    );
  });
  const texto = plano.map((l) => l["QUERY PLAN"]).join("\n");
  assert.match(texto, new RegExp(NOME));
});
