/**
 * P4c/e: migration_conflicts guarda as chaves que colidem antes de um índice único.
 * Só SQL cru. Tabela técnica, sem client_id.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../services/db.js");
  await prisma.$disconnect();
});

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

test("grava a colisão, lê os ids na ordem com resolved_at nulo e apaga a linha", { skip }, async () => {
  const prisma = await db();
  const [{ id }] = await prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO migration_conflicts (migracao, tabela, chave, ids)
    VALUES ('20990101000000_x', 'chat_conversations', '5511999998888', ARRAY['a','b'])
    RETURNING id`;

  const lidas = await prisma.$queryRaw<
    Array<{ migracao: string; tabela: string; chave: string; ids: string[]; resolved_at: Date | null; tem_data: boolean }>
  >`SELECT migracao, tabela, chave, ids, resolved_at, created_at IS NOT NULL AS tem_data
    FROM migration_conflicts WHERE id = ${id}`;
  assert.deepEqual(lidas, [
    {
      migracao: "20990101000000_x",
      tabela: "chat_conversations",
      chave: "5511999998888",
      ids: ["a", "b"],
      resolved_at: null,
      tem_data: true,
    },
  ]);

  assert.equal(await prisma.$executeRaw`DELETE FROM migration_conflicts WHERE id = ${id}`, 1);
});

test("não tem client_id: fica fora da cobertura LGPD de propósito (linha resolvida é apagada)", { skip }, async () => {
  const prisma = await db();
  const colunas = await prisma.$queryRaw<Array<{ column_name: string }>>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'migration_conflicts'
    ORDER BY ordinal_position`;
  assert.deepEqual(
    colunas.map((c) => c.column_name),
    ["id", "migracao", "tabela", "chave", "ids", "created_at", "resolved_at"],
  );
});
