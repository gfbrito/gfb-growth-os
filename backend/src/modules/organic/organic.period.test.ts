/**
 * Testes das funções puras de período, janelas e KPIs do orgânico (sem banco, sem rede).
 *   cd backend && node --import tsx --test src/modules/organic/organic.period.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { resolvePeriod, computeKpis, agregarPago, motivoSemComparacao, taxaPorSeguidores, mediaSeguidores } = await import("./organic.metrics.js");
const { periodWindows, paidSlice } = await import("./organic.sync.js");
const { classifyGraphError, retryDelayMs, GraphError } = await import("./organic.graph.js");
const { intencaoPorMil } = await import("./organic.dto.js");
const { resumoReels, resumoStories } = await import("./organic.analytics.js");

const HOJE = "2026-11-20";

test("resolvePeriod: 7d e 30d terminam ontem e a janela anterior é contígua", () => {
  const r7 = resolvePeriod("7d", null, HOJE);
  assert.deepEqual([r7.from, r7.to, r7.days], ["2026-11-13", "2026-11-19", 7]);
  assert.deepEqual(r7.prev, { from: "2026-11-06", to: "2026-11-12" });
  const r30 = resolvePeriod("30d", null, HOJE);
  assert.deepEqual([r30.from, r30.to, r30.days], ["2026-10-21", "2026-11-19", 30]);
  assert.deepEqual(r30.prev, { from: "2026-09-21", to: "2026-10-20" });
});

test("resolvePeriod: hoje, ontem e meses não mudam", () => {
  assert.equal(resolvePeriod("hoje", null, HOJE).to, HOJE);
  assert.equal(resolvePeriod("ontem", null, HOJE).from, "2026-11-19");
  const mp = resolvePeriod("mes_passado", null, HOJE);
  assert.deepEqual([mp.from, mp.to, mp.days], ["2026-10-01", "2026-10-31", 31]);
  assert.deepEqual(mp.prev, { from: "2026-09-01", to: "2026-09-30" });
});

test("periodWindows: janela de 31 dias só entra se o limite permitir", () => {
  const dias = (w: { from: string; to: string }) => Math.round((Date.parse(w.to) - Date.parse(w.from)) / 86_400_000) + 1;
  const w30 = periodWindows(HOJE, 30);
  assert.ok(w30.length > 0 && w30.every((w) => dias(w) <= 30));
  assert.ok(!w30.some((w) => w.from === "2026-10-01" && w.to === "2026-10-31"));
  const w31 = periodWindows(HOJE, 31);
  assert.ok(w31.some((w) => w.from === "2026-10-01" && w.to === "2026-10-31"));
  // sem duplicatas
  assert.equal(new Set(w31.map((w) => `${w.from}|${w.to}`)).size, w31.length);
});

test("classifyGraphError e retryDelayMs: transitório repete só em GET, 2 vezes", () => {
  assert.equal(classifyGraphError(1, undefined, "An unknown error occurred", 500), "transient");
  assert.equal(classifyGraphError(undefined, undefined, "boom", 503), "transient");
  assert.equal(classifyGraphError(190, undefined, "x", 400), "token");
  assert.equal(classifyGraphError(100, undefined, "Invalid parameter", 400), "other");
  const t = new GraphError("x", "transient");
  assert.equal(retryDelayMs(t, "GET", 0), 2000);
  assert.equal(retryDelayMs(t, "GET", 1), 6000);
  assert.equal(retryDelayMs(t, "GET", 2), null);
  assert.equal(retryDelayMs(t, "POST", 0), null);
  assert.equal(retryDelayMs(new GraphError("x", "rate_limit"), "POST", 0), 5000);
  assert.equal(retryDelayMs(new GraphError("x", "token"), "GET", 0), null);
});

test("intencaoPorMil: métrica parcial (sem shares) não entra no ranking", () => {
  assert.equal(intencaoPorMil(10, 5, 1000), 15);
  assert.equal(intencaoPorMil(10, null, 1000), null);
  assert.equal(intencaoPorMil(null, 5, 1000), null);
  assert.equal(intencaoPorMil(0, 0, 1000), 0);
});

test("paidSlice: AD do breakdown; sem linhas é desconhecido, não zero", () => {
  const m = { total_value: { breakdowns: [{ results: [{ dimension_values: ["AD"], value: 40 }, { dimension_values: ["REELS"], value: 60 }] }] } };
  assert.equal(paidSlice(m), 40);
  const semAd = { total_value: { breakdowns: [{ results: [{ dimension_values: ["FEED"], value: 5 }] }] } };
  assert.equal(paidSlice(semAd), 0);
  assert.equal(paidSlice({ total_value: { value: 0 } }), null);
  assert.equal(paidSlice(undefined), null);
});

test("motivoSemComparacao: um motivo por situação", () => {
  const r = resolvePeriod("7d", null, HOJE);
  assert.equal(motivoSemComparacao(resolvePeriod("hoje", null, HOJE), true, true, false)?.codigo, "periodo_sem_comparacao");
  assert.equal(motivoSemComparacao(r, false, true, false)?.codigo, "cobertura_baixa");
  assert.equal(motivoSemComparacao(r, true, true, true)?.codigo, "metodo_diferente");
  assert.equal(motivoSemComparacao(r, true, true, false), null);
});

test("taxaPorSeguidores e mediaSeguidores", () => {
  assert.equal(taxaPorSeguidores(200, 10_000), 2);
  assert.equal(taxaPorSeguidores(200, 0), null);
  assert.equal(taxaPorSeguidores(null, 100), null);
  assert.equal(mediaSeguidores([{ followersCount: 100 }, { followersCount: 200 }, { followersCount: null }] as any), 150);
  assert.equal(mediaSeguidores([{ followersCount: null }] as any), null);
});

function row(date: string, over: Record<string, unknown> = {}) {
  return {
    date, reach: 100, reachNonFollower: 20, views: 300, interactions: 30, engagedAccounts: 10, profileLinksTaps: 1,
    newFollowers: 2, lostFollowers: 1, reachPaid: null, viewsPaid: null, followersCount: 1000, followersCountAt: null,
    isProvisional: false, updatedAt: "2026-11-20T00:00:00Z", ...over,
  } as any;
}
const dias = (from: string, n: number, over: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => row(new Date(Date.parse(`${from}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), over));

test("computeKpis: 7d com comparação, taxa por seguidores e sem pago", () => {
  const range = resolvePeriod("7d", null, HOJE);
  const k = computeKpis({
    range, rows: dias("2026-11-13", 7), prevRows: dias("2026-11-06", 7, { views: 150 }),
    totals: null, prevTotals: null, posts: [], followersCount: 1000, followersCountAt: null, today: HOJE,
  });
  assert.equal(k.motivoSemComparacao, null);
  assert.equal(k.views.variacao?.valor, 100);
  assert.equal(k.taxaPorSeguidores.valor, 21); // 210 / 1000
  assert.equal(k.taxaPorSeguidores.baseSeguidores, 1000);
  assert.equal(k.pago, null);
});

test("computeKpis: cobertura baixa explica a falta de comparação; pago separa orgânico", () => {
  const range = resolvePeriod("7d", null, HOJE);
  const k = computeKpis({
    range, rows: dias("2026-11-13", 7, { reachPaid: 30, viewsPaid: 100 }), prevRows: dias("2026-11-06", 3),
    totals: null, prevTotals: null, posts: [], followersCount: 1000, followersCountAt: null, today: HOJE,
  });
  assert.equal(k.motivoSemComparacao?.codigo, "cobertura_baixa");
  assert.equal(k.views.variacao, null);
  assert.equal(k.pago?.alcancePago, 210);
  assert.equal(k.pago?.alcanceOrganico, 490);
  assert.equal(k.pago?.viewsOrganico, 1400);
});

test("agregarPago: sem cobertura de 80% dos dias devolve null; alcance único usa o total da janela", () => {
  const rows = dias("2026-11-13", 7);
  rows[0].reachPaid = 5;
  assert.equal(agregarPago(rows, null, { alcance: 700, alcanceMetodo: "soma_diaria", views: 2100 }), null);
  const ok = dias("2026-11-13", 7, { reachPaid: 10, viewsPaid: 10 });
  const t = { from: "a", to: "b", reach: 500, reachFollower: null, reachNonFollower: null, reachUnknown: null, reachPaid: 50, accountsEngaged: null, collectedAt: "" };
  const r = agregarPago(ok, t, { alcance: 500, alcanceMetodo: "unico", views: 2100 });
  assert.equal(r?.alcancePago, 50);
  assert.equal(r?.alcanceOrganico, 450);
  // único sem reachPaid na janela: não inventa
  const t2 = { ...t, reachPaid: undefined };
  assert.equal(agregarPago(ok, t2 as any, { alcance: 500, alcanceMetodo: "unico", views: 2100 })?.alcanceOrganico, null);
});

test("resumoReels e resumoStories", () => {
  assert.equal(resumoReels([{ formato: "IMAGE" } as any]), null);
  const r = resumoReels([
    { formato: "REELS", views: 100, avgWatchTimeS: 4 } as any,
    { formato: "REELS", views: 300, avgWatchTimeS: 6 } as any,
  ]);
  assert.equal(r?.viewsTotal, 400);
  assert.equal(r?.tempoMedioAssistidoS, 5);
  assert.equal(r?.maisViews?.views, 300);
  assert.equal(resumoStories([]), null);
  const s = resumoStories([
    { reach: 100, navigationTotal: 50, tapExit: 5, postedAt: "2026-10-10T13:00:00Z" } as any,
    { reach: 200, navigationTotal: 50, tapExit: 15, postedAt: "2026-10-10T14:00:00Z" } as any,
  ]);
  assert.equal(s?.alcanceMedio, 150);
  assert.equal(s?.saidaPct, 20);
});

test("retenção dos stories: último ÷ primeiro por dia, média entre os dias", () => {
  const st = (postedAt: string, reach: number | null) => ({ id: postedAt, mediaType: "IMAGE", postedAt, reach, navigationTotal: null, tapExit: null } as any);
  // dia 1 (BRT): 100 → 80 → 50 = 50%; dia 2: 200 → 100 = 50%... usa 150 para dar 75%; dia 3: um story só (fora)
  const r = resumoStories([
    st("2026-10-10T13:00:00Z", 100), st("2026-10-10T15:00:00Z", 80), st("2026-10-10T18:00:00Z", 50),
    st("2026-10-11T13:00:00Z", 200), st("2026-10-11T18:00:00Z", 150),
    st("2026-10-12T13:00:00Z", 90),
  ]);
  assert.equal(r?.sequenciasRetencao, 2);
  assert.equal(r?.retencaoPct, 63); // (50 + 75) / 2 = 62,5
  const sem = resumoStories([st("2026-10-10T13:00:00Z", 100), st("2026-10-10T18:00:00Z", null)]);
  assert.equal(sem?.retencaoPct, null);
  assert.equal(sem?.sequenciasRetencao, 0);
});
