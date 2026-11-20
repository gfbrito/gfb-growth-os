/**
 * Testes unitários (puros) do painel de tráfego.
 *   cd backend && npx tsx --test src/modules/traffic/traffic.metrics.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolvePeriodo, isPeriodKey, resolveLeadsPeriodo, gammaP, gammaPInv, chi2Quantile, poissonInterval, costBand, wilson, campaignResultType, primaryResultType,
  metricasLinha, emptySums, addInto, sumAll, decompose, resultadoInfo, ritmo, groupGaps, projectMonth, classifyFatigue, mapStatus, metric,
  costPerResult, resultsOf, buildDaily, splitMonthlyByType, firstFullMonth,
} from "./traffic.metrics.js";
import type { FatigueDay } from "./traffic.metrics.js";
import { evaluateAlerts } from "./traffic.alerts.js";
import type { AlertInput } from "./traffic.alerts.js";
import { csvCell, toCsv, CSV_BOM } from "./traffic.csv.js";

const close = (a: number, b: number, tol = 1e-6, msg?: string) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), msg ?? `${a} ≉ ${b}`);
const at = (isoUtc: string) => Date.parse(isoUtc);

// ---------- períodos ----------
test("períodos: janelas móveis terminam ontem e comparam com a janela anterior", () => {
  const now = at("2026-03-01T13:00:00Z"); // 10h BRT de 01/03
  const p7 = resolvePeriodo("7d", now);
  assert.equal(p7.inicio, "2026-02-22");
  assert.equal(p7.fim, "2026-02-28");
  assert.deepEqual([p7.comparacao!.inicio, p7.comparacao!.fim], ["2026-02-15", "2026-02-21"]);
  assert.equal(p7.inclui_hoje, false);
  const p30 = resolvePeriodo("30d", now);
  assert.equal(p30.inicio, "2026-01-30");
  assert.equal(p30.comparacao!.fim, "2026-01-29");
  assert.equal(p30.comparacao!.inicio, "2025-12-31");
  const p90 = resolvePeriodo("90d", now);
  assert.equal(p90.inicio, "2025-12-01");
  const p14 = resolvePeriodo("14d", now);
  assert.equal(p14.inicio, "2026-02-15");
});

test("períodos de leads: janelas móveis vão até hoje (BRT); métricas continuam até ontem", () => {
  const now = at("2026-11-15T13:00:00Z"); // 10h BRT de 15/11
  for (const [k, ini] of [["7d", "2026-11-08"], ["14d", "2026-11-01"], ["30d", "2026-10-16"], ["90d", "2026-08-17"]] as const) {
    assert.deepEqual(resolveLeadsPeriodo(k, now), { inicio: ini, fim: "2026-11-15", inclui_hoje: true }, k);
    const m = resolvePeriodo(k, now);
    assert.equal(m.inicio, ini, k);
    assert.equal(m.fim, "2026-11-14", k);
  }
  // 02h UTC de 16/11 ainda é 15/11 em BRT
  assert.equal(resolveLeadsPeriodo("30d", at("2026-11-16T02:00:00Z")).fim, "2026-11-15");
  assert.deepEqual(resolveLeadsPeriodo("ontem", now), { inicio: "2026-11-14", fim: "2026-11-14", inclui_hoje: false });
  assert.deepEqual(resolveLeadsPeriodo("este_mes", now), { inicio: "2026-11-01", fim: "2026-11-15", inclui_hoje: true });
  assert.deepEqual(resolveLeadsPeriodo("hoje", now), { inicio: "2026-11-15", fim: "2026-11-15", inclui_hoje: true });
  assert.deepEqual(resolveLeadsPeriodo("mes_passado", now), { inicio: "2026-10-01", fim: "2026-10-31", inclui_hoje: false });
});

test("períodos: hoje, ontem, este mês no dia 1, mês passado e virada de ano/bissexto", () => {
  const now = at("2026-03-01T13:00:00Z");
  const h = resolvePeriodo("hoje", now);
  assert.deepEqual([h.inicio, h.fim, h.inclui_hoje, h.hora_corte], ["2026-03-01", "2026-03-01", true, 10]);
  assert.deepEqual([h.comparacao!.inicio, h.comparacao!.fim], ["2026-02-28", "2026-02-28"]);
  const o = resolvePeriodo("ontem", now);
  assert.deepEqual([o.inicio, o.comparacao!.inicio], ["2026-02-28", "2026-02-27"]);
  const em = resolvePeriodo("este_mes", now);
  assert.deepEqual([em.inicio, em.fim, em.inclui_hoje], ["2026-03-01", "2026-03-01", true]);
  assert.deepEqual([em.comparacao!.inicio, em.comparacao!.fim], ["2026-02-28", "2026-02-28"]);
  const mp = resolvePeriodo("mes_passado", now);
  assert.deepEqual([mp.inicio, mp.fim, mp.comparacao!.inicio, mp.comparacao!.fim], ["2026-02-01", "2026-02-28", "2026-01-01", "2026-01-31"]);
  const jan = resolvePeriodo("mes_passado", at("2026-01-15T15:00:00Z"));
  assert.deepEqual([jan.inicio, jan.fim, jan.comparacao!.inicio], ["2025-12-01", "2025-12-31", "2025-11-01"]);
  const leap = resolvePeriodo("mes_passado", at("2024-03-10T15:00:00Z"));
  assert.equal(leap.fim, "2024-02-29");
  // 02:00 UTC ainda é o dia anterior em BRT
  assert.equal(resolvePeriodo("hoje", at("2026-03-01T02:00:00Z")).inicio, "2026-02-28");
  const em15 = resolvePeriodo("este_mes", at("2026-03-15T15:00:00Z"));
  // a partir do dia 2: variação de 1º..ontem (14 dias completos) contra os 14 dias antes do dia 1º
  assert.deepEqual([em15.comparacao!.inicio, em15.comparacao!.fim], ["2026-02-15", "2026-02-28"]);
  assert.match(em15.comparacao!.label, /até ontem/);
  assert.equal(em.hora_corte, 10); // dia 1: compara com ontem até a mesma hora
});

test("período mes:AAAA-MM: qualquer mês passado, mês atual vira este_mes e formato inválido é recusado", () => {
  const now = at("2026-11-15T15:00:00Z");
  assert.equal(isPeriodKey("mes:2026-03"), true);
  for (const bad of ["mes:2026-13", "mes:2026-00", "mes:26-03", "mes:2026-3", "mes:", "mes:2026-03-01"]) assert.equal(isPeriodKey(bad), false, bad);
  const p = resolvePeriodo("mes:2026-03", now);
  assert.deepEqual([p.key, p.inicio, p.fim, p.inclui_hoje, p.hora_corte], ["mes:2026-03", "2026-03-01", "2026-03-31", false, null]);
  assert.deepEqual([p.comparacao!.inicio, p.comparacao!.fim], ["2026-02-01", "2026-02-28"]);
  // virada de ano e bissexto
  const jan = resolvePeriodo("mes:2026-01", now);
  assert.deepEqual([jan.comparacao!.inicio, jan.comparacao!.fim], ["2025-12-01", "2025-12-31"]);
  assert.equal(resolvePeriodo("mes:2024-02", now).fim, "2024-02-29");
  // mês atual = este_mes (ao vivo, inclui hoje)
  const cur = resolvePeriodo("mes:2026-11", now);
  assert.deepEqual([cur.key, cur.inicio, cur.fim, cur.inclui_hoje], ["este_mes", "2026-11-01", "2026-11-15", true]);
  // mes:<mês anterior> dá o mesmo intervalo de mes_passado
  const a = resolvePeriodo("mes:2026-10", now);
  const b = resolvePeriodo("mes_passado", now);
  assert.deepEqual([a.inicio, a.fim, a.comparacao!.inicio, a.comparacao!.fim], [b.inicio, b.fim, b.comparacao!.inicio, b.comparacao!.fim]);
});

// ---------- estatística ----------
test("gama incompleta e quantis da qui-quadrado batem com valores de referência", () => {
  close(gammaP(1, 2), 1 - Math.exp(-2), 1e-12);
  close(gammaP(0.5, 1.5), 0.9167354833364496, 1e-10); // erf(sqrt(1.5))
  close(chi2Quantile(0.95, 1), 3.841458820694124, 1e-8);
  close(chi2Quantile(0.05, 10), 3.940299136119, 1e-8);
  close(chi2Quantile(0.975, 2), 7.377758908227871, 1e-8);
  close(chi2Quantile(0.5, 4), 3.356693980033322, 1e-8);
  close(chi2Quantile(0.9, 200), 226.0210436, 1e-6);
  close(gammaPInv(gammaP(7.3, 5.1), 7.3), 5.1, 1e-9);
});

test("intervalo exato de Poisson (Garwood)", () => {
  const i95 = poissonInterval(10, 0.95);
  close(i95.lower, 4.795389, 1e-5);
  close(i95.upper, 18.390356, 1e-5);
  const z80 = poissonInterval(0, 0.8);
  assert.equal(z80.lower, 0);
  close(z80.upper, -Math.log(0.1), 1e-9);
  const one80 = poissonInterval(1, 0.8);
  close(one80.lower, -Math.log(0.9), 1e-9);
  const band = costBand(1000, 10)!;
  const i80 = poissonInterval(10, 0.8);
  close(band.min, Math.round((1000 / i80.upper) * 100) / 100, 1e-12);
  close(band.max, Math.round((1000 / i80.lower) * 100) / 100, 1e-12);
  assert.ok(band.min < 100 && band.max > 100);
  assert.equal(costBand(500, 0), null);
});

test("Wilson", () => {
  const w = wilson(10, 100, 1.959963984540054)!;
  close(w.lower, 0.0552291, 1e-5);
  close(w.upper, 0.1743657, 1e-5);
  const w90 = wilson(10, 100)!;
  assert.ok(w90.lower > w.lower && w90.upper < w.upper);
  assert.equal(wilson(0, 0), null);
});

// ---------- tipo de resultado ----------
test("tipo de resultado por campanha", () => {
  assert.equal(campaignResultType("OUTCOME_LEADS", ["LEAD_GENERATION"], null), "leads");
  assert.equal(campaignResultType("OUTCOME_LEADS", ["CONVERSATIONS"], null), "mensagens");
  assert.equal(campaignResultType("MESSAGES", [], null), "mensagens");
  assert.equal(campaignResultType("OUTCOME_ENGAGEMENT", ["CONVERSATIONS", "POST_ENGAGEMENT"], null), "mensagens");
  assert.equal(campaignResultType("OUTCOME_ENGAGEMENT", ["POST_ENGAGEMENT"], null), "cliques");
  assert.equal(campaignResultType("OUTCOME_TRAFFIC", ["LINK_CLICKS"], null), "cliques");
  assert.equal(campaignResultType("OUTCOME_AWARENESS", ["REACH"], null), "alcance");
  assert.equal(campaignResultType("REACH", [], null), "alcance");
  assert.equal(campaignResultType("BRAND_AWARENESS", ["AD_RECALL_LIFT"], null), "alcance");
  assert.equal(campaignResultType("OUTCOME_SALES", [], { purchases: 3 }), "compras");
  assert.equal(campaignResultType("OUTCOME_SALES", [], { purchases: 0, registrations: 4 }), "cadastros");
  assert.equal(campaignResultType("CONVERSIONS", [], { leadsSite: 2 }), "leads");
  assert.equal(campaignResultType("OUTCOME_SALES", [], null), "compras");
});

test("tipo principal = mais investimento; configuração força", () => {
  const r = primaryResultType([{ tipo: "leads", spend: 100, ativo: true }, { tipo: "cliques", spend: 300, ativo: true }, { tipo: "leads", spend: 250, ativo: false }], "auto");
  assert.equal(r.tipo, "leads");
  assert.equal(r.auto, true);
  assert.match(r.motivo, /54%/);
  const f = primaryResultType([{ tipo: "leads", spend: 100, ativo: true }], "compras");
  assert.deepEqual([f.tipo, f.auto, f.custo_label], ["compras", false, "Custo por compra"]);
});

// ---------- razão das somas ----------
test("métricas usam razão das somas, não média de razões", () => {
  const a = addInto(emptySums(), { spend: 100, impressions: 1000, inlineLinkClicks: 50, leads: 10 });
  const b = addInto(emptySums(), { spend: 10, impressions: 9000, inlineLinkClicks: 9, leads: 1 });
  const m = metricasLinha(sumAll([a, b]), "leads", 5000);
  assert.equal(m.custo, 10); // 110/11
  assert.equal(m.ctr, 0.59); // 59/10000
  assert.equal(m.cpm, 11);
  assert.equal(m.frequencia, 2);
  assert.equal(m.receita, null);
  const vazio = metricasLinha(emptySums(), "leads", null);
  assert.deepEqual([vazio.custo, vazio.ctr, vazio.cpc, vazio.cpm, vazio.frequencia], [null, null, null, null, null]);
  assert.deepEqual(metric(120, 100, "menor"), { valor: 120, anterior: 100, variacao_pct: 20, melhor: "menor" });
  assert.equal(metric(5, 0, "maior").variacao_pct, null);
});

// ---------- decomposição ----------
test("decomposição: contribuições somam 100 em valor absoluto e reconstituem o log do custo", () => {
  const info = resultadoInfo("leads", true, "");
  const prev = { spend: 1000, impressions: 100000, clicks: 1000, results: 100 }; // CPL 10
  const cur = { spend: 1200, impressions: 100000, clicks: 1100, results: 80 }; // CPM ↑, CTR ↑, conv ↓
  const d = decompose(cur, prev, info)!;
  const c = d.contribuicao!;
  close(Math.abs(c.cpm) + Math.abs(c.ctr) + Math.abs(c.conversao), 100, 2e-3);
  const tCpm = Math.log(12 / 10), tCtr = -Math.log(1.1), tConv = -Math.log((80 / 1100) / 0.1);
  close(tCpm + tCtr + tConv, Math.log(15 / 10), 1e-12);
  assert.ok(c.ctr < 0 && c.cpm > 0 && c.conversao > 0);
  assert.equal(d.principal, "conversao");
  assert.match(d.texto, /^O CPL subiu 50%/);
  assert.match(d.texto, /conversão/);
  assert.equal(decompose({ ...cur, results: 0 }, prev, info)!.contribuicao, null);
});

// ---------- ritmo, lacunas, projeção, status ----------
test("ritmo ±15 pp", () => {
  assert.equal(ritmo(500, 1000, 12).status, "no_ritmo");
  assert.equal(ritmo(800, 1000, 12).status, "adiantado");
  assert.equal(ritmo(200, 1000, 12).status, "atrasado");
  assert.equal(ritmo(200, null, 12).status, "sem_orcamento");
});

test("lacunas agrupadas e projeção do mês", () => {
  assert.deepEqual(groupGaps(["2026-02-27", "2026-03-01", "2026-02-28", "2026-03-05"]), [
    { inicio: "2026-02-27", fim: "2026-03-01", dias: 3 }, { inicio: "2026-03-05", fim: "2026-03-05", dias: 1 },
  ]);
  assert.deepEqual(projectMonth(1000, "2026-02-11"), { diasPassados: 10, diasNoMes: 28, projecao: 2800 });
  assert.equal(projectMonth(0, "2026-02-01").projecao, null);
  assert.equal(mapStatus("CAMPAIGN_PAUSED"), "pausado");
  assert.equal(mapStatus("ACTIVE", "2000-01-01T00:00:00Z"), "concluido");
  assert.equal(mapStatus("DISAPPROVED"), "reprovado");
});

// ---------- fadiga ----------
function days(from: string, n: number, f: (i: number) => Omit<FatigueDay, "date">): FatigueDay[] {
  const out: FatigueDay[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.parse(`${from}T12:00:00Z`) + i * 86400_000).toISOString().slice(0, 10);
    out.push({ date: d, ...f(i) });
  }
  return out;
}
test("fadiga: pouco volume, fadiga, atenção e sem sinal", () => {
  assert.equal(classifyFatigue(days("2026-01-01", 5, () => ({ impressions: 5000, reach: 4000, clicks: 50, spend: 10 })), "2026-01-30").status, "pouco_volume");
  const fad = days("2026-01-01", 30, (i) => i < 7 ? { impressions: 2000, reach: 1800, clicks: 40, spend: 20 } : { impressions: 2000, reach: 1000, clicks: 16, spend: 20 });
  const r = classifyFatigue(fad, "2026-01-30");
  assert.equal(r.status, "fadiga");
  assert.equal(r.ctr_inicio, 2);
  assert.equal(r.ctr_recente, 0.8);
  const att = days("2026-01-01", 30, (i) => i < 7 ? { impressions: 300, reach: 280, clicks: 6, spend: 5 } : { impressions: 300, reach: 280, clicks: 4, spend: 5 });
  assert.equal(classifyFatigue(att, "2026-01-30").status, "atencao");
  const ok = days("2026-01-01", 30, () => ({ impressions: 2000, reach: 1800, clicks: 40, spend: 20 }));
  assert.equal(classifyFatigue(ok, "2026-01-30").status, "sem_sinal");
});

// ---------- alertas ----------
function baseAlert(over: Partial<AlertInput> = {}): AlertInput {
  return {
    now: "2026-03-20T18:00:00.000Z", hourBRT: 15, diaDoMes: 20, moeda: "BRL", resultado: resultadoInfo("leads", true, ""),
    account: { accountStatus: 1, disableReason: 0, spendCap: null, amountSpent: null }, campaigns: [], adsets: [], ads: [], creatives: [],
    adset7: new Map(), ad7: new Map(), account7: null, adsetReach7: new Map(), campaignImprYesterday: new Map(), campaignImprToday: new Map(),
    ritmo: null, metas: { custo_meta: null, verba_mes: null, meta_resultados_mes: null }, mes: { projecaoGasto: null, projecaoResultados: null }, hasData7: false,
    ...over,
  };
}
test("alertas: limiares e regras puladas", () => {
  const sums = (s: number, l: number) => addInto(emptySums(), { spend: s, leads: l, impressions: 1000 });
  const pul = evaluateAlerts(baseAlert());
  assert.ok(pul.regras_puladas.some((r) => r.tipo === "custo_acima_meta"));
  assert.ok(pul.regras_puladas.some((r) => r.tipo === "vai_passar_verba"));
  assert.equal(pul.alertas.length, 0);
  const m = { custo_meta: 10, verba_mes: 1000, meta_resultados_mes: 100 };
  assert.equal(evaluateAlerts(baseAlert({ metas: m, account7: sums(119, 10) })).alertas.filter((a) => a.tipo === "custo_acima_meta").length, 0);
  assert.equal(evaluateAlerts(baseAlert({ metas: m, account7: sums(130, 10) })).alertas.find((a) => a.tipo === "custo_acima_meta")!.gravidade, "medio");
  assert.equal(evaluateAlerts(baseAlert({ metas: m, account7: sums(160, 10) })).alertas.find((a) => a.tipo === "custo_acima_meta")!.gravidade, "alto");
  const cap = (spent: number) => evaluateAlerts(baseAlert({ account: { accountStatus: 1, disableReason: 0, spendCap: 1000, amountSpent: spent } })).alertas.find((a) => a.tipo === "limite_gasto");
  assert.equal(cap(800), undefined);
  assert.equal(cap(950)!.gravidade, "alto");
  assert.equal(cap(980)!.gravidade, "critico");
  const mes = evaluateAlerts(baseAlert({ metas: m, mes: { projecaoGasto: 1100, projecaoResultados: 80 } }));
  assert.ok(mes.alertas.some((a) => a.tipo === "vai_passar_verba"));
  assert.ok(mes.alertas.some((a) => a.tipo === "abaixo_meta_resultados"));
  assert.ok(!mes.alertas.some((a) => a.tipo === "abaixo_verba"));
  const inat = evaluateAlerts(baseAlert({ account: { accountStatus: 2, disableReason: 3, spendCap: 1000, amountSpent: 990 }, metas: m, mes: { projecaoGasto: 1100, projecaoResultados: 80 } }));
  assert.deepEqual(inat.alertas.map((a) => a.gravidade), ["critico", "critico", "alto", "medio"]);
  assert.equal(inat.alertas[0].id.split(":")[0] === "conta_inativa" || inat.alertas[0].id.startsWith("limite_gasto"), true);
});

test("alertas: gasto sem resultado e conjunto caro por conjunto", () => {
  const campaigns = [{ id: "c1", name: "C1", effectiveStatus: "ACTIVE", status: "ACTIVE", objective: "OUTCOME_LEADS", dailyBudget: 100, lifetimeBudget: null, startTime: null, stopTime: null, tipo: "leads" as const }];
  const adsets = ["s1", "s2", "s3"].map((id) => ({ id, campaignId: "c1", name: id, effectiveStatus: "ACTIVE", status: "ACTIVE", dailyBudget: null, lifetimeBudget: null, learningStage: null }));
  const adset7 = new Map([
    ["s1", addInto(emptySums(), { spend: 300, leads: 30, impressions: 10000 })],
    ["s2", addInto(emptySums(), { spend: 300, leads: 0, impressions: 10000 })],
    ["s3", addInto(emptySums(), { spend: 400, leads: 1, impressions: 10000 })],
  ]);
  const r = evaluateAlerts(baseAlert({ campaigns, adsets, adset7, hasData7: true }));
  // média: 1000/31 ≈ 32,26 → s2 gastou 300 ≥ 2×; s3 custa 400 ≥ 3×
  assert.ok(r.alertas.some((a) => a.id === "gasto_sem_resultado:s2"));
  assert.ok(r.alertas.some((a) => a.id === "conjunto_caro:s3"));
  assert.ok(!r.alertas.some((a) => a.id.endsWith(":s1")));
});

test("alertas: conjunto ou campanha pausados não geram alertas de conjunto (P1-13)", () => {
  const camp = (id: string, eff: string) => ({ id, name: id, effectiveStatus: eff, status: eff === "ACTIVE" ? "ACTIVE" : "PAUSED", objective: "OUTCOME_LEADS", dailyBudget: 100, lifetimeBudget: null, startTime: null, stopTime: null, tipo: "leads" as const });
  const set = (id: string, campaignId: string, eff: string, learningStage: string | null = null) => ({ id, campaignId, name: id, effectiveStatus: eff, status: eff === "ACTIVE" ? "ACTIVE" : "PAUSED", dailyBudget: null, lifetimeBudget: null, learningStage });
  const campaigns = [camp("c1", "ACTIVE"), camp("c2", "PAUSED")];
  const adsets = [set("s1", "c1", "ACTIVE"), set("s2", "c1", "PAUSED", "FAIL"), set("s3", "c2", "CAMPAIGN_PAUSED", "FAIL"), set("s4", "c1", "ACTIVE", "FAIL")];
  const adset7 = new Map([
    ["s1", addInto(emptySums(), { spend: 300, leads: 30, impressions: 10000 })],
    ["s2", addInto(emptySums(), { spend: 300, leads: 0, impressions: 40000 })],
    ["s3", addInto(emptySums(), { spend: 300, leads: 0, impressions: 40000 })],
    ["s4", addInto(emptySums(), { spend: 300, leads: 0, impressions: 40000 })],
  ]);
  const adsetReach7 = new Map([["s2", 1000], ["s3", 1000], ["s4", 1000]]);
  const ads = [
    { id: "a1", campaignId: "c1", adsetId: "s2", name: "a1", effectiveStatus: "ADSET_PAUSED", status: "ACTIVE", creativeKey: "k1" },
    { id: "a2", campaignId: "c1", adsetId: "s4", name: "a2", effectiveStatus: "ACTIVE", status: "ACTIVE", creativeKey: "k2" },
  ];
  const creatives = ["k1", "k2"].map((key) => ({ key, nome: key, isDynamic: false, assetCount: 1, fadiga: "fadiga" as const, fadigaMotivo: null }));
  const ad7 = new Map([["a1", addInto(emptySums(), { spend: 300 })], ["a2", addInto(emptySums(), { spend: 300 })]]);
  const r = evaluateAlerts(baseAlert({ campaigns, adsets, adset7, adsetReach7, ads, ad7, creatives, hasData7: true }));
  const ids = r.alertas.map((a) => a.id);
  // o conjunto ativo continua gerando alertas
  for (const t of ["gasto_sem_resultado:s4", "publico_saturado:s4", "aprendizado_limitado:s4", "fadiga:k2"]) assert.ok(ids.includes(t), t);
  // pausados (conjunto pausado ou campanha pausada) e criativo sem anúncio ativo, não
  assert.ok(!ids.some((id) => /:(s2|s3|k1)$/.test(id)), ids.join(","));
});

test("alcance: resultado próprio, custo por mil e sem 'gasto sem resultado' por poucos cliques (P1-15)", () => {
  assert.equal(costPerResult(50, 10_000, "alcance"), 5); // R$ 5 por mil alcançadas
  assert.equal(costPerResult(50, 10, "leads"), 5);
  assert.equal(costPerResult(50, 0, "alcance"), null);
  const info = resultadoInfo("alcance", true, "");
  assert.equal(info.label, "Alcance");
  assert.equal(info.custo_label, "Custo por mil alcançadas");
  const s = addInto(emptySums(), { spend: 100, impressions: 30_000, reach: 25_000, inlineLinkClicks: 3 });
  assert.equal(resultsOf(s, "alcance"), 25_000);
  // linha com alcance único da Meta: ele é o resultado
  const l = metricasLinha(s, "alcance", 20_000);
  assert.deepEqual([l.resultados, l.custo], [20_000, 5]);
  assert.equal(metricasLinha(s, "alcance", null).resultados, 25_000);
  // série diária: custo e faixa em custo por mil
  const days = new Map([["2026-03-01", { date: "2026-03-01", spendTotal: 100, spendTipo: 100, results: 20_000, parcial: false }]]);
  const d = buildDaily(days, "2026-03-01", "2026-03-01", new Set(), "alcance");
  assert.equal(d[0].custo, 5);
  // decomposição não se aplica
  const dec = decompose({ spend: 100, impressions: 30_000, clicks: 3, results: 20_000 }, { spend: 80, impressions: 25_000, clicks: 4, results: 18_000 }, info)!;
  assert.equal(dec.contribuicao, null);
  assert.equal(dec.atual.custo, 5);
  // alerta: conjunto de alcance com 3 cliques e 25 mil alcançadas não é "gasto sem resultado"
  const campaigns = [{ id: "c1", name: "Marca", effectiveStatus: "ACTIVE", status: "ACTIVE", objective: "OUTCOME_AWARENESS", dailyBudget: 100, lifetimeBudget: null, startTime: null, stopTime: null, tipo: "alcance" as const }];
  const adsets = [{ id: "s1", campaignId: "c1", name: "s1", effectiveStatus: "ACTIVE", status: "ACTIVE", dailyBudget: null, lifetimeBudget: null, learningStage: null }];
  const r = evaluateAlerts(baseAlert({ resultado: info, campaigns, adsets, adset7: new Map([["s1", s]]), hasData7: true }));
  assert.ok(!r.alertas.some((a) => a.tipo === "gasto_sem_resultado" || a.tipo === "conjunto_caro"), r.alertas.map((a) => a.id).join(","));
});

// ---------- CSV ----------
test("CSV: BOM, ; e neutralização de fórmulas", () => {
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell("+5511999"), "+5511999"); // telefone: sem apóstrofo
  assert.equal(csvCell("+55 (11) 99999-0000"), "+55 (11) 99999-0000");
  assert.equal(csvCell("+1+cmd|' /C calc'!A0"), "'+1+cmd|' /C calc'!A0");
  assert.equal(csvCell("-2"), "'-2");
  assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(csvCell("\tx"), "'\tx");
  assert.equal(csvCell("a;b"), '"a;b"');
  assert.equal(csvCell('diz "oi"'), '"diz ""oi"""');
  assert.equal(csvCell(null), "");
  const out = toCsv(["A", "B"], [["1", "=x"]]);
  assert.ok(out.startsWith(CSV_BOM));
  assert.equal(out, `${CSV_BOM}A;B\r\n1;'=x\r\n`);
});

// ---------- ADS-5: histórico mensal por tipo ----------
test("splitMonthlyByType separa o custo por tipo de resultado em cada mês", () => {
  const mk = (o: Partial<ReturnType<typeof emptySums>>) => ({ ...emptySums(), ...o });
  const rows = [
    { month: "2026-10", campaignId: "L", sums: mk({ spend: 300, leads: 30 }) },
    { month: "2026-10", campaignId: "M", sums: mk({ spend: 200, messages: 10 }) },
    { month: "2026-10", campaignId: "R", sums: mk({ spend: 100, reach: 50000 }) },
    { month: "2026-11", campaignId: "L", sums: mk({ spend: 100, leads: 5 }) },
    { month: "2026-11", campaignId: "X", sums: mk({ spend: 90, purchases: 3 }) }, // sem tipo conhecido: pelas somas
  ];
  const tipos: Record<string, any> = { L: "leads", M: "mensagens", R: "alcance" };
  const out = splitMonthlyByType(rows, (id) => tipos[id]);
  const out10 = out.get("2026-10")!;
  assert.deepEqual(out10.map((x) => x.tipo), ["leads", "mensagens", "alcance"]);
  assert.equal(out10[0].custo, 10);
  assert.equal(out10[1].custo, 20);
  assert.equal(out10[2].custo, 2); // por mil alcançadas
  const out11 = out.get("2026-11")!;
  assert.equal(out11.find((x) => x.tipo === "leads")!.custo, 20);
  const compras = out11.find((x) => x.tipo === "compras")!;
  assert.equal(compras.resultados, 3);
  assert.equal(compras.custo, 30);
});

test("splitMonthlyByType: tipo sem resultado fica com custo nulo e campanha sem gasto não conta", () => {
  const rows = [
    { month: "2026-10", campaignId: "L", sums: { ...emptySums(), spend: 50, leads: 0 } },
    { month: "2026-10", campaignId: "Z", sums: emptySums() },
  ];
  const out = splitMonthlyByType(rows, () => "leads").get("2026-10")!;
  assert.equal(out.length, 1);
  assert.equal(out[0].custo, null);
  assert.equal(out[0].campanhas, 1);
});

test("firstFullMonth: mês parcial no início da cobertura fica de fora", () => {
  assert.equal(firstFullMonth("2026-08-22"), "2026-09");
  assert.equal(firstFullMonth("2026-08-01"), "2026-08");
  assert.equal(firstFullMonth("2026-12-15"), "2027-01");
  assert.equal(firstFullMonth(null), null);
});
