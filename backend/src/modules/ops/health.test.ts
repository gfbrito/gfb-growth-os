/**
 * /health/ready: fila, lastDurationMs e buildSha (0.19a).
 *   cd backend && node --import tsx --test src/modules/ops/health.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HealthDb } from "./health.js";
import type { SchedulerState } from "./heartbeat.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const { buildReadyBody, makeShaReader, healthReady } = await import("./health.js");

const NOW = Date.parse("2026-12-13T12:00:00Z");

type Conta = { clientId: string; lastLeadsSyncAt: Date | null; createdAt: Date };
function fakeDb(o: { oldest?: Date | null; sending?: number; failed?: number; down?: boolean; outboxError?: boolean; clientes?: Array<{ id: string; name: string }>; contas?: Conta[] } = {}): HealthDb {
  return {
    $queryRaw: async () => { if (o.down) throw new Error("conexão recusada"); return [1]; },
    adsAccount: { aggregate: async () => ({ _max: { lastInsightsSyncAt: null, lastLeadsSyncAt: null } }), findMany: async () => (o.contas ?? []).map((c) => ({ adAccountId: "act_1", ...c })) },
    organicStore: { aggregate: async () => ({ _max: { lastSyncedAt: null, lastStoriesSyncAt: null } }) },
    client: { count: async () => 0, findMany: async () => (o.clientes ?? []).map((c) => ({ selectedAdAccountIds: ["act_1"], ...c })) },
    adsLead: { count: async () => 0 },
    whatsAppOutbox: {
      aggregate: async () => { if (o.outboxError) throw new Error("tabela sumiu"); return { _min: { nextAttemptAt: o.oldest ?? null } }; },
      count: async (a: any) => (a.where.status === "SENDING" ? o.sending ?? 0 : o.failed ?? 0),
    },
  };
}

const beat = (over: Partial<SchedulerState> = {}): SchedulerState => ({
  name: "job", intervalMs: 60_000, firstDelayMs: 0, maxRunMs: 180_000, registeredAt: NOW - 1000,
  runningSince: null, lastOkAt: NOW - 1000, lastErrAt: null, lastError: null, lastFinishedAt: NOW - 1000,
  lastDurationMs: 1500, consecutiveFails: 0, ticks: 3, ...over,
});

test("fila: idade da linha vencida mais velha, SENDING e FAILED 24 h", async () => {
  const db = fakeDb({ oldest: new Date(NOW - 600_000), sending: 2, failed: 3 });
  const { status, body } = await buildReadyBody({ db, readSha: () => null, beats: [beat()], now: NOW });
  assert.equal(status, 200);
  assert.deepEqual(body.fila, { whatsapp: { oldestQueuedAgeS: 600, sending: 2, failed24h: 3 } });
});

test("fila vazia: idade null e zeros", async () => {
  const { body } = await buildReadyBody({ db: fakeDb(), readSha: () => null, beats: [beat()], now: NOW });
  assert.deepEqual(body.fila, { whatsapp: { oldestQueuedAgeS: null, sending: 0, failed24h: 0 } });
});

test("lastDurationMs aparece em schedulers", async () => {
  const { body } = await buildReadyBody({ db: fakeDb(), readSha: () => null, beats: [beat()], now: NOW });
  assert.equal((body.schedulers as any[])[0].lastDurationMs, 1500);
});

test("erro só na fila: fila traz error e o status segue 200", async () => {
  const { status, body } = await buildReadyBody({ db: fakeDb({ outboxError: true }), readSha: () => null, beats: [beat()], now: NOW });
  assert.equal(status, 200);
  assert.deepEqual(body.fila, { error: "tabela sumiu" });
});

test("banco fora: fila com error e 503 pela regra de hoje", async () => {
  const { status, body } = await buildReadyBody({ db: fakeDb({ down: true }), readSha: () => null, beats: [beat()], now: NOW });
  assert.equal(status, 503);
  assert.ok((body.fila as any).error);
});

test("buildSha: lê o arquivo, guarda, e devolve null se faltar", () => {
  const dir = mkdtempSync(join(tmpdir(), "sha-"));
  const p = join(dir, "BUILD_SHA");
  writeFileSync(p, "abc1234\n");
  const read = makeShaReader(p);
  assert.equal(read(), "abc1234");
  writeFileSync(p, "outro\n");
  assert.equal(read(), "abc1234");
  assert.equal(makeShaReader(join(dir, "nao-existe"))(), null);
});

test("buildSha entra no corpo", async () => {
  const { body } = await buildReadyBody({ db: fakeDb(), readSha: () => "abc1234", beats: [], now: NOW });
  assert.equal(body.buildSha, "abc1234");
});

function fakeRes() {
  const r: any = { code: 0, json(b: unknown) { r.body = b; return r; }, status(c: number) { r.code = c; return r; } };
  return r;
}

test("rota: sem HEALTH_TOKEN 404, token errado 401", async () => {
  const old = process.env.HEALTH_TOKEN;
  try {
    delete process.env.HEALTH_TOKEN;
    let res = fakeRes();
    await healthReady({ query: {}, headers: {} } as any, res);
    assert.equal(res.code, 404);
    process.env.HEALTH_TOKEN = "certo";
    res = fakeRes();
    await healthReady({ query: { key: "errado" }, headers: {} } as any, res);
    assert.equal(res.code, 401);
  } finally {
    if (old === undefined) delete process.env.HEALTH_TOKEN; else process.env.HEALTH_TOKEN = old;
  }
});

test("leadsPiorCliente: mostra o pior cliente e o status segue 200", async () => {
  const velho = new Date(NOW - 60 * 60_000);
  const db = fakeDb({
    clientes: [{ id: "a", name: "A" }, { id: "b", name: "B" }],
    contas: [
      { clientId: "a", lastLeadsSyncAt: new Date(NOW - 2 * 60_000), createdAt: new Date(NOW - 99 * 86400_000) },
      { clientId: "b", lastLeadsSyncAt: velho, createdAt: new Date(NOW - 99 * 86400_000) },
    ],
  });
  const { status, body } = await buildReadyBody({ db, readSha: () => null, beats: [beat()], now: NOW });
  assert.equal(status, 200);
  const p = (body.sync as any).leadsPiorCliente;
  assert.equal(p.clientId, "b");
  assert.equal(p.ultimaBusca, velho.toISOString());
  assert.ok(p.ciclosAtrasados >= 4);
});

test("leadsPiorCliente: null quando todos estão em dia", async () => {
  const db = fakeDb({ clientes: [{ id: "a", name: "A" }], contas: [{ clientId: "a", lastLeadsSyncAt: new Date(NOW - 60_000), createdAt: new Date(NOW - 99 * 86400_000) }] });
  const { status, body } = await buildReadyBody({ db, readSha: () => null, beats: [beat()], now: NOW });
  assert.equal(status, 200);
  assert.equal((body.sync as any).leadsPiorCliente, null);
});

const recursosFalsos = (discoPct: number) => async () => ({
  memoria: { rssMb: 200, heapUsedMb: 100, heapLimitMb: 400, heapPct: 25 },
  loop: { p99Ms: 10, maxMs: 30 },
  pool: { conexoes: 4, limite: 10 },
  disco: { usadoPct: discoPct, livreMb: 1000 },
});

test("recursos: meta de disco estourada com chave desligada segue 200", async () => {
  const { status, body } = await buildReadyBody({ db: fakeDb(), readSha: () => "abc", beats: [beat()], now: NOW, recursos: recursosFalsos(85), metas503: false });
  assert.equal(status, 200);
  assert.equal((body.recursos as any).disco.usadoPct, 85);
  const m = (body.metas as any[]).find((x) => x.nome === "disco");
  assert.equal(m.estourada, true);
  assert.equal(body.metasDerrubam, false);
});

test("recursos: meta estourada com chave ligada dá 503 e mantém buildSha", async () => {
  const { status, body } = await buildReadyBody({ db: fakeDb(), readSha: () => "abc", beats: [beat()], now: NOW, recursos: recursosFalsos(85), metas503: true });
  assert.equal(status, 503);
  assert.equal(body.metasDerrubam, true);
  assert.equal(body.buildSha, "abc");
});

test("recursos: chave ligada sem meta estourada segue 200", async () => {
  const { status } = await buildReadyBody({ db: fakeDb(), readSha: () => null, beats: [beat()], now: NOW, recursos: recursosFalsos(50), metas503: true });
  assert.equal(status, 200);
});

test("recursos: leitura que lança deixa recursos nulos e status 200", async () => {
  const { status, body } = await buildReadyBody({ db: fakeDb(), readSha: () => null, beats: [beat()], now: NOW, recursos: async () => { throw new Error("quebrou"); }, metas503: true });
  assert.equal(status, 200);
  assert.deepEqual(body.recursos, { memoria: null, loop: null, pool: null, disco: null });
  assert.ok(Array.isArray(body.metas));
  assert.ok(body.fila);
});
