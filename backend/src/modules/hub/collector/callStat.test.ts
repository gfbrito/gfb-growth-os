/**
 * HUB.7 sem banco e sem variáveis de ambiente: classes, cabeçalhos de uso, agregação em memória e
 * gravação com banco falso. O gancho em traffic.graph.ts é testado em callStat.db.test.ts.
 * Os cabeçalhos seguem o formato documentado pela Meta; não são captura de produção.
 */
import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { configureCallStat, classifyEndpoint, laneFor, usageByType, percentile, recordCall, timeSync, flushCallStats, rollupCallStats, resetCallStatsForTest, pendingCallStatsForTest, MAX_KEYS } from "./callStat.js";

const headers = (h: Record<string, string>) => new Headers(h);
const useDb = ($transaction: any) => configureCallStat({ db: { $transaction }, log: { warn() {} } });
afterEach(() => {
  delete process.env.META_CALL_STAT_ENABLED;
  resetCallStatsForTest();
});

/** conta toda tentativa de escrita SQL (fora os SET LOCAL da transação) */
function spyWrites(fail = false): { calls: any[][] } {
  const spy = { calls: [] as any[][] };
  const tx = {
    $queryRaw: async () => [{ locked: true }],
    $executeRaw: async (strings: TemplateStringsArray, ...values: any[]) => {
      if (strings[0].startsWith("SET LOCAL")) return 0;
      spy.calls.push([strings, ...values]);
      if (fail) throw new Error("banco fora");
      return 1;
    },
  };
  useDb(async (run: (t: typeof tx) => Promise<unknown>) => run(tx));
  return spy;
}

test("classe do endpoint: conjunto fechado, sem id", () => {
  const c = (m: "GET" | "POST", p: string, q = "") => classifyEndpoint(m, `/v23.0/${p}`, new URLSearchParams(q));
  assert.equal(c("GET", "act_123"), "account");
  assert.equal(c("GET", "act_123/campaigns"), "campaigns");
  assert.equal(c("GET", "act_123/adsets"), "adsets");
  assert.equal(c("GET", "act_123/ads"), "ads");
  assert.equal(c("GET", "act_123/adcreatives"), "creatives");
  assert.equal(c("GET", "act_123/insights", "level=ad"), "insights_ad");
  assert.equal(c("GET", "act_123/insights", "level=ad&breakdowns=hourly_stats_aggregated_by_advertiser_time_zone"), "insights_hour");
  assert.equal(c("GET", "act_123/insights", "breakdowns=region"), "insights_region");
  assert.equal(c("GET", "act_123/insights", "level=account"), "insights_other");
  assert.equal(c("POST", "act_123/insights"), "insights_async_start");
  assert.equal(c("GET", "998877", "fields=async_status,async_percent_completion"), "insights_async_poll");
  assert.equal(c("GET", "998877/insights"), "insights_async_result");
  assert.equal(c("POST", "998877"), "post_status");
  assert.equal(c("GET", "me/accounts"), "me_pages");
  assert.equal(c("GET", "555/leadgen_forms"), "lead_forms");
  assert.equal(c("GET", "555/leads"), "leads");
  assert.equal(c("GET", "555", "fields=source"), "object");
  assert.equal(classifyEndpoint("GET", "/v23.0/", new URLSearchParams("ids=1,2")), "batch_ids");
  assert.equal(laneFor("GET", "leads", false), "LEADS");
  assert.equal(laneFor("GET", "ads", false), "SYNC");
  assert.equal(laneFor("POST", "post_status", true), "INTERACTIVE");
});

test("cabeçalhos de uso viram maxPct por tipo de balde", () => {
  assert.deepEqual(
    usageByType(
      headers({
        "x-app-usage": '{"call_count":28,"total_time":25,"total_cputime":32}',
        "x-ad-account-usage": '{"acc_id_util_pct":9.67,"reset_time_duration":0,"ads_api_access_tier":"standard_access"}',
        "x-business-use-case-usage": JSON.stringify({
          "1234": [
            { type: "ads_insights", call_count: 1, total_cputime: 41, total_time: 18, estimated_time_to_regain_access: 0 },
            { type: "ads_management", call_count: 76, total_cputime: 2, total_time: 3, estimated_time_to_regain_access: 0 },
          ],
          "5678": [{ type: "pages", call_count: 5, total_cputime: 1, total_time: 1, estimated_time_to_regain_access: 0 }],
        }),
        "x-fb-ads-insights-throttle": '{"app_id_util_pct":100,"acc_id_util_pct":14,"ads_api_access_tier":"standard_access"}',
      })
    ),
    { APP: 32, ACC: 14, ads_insights: 41, ads_management: 76, pages: 5, APP_INSIGHTS: 100 }
  );
  assert.equal(usageByType(headers({})), null);
  assert.equal(usageByType(headers({ "x-app-usage": "não é json" })), null);
  assert.equal(percentile([10, 20, 30, 40], 50), 20);
  assert.equal(percentile([10, 20, 30, 40], 95), 40);
});

