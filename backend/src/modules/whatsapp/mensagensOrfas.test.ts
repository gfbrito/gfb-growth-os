/**
 * 0.2-s: argumentos do script de mensagens sem conversa. Sem banco: opção inválida sai com 2 antes de conectar,
 * --help sai com 0, padrão só conta (apagar exige --aplicar --esperado N).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BACKEND = fileURLToPath(new URL("../../..", import.meta.url));
const SCRIPT_URL = new URL("../../../scripts/mensagens-orfas.mjs", import.meta.url);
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

test("lerArgs: padrão só conta; --aplicar exige --esperado", () => {
  assert.deepEqual(lerArgs([]), { modo: "contar", lote: undefined, esperado: undefined });
  assert.deepEqual(lerArgs(["--aplicar", "--esperado", "7"]), { modo: "aplicar", lote: undefined, esperado: 7 });
  assert.deepEqual(lerArgs(["--esperado=0", "--aplicar", "--lote", "500"]), { modo: "aplicar", lote: 500, esperado: 0 });
  assert.ok("erro" in lerArgs(["--aplicar"]), "--aplicar sem --esperado devia ser recusado");
  assert.ok("erro" in lerArgs(["--esperado", "3"]), "--esperado sem --aplicar devia ser recusado");
});

test("lerArgs: --lote e --esperado inválidos dão erro", () => {
  for (const ruim of [
    ["--lote", "0"],
    ["--lote", "abc"],
    ["--lote=10001"],
    ["--lote"],
    ["--aplicar", "--esperado"],
    ["--aplicar", "--esperado", "-1"],
    ["--aplicar", "--esperado=1.5"],
    ["--aplicar", "--esperado", "2", "--esperado", "2"],
  ]) {
    assert.ok("erro" in lerArgs(ruim), `devia recusar ${ruim.join(" ")}`);
  }
});

test("lerArgs: opção desconhecida é erro; --help pede ajuda", () => {
  for (const ruim of [["--dry-run"], ["--apagar"], ["--aplicar=1"], ["aplicar"]]) {
    assert.ok("erro" in lerArgs(ruim), `devia recusar ${ruim.join(" ")}`);
  }
  assert.deepEqual(lerArgs(["--help"]), { ajuda: true });
  assert.deepEqual(lerArgs(["--aplicar", "-h"]), { ajuda: true });
});

test("script: opção inválida sai com 2 sem conectar no banco", () => {
  for (const args of [["--xpto"], ["--aplicar"], ["--lote=abc"], ["--aplicar", "--esperado", "x"]]) {
    const r = rodar(args);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.err}`);
    assert.match(r.err, /Uso:/);
    assert.equal(r.out, "");
  }
  const r = rodar(["--xpto"], {});
  assert.equal(r.code, 2, r.err);
});

test("script: --help imprime o uso e sai com 0 sem banco", () => {
  const r = rodar(["--help"], {});
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /--aplicar/);
  assert.match(r.out, /--esperado/);
  assert.match(r.out, /--lote/);
});

test("script: banco fora do ar sai com 1 e imprime só o código", () => {
  const r = rodar([]);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /^Falhou: \S+\s*$/m);
  assert.doesNotMatch(r.err, /ninguem|nada_test/);
});
