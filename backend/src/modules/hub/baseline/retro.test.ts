/**
 * HUB.6: backfill horário com Graph falso e gravação em memória (sem rede, sem banco).
 *   cd backend && NODE_ENV=test node --import tsx --test src/modules/hub/baseline/retro.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  ATTRIBUTION_WINDOWS,
  backfillHabilitado,
  estimateCalls,
  HOURLY_BREAKDOWN,
  mergeRanges,
  parseHour,
  planWindows,
  runBackfill,
  type BackfillAccount,
  type FetchLike,
  type HourRow,
  type ProgressRow,
  type RetroStore,
} from "./retro.js";

const TOKEN_A = "EAAtokenClienteA000000000000000000000";
const TOKEN_B = "EAAtokenClienteB111111111111111111111";
const SINCE = "2025-11-10";
const UNTIL = "2025-11-30";

// ---------------------------------------------------------------------------
// Graph falso
// ---------------------------------------------------------------------------
type Usage = { app?: number; acc?: number; regainMin?: number };
interface Req {
  method: string;
  url: URL;
  auth: string | undefined;
}
interface FakeOpts {
  /** dias com gasto por conta */
  spend: Record<string, string[]>;
  /** dias com dado horário a partir deste (início antes dele = resposta vazia, como na Meta) */
  cutoff?: string;
  /** token → contas que ele pode ler (ausente = todas) */
  perms?: Record<string, string[]>;
  /** uso devolvido na chamada número n (1-based), ou função */
  usage?: (n: number, req: Req) => Usage | undefined;
  /** erro devolvido na chamada número n (1-based) */
  error?: (n: number, req: Req) => { code: number; subcode?: number; status?: number } | undefined;
}

function fakeGraph(o: FakeOpts) {
  const reqs: Req[] = [];
  const fetch: FetchLike = async (url, init) => {
    const req: Req = { method: (init as any).method, url, auth: init.headers.authorization };
    reqs.push(req);
    const n = reqs.length;
    const headers = new Map<string, string>();
    const u = o.usage?.(n, req);
    headers.set("x-app-usage", JSON.stringify({ call_count: u?.app ?? 1, total_time: 1, total_cputime: 1 }));
    const parts = url.pathname.split("/").filter(Boolean); // [v, act_x, insights?]
    const act = parts[1];
    headers.set(
      "x-business-use-case-usage",
      JSON.stringify({ [act?.replace("act_", "") ?? "0"]: [{ type: "ads_insights", call_count: u?.acc ?? 1, total_cputime: 1, total_time: 1, estimated_time_to_regain_access: u?.regainMin ?? 0 }] })
    );
    const res = (status: number, body: unknown) => ({
      status,
      ok: status >= 200 && status < 300,
      headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null },
      text: async () => JSON.stringify(body),
    });
    if (req.method !== "GET") return res(400, { error: { message: "POST recebido", code: 100 } });
    const e = o.error?.(n, req);
    if (e) return res(e.status ?? 400, { error: { message: `erro ${e.code} access_token=${TOKEN_A}`, code: e.code, error_subcode: e.subcode } });
    const token = req.auth?.replace("Bearer ", "") ?? "";
    if (o.perms && !(o.perms[token] ?? []).includes(act)) return res(400, { error: { message: "(#200) sem permissão", code: 200 } });
    if (parts.length === 2) return res(200, { id: act, timezone_name: "America/Sao_Paulo", currency: "BRL", account_status: 1 });
    const tr = JSON.parse(url.searchParams.get("time_range") ?? "{}");
    const days = (o.spend[act] ?? []).filter((d) => d >= tr.since && d <= tr.until);
    const breakdown = url.searchParams.get("breakdowns");
    if (!breakdown) return res(200, { data: days.map((d) => ({ date_start: d, date_stop: d, spend: "10.00" })) });
    if (o.cutoff && tr.since < o.cutoff) return res(200, { data: [] });
    const data: any[] = [];
    for (const d of days) for (let h = 8; h < 10; h++) data.push({ date_start: d, date_stop: d, [HOURLY_BREAKDOWN]: `${String(h).padStart(2, "0")}:00:00 - ${String(h).padStart(2, "0")}:59:59`, spend: "1.5", impressions: "100", clicks: "3", inline_link_clicks: "2", actions: [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "1" }] });
    // pagina em 2 para provar o paging.next (sem token na URL seguinte)
    const page = url.searchParams.get("after") === "p2" ? data.slice(Math.ceil(data.length / 2)) : data.slice(0, Math.ceil(data.length / 2));
    const next = url.searchParams.get("after") === "p2" || data.length < 2 ? undefined : (() => {
      const nu = new URL(url.toString());
      nu.searchParams.set("after", "p2");
      nu.searchParams.set("access_token", "VAZADO");
      return nu.toString();
    })();
    return res(200, { data: page, paging: next ? { next } : {} });
  };
  return { fetch, reqs };
}

function memStore(tokens: Record<string, string | null> = { cA: TOKEN_A, cB: TOKEN_B }) {
  const hours = new Map<string, HourRow>();
  const progress = new Map<string, ProgressRow>();
  let upserts = 0;
  const store: RetroStore = {
    async getProgress(job, acc) {
      const p = progress.get(`${job}|${acc}`);
      return p ? structuredClone(p) : null;
    },
    async saveProgress(p) {
      progress.set(`${p.job}|${p.adAccountId}`, structuredClone(p));
    },
    async upsertHours(rows) {
      for (const r of rows) hours.set(`${r.adAccountId}|${r.date}|${r.hour}`, r);
      upserts += rows.length;
      return rows.length;
    },
    async getToken(c) {
      return tokens[c] ?? null;
    },
  };
  return { store, hours, progress, upserts: () => upserts };
}

function deps(fetch: FetchLike, store: RetroStore) {
  const logs: string[] = [];
  const sleeps: number[] = [];
  return {
    d: { fetch, store, sleep: async (ms: number) => void sleeps.push(ms), log: (m: string, x?: Record<string, unknown>) => void logs.push(`${m} ${JSON.stringify(x ?? {})}`), now: () => new Date("2026-12-24T04:00:00Z") },
    logs,
    sleeps,
  };
}

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
const base = (accounts: BackfillAccount[]) => ({ job: "t", since: SINCE, until: UNTIL, accounts, apiVersion: "v23.0" });

