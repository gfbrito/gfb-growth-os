/** GT.11 sem banco: a chave só liga com "1" e a consulta recorta o TITULAR vigente na data pedida. */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { atribuicaoLeituraLigada, titularesVigentes, titularVigente } from "./titular.js";

const ORIGINAL = process.env.GOV_ASSIGNMENT_READ_ENABLED;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.GOV_ASSIGNMENT_READ_ENABLED;
  else process.env.GOV_ASSIGNMENT_READ_ENABLED = ORIGINAL;
});

test("GOV_ASSIGNMENT_READ_ENABLED: nasce desligada e só liga com \"1\"", () => {
  delete process.env.GOV_ASSIGNMENT_READ_ENABLED;
  assert.equal(atribuicaoLeituraLigada(), false);
  for (const v of ["", "0", "true", "sim", " 1"]) {
    process.env.GOV_ASSIGNMENT_READ_ENABLED = v;
    assert.equal(atribuicaoLeituraLigada(), false, JSON.stringify(v));
  }
  process.env.GOV_ASSIGNMENT_READ_ENABLED = "1";
  assert.equal(atribuicaoLeituraLigada(), true);
});

test("titularVigente: parâmetros da consulta, sem titular = null e lista vazia não consulta", async () => {
  const chamadas: unknown[][] = [];
  let linhas: unknown[] = [];
  const db = {
    $queryRawUnsafe: async (sql: string, ...v: unknown[]) => {
      chamadas.push([sql, ...v]);
      return linhas;
    },
  } as any;
  const em = new Date("2026-11-20T15:00:00.000Z");
  assert.equal((await titularesVigentes([], em, db)).size, 0);
  assert.equal(chamadas.length, 0);
  assert.equal(await titularVigente("c1", em, db), null);
  const [sql, ids, quando] = chamadas[0] as [string, string[], string];
  assert.match(sql, /role = 'TITULAR'/);
  assert.match(sql, /valid_from <= \$2::timestamptz AND \(valid_until IS NULL OR valid_until > \$2::timestamptz\)/);
  assert.deepEqual(ids, ["c1"]);
  assert.equal(quando, em.toISOString());
  linhas = [{ assignmentId: "ga1", clientId: "c1", userId: "u1" }];
  assert.deepEqual(await titularVigente("c1", em, db), linhas[0]);
  assert.equal((await titularesVigentes(["c1", "c2"], em, db)).get("c2"), undefined);
});