test("desligada: nada é contado nem gravado, e o sync é chamado direto", async () => {
  const spy = spyWrites();
  recordCall({ lane: "SYNC", endpoint: "ads", ms: 10 });
  const p = Promise.resolve({ ok: true });
  assert.equal(timeSync(false, () => p), p);
  assert.equal(pendingCallStatsForTest(), 0);
  assert.equal(await flushCallStats({ all: true }), 0);
  assert.equal(await rollupCallStats(), 0);
  assert.equal(spy.calls.length, 0);
});

test("banco fora: a gravação só loga e descarta o lote; o minuto aberto fica", async () => {
  process.env.META_CALL_STAT_ENABLED = "1";
  spyWrites(true);
  const now = Date.parse("2026-12-27T12:00:30Z");
  recordCall({ lane: "SYNC", endpoint: "ads", ms: 10 }, now - 60_000);
  recordCall({ lane: "SYNC", endpoint: "ads", ms: 10 }, now);
  assert.equal(await flushCallStats({ now }), 0);
  assert.equal(pendingCallStatsForTest(), 1);
});

test("a chamada seguinte, 30 s depois, grava o lote sem ninguém esperar", async () => {
  process.env.META_CALL_STAT_ENABLED = "1";
  const spy = spyWrites();
  let clock = Date.parse("2026-12-27T12:00:00Z");
  mock.method(Date, "now", () => clock);
  try {
    recordCall({ lane: "SYNC", endpoint: "ads", ms: 10 });
    clock += 20_000;
    recordCall({ lane: "SYNC", endpoint: "ads", ms: 10 });
    assert.equal(spy.calls.length, 0);
    clock += 60_000;
    recordCall({ lane: "SYNC", endpoint: "ads", ms: 10 });
    await new Promise((r) => setImmediate(r));
    // 1º INSERT: o minuto fechado; 2º: a retenção (no máximo 1 vez por hora)
    assert.equal(spy.calls.length, 2);
    assert.equal(pendingCallStatsForTest(), 1, "o minuto aberto continua em memória");
  } finally {
    mock.restoreAll();
  }
});

test("driver preso por 120 min: uma escrita pendente, memória com teto", async () => {
  process.env.META_CALL_STAT_ENABLED = "1";
  let started = 0;
  let release!: () => void;
  const stuck = new Promise<void>((r) => (release = r));
  useDb(() => (started++, stuck.then(() => 0)));
  let clock = Date.parse("2026-12-27T12:00:00Z");
  mock.method(Date, "now", () => clock);
  try {
    for (let i = 0; i <= 240; i++, clock += 30_000) {
      recordCall({ lane: "SYNC", endpoint: "ads", ms: 10 });
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(started, 1);
    assert.equal(await flushCallStats({ all: true }), 0, "com escrita pendente o lote fica");
    assert.equal(await rollupCallStats(), 0);
    assert.equal(started, 1);
    for (let i = 0; i < MAX_KEYS + 50; i++) recordCall({ lane: "SYNC", endpoint: `e${i}`, ms: 1 });
    assert.equal(pendingCallStatsForTest(), MAX_KEYS);
    release();
    await new Promise((r) => setImmediate(r));
  } finally {
    mock.restoreAll();
  }
});

test("timeSync ligada devolve o resultado e repassa o erro", async () => {
  process.env.META_CALL_STAT_ENABLED = "1";
  assert.deepEqual(await timeSync(true, async () => ({ ok: false, n: 1 })), { ok: false, n: 1 });
  await assert.rejects(() => timeSync(false, async () => Promise.reject(new Error("caiu"))), /caiu/);
  assert.equal(pendingCallStatsForTest(), 2);
});

test("callStat.ts carrega sem variáveis de ambiente (não puxa config/env, prisma nem db)", async () => {
  const { execFileSync } = await import("node:child_process");
  const url = new URL("./callStat.ts", import.meta.url).href;
  execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `await import(${JSON.stringify(url)})`], {
    env: { PATH: process.env.PATH },
    stdio: "pipe",
  });
});