// ---------------------------------------------------------------------------
test("puros: horas, trechos, junção, estimativa e chave", () => {
  assert.equal(parseHour("00:00:00 - 00:59:59"), 0);
  assert.equal(parseHour("23:00:00 - 23:59:59"), 23);
  assert.equal(parseHour("24:00:00"), null);
  assert.equal(parseHour(undefined), null);
  assert.deepEqual(planWindows(["2025-11-10", "2025-11-11", "2025-11-16", "2025-11-17", "2025-11-30"], [], 7), [
    ["2025-11-10", "2025-11-16"],
    ["2025-11-17", "2025-11-17"],
    ["2025-11-30", "2025-11-30"],
  ]);
  assert.deepEqual(planWindows(["2025-11-10", "2025-11-11"], [["2025-11-10", "2025-11-10"]], 7), [["2025-11-11", "2025-11-11"]]);
  assert.deepEqual(mergeRanges([["2025-11-12", "2025-11-13"], ["2025-11-10", "2025-11-11"], ["2025-11-20", "2025-11-21"]]), [
    ["2025-11-10", "2025-11-13"],
    ["2025-11-20", "2025-11-21"],
  ]);
  assert.deepEqual(estimateCalls("2025-11-10", "2026-01-10", 7, new Date("2025-12-01T00:00:00Z")), { base: 2 + 9, comMargem: Math.ceil(11 * 1.5) + 2, diasForaDaJanela: 0 });
  assert.equal(backfillHabilitado({}), false);
  assert.equal(backfillHabilitado({ HUB_BACKFILL_ENABLED: "true" }), false);
  assert.equal(backfillHabilitado({ HUB_BACKFILL_ENABLED: "1" }), true);
});

test("caminho feliz: só GET, breakdown horário com time_increment=1, janela explícita, token só no cabeçalho", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 10) } });
  const m = memStore();
  const { d, logs } = deps(g.fetch, m.store);
  const r = await runBackfill(d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  assert.equal(r.stoppedBy, null);
  assert.equal(r.accounts[0].status, "ok");
  assert.equal(m.hours.size, 10 * 2);
  assert.ok(g.reqs.every((q) => q.method === "GET"), "nenhum POST");
  assert.ok(g.reqs.every((q) => q.url.hostname === "graph.facebook.com" && !q.url.searchParams.has("access_token")));
  assert.ok(g.reqs.every((q) => q.auth === `Bearer ${TOKEN_A}`));
  const hourly = g.reqs.filter((q) => q.url.searchParams.get("breakdowns"));
  assert.ok(hourly.length >= 2);
  for (const q of hourly) {
    assert.equal(q.url.searchParams.get("breakdowns"), HOURLY_BREAKDOWN);
    assert.equal(q.url.searchParams.get("time_increment"), "1");
    assert.equal(q.url.searchParams.get("level"), "account");
    assert.equal(q.url.searchParams.get("action_attribution_windows"), ATTRIBUTION_WINDOWS);
    assert.doesNotMatch(q.url.searchParams.get("fields") ?? "", /reach|frequency|video_/);
  }
  // conta + diário + 2 trechos de 7 e 3 dias, 2 páginas cada
  assert.equal(r.calls, 1 + 1 + 2 * 2);
  const p = m.progress.get("t|act_1")!;
  assert.deepEqual(p.covered, [["2025-11-10", "2025-11-19"]]);
  assert.equal(p.firstHourlyDay, "2025-11-10");
  assert.equal(p.calls, r.calls);
  assert.equal(p.timezoneName, "America/Sao_Paulo");
  const row = m.hours.get("act_1|2025-11-12|9")!;
  assert.equal(row.spend, "1.50");
  assert.equal(row.impressions, 100);
  assert.equal(row.currency, "BRL");
  assert.ok(!logs.join("\n").includes("EAAtoken"), "token nunca no log");
});

test("parada a 50%: uso do app >= 50% para a rodada; nenhuma chamada sai depois, e o trecho incompleto fica para a retomada", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 20), act_2: days("2025-11-10", 3) }, usage: (n) => (n === 3 ? { app: 51 } : undefined) });
  const m = memStore();
  const { d } = deps(g.fetch, m.store);
  const r = await runBackfill(d, base([{ adAccountId: "act_1", clientIds: ["cA"] }, { adAccountId: "act_2", clientIds: ["cA"] }]));
  assert.equal(r.stoppedBy, "cota_app");
  assert.equal(g.reqs.length, 3, "nenhuma chamada depois da que passou de 50%");
  assert.equal(r.accounts.length, 1, "a segunda conta nem começa");
  const p = m.progress.get("t|act_1")!;
  assert.equal(p.status, "parado_cota");
  assert.match(p.lastError ?? "", /51%/);
  assert.equal(p.maxUsagePct, 51);
  assert.equal(m.progress.get("t|act_2"), undefined);
  assert.equal(m.hours.size, 0, "trecho pela metade não é gravado nem marcado");
  assert.deepEqual(p.covered, []);
  // abaixo de 50% não para (50% exato para: ver R3)
  const g2 = fakeGraph({ spend: { act_1: days("2025-11-10", 2) }, usage: () => ({ app: 49, acc: 49 }) });
  const r2 = await runBackfill(deps(g2.fetch, memStore().store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  assert.equal(r2.accounts[0].status, "ok");
});

test("parada a 50% da conta (BUC): conta fica parado_cota e a próxima conta segue", async () => {
  const g = fakeGraph({
    spend: { act_1: days("2025-11-10", 20), act_2: days("2025-11-10", 2) },
    usage: (_n, q) => (q.url.pathname.includes("act_1") && q.url.searchParams.get("breakdowns") ? { acc: 60 } : undefined),
  });
  const m = memStore();
  const r = await runBackfill(deps(g.fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }, { adAccountId: "act_2", clientIds: ["cA"] }]));
  assert.equal(r.stoppedBy, null);
  assert.deepEqual(r.accounts.map((a) => a.status), ["parado_cota", "ok"]);
  assert.match(m.progress.get("t|act_1")!.lastError ?? "", /conta em 60%/);
});

