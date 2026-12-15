/**
 * S-org4: argumentos do script backfill-s-org4. Sem banco: opção inválida sai com 2 antes de conectar,
 * --help sai com 0, padrão só conta (gravar exige --aplicar). A contagem com banco está em sorg4.db.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BACKEND = fileURLToPath(new URL("../../..", import.meta.url));
const SCRIPT_URL = new URL("../../../scripts/backfill-s-org4.mjs", import.meta.url);
const SCRIPT = fileURLToPath(SCRIPT_URL);
// Caminho em variável: o tsc não tenta tipar o .mjs.
const caminho = SCRIPT_URL.href;
const { lerArgs } = (await import(caminho)) as { lerArgs: (a: string[]) => Record<string, unknown> };

// Porta 1 em localhost: se o script tentasse conectar, falharia com código 1, nunca 2 nem 0.
const BANCO_INALCANCAVEL = "postgresql://ninguem:nada@127.0.0.1:1/nada_test";

function rodar(args: string[], env: Record<string, string> = { DATABASE_URL: BANCO_INALCANCAVEL }) {
  const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    cwd: BACKEND,
    encoding: "utf8",
    timeout: 60_000,
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("lerArgs: padrão só conta; --aplicar grava", () => {
  assert.deepEqual(lerArgs([]), { modo: "contar", lote: undefined });
  assert.deepEqual(lerArgs(["--aplicar"]), { modo: "aplicar", lote: undefined });
});

test("lerArgs: --lote N e --lote=N; recusa valor ruim, repetido e opção desconhecida", () => {
  assert.deepEqual(lerArgs(["--lote", "50"]), { modo: "contar", lote: 50 });
  assert.deepEqual(lerArgs(["--lote=50", "--aplicar"]), { modo: "aplicar", lote: 50 });
  for (const ruim of [["--lote"], ["--lote", "0"], ["--lote=abc"], ["--lote=1.5"], ["--lote", "-3"], ["--lote=10001"], ["--lote", "2", "--lote=3"], ["--relatorio"], ["--apply"]]) {
    assert.ok("erro" in lerArgs(ruim), `devia recusar ${ruim.join(" ")}`);
  }
  assert.deepEqual(lerArgs(["--help"]), { ajuda: true });
});

test("script: --help sai 0, opção inválida sai 2 sem conectar, sem DATABASE_URL sai 1", () => {
  const ajuda = rodar(["--help"]);
  assert.equal(ajuda.code, 0, ajuda.err);
  assert.match(ajuda.out, /--aplicar/);
  const ruim = rodar(["--lote=0"]);
  assert.equal(ruim.code, 2, ruim.err);
  assert.match(ruim.err, /--lote/);
  const semBanco = rodar([], {});
  assert.equal(semBanco.code, 1);
  assert.match(semBanco.err, /DATABASE_URL/);
});
