/**
 * Recursos e metas do /health/ready (0.19b).
 *   cd backend && node --import tsx --test src/modules/ops/resources.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const { avaliarMetas, memoria, loop, disco, pool } = await import("./resources.js");

const base = { filaIdadeS: 0, heapPct: 10, loopP99Ms: 5, discoUsadoPct: 10, poolConexoes: 3 };
const meta = (over: Partial<typeof base>, nome: string) => avaliarMetas({ ...base, ...over }).find((m) => m.nome === nome)!;

test("metas: limites exatos", () => {
  assert.equal(meta({ filaIdadeS: 1799 }, "fila").estourada, false);
  assert.equal(meta({ filaIdadeS: 1800 }, "fila").estourada, true);
  assert.equal(meta({ heapPct: 79.9 }, "heap").estourada, false);
  assert.equal(meta({ heapPct: 80 }, "heap").estourada, true);
  assert.equal(meta({ loopP99Ms: 199 }, "loop").estourada, false);
  assert.equal(meta({ loopP99Ms: 200 }, "loop").estourada, true);
  assert.equal(meta({ discoUsadoPct: 80 }, "disco").estourada, true);
  assert.equal(meta({ poolConexoes: 24 }, "pool").estourada, false);
  assert.equal(meta({ poolConexoes: 25 }, "pool").estourada, true);
});

test("metas: número null nunca estoura", () => {
  const todas = avaliarMetas({ filaIdadeS: null, heapPct: null, loopP99Ms: null, discoUsadoPct: null, poolConexoes: null });
  assert.equal(todas.length, 5);
  for (const m of todas) {
    assert.equal(m.valor, null);
    assert.equal(m.estourada, false);
  }
});

test("memoria: números positivos e heapPct entre 0 e 100", () => {
  const m = memoria()!;
  assert.ok(m.rssMb > 0 && m.heapUsedMb > 0 && m.heapLimitMb > 0);
  assert.ok(m.heapPct > 0 && m.heapPct <= 100);
});

test("disco: pasta existente dá percentual; inexistente dá null", async () => {
  const d = (await disco(mkdtempSync(join(tmpdir(), "res-"))))!;
  assert.ok(d.usadoPct >= 0 && d.usadoPct <= 100);
  assert.ok(d.livreMb >= 0);
  assert.equal(await disco(join(tmpdir(), "nao-existe-0.19b", "x")), null);
});

test("loop: laço ocupado de 300 ms aparece em maxMs", async () => {
  loop();
  await new Promise((r) => setTimeout(r, 60)); // a primeira amostra depois do reset() é descartada pelo Node
  const fim = Date.now() + 300;
  while (Date.now() < fim) { /* trava o loop de propósito */ }
  await new Promise((r) => setTimeout(r, 60));
  const l = loop()!;
  assert.ok(l.maxMs >= 200, `maxMs=${l.maxMs}`);
});

test("pool: conta devolvida e falha vira null", async () => {
  const ok = await pool({ $queryRaw: async () => [{ n: 7 }] });
  assert.equal(ok!.conexoes, 7);
  assert.equal(await pool({ $queryRaw: async () => { throw new Error("fora"); } }), null);
});