test("retomada: depois da parada, a rodada seguinte só pede o que falta e não relê os dias com gasto", async () => {
  const spend = { act_1: days("2025-11-10", 20) };
  const m = memStore();
  // 1ª rodada: para na 3ª chamada (1º trecho, 1ª página)
  const g1 = fakeGraph({ spend, usage: (n) => (n === 3 ? { app: 80 } : undefined) });
  await runBackfill(deps(g1.fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  assert.equal(m.progress.get("t|act_1")!.status, "parado_cota");
  assert.deepEqual(m.progress.get("t|act_1")!.covered, []);
  // 2ª rodada: termina
  const g2 = fakeGraph({ spend });
  const r2 = await runBackfill(deps(g2.fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  assert.equal(r2.accounts[0].status, "ok");
  assert.equal(g2.reqs.filter((q) => q.url.pathname.endsWith("/insights") && !q.url.searchParams.get("breakdowns")).length, 0, "diário não é relido");
  assert.equal(m.hours.size, 20 * 2);
  // 3ª rodada: nada a fazer, nenhuma chamada
  const g3 = fakeGraph({ spend });
  const r3 = await runBackfill(deps(g3.fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  assert.equal(r3.accounts[0].status, "ja_ok");
  assert.equal(g3.reqs.length, 0);
});

test("retomada no meio: trechos já cobertos não são pedidos de novo", async () => {
  const spend = { act_1: days("2025-11-10", 20) };
  const m = memStore();
  // para depois do 1º trecho inteiro (chamadas 1..4), no começo do 2º
  const g1 = fakeGraph({ spend, usage: (n) => (n === 4 ? { app: 70 } : undefined) });
  await runBackfill(deps(g1.fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  assert.deepEqual(m.progress.get("t|act_1")!.covered, [["2025-11-10", "2025-11-16"]]);
  const g2 = fakeGraph({ spend });
  await runBackfill(deps(g2.fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  const firstSince = g2.reqs.filter((q) => q.url.searchParams.get("breakdowns")).map((q) => JSON.parse(q.url.searchParams.get("time_range")!).since);
  assert.ok(firstSince.every((s) => s >= "2025-11-17"), "não volta ao trecho já gravado");
  assert.equal(m.progress.get("t|act_1")!.status, "ok");
});

test("idempotência: refazer grava as mesmas chaves (conta, dia, hora) sem duplicar", async () => {
  const spend = { act_1: days("2025-11-10", 5) };
  const m = memStore();
  await runBackfill(deps(fakeGraph({ spend }).fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  const n1 = m.hours.size;
  const r = await runBackfill(deps(fakeGraph({ spend }).fetch, m.store).d, { ...base([{ adAccountId: "act_1", clientIds: ["cA"] }]), refazer: true });
  assert.equal(r.accounts[0].status, "ok");
  assert.equal(m.hours.size, n1);
  assert.equal(m.upserts(), 2 * n1);
});

for (const code of [17, 613, 80004]) {
  test(`erro ${code}: espera e tenta de novo`, async () => {
    const g = fakeGraph({ spend: { act_1: days("2025-11-10", 2) }, error: (n) => (n === 2 ? { code, subcode: code === 80004 ? 2446079 : undefined } : undefined), usage: (n) => (n === 2 && code === 80004 ? { regainMin: 3 } : undefined) });
    const m = memStore();
    const { d, sleeps, logs } = deps(g.fetch, m.store);
    const r = await runBackfill(d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
    assert.equal(r.accounts[0].status, "ok");
    assert.equal(sleeps.length, 1);
    assert.equal(sleeps[0], code === 80004 ? 180_000 : 60_000, "espera o que a Meta pede (minutos) ou 60 s");
    assert.ok(!logs.join("\n").includes("EAAtoken"), "mensagem de erro sem token");
  });
}

test("limite repetido: depois de 5 erros seguidos a rodada para (sem martelar a Meta)", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 2), act_2: days("2025-11-10", 2) }, error: (n) => (n >= 2 ? { code: 17 } : undefined) });
  const m = memStore();
  const { d, sleeps } = deps(g.fetch, m.store);
  const r = await runBackfill(d, base([{ adAccountId: "act_1", clientIds: ["cA"] }, { adAccountId: "act_2", clientIds: ["cA"] }]));
  assert.equal(r.stoppedBy, "limite_repetido");
  assert.deepEqual(sleeps, [60_000, 120_000, 240_000, 480_000]);
  assert.equal(m.progress.get("t|act_1")!.status, "parado_cota");
  assert.equal(r.accounts.length, 1);
});

test("sem permissão: tenta o próximo cliente; sem nenhum, pula a conta com registro e segue", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 2), act_2: days("2025-11-10", 2), act_3: days("2025-11-10", 2) }, perms: { [TOKEN_A]: ["act_3"], [TOKEN_B]: ["act_1"] } });
  const m = memStore();
  const { d, logs } = deps(g.fetch, m.store);
  const r = await runBackfill(d, base([
    { adAccountId: "act_1", clientIds: ["cA", "cB"] },
    { adAccountId: "act_2", clientIds: ["cA", "cB", "semToken"] },
    { adAccountId: "act_3", clientIds: ["cA"] },
  ]));
  assert.deepEqual(r.accounts.map((a) => [a.adAccountId, a.status, a.clientId]), [
    ["act_1", "ok", "cB"],
    ["act_2", "sem_permissao", "cA"],
    ["act_3", "ok", "cA"],
  ]);
  const p2 = m.progress.get("t|act_2")!;
  assert.match(p2.lastError ?? "", /semToken sem token|código 200/);
  assert.ok(!(p2.lastError ?? "").includes("EAAtoken"));
  assert.equal(m.hours.get("act_1|2025-11-10|8")!.clientId, "cB");
  assert.ok(!logs.join("\n").includes("EAAtoken"));
});

test("sem permissão no meio (insights): conta vira sem_permissao com o código", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 2) }, error: (_n, q) => (q.url.searchParams.get("breakdowns") ? { code: 10 } : undefined) });
  const m = memStore();
  const r = await runBackfill(deps(g.fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  assert.equal(r.accounts[0].status, "sem_permissao");
  assert.match(m.progress.get("t|act_1")!.lastError ?? "", /código 10/);
});

