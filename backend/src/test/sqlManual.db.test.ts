/**
 * Confere o docs/SQL_MANUAL.md contra o banco do CI (npm run test:db, depois do migrate deploy).
 * Versão principal do Postgres igual à registrada e cada objeto da tabela presente no banco.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertTestDatabase } from "./dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const MANUAL = fileURLToPath(new URL("../../../docs/SQL_MANUAL.md", import.meta.url));

type Objeto = { tabela: string; nome: string; tipo: string };

// Mesma leitura de scripts/ci/migracoes.mjs (lerManual).
function lerManual(texto: string): { versao: number | null; objetos: Objeto[] } {
  const v = texto.match(/^Versão principal do Postgres de produção: (\d+)\s*$/m);
  const objetos: Objeto[] = [];
  for (const l of texto.split("\n")) {
    const c = l.split("|").slice(1, -1).map((x) => x.trim());
    if (c.length !== 5 || c[0] === "tabela" || /^-+$/.test(c[0])) continue;
    objetos.push({ tabela: c[0], nome: c[1], tipo: c[2] });
  }
  return { versao: v ? Number(v[1]) : null, objetos };
}

test("SQL_MANUAL.md bate com o banco: versão do Postgres e objetos só de SQL", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const manual = lerManual(readFileSync(MANUAL, "utf8"));
  assert.ok(manual.versao, "SQL_MANUAL.md sem a linha da versão principal do Postgres");
  assert.ok(manual.objetos.length > 0, "SQL_MANUAL.md sem objetos na tabela");

  const { prisma } = await import("../services/db.js");
  try {
    const [{ server_version }] = await prisma.$queryRawUnsafe<{ server_version: string }[]>("SHOW server_version");
    console.log(`Postgres do teste: ${server_version}`);
    assert.equal(Number.parseInt(server_version, 10), manual.versao, `versão principal ${server_version} diferente da do SQL_MANUAL.md (${manual.versao})`);

    const faltam: string[] = [];
    for (const o of manual.objetos) {
      let linhas: unknown[];
      if (o.tipo.startsWith("índice")) {
        linhas = await prisma.$queryRaw`SELECT 1 FROM pg_indexes i JOIN pg_class c ON c.relname = i.indexname
          JOIN pg_index x ON x.indexrelid = c.oid
          WHERE i.schemaname = current_schema() AND i.tablename = ${o.tabela} AND i.indexname = ${o.nome} AND x.indisvalid`;
      } else if (o.tipo === "CHECK") {
        linhas = await prisma.$queryRaw`SELECT 1 FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
          WHERE c.relname = ${o.tabela} AND k.conname = ${o.nome} AND k.contype = 'c'`;
      } else if (o.tipo === "gatilho") {
        linhas = await prisma.$queryRaw`SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          WHERE c.relname = ${o.tabela} AND t.tgname = ${o.nome} AND NOT t.tgisinternal`;
      } else {
        faltam.push(`${o.nome}: tipo "${o.tipo}" sem conferência no teste`);
        continue;
      }
      if (linhas.length === 0) faltam.push(`${o.tabela}.${o.nome} (${o.tipo})`);
    }
    assert.deepEqual(faltam, [], `objetos do SQL_MANUAL.md que não estão no banco: ${faltam.join(", ")}`);
  } finally {
    await prisma.$disconnect();
  }
});
