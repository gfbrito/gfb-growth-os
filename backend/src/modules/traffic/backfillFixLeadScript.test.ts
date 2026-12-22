/**
 * FIX-lead-cliente (rodada 3): script de backfill do routing_state. Sem banco: argumentos, padrão só conta,
 * opção inválida sai com 2 antes de conectar, retomada pela última chave.
 *   cd backend && node --import tsx --test src/modules/traffic/backfillFixLeadScript.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BACKEND = fileURLToPath(new URL("../../..", import.meta.url));
const SCRIPT_URL = new URL("../../../scripts/backfill-fix-lead-cliente.mjs", import.meta.url);
const SCRIPT = fileURLToPath(SCRIPT_URL);
// Caminho em variável: o tsc não tenta tipar o .mjs.
const caminho = SCRIPT_URL.href;
type Key = { clientId: string; id: string } | null;
const mod = (await import(caminho)) as {
  lerArgs: (a: string[]) => Record<string, unknown>;
  rodar: (
    o: { aplicar: boolean; lote: number; depois: Key },
    batch: (b: { after: Key; limit: number; aplicar: boolean }) => Promise<{ rows: number; last: Key; stats: Record<string, unknown> }>,
    log?: (s: string) => void,
    pausar?: () => Promise<void>,
  ) => Promise<{ linhas: number; ultima: Key; totais: Record<string, number>; porEstado: Record<string, number> }>;
};

function rodarScript(args: string[]) {
  const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    cwd: BACKEND, encoding: "utf8", timeout: 60_000,
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", DATABASE_URL: "postgresql://ninguem:nada@127.0.0.1:1/nada_test" },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("lerArgs: padrão só conta; --aplicar grava; --lote e --depois", () => {
  assert.deepEqual(mod.lerArgs([]), { aplicar: false, lote: 500, depois: null });
  assert.deepEqual(mod.lerArgs(["--aplicar", "--lote=100"]), { aplicar: true, lote: 100, depois: null });
  assert.deepEqual(mod.lerArgs(["--depois", "cli:123"]), { aplicar: false, lote: 500, depois: { clientId: "cli", id: "123" } });
  assert.deepEqual(mod.lerArgs(["--depois=a:b:9"]), { aplicar: false, lote: 500, depois: { clientId: "a:b", id: "9" } });
  for (const ruim of [["--lote"], ["--lote", "0"], ["--lote=5001"], ["--depois"], ["--depois=semdois"], ["--depois=:1"], ["--depois=a:"], ["--x"], ["--aplicar", "--aplicar"]]) {
    assert.ok("erro" in mod.lerArgs(ruim), `devia recusar ${ruim.join(" ")}`);
  }
  assert.deepEqual(mod.lerArgs(["--help"]), { ajuda: true });
});

test("opção inválida sai com 2 antes de conectar; --help sai com 0", () => {
  const r = rodarScript(["--qualquer"]);
  assert.equal(r.code, 2, r.err);
  assert.match(r.err, /opção desconhecida/);
  assert.equal(rodarScript(["--help"]).code, 0);
});

test("rodar: lotes em ordem pela última chave, soma contagens, para no lote incompleto; retoma de --depois", async () => {
  const keys = ["a:1", "a:2", "b:1", "b:2", "c:1"].map((k) => ({ clientId: k.split(":")[0], id: k.split(":")[1] }));
  const calls: Key[] = [];
  const batch = async (b: { after: Key; limit: number; aplicar: boolean }) => {
    calls.push(b.after);
    const from = b.after ? keys.findIndex((k) => k.clientId === b.after!.clientId && k.id === b.after!.id) + 1 : 0;
    const part = keys.slice(from, from + b.limit);
    return { rows: part.length, last: part.at(-1) ?? null, stats: { owned: part.length, would: b.aplicar ? {} : { OWNED: part.length } } };
  };
  const logs: string[] = [];
  const r = await mod.rodar({ aplicar: false, lote: 2, depois: null }, batch, (s) => void logs.push(s), async () => undefined);
  assert.equal(r.linhas, 5);
  assert.deepEqual(r.ultima, { clientId: "c", id: "1" });
  assert.deepEqual(r.porEstado, { OWNED: 5 });
  assert.deepEqual(calls, [null, { clientId: "a", id: "2" }, { clientId: "b", id: "2" }]);
  assert.match(logs.at(-1) ?? "", /c:1/);
  const r2 = await mod.rodar({ aplicar: true, lote: 10, depois: { clientId: "b", id: "1" } }, batch, () => undefined, async () => undefined);
  assert.equal(r2.linhas, 2);
  assert.equal(r2.totais.owned, 2);
});