test("janela de 13 meses: trecho que começa antes do corte volta vazio e é refeito dia a dia; corte real registrado", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 10) }, cutoff: "2025-11-14" });
  const m = memStore();
  const r = await runBackfill(deps(g.fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  assert.equal(r.accounts[0].status, "ok");
  const p = m.progress.get("t|act_1")!;
  assert.deepEqual(p.daysOutOfWindow, ["2025-11-10", "2025-11-11", "2025-11-12", "2025-11-13"]);
  assert.equal(p.firstHourlyDay, "2025-11-14");
  assert.equal(m.hours.size, 6 * 2);
  assert.deepEqual(p.covered, [["2025-11-10", "2025-11-19"]]);
});

test("conta sem gasto no período: só 2 GETs e fica ok", async () => {
  const g = fakeGraph({ spend: {} });
  const m = memStore();
  const r = await runBackfill(deps(g.fetch, m.store).d, base([{ adAccountId: "act_9", clientIds: ["cA"] }]));
  assert.equal(r.accounts[0].status, "ok");
  assert.equal(g.reqs.length, 2);
  assert.deepEqual(m.progress.get("t|act_9")!.spendDays, []);
});

test("nenhum POST e host travado: paging.next de outro host é recusado; o tipo do fetch só aceita GET", async () => {
  const reqs: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    reqs.push(`${init.method} ${url.host}`);
    const body = url.pathname.endsWith("/insights") ? { data: [{ date_start: "2025-11-10", date_stop: "2025-11-10", spend: "1" }], paging: { next: "https://evil.example.com/x" } } : { timezone_name: "UTC" };
    return { status: 200, ok: true, headers: { get: (k: string) => (k === "x-app-usage" ? JSON.stringify({ call_count: 1 }) : null) }, text: async () => JSON.stringify(body) };
  };
  const m = memStore();
  const r = await runBackfill(deps(fetch, m.store).d, base([{ adAccountId: "act_1", clientIds: ["cA"] }]));
  assert.equal(r.accounts[0].status, "erro");
  assert.match(m.progress.get("t|act_1")!.lastError ?? "", /Host não permitido/);
  assert.ok(reqs.every((x) => x === "GET graph.facebook.com"));
});

test("erro temporário (HTTP 500 código 2) repete; conta inválida e período inválido são recusados", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 1) }, error: (n) => (n === 1 ? { code: 2, status: 500 } : undefined) });
  const m = memStore();
  const { d, sleeps } = deps(g.fetch, m.store);
  const r = await runBackfill(d, base([{ adAccountId: "act_1", clientIds: ["cA"] }, { adAccountId: "123", clientIds: ["cA"] }]));
  assert.equal(r.accounts.length, 1);
  assert.equal(r.accounts[0].status, "ok");
  assert.deepEqual(sleeps, [5_000]);
  await assert.rejects(runBackfill(d, { ...base([]), since: "2026-01-10", until: "2025-11-10" }), /Período inválido/);
});

// ===========================================================================
// Revisão 1 (HUB.6-rev.md): R1–R9 e N1. Cada caso falhava antes da correção.
// ===========================================================================
type Resp = { status?: number; body?: unknown; headers?: Record<string, string> };
/** fetch roteado por função; registra método, URL e init de cada chamada. */
function routed(route: (url: URL, n: number) => Resp) {
  const calls: Array<{ url: URL; init: any }> = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const r = route(url, calls.length);
    const h = new Map(Object.entries({ "x-app-usage": JSON.stringify({ call_count: 1, total_time: 1, total_cputime: 1 }), ...(r.headers ?? {}) }).map(([k, v]) => [k.toLowerCase(), v]));
    const status = r.status ?? 200;
    return { status, ok: status >= 200 && status < 300, headers: { get: (k: string) => h.get(k.toLowerCase()) ?? null }, text: async () => (r.body === undefined ? "" : JSON.stringify(r.body)) };
  };
  return { fetch, calls };
}
const isInfo = (u: URL) => u.pathname.split("/").filter(Boolean).length === 2;
const isDaily = (u: URL) => u.pathname.endsWith("/insights") && !u.searchParams.get("breakdowns");
const hourRows = (day: string, hours: number[]) => hours.map((h) => ({ date_start: day, date_stop: day, [HOURLY_BREAKDOWN]: `${String(h).padStart(2, "0")}:00:00 - ${String(h).padStart(2, "0")}:59:59`, spend: "1", impressions: "1" }));
const one = (accounts = [{ adAccountId: "act_1", clientIds: ["cA"] }]) => ({ ...base(accounts) });

test("R1: redirecionamento é recusado (redirect: manual) e a continuação fica na origem e no recurso", async () => {
  const g = routed((u) => (isInfo(u) ? { body: { timezone_name: "UTC" } } : { status: 302, headers: { location: "https://evil.example.com/x" } }));
  const m = memStore();
  const r = await runBackfill(deps(g.fetch, m.store).d, one());
  assert.ok(g.calls.every((c) => c.init.redirect === "manual"), "fetch com redirect manual");
  assert.equal(r.accounts[0].status, "erro");
  assert.match(m.progress.get("t|act_1")!.lastError ?? "", /redirecionamento/i);
  assert.equal(g.calls.length, 2, "não segue nem repete o redirecionamento");

  // paging.next em outra porta, ou com segredo em outro parâmetro, não sai como veio
  for (const next of ["https://graph.facebook.com:444/v25.0/act_1/insights?after=c2", `https://graph.facebook.com/v25.0/act_1/insights?after=c2&input_token=${TOKEN_A}`]) {
    const g2 = routed((u) => {
      if (isInfo(u)) return { body: { timezone_name: "UTC" } };
      if (isDaily(u) && !u.searchParams.get("after")) return { body: { data: [{ date_start: "2025-11-10", date_stop: "2025-11-10", spend: "1" }], paging: { next } } };
      return { body: { data: [] } };
    });
    await runBackfill(deps(g2.fetch, memStore().store).d, one());
    assert.ok(g2.calls.every((c) => c.url.origin === "https://graph.facebook.com" && c.url.port === ""), `porta: ${next}`);
    assert.ok(g2.calls.every((c) => !c.url.toString().includes(TOKEN_A) && !c.url.searchParams.has("input_token")), `segredo na URL: ${next}`);
  }
});

