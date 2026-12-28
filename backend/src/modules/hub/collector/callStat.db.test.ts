/** HUB.7 no Postgres de teste: agregação por minuto, fusão de chave repetida e resumo por hora após 14 dias. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

let prisma: any;
let stat: typeof import("./callStat.js");
let graph: typeof import("../../traffic/traffic.graph.js");

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  ({ prisma } = await import("../../../services/db.js"));
  stat = await import("./callStat.js");
  // traffic.graph.ts entrega o banco e o log ao coletor, como em produção
  graph = await import("../../traffic/traffic.graph.js");
  process.env.META_CALL_STAT_ENABLED = "1";
  await prisma.metaCallStat.deleteMany({});
});

after(async () => {
  if (!enabled || !prisma) return;
  delete process.env.META_CALL_STAT_ENABLED;
  await prisma.metaCallStat.deleteMany({});
  await prisma.$disconnect();
});

const all = () => prisma.metaCallStat.findMany({ orderBy: [{ minute: "asc" }, { endpoint: "asc" }] });

test("um minuto vira uma linha; chave repetida soma", { skip }, async () => {
  const t = Date.parse("2026-12-27T12:00:10Z");
  for (const ms of [100, 200, 300]) stat.recordCall({ lane: "SYNC", endpoint: "ads", ms, usage: { ads_management: ms / 10, APP: 1 } }, t);
  stat.recordCall({ lane: "SYNC", endpoint: "insights_ad", ms: 50, error: true, throttled: true }, t);
  assert.equal(await stat.flushCallStats({ all: true }), 2);
  stat.recordCall({ lane: "SYNC", endpoint: "ads", ms: 900, error: true, usage: { ads_management: 5, pages: 7 } }, t + 20_000);
  assert.equal(await stat.flushCallStats({ all: true }), 1);
  const [ads, insights] = await all();
  assert.deepEqual(
    { ...ads, minute: ads.minute.toISOString() },
    { minute: "2026-12-27T12:00:00.000Z", process: "api", lane: "SYNC", endpoint: "ads", calls: 4, errors: 1, throttled: 0, p50Ms: 375, p95Ms: 900, maxMs: 900, usagePct: { APP: 1, pages: 7, ads_management: 30 }, windowS: 60 }
  );
  assert.equal(insights.usagePct, null);
  assert.equal(insights.throttled, 1);
});

test("depois de 14 dias os minutos viram uma linha por hora, uma vez só", { skip }, async () => {
  await prisma.metaCallStat.deleteMany({});
  const now = Date.parse("2026-12-27T12:30:00Z");
  const old = Date.parse("2026-12-10T08:00:00Z"); // o primeiro minuto é a própria hora cheia
  stat.recordCall({ lane: "SYNC", endpoint: "ads", ms: 100, usage: { APP: 10 } }, old);
  stat.recordCall({ lane: "SYNC", endpoint: "ads", ms: 100 }, old);
  stat.recordCall({ lane: "SYNC", endpoint: "ads", ms: 100 }, old);
  stat.recordCall({ lane: "SYNC", endpoint: "ads", ms: 500, error: true, usage: { APP: 40 } }, old + 5 * 60_000);
  stat.recordCall({ lane: "LEADS", endpoint: "leads", ms: 7 }, old + 60_000);
  stat.recordCall({ lane: "SYNC", endpoint: "ads", ms: 1 }, now - 13 * 86_400_000);
  await stat.flushCallStats({ all: true });
  assert.equal(await stat.rollupCallStats(now), 2);
  assert.equal(await stat.rollupCallStats(now), 0);
  const rows = await all();
  assert.equal(rows.length, 3);
  const hour = rows.find((r: any) => r.windowS === 3600 && r.endpoint === "ads");
  assert.equal(hour.minute.toISOString(), "2026-12-10T08:00:00.000Z");
  assert.deepEqual([hour.calls, hour.errors, hour.p50Ms, hour.p95Ms, hour.maxMs, hour.usagePct], [4, 1, 200, 500, 500, { APP: 40 }]);
  assert.equal(rows.filter((r: any) => r.windowS === 60).length, 1);
});

/** linhas velhas em 3 horas diferentes, gravadas direto */
async function seedOld() {
  await prisma.metaCallStat.deleteMany({});
  const base = Date.parse("2026-12-10T08:00:00Z");
  const data = [];
  for (let h = 0; h < 3; h++)
    for (let m = 0; m < 60; m++)
      data.push({ minute: new Date(base + h * 3_600_000 + m * 60_000), process: "api", lane: "SYNC", endpoint: "ads", calls: 2, errors: 0, throttled: 0, p50Ms: 10, p95Ms: 20, maxMs: 30 });
  await prisma.metaCallStat.createMany({ data });
}
const totals = async () => {
  const rows = await all();
  return [rows.length, rows.reduce((n: number, r: any) => n + r.calls, 0), rows.filter((r: any) => r.windowS === 3600).length];
};
const NOW = Date.parse("2026-12-27T12:30:00Z");

