/**
 * V3.2-c: argumentos do script de backfill V3.2. Sem banco: opção desconhecida sai com 2 antes de conectar,
 * --help sai com 0, padrão só conta (gravar exige --aplicar).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BACKEND = fileURLToPath(new URL("../../..", import.meta.url));
const SCRIPT_URL = new URL("../../../scripts/backfill-v3-2.mjs", import.meta.url);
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

test("lerArgs: padrão só conta; --aplicar grava; --relatorio só relatório", () => {
  assert.deepEqual(lerArgs([]), { modo: "contar", lote: undefined });
  assert.deepEqual(lerArgs(["--aplicar"]), { modo: "aplicar", lote: undefined });
  assert.deepEqual(lerArgs(["--relatorio"]), { modo: "relatorio", lote: undefined });
});

test("lerArgs: --lote N e --lote=N", () => {
  assert.deepEqual(lerArgs(["--lote", "500"]), { modo: "contar", lote: 500 });
  assert.deepEqual(lerArgs(["--lote=500", "--aplicar"]), { modo: "aplicar", lote: 500 });
  for (const ruim of [["--lote"], ["--lote", "0"], ["--lote=abc"], ["--lote=1.5"], ["--lote", "-3"], ["--lote=10001"], ["--lote", "2", "--lote=3"]]) {
    assert.ok("erro" in lerArgs(ruim), `devia recusar ${ruim.join(" ")}`);
  }
});

test("lerArgs: opção desconhecida, typo e combinação inválida são erro", () => {
  for (const ruim of [["--dry-run"], ["--dryrun"], ["--relatório"], ["--aplicar=1"], ["aplicar"], ["--aplicar", "--relatorio"]]) {
    assert.ok("erro" in lerArgs(ruim), `devia recusar ${ruim.join(" ")}`);
  }
  assert.deepEqual(lerArgs(["--help"]), { ajuda: true });
  assert.deepEqual(lerArgs(["--aplicar", "-h"]), { ajuda: true });
});

test("script: opção desconhecida sai com 2 sem conectar no banco", () => {
  for (const args of [["--dryrun"], ["--aplicar", "--xpto"], ["--lote=abc"]]) {
    const r = rodar(args);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.err}`);
    assert.match(r.err, /Uso:/);
    assert.equal(r.out, "");
  }
  // Sem DATABASE_URL nenhuma: ainda 2 (a validação vem antes de qualquer coisa do banco).
  const r = rodar(["--xpto"], {});
  assert.equal(r.code, 2, r.err);
});

test("script: --help imprime o uso e sai com 0 sem banco", () => {
  const r = rodar(["--help"], {});
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /--aplicar/);
  assert.match(r.out, /--lote/);
});