test("R2: token opaco (sem prefixo EAA) nunca aparece em log, erro ou last_error", async () => {
  const opaque = "opaqueSecretToken_zz9_plural_z_alpha";
  const g = routed((u) => (isInfo(u) ? { status: 400, body: { error: { message: `Rejected Bearer ${opaque} (${encodeURIComponent(opaque)})`, code: 100 } } } : { body: { data: [] } }));
  const m = memStore({ cA: opaque });
  const { d, logs } = deps(g.fetch, m.store);
  await runBackfill(d, one());
  const p = m.progress.get("t|act_1")!;
  assert.equal(p.status, "erro");
  assert.ok(!(p.lastError ?? "").includes(opaque) && !(p.lastError ?? "").includes(encodeURIComponent(opaque)), p.lastError ?? "");
  assert.ok(!logs.join("\n").includes(opaque));
});

test("R3: parada ao ATINGIR 50% (>=), app e conta; 49% segue", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 10) }, usage: (n) => (n === 1 ? { app: 50 } : undefined) });
  const r = await runBackfill(deps(g.fetch, memStore().store).d, one());
  assert.equal(r.stoppedBy, "cota_app");
  assert.equal(g.reqs.length, 1);
  const g2 = fakeGraph({ spend: { act_1: days("2025-11-10", 10) }, usage: (n) => (n === 1 ? { acc: 50 } : undefined) });
  const r2 = await runBackfill(deps(g2.fetch, memStore().store).d, one());
  assert.equal(r2.accounts[0].status, "parado_cota");
  const g3 = fakeGraph({ spend: { act_1: days("2025-11-10", 2) }, usage: () => ({ app: 49, acc: 49 }) });
  assert.equal((await runBackfill(deps(g3.fetch, memStore().store).d, one())).accounts[0].status, "ok");
});

test("R4: espera pedida pela Meta acima do teto para a rodada (não encurta); Retry-After do 429 é respeitado", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 2) }, error: (n) => (n === 2 ? { code: 80004 } : undefined), usage: (n) => (n === 2 ? { regainMin: 60 } : undefined) });
  const m = memStore();
  const { d, sleeps } = deps(g.fetch, m.store);
  const r = await runBackfill(d, one());
  assert.equal(r.stoppedBy, "espera_longa");
  assert.deepEqual(sleeps, [], "não dorme 15 min para tentar antes da hora");
  assert.equal(g.reqs.length, 2, "nenhuma chamada depois do pedido de espera");
  assert.ok(r.retomarApos && Date.parse(r.retomarApos) >= Date.parse("2026-12-24T05:00:00Z"));
  assert.equal(m.progress.get("t|act_1")!.status, "parado_cota");

  const g2 = routed((u, n) => (n === 2 ? { status: 429, headers: { "retry-after": "120" }, body: { error: { message: "too many" } } } : isInfo(u) ? { body: { timezone_name: "UTC" } } : { body: { data: [] } }));
  const x = deps(g2.fetch, memStore().store);
  await runBackfill(x.d, one());
  assert.equal(x.sleeps[0], 120_000);
});

test("R5: a exclusão com o sync é conferida antes de cada pedido e para a rodada", async () => {
  const g = fakeGraph({ spend: { act_1: days("2025-11-10", 10), act_2: days("2025-11-10", 2) } });
  const m = memStore();
  const { d } = deps(g.fetch, m.store);
  let n = 0;
  const r = await runBackfill({ ...d, guard: async () => (++n >= 3 ? "sync do Meta Ads rodando" : null) } as any, one([{ adAccountId: "act_1", clientIds: ["cA"] }, { adAccountId: "act_2", clientIds: ["cA"] }]));
  assert.equal(r.stoppedBy, "sync");
  assert.equal(g.reqs.length, 2, "o 3º pedido não sai");
  assert.equal(r.accounts.length, 1);
  assert.equal(m.progress.get("t|act_1")!.status, "parado_cota");
});

test("R6: estourar maxPages deixa a conta parcial e o trecho pendente", async () => {
  const g = routed((u) => {
    if (isInfo(u)) return { body: { timezone_name: "UTC" } };
    if (isDaily(u)) return { body: { data: [{ date_start: "2025-11-28", date_stop: "2025-11-28", spend: "5" }] } };
    const k = Number(u.searchParams.get("after") ?? 0);
    return { body: { data: hourRows("2025-11-28", [k]), paging: { cursors: { after: String(k + 1) }, next: `https://graph.facebook.com${u.pathname}?after=${k + 1}` } } };
  });
  const m = memStore();
  const r = await runBackfill(deps(g.fetch, m.store).d, { ...one(), maxPages: 3 });
  assert.equal(r.accounts[0].status, "parcial");
  const p = m.progress.get("t|act_1")!;
  assert.deepEqual(p.covered, []);
  assert.equal(m.hours.size, 0);
  assert.match(p.lastError ?? "", /páginas/);
});