test("duas réplicas ao mesmo tempo: uma compacta, sem perda nem duplicação", { skip }, async () => {
  // segunda instância do módulo: não divide o sinalizador de gravação em andamento
  const other: typeof stat = await import("./callStat.js?replica=2" as string);
  assert.notEqual(other.rollupCallStats, stat.rollupCallStats);
  other.configureCallStat({ db: prisma, log: { warn() {} } });
  for (let i = 0; i < 5; i++) {
    await seedOld();
    const done = await Promise.all([stat.rollupCallStats(NOW), other.rollupCallStats(NOW)]);
    assert.deepEqual(done.sort(), [0, 3]);
    assert.deepEqual(await totals(), [3, 360, 3]);
  }
});

test("com a trava tomada por outra transação, sai sem mexer em nada", { skip }, async () => {
  await seedOld();
  await prisma.$transaction(async (tx: any) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('meta_call_stat'), 1)::text`;
    assert.equal(await stat.rollupCallStats(NOW), 0);
  });
  assert.deepEqual(await totals(), [180, 360, 0]);
});

test("tabela bloqueada: o prazo cancela a gravação e o lote é descartado", { skip }, async () => {
  await prisma.metaCallStat.deleteMany({});
  stat.recordCall({ lane: "SYNC", endpoint: "ads", ms: 1 });
  await prisma.$transaction(
    async (tx: any) => {
      await tx.$executeRaw`LOCK TABLE meta_call_stat IN ACCESS EXCLUSIVE MODE`;
      const t0 = Date.now();
      assert.equal(await stat.flushCallStats({ all: true }), 0);
      assert.ok(Date.now() - t0 < 5_000, "lock_timeout de 2 s");
    },
    { timeout: 15_000 }
  );
  assert.equal(stat.pendingCallStatsForTest(), 0);
  assert.equal((await all()).length, 0);
});

test("atraso grande é compactado em fatias de 24 h", { skip }, async () => {
  await prisma.metaCallStat.deleteMany({});
  stat.recordCall({ lane: "SYNC", endpoint: "ads", ms: 1 }, Date.parse("2026-12-01T00:00:00Z"));
  stat.recordCall({ lane: "SYNC", endpoint: "ads", ms: 1 }, Date.parse("2026-12-05T00:00:00Z"));
  await stat.flushCallStats({ all: true });
  assert.equal(await stat.rollupCallStats(NOW), 1);
  assert.equal(await stat.rollupCallStats(NOW), 1);
  assert.equal(await stat.rollupCallStats(NOW), 0);
});

/** roda com fetch falso; devolve quantas chaves ficaram em memória */
async function viaGraph(enabledFlag: boolean) {
  const origFetch = globalThis.fetch;
  stat.resetCallStatsForTest();
  if (enabledFlag) process.env.META_CALL_STAT_ENABLED = "1";
  else delete process.env.META_CALL_STAT_ENABLED;
  try {
    globalThis.fetch = (async () => new Response('{"id":"1"}', { headers: { "x-app-usage": '{"call_count":1}' } })) as typeof fetch;
    assert.deepEqual(await graph.graphGetWithToken("tk-hub7-gancho", "me"), { id: "1" });
    globalThis.fetch = (async () => new Response('{"error":{"code":100,"message":"ruim"}}', { status: 400 })) as typeof fetch;
    await assert.rejects(() => graph.graphGetWithToken("tk-hub7-gancho", "act_1/ads"), /ruim/);
    return stat.pendingCallStatsForTest();
  } finally {
    globalThis.fetch = origFetch;
    process.env.META_CALL_STAT_ENABLED = "1";
  }
}

test("gancho no traffic.graph: desligado não conta; ligado conta sucesso e erro sem gravar no caminho", { skip }, async () => {
  await prisma.metaCallStat.deleteMany({});
  assert.equal(await viaGraph(false), 0);
  assert.equal(await viaGraph(true), 2);
  assert.equal((await all()).length, 0);
  assert.equal(await stat.flushCallStats({ all: true }), 2);
  const rows = await all();
  assert.deepEqual(rows.map((r: any) => [r.endpoint, r.lane, r.calls, r.errors]).sort(), [["ads", "INTERACTIVE", 1, 1], ["me", "INTERACTIVE", 1, 0]]);
  assert.ok(!JSON.stringify(rows).includes("tk-hub7"), "token nunca vai ao banco");
});