test("R7: resposta inválida ({} sem data) é erro; vazio dentro da janela não vira 'fora da janela'", async () => {
  const g = routed((u) => (isInfo(u) ? { body: { timezone_name: "UTC" } } : isDaily(u) ? { body: { data: [{ date_start: "2025-11-28", date_stop: "2025-11-28", spend: "5" }] } } : { body: {} }));
  const m = memStore();
  const r = await runBackfill(deps(g.fetch, m.store).d, one());
  assert.equal(r.accounts[0].status, "erro");
  const p = m.progress.get("t|act_1")!;
  assert.deepEqual(p.daysOutOfWindow, []);
  assert.deepEqual(p.covered, []);

  // dia dentro da janela sem horas (com gasto no diário): parcial, não coberto, tentado de novo na próxima
  const spend = { act_1: ["2025-11-27", "2025-11-28"] };
  const g2 = routed((u) => {
    if (isInfo(u)) return { body: { timezone_name: "UTC" } };
    if (isDaily(u)) return { body: { data: spend.act_1.map((x) => ({ date_start: x, date_stop: x, spend: "5" })) } };
    return { body: { data: hourRows("2025-11-28", [1]) } };
  });
  const m2 = memStore();
  const r2 = await runBackfill(deps(g2.fetch, m2.store).d, one());
  assert.equal(r2.accounts[0].status, "parcial");
  const p2 = m2.progress.get("t|act_1")!;
  assert.deepEqual(p2.daysOutOfWindow, []);
  assert.deepEqual(p2.covered, [["2025-11-28", "2025-11-28"]]);
  assert.match(p2.lastError ?? "", /2025-11-27/);
  const g3 = fakeGraph({ spend });
  const r3 = await runBackfill(deps(g3.fetch, m2.store).d, one());
  assert.equal(r3.accounts[0].status, "ok");
  assert.ok(g3.reqs.some((q) => q.url.searchParams.get("time_range")?.includes("2025-11-27")));
});

test("R8: ampliar o período de uma conta já concluída coleta os dias novos (sem refazer os antigos)", async () => {
  const spend = { act_1: days("2025-11-10", 25) };
  const m = memStore();
  await runBackfill(deps(fakeGraph({ spend }).fetch, m.store).d, { ...one(), until: "2025-11-28" });
  assert.equal(m.progress.get("t|act_1")!.status, "ok");
  const g = fakeGraph({ spend });
  const r = await runBackfill(deps(g.fetch, m.store).d, { ...one(), until: "2025-12-04" });
  assert.equal(r.accounts[0].status, "ok");
  const ranges = g.reqs.filter((q) => q.url.searchParams.get("breakdowns")).map((q) => JSON.parse(q.url.searchParams.get("time_range")!));
  assert.ok(ranges.length > 0 && ranges.every((x) => x.since >= "2025-11-29"), JSON.stringify(ranges));
  assert.equal(m.progress.get("t|act_1")!.until, "2025-12-04");
  assert.ok(m.hours.has("act_1|2025-12-04|8"));
});

test("R9: saída separa terminou (0), pendente (2) e sem permissão (3); estimativa inclui fora da janela e margem", async () => {
  const mod: any = await import("./retro.js");
  assert.equal(typeof mod.exitCodeFor, "function");
  const acc = (status: string) => ({ adAccountId: "act_1", status });
  assert.equal(mod.exitCodeFor({ stoppedBy: null, accounts: [acc("ok"), acc("ja_ok")] }, 2), 0);
  assert.equal(mod.exitCodeFor({ stoppedBy: null, accounts: [acc("ok"), acc("parado_cota")] }, 2), 2);
  assert.equal(mod.exitCodeFor({ stoppedBy: null, accounts: [acc("ok"), acc("parcial")] }, 2), 2);
  assert.equal(mod.exitCodeFor({ stoppedBy: null, accounts: [acc("erro")] }, 1), 2);
  assert.equal(mod.exitCodeFor({ stoppedBy: "cota_app", accounts: [acc("parado_cota")] }, 3), 2, "contas não alcançadas = pendentes");
  assert.equal(mod.exitCodeFor({ stoppedBy: null, accounts: [acc("ok"), acc("sem_permissao")] }, 2), 3);
  const e = mod.estimateCalls("2025-11-10", "2026-01-10", 7, new Date("2026-12-21T12:00:00Z"));
  assert.equal(typeof e, "object");
  assert.ok(e.base >= 2 + 9 + 9, `inclui o dia a dia dos dias fora da janela: ${JSON.stringify(e)}`);
  assert.ok(e.comMargem > e.base);
});

test("N1: versão da API fixada na atual da Marketing API (v25.0) e a efetiva (cabeçalho) é a gravada", async () => {
  const mod: any = await import("./retro.js");
  assert.equal(mod.BACKFILL_API_VERSION, "v25.0");
  const g = routed((u) => {
    const h = { "facebook-api-version": "v25.0" };
    if (isInfo(u)) return { headers: h, body: { timezone_name: "UTC" } };
    if (isDaily(u)) return { headers: h, body: { data: [{ date_start: "2025-11-28", date_stop: "2025-11-28", spend: "5" }] } };
    return { headers: h, body: { data: hourRows("2025-11-28", [3]) } };
  });
  const m = memStore();
  const { job, since, until, accounts } = one();
  await runBackfill(deps(g.fetch, m.store).d, { job, since, until, accounts });
  assert.ok(g.calls.every((c) => c.url.pathname.startsWith("/v25.0/")));
  assert.equal(m.hours.get("act_1|2025-11-28|3")!.apiVersion, "v25.0");
  // linha com date_stop diferente de date_start (sem time_increment=1) é recusada
  const g2 = routed((u) => (isInfo(u) ? { body: { timezone_name: "UTC" } } : isDaily(u) ? { body: { data: [{ date_start: "2025-11-28", date_stop: "2025-11-28", spend: "5" }] } } : { body: { data: [{ ...hourRows("2025-11-28", [3])[0], date_stop: "2025-11-30" }] } }));
  const m2 = memStore();
  const r2 = await runBackfill(deps(g2.fetch, m2.store).d, one());
  assert.equal(r2.accounts[0].status, "erro");
  assert.equal(m2.hours.size, 0);
});

// ===========================================================================
// Revisão 2 (HUB.6-rev2.md): F1–F6. Cada caso falhava antes da correção.
// ===========================================================================
const NOW_2112 = () => new Date("2026-12-21T04:00:00Z");
const RESERVED = "opaque/plus+token=abc_xyz";
const lowerEsc = encodeURIComponent(RESERVED).toLowerCase();
const leaks = (text: string, tok: string) => {
  const t = text.toLowerCase();
  return t.includes(tok.toLowerCase()) || t.includes(encodeURIComponent(tok).toLowerCase()) || t.includes(encodeURIComponent(encodeURIComponent(tok)).toLowerCase());
};

test("F1a: escape em minúsculas do token (opaque%2fplus...) some de erro, log e last_error", async () => {
  const g = routed((u) => (isInfo(u) ? { status: 400, body: { error: { message: `Rejected Bearer ${lowerEsc} and ${RESERVED}`, code: 100 } } } : { body: { data: [] } }));
  const m = memStore({ cA: RESERVED });
  const { d, logs } = deps(g.fetch, m.store);
  await runBackfill(d, one());
  const p = m.progress.get("t|act_1")!;
  assert.equal(p.status, "erro");
  assert.ok(!leaks(p.lastError ?? "", RESERVED), p.lastError ?? "");
  assert.ok(!leaks(logs.join("\n"), RESERVED));
});

test("F1b: cursor `after` com o token é recusado (o segredo não volta para a URL)", async () => {
  const g = routed((u) => {
    if (isInfo(u)) return { body: { timezone_name: "UTC" } };
    if (isDaily(u) && !u.searchParams.get("after")) return { body: { data: [{ date_start: "2025-11-28", date_stop: "2025-11-28", spend: "5" }], paging: { next: `https://graph.facebook.com${u.pathname}?after=${encodeURIComponent(RESERVED)}` } } };
    return { body: { data: [] } };
  });
  const m = memStore({ cA: RESERVED });
  const r = await runBackfill(deps(g.fetch, m.store).d, one());
  assert.ok(g.calls.every((c) => !leaks(decodeURIComponent(c.url.toString()), RESERVED) && !leaks(c.url.toString(), RESERVED)));
  assert.equal(r.accounts[0].status, "erro");
});

test("F1c: resposta que ecoa o token (em actions, fuso...) não chega ao banco", async () => {
  const g = routed((u) => {
    if (isInfo(u)) return { body: { timezone_name: "UTC" } };
    if (isDaily(u)) return { body: { data: [{ date_start: "2025-11-28", date_stop: "2025-11-28", spend: "5" }] } };
    return { body: { data: [{ ...hourRows("2025-11-28", [3])[0], actions: [{ action_type: `x ${TOKEN_A}`, value: "1" }] }] } };
  });
  const m = memStore();
  const r = await runBackfill(deps(g.fetch, m.store).d, one());
  assert.equal(m.hours.size, 0);
  assert.equal(r.accounts[0].status, "erro");
  const g2 = routed((u) => (isInfo(u) ? { body: { timezone_name: `America/${TOKEN_A}` } } : { body: { data: [] } }));
  const m2 = memStore();
  await runBackfill(deps(g2.fetch, m2.store).d, one());
  assert.equal(m2.progress.get("t|act_1")!.status, "erro");
  assert.ok(!(m2.progress.get("t|act_1")!.timezoneName ?? "").includes(TOKEN_A));
});

test("F1d: o dry-run limpa last_error antigo pelo valor do token", async () => {
  const mod: any = await import("./retro.js");
  assert.equal(typeof mod.dryRunLines, "function");
  const m = memStore({ cA: "opaqueSyntheticOldToken_123456" });
  await m.store.saveProgress({ ...({} as any), job: "t", adAccountId: "act_1", clientId: "cA", status: "erro", since: SINCE, until: UNTIL, timezoneName: null, spendDays: null, covered: [], firstHourlyDay: null, daysOutOfWindow: [], rows: 0, calls: 1, maxUsagePct: null, lastError: "Rejected Bearer opaqueSyntheticOldToken_123456", startedAt: null, finishedAt: null });
  const lines: string[] = await mod.dryRunLines(m.store, [{ adAccountId: "act_1", clientIds: ["cA"] }], { job: "t", since: SINCE, until: UNTIL });
  const all = lines.join("\n");
  assert.ok(all.includes("act_1") && all.includes("erro"));
  assert.ok(!all.includes("opaqueSyntheticOldToken_123456"), all);
});

test("F2: dia na fronteira dos 13 meses (22/11 com hoje 21/12) vazio fica parcial e é tentado de novo", async () => {
  const spend = { act_1: ["2025-11-22"] };
  const g = routed((u) => (isInfo(u) ? { body: { timezone_name: "UTC" } } : isDaily(u) ? { body: { data: [{ date_start: "2025-11-22", date_stop: "2025-11-22", spend: "5" }] } } : { body: { data: [] } }));
  const m = memStore();
  const x = deps(g.fetch, m.store);
  const r = await runBackfill({ ...x.d, now: NOW_2112 }, one());
  assert.equal(r.accounts[0].status, "parcial");
  assert.deepEqual(m.progress.get("t|act_1")!.daysOutOfWindow, []);
  assert.deepEqual(m.progress.get("t|act_1")!.covered, []);
  const g2 = fakeGraph({ spend });
  const y = deps(g2.fetch, m.store);
  const r2 = await runBackfill({ ...y.d, now: NOW_2112 }, one());
  assert.equal(r2.accounts[0].status, "ok");
  assert.ok(m.hours.has("act_1|2025-11-22|8"));
  // dia bem antes do limite (10/11) vazio continua "fora da janela"
  const g3 = routed((u) => (isInfo(u) ? { body: { timezone_name: "UTC" } } : isDaily(u) ? { body: { data: [{ date_start: "2025-11-10", date_stop: "2025-11-10", spend: "5" }] } } : { body: { data: [] } }));
  const m3 = memStore();
  const z = deps(g3.fetch, m3.store);
  await runBackfill({ ...z.d, now: NOW_2112 }, one());
  assert.deepEqual(m3.progress.get("t|act_1")!.daysOutOfWindow, ["2025-11-10"]);
});

test("F3: Retry-After em data HTTP é respeitado (1 h = espera longa, sem nova chamada)", async () => {
  const g = routed((u, n) => (n === 2 ? { status: 429, headers: { "retry-after": "Mon, 21 Dec 2026 05:00:00 GMT" }, body: { error: { message: "too many" } } } : isInfo(u) ? { body: { timezone_name: "UTC" } } : { body: { data: [] } }));
  const x = deps(g.fetch, memStore().store);
  const r = await runBackfill({ ...x.d, now: NOW_2112 }, one());
  assert.equal(r.stoppedBy, "espera_longa");
  assert.deepEqual(x.sleeps, []);
  assert.equal(g.calls.length, 2);
  assert.equal(r.retomarApos, "2026-12-21T05:00:00.000Z");
  // data HTTP curta (2 min) espera os 2 min
  const g2 = routed((u, n) => (n === 2 ? { status: 429, headers: { "retry-after": "Mon, 21 Dec 2026 04:02:00 GMT" }, body: { error: { message: "too many" } } } : isInfo(u) ? { body: { timezone_name: "UTC" } } : { body: { data: [] } }));
  const y = deps(g2.fetch, memStore().store);
  await runBackfill({ ...y.d, now: NOW_2112 }, one());
  assert.equal(y.sleeps[0], 120_000);
});

test("F4: sem exclusão mútua, a parada é só pela cota e conservadora: cota desconhecida para; 50% no meio da paginação para antes da página seguinte", async () => {
  // resposta sem nenhum cabeçalho de uso: não dá para saber a cota (outras chamadas do app podem estar consumindo)
  const g = routed((u) => (isInfo(u) ? { headers: { "x-app-usage": "" }, body: { timezone_name: "UTC" } } : { body: { data: [] } }));
  const r = await runBackfill(deps(g.fetch, memStore().store).d, one());
  assert.equal(r.stoppedBy, "cota_app");
  assert.equal(g.calls.length, 1);
  assert.match(r.stopDetail ?? "", /desconhecid/);
  // 50% na 1ª página do trecho horário: a 2ª página não sai e o trecho não é marcado
  const g2 = fakeGraph({ spend: { act_1: days("2025-11-10", 3) }, usage: (n) => (n === 3 ? { app: 50 } : undefined) });
  const m2 = memStore();
  const r2 = await runBackfill(deps(g2.fetch, m2.store).d, one());
  assert.equal(r2.stoppedBy, "cota_app");
  assert.equal(g2.reqs.length, 3);
  assert.deepEqual(m2.progress.get("t|act_1")!.covered, []);
});

test("F5: linha diária inválida é erro (não vira 'sem gasto'); linha horária sem date_stop ou com número inválido também", async () => {
  for (const bad of [{ date_start: "2025-11-28", date_stop: "2025-11-28", spend: "bad" }, { date_start: "2025-02-30", date_stop: "2025-02-30", spend: "5" }, { date_start: "2025-11-28", spend: "5" }]) {
    const g = routed((u) => (isInfo(u) ? { body: { timezone_name: "UTC" } } : { body: { data: [bad] } }));
    const m = memStore();
    const r = await runBackfill(deps(g.fetch, m.store).d, one());
    assert.equal(r.accounts[0].status, "erro", JSON.stringify(bad));
    assert.equal(m.progress.get("t|act_1")!.spendDays, null, "dias com gasto não confirmados");
  }
  for (const bad of [{ ...hourRows("2025-11-28", [3])[0], date_stop: undefined }, { ...hourRows("2025-11-28", [3])[0], spend: "x" }, { ...hourRows("2025-11-28", [3])[0], impressions: "NaN" }]) {
    const g = routed((u) => (isInfo(u) ? { body: { timezone_name: "UTC" } } : isDaily(u) ? { body: { data: [{ date_start: "2025-11-28", date_stop: "2025-11-28", spend: "5" }] } } : { body: { data: [bad] } }));
    const m = memStore();
    const r = await runBackfill(deps(g.fetch, m.store).d, one());
    assert.equal(r.accounts[0].status, "erro", JSON.stringify(bad));
    assert.equal(m.hours.size, 0);
  }
});

test("F6: opção sem valor é recusada; seleção com conta não elegível nunca sai como TERMINOU", async () => {
  const cli: any = await import("./retro.js");
  assert.equal(typeof cli.parseBackfillArgs, "function");
  for (const argv of [["--contas"], ["--contas", ""], ["--contas", "--dry-run"], ["--contas", " , "], ["--contas", "abc"], ["--desde"], ["--xyz"]]) {
    assert.ok(cli.parseBackfillArgs(argv).error, `devia recusar ${JSON.stringify(argv)}`);
  }
  const ok = cli.parseBackfillArgs(["--contas", "act_1,2", "--dry-run"]);
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.contas, ["act_1", "act_2"]);
  assert.equal(ok.dry, true);
  assert.equal(cli.parseBackfillArgs([]).contas, null);
  // conta pedida que não está na seleção elegível: nunca 0
  const res = { stoppedBy: null, accounts: [{ adAccountId: "act_1", status: "ok" }] };
  assert.notEqual(cli.exitCodeFor(res, 1, ["act_999"]), 0);
  assert.notEqual(cli.exitCodeFor({ stoppedBy: null, accounts: [] }, 0, ["act_999"]), 0);
  assert.doesNotMatch(cli.situacao(cli.exitCodeFor(res, 1, ["act_999"]), null), /TERMINOU/);
  assert.doesNotMatch(cli.situacao(3, null), /TERMINOU/);
  assert.match(cli.situacao(0, null), /TERMINOU/);
});

// ---------------------------------------------------------------------------
// Revisão 3 / junção
// ---------------------------------------------------------------------------
test("junção: retro.ts carrega sem variáveis de ambiente (não puxa config/env, prisma nem db)", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const mod = fileURLToPath(new URL("./retro.ts", import.meta.url));
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", `await import(${JSON.stringify(mod)}); console.log("ok-retro");`],
    { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", NODE_ENV: "test" }, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ok-retro/);
});

test("nota 2 da rev3: parseHour é estrito (HH:00:00 - HH:59:59, mesma hora)", () => {
  assert.equal(parseHour("03:00:00 - 03:59:59"), 3);
  assert.equal(parseHour("03:99:99 - lixo"), null);
  assert.equal(parseHour("03:00:00"), null);
  assert.equal(parseHour("03:00:00 - 04:59:59"), null);
  assert.equal(parseHour("03:00:00 - 03:59:59 extra"), null);
  assert.equal(parseHour(" 03:00:00 - 03:59:59"), null);
  assert.equal(parseHour(3), null);
});
