/**
 * Montagem das respostas do painel de tráfego: lê dados só pelo repo/sync do B1
 * e aplica as funções puras de traffic.metrics / traffic.alerts.
 */

import { logger } from "../../utils/logger.js";
import * as repo from "./traffic.repo.js";
import type { CampaignRow, AdsetRow, AdRow, CreativeUniqueRow, AdsAccountRow, InsightRow } from "./traffic.repo.js";
import { RESTATE_DAYS, fetchLiveToday, fetchPeriodReach, fetchBreakdown, getAdsSyncStatus, isAdsSyncRunning } from "./traffic.sync.js";
import type { LiveToday, LiveRow, AdsSyncStatus, AdsJob } from "./traffic.sync.js";
import { adsGetAll, lastUsage, listManagedPages } from "./traffic.graph.js";
import {
  resolvePeriodo, todayBRT, brtNow, addDays, diffDays, eachDay, dowOf, daysInMonth, fmtDate,
  emptySums, addInto, sumAll, ratio, round, metric, metricasLinha, pct, cpmOf, resultsOf, costPerResult,
  campaignResultType, primaryResultType, splitMonthlyByType, firstFullMonth, resultadoInfo, isResultType, objectiveLabel,
  buildDaily, decompose, ritmo as ritmoOf, groupGaps, projectMonth, mapStatus, mapLearning, classifyFatigue,
} from "./traffic.metrics.js";
import type { Sums, DayInput, FatigueDay } from "./traffic.metrics.js";
import { crmCurrencyNotice, crmSalesKpis, loadCrmSales, loadLeadCounts, qualRatios, qualKpis, sumCounts, sumForIds } from "./traffic.qualificados.js";
import type { QualCounts } from "./traffic.qualificados.js";
import { leadsEveryMs } from "./traffic.scheduler.js";
import { evaluateAlerts, accountStatusLabel, DISABLE_REASON_LABEL } from "./traffic.alerts.js";
import type { AlertCreative } from "./traffic.alerts.js";
import type {
  TrafficPeriodKey, ResultType, PeriodoDTO, Metric, ResultadoInfo, MetasDTO, KpisDTO, DiaDTO, RitmoDTO, MapaCalorDTO, MesDTO, MesTipoDTO,
  MesAtualDTO, VisaoGeralResponse, AlertasResponse, EntidadeLinha, CampanhasResponse, MetricasLinha, CriativoCard,
  CriativosResponse, CriativoDetalheResponse, Recorte, PublicoLinha, PublicosResponse, StatusResponse, FadigaStatus,
} from "./traffic.types.js";

// ==========================================
// Contexto
// ==========================================
export interface ClientFallback {
  targetCplCents: bigint | number | null;
  adBudgetCents: bigint | number | null;
  monthlyLeadsGoal: number | null;
  metaTokenOk: boolean;
  /** Resultado principal do cadastro do cliente (vale quando a conta não define tipoResultado) */
  mainResultType?: string | null;
}
export interface TrafficCtx {
  clientId: string;
  conta: string;
  client: ClientFallback;
}

type Agg = Map<string, Sums>;

/** Erros que podem vir com URL da Graph: nunca repassar texto cru. */
export function safeMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/access_token=[^&\s"']+/gi, "access_token=***").replace(/https?:\/\/graph\.facebook\.com\S*/gi, "[graph]").slice(0, 300);
}

/**
 * Espera no máximo `ms` por um pedaço opcional que depende do Meta; se passar, devolve null e
 * deixa a busca terminar em segundo plano (ela enche o cache para o próximo pedido).
 */
const SOFT_MS = Number(process.env.TRAFFIC_SOFT_TIMEOUT_MS) || 2500;
function within<T>(p: Promise<T | null>, ms: number = SOFT_MS): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(null); });
  });
}

// ==========================================
// Metas
// ==========================================
const toNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function resolveMetas(settings: Record<string, unknown> | null | undefined, client: ClientFallback): MetasDTO {
  const s = settings ?? {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(s, k);
  // Tipo: configuração da conta (painel) > cadastro do cliente > automático
  const tipoPainel = isResultType(s.tipoResultado) ? s.tipoResultado : null;
  // faturamento (ROAS) conta compras; seguidores é orgânico e não força tipo
  const cadRaw = client.mainResultType === "faturamento" ? "compras" : client.mainResultType;
  const tipoCad = !tipoPainel && isResultType(cadRaw) ? cadRaw : null;
  const tipo = tipoPainel ?? tipoCad ?? "auto";
  const cpl = client.targetCplCents != null ? Number(client.targetCplCents) / 100 : null;
  const bud = client.adBudgetCents != null && Number(client.adBudgetCents) > 0 ? Number(client.adBudgetCents) / 100 : null;
  const goal = client.monthlyLeadsGoal != null && client.monthlyLeadsGoal > 0 ? client.monthlyLeadsGoal : null;
  let fromPainel = false;
  let fromCad = false;
  const pick = (k: string, fb: number | null): number | null => {
    if (has(k)) {
      const v = toNum(s[k]);
      if (v != null) fromPainel = true;
      return v;
    }
    if (fb != null && fb > 0) fromCad = true;
    return fb != null && fb > 0 ? fb : null;
  };
  const custo_meta = pick("custoMeta", cpl);
  const verba_mes = pick("verbaMes", bud);
  const meta_resultados_mes = pick("metaResultadosMes", goal);
  if (tipoPainel) fromPainel = true;
  else if (tipoCad) fromCad = true;
  return { tipo_resultado: tipo, custo_meta, verba_mes, meta_resultados_mes, origem: fromPainel ? "painel" : fromCad ? "cadastro_cliente" : "nenhuma" };
}

// ==========================================
// Carregadores
// ==========================================
export interface Structure { campaigns: CampaignRow[]; adsets: AdsetRow[]; ads: AdRow[] }

export async function loadStructure(ctx: TrafficCtx): Promise<Structure> {
  const [campaigns, adsets, ads] = await Promise.all([
    repo.listCampaigns(ctx.clientId, ctx.conta),
    repo.listAdsets(ctx.clientId, ctx.conta),
    repo.listAds(ctx.clientId, ctx.conta),
  ]);
  return { campaigns, adsets, ads };
}

/** Ao vivo de hoje; null se indisponível (token, limite, rede). */
async function liveSafe(ctx: TrafficCtx): Promise<LiveToday | null> {
  try {
    return await fetchLiveToday(ctx.clientId, ctx.conta);
  } catch (e) {
    logger.warn({ err: safeMessage(e) }, "[traffic] ao vivo indisponível");
    return null;
  }
}

function aggLive(rows: LiveRow[], by: "campaignId" | "adsetId" | "adId"): Agg {
  const m: Agg = new Map();
  for (const r of rows) {
    const id = r[by];
    if (!id) continue;
    addInto(m.get(id) ?? (m.set(id, emptySums()), m.get(id)!), r);
  }
  return m;
}

function mergeAgg(a: Agg, b: Agg | null): Agg {
  if (!b) return a;
  const out: Agg = new Map();
  for (const [k, v] of a) out.set(k, addInto(emptySums(), v));
  for (const [k, v] of b) addInto(out.get(k) ?? (out.set(k, emptySums()), out.get(k)!), v);
  return out;
}

/** Somas por nível em [inicio, fim]: banco até ontem + ao vivo se o intervalo incluir hoje. */
async function aggregate(ctx: TrafficCtx, inicio: string, fim: string, by: "campaignId" | "adsetId" | "adId", live: LiveToday | null, today: string): Promise<{ agg: Agg; liveOk: boolean }> {
  const y = addDays(today, -1);
  const dbTo = fim < today ? fim : y;
  const agg: Agg = new Map();
  if (inicio <= dbTo) {
    const rows = await repo.sumInsightsBy(ctx.clientId, ctx.conta, inicio, dbTo, by);
    for (const r of rows) agg.set(r.id, addInto(emptySums(), r));
  }
  let liveOk = true;
  if (fim >= today) {
    if (live) return { agg: mergeAgg(agg, aggLive(live.today, by)), liveOk };
    liveOk = false;
  }
  return { agg, liveOk };
}

/** Classifica cada campanha pelo tipo de resultado. Campanhas só presentes nas métricas usam objetivo desconhecido. */
export function classify(st: Structure, totals: Agg, prevTotals?: Agg | null): Map<string, ResultType> {
  const goals = new Map<string, Array<string | null>>();
  for (const a of st.adsets) (goals.get(a.campaignId) ?? (goals.set(a.campaignId, []), goals.get(a.campaignId)!)).push(a.optimizationGoal);
  const out = new Map<string, ResultType>();
  for (const c of st.campaigns) out.set(c.id, campaignResultType(c.objective, goals.get(c.id) ?? [], totals.get(c.id) ?? prevTotals?.get(c.id) ?? null));
  for (const [id, s] of [...totals, ...(prevTotals ?? [])]) if (!out.has(id)) out.set(id, campaignResultType(null, [], s));
  return out;
}

function primaryOf(st: Structure, types: Map<string, ResultType>, totals: Agg, forced: MetasDTO["tipo_resultado"]): ResultadoInfo {
  const by = [...types].map(([id, tipo]) => {
    const c = st.campaigns.find((x) => x.id === id);
    return { tipo, spend: totals.get(id)?.spend ?? 0, ativo: (c?.effectiveStatus ?? "") === "ACTIVE" };
  });
  return primaryResultType(by, forced);
}

function sumWhere(agg: Agg, pred: (id: string) => boolean): Sums {
  const s = emptySums();
  for (const [id, v] of agg) if (pred(id)) addInto(s, v);
  return s;
}

async function periodReach(ctx: TrafficCtx, since: string, until: string, level: "account" | "campaign"): Promise<Map<string, number> | null> {
  try {
    const rows = await fetchPeriodReach(ctx.clientId, ctx.conta, since, until, level);
    return new Map(rows.map((r) => [level === "account" ? "conta" : r.id, r.reach]));
  } catch (e) {
    logger.warn({ err: safeMessage(e) }, "[traffic] alcance do período indisponível");
    return null;
  }
}

// Alcance por conjunto (não existe no repo/sync): GET read-only via cliente do B1, cache em memória 1 h.
const inflight = new Map<string, Promise<unknown>>();
const reachCache = new Map<string, { at: number; data: Map<string, number> }>();
/**
 * Alcance do período por conjunto ou anúncio (não existe no repo/sync): GET read-only via cliente do B1.
 * `node` = conta (todos os conjuntos) ou um conjunto (os anúncios dele). Cache em memória 1 h (15 min com hoje).
 */
async function entityReach(ctx: TrafficCtx, node: string, level: "adset" | "ad", since: string, until: string): Promise<Map<string, number> | null> {
  const key = `${ctx.clientId}|${ctx.conta}|${node}|${level}|${since}|${until}`;
  const hit = reachCache.get(key);
  const ttl = until >= todayBRT() ? 15 * 60_000 : 3600_000;
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const running = inflight.get(`r|${key}`);
  if (running) return running as Promise<Map<string, number> | null>;
  const p = entityReachFetch(ctx, node, level, since, until, key);
  inflight.set(`r|${key}`, p);
  p.finally(() => inflight.delete(`r|${key}`)).catch(() => undefined);
  return p;
}
async function entityReachFetch(ctx: TrafficCtx, node: string, level: "adset" | "ad", since: string, until: string, key: string): Promise<Map<string, number> | null> {
  const idField = level === "adset" ? "adset_id" : "ad_id";
  try {
    const rows = await adsGetAll<Record<string, string | undefined>>(ctx.clientId, `${node}/insights`, {
      level, fields: `${idField},reach`, time_range: JSON.stringify({ since, until }), use_unified_attribution_setting: "true", limit: 500,
    }, 20, { interactive: true });
    const data = new Map<string, number>();
    for (const r of rows) if (r[idField] && r.reach != null) data.set(String(r[idField]), Number(r.reach));
    if (reachCache.size > 300) reachCache.clear();
    reachCache.set(key, { at: Date.now(), data });
    return data;
  } catch (e) {
    logger.warn({ err: safeMessage(e), level }, "[traffic] alcance por nível indisponível");
    return null;
  }
}
function adsetReach(ctx: TrafficCtx, since: string, until: string): Promise<Map<string, number> | null> {
  return entityReach(ctx, ctx.conta, "adset", since, until);
}

function isActive(s: string | null): boolean {
  return (s ?? "").toUpperCase() === "ACTIVE";
}

/** Orçamento diário do que está ativo e veiculando: CBO pela campanha, ABO pelos conjuntos. */
export function activeDailyBudget(st: Structure, nowMs: number = Date.now()): number | null {
  const activeAdByAdset = new Set(st.ads.filter((a) => isActive(a.effectiveStatus)).map((a) => a.adsetId));
  const ended = (t: string | null) => !!t && Date.parse(t) < nowMs;
  let total = 0;
  let any = false;
  for (const c of st.campaigns) {
    if (!isActive(c.effectiveStatus) || ended(c.stopTime)) continue;
    const sets = st.adsets.filter((s) => s.campaignId === c.id && isActive(s.effectiveStatus) && !ended(s.endTime) && activeAdByAdset.has(s.id));
    if (!sets.length) continue;
    if (c.dailyBudget != null && c.dailyBudget > 0) {
      total += c.dailyBudget; any = true;
    } else if (c.lifetimeBudget == null) {
      for (const s of sets) if (s.dailyBudget != null && s.dailyBudget > 0) { total += s.dailyBudget; any = true; }
    }
  }
  return any ? total : null;
}

function nowHour(live: LiveToday | null): { hour: number; minute: number } {
  const n = brtNow(live ? Date.parse(live.fetchedAt) : Date.now());
  return { hour: n.hour, minute: n.minute };
}

// ==========================================
// Visão geral
// ==========================================
interface MonthCtx { spendToY: number; resultsToY: number; spendToday: number; resultsToday: number }

export async function buildVisaoGeral(ctx: TrafficCtx, key: TrafficPeriodKey): Promise<VisaoGeralResponse> {
  const P = resolvePeriodo(key);
  const today = todayBRT();
  const y = addDays(today, -1);
  const monthStart = `${today.slice(0, 7)}-01`;

  const [account, st, live, markers, monthly, coverage, sync] = await Promise.all([
    repo.getAccount(ctx.clientId, ctx.conta),
    loadStructure(ctx),
    // Período com hoje: precisa do ao vivo. Senão (só o card Ritmo usa), não segura a resposta.
    P.inclui_hoje ? liveSafe(ctx) : within(liveSafe(ctx)),
    repo.listMarkers(ctx.clientId, ctx.conta, P.inicio, P.fim),
    repo.getMonthlyHistory(ctx.clientId, ctx.conta).catch(() => []),
    repo.getDataCoverage(ctx.clientId, ctx.conta),
    getAdsSyncStatus(ctx.clientId, ctx.conta).catch(() => null),
  ]);
  const soHoje = P.inicio === today && P.fim === today; // 'hoje' ou personalizado só de hoje
  if (soHoje && !live) throw new LiveUnavailable();
  const metas = resolveMetas(account?.settings, ctx.client);

  const comp = P.comparacao;
  // 'hoje' e 'este_mes' no dia 1: comparação ao vivo com ontem até a mesma hora
  const liveCompare = soHoje;
  // 'este_mes' a partir do dia 2 (ou personalizado que termina hoje): a variação usa início..ontem (sem o dia parcial) contra a janela anterior de dias completos
  const baseToYesterday = P.inclui_hoje && !liveCompare;
  const [cur, prevDb, reachCur, reachPrev, baseDb, reachBase] = await Promise.all([
    aggregate(ctx, P.inicio, P.fim, "campaignId", live, today),
    comp && !liveCompare ? aggregate(ctx, comp.inicio, comp.fim, "campaignId", live, today) : Promise.resolve(null),
    within(periodReach(ctx, P.inicio, P.fim, "account")),
    comp && !liveCompare ? within(periodReach(ctx, comp.inicio, comp.fim, "account")) : Promise.resolve(null),
    baseToYesterday ? aggregate(ctx, P.inicio, y, "campaignId", null, today) : Promise.resolve(null),
    baseToYesterday ? within(periodReach(ctx, P.inicio, y, "account")) : Promise.resolve(null),
  ]);
  const curAgg = cur.agg;
  const prevAgg: Agg | null = liveCompare ? (live ? aggLive(live.yesterdaySameHour, "campaignId") : null) : prevDb?.agg ?? null;

  const types = classify(st, curAgg, prevAgg);
  const resultado = primaryOf(st, types, curAgg, metas.tipo_resultado);
  const T = resultado.tipo;
  const typeIds = [...types].filter(([, t]) => t === T).map(([id]) => id);
  const isT = (id: string) => types.get(id) === T;

  const all = sumAll(curAgg.values());
  const allP = prevAgg ? sumAll(prevAgg.values()) : null;
  const tp = sumWhere(curAgg, isT);
  const tpP = prevAgg ? sumWhere(prevAgg, isT) : null;

  const kpis = buildKpis(T, all, allP, tp, tpP, reachCur?.get("conta") ?? null, reachPrev?.get("conta") ?? null, curAgg, prevAgg, isT, resultado, ctx.client);
  const baseAgg = baseDb?.agg ?? null;
  const tpB = baseAgg ? sumWhere(baseAgg, isT) : null;
  if (baseAgg && tpB) {
    // valor = mês até agora (com hoje); variação = 1º..ontem vs. janela anterior de dias completos
    const kB = buildKpis(T, sumAll(baseAgg.values()), allP, tpB, tpP, reachBase?.get("conta") ?? null, reachPrev?.get("conta") ?? null, baseAgg, prevAgg, isT, resultado, ctx.client);
    for (const [k, m] of Object.entries(kpis)) {
      if (m && typeof m === "object" && "variacao_pct" in m) (m as Metric).variacao_pct = ((kB as unknown as Record<string, Metric | null>)[k])?.variacao_pct ?? null;
    }
  }

  // Funil de leads: custo por lead qualificado e taxa de qualificação (só quando o resultado é leads e há qualificados)
  if (T === "leads") {
    try {
      const soft = (since: string, until: string) => loadLeadCounts(ctx.clientId, ctx.conta, since, until);
      const [qCur, qPrev, qBase] = await Promise.all([
        soft(P.inicio, P.fim),
        comp && !liveCompare ? soft(comp.inicio, comp.fim) : Promise.resolve(null),
        baseToYesterday ? soft(P.inicio, y) : Promise.resolve(null),
      ]);
      // Mesmo recorte do investimento: só campanhas desta conta do tipo de resultado principal
      // (o total de qCur inclui leads de outras contas que compartilham a Página).
      const cntCur = sumForIds(qCur.campanha, typeIds);
      const cntPrev = qPrev ? sumForIds(qPrev.campanha, typeIds) : null;
      const cntBase = qBase ? sumForIds(qBase.campanha, typeIds) : null;
      if (cntCur.qualificados > 0) {
        const q = qualKpis(cntCur, tp.spend, cntPrev, tpP && cntPrev ? tpP.spend : null);
        if (cntBase && tpB) {
          const qb = qualKpis(cntBase, tpB.spend, cntPrev, tpP && cntPrev ? tpP.spend : null);
          q.qualificados.variacao_pct = qb.qualificados.variacao_pct;
          q.custo_qualificado.variacao_pct = qb.custo_qualificado.variacao_pct;
          q.taxa_qualificacao.variacao_pct = qb.taxa_qualificacao.variacao_pct;
        }
        Object.assign(kpis, q);
      }
    } catch (e) {
      logger.warn({ err: safeMessage(e) }, "[traffic] leads qualificados indisponível");
    }
    // ADS-7: custo por venda e ROAS do CRM (Orders ligados aos leads de anúncio por crm_lead_id)
    try {
      const [sCur, sPrev] = await Promise.all([
        loadCrmSales(ctx.clientId, ctx.conta, P.inicio, P.fim),
        comp && !liveCompare ? loadCrmSales(ctx.clientId, ctx.conta, comp.inicio, comp.fim) : Promise.resolve(null),
      ]);
      if (sCur.vendas > 0) Object.assign(kpis, crmSalesKpis(sCur, tp.spend, sPrev, tpP && sPrev ? tpP.spend : null));
      const avisoMoeda = crmCurrencyNotice(sCur);
      if (avisoMoeda) kpis.aviso_moeda_crm = avisoMoeda;
    } catch (e) {
      logger.warn({ err: safeMessage(e) }, "[traffic] vendas do CRM indisponível");
    }
  }

  // Série diária (inclui 6 dias antes para a faixa) e mês atual
  const dStart = [addDays(P.inicio, -6), monthStart].sort()[0];
  const dEnd = y;
  const [dayAll, dayT] = dStart <= dEnd
    ? await Promise.all([
      repo.sumInsightsByDay(ctx.clientId, ctx.conta, dStart, dEnd),
      typeIds.length ? repo.sumInsightsByDay(ctx.clientId, ctx.conta, dStart, dEnd, { campaignIds: typeIds }) : Promise.resolve([]),
    ])
    : [[], []];
  const days = new Map<string, DayInput>();
  for (const r of dayAll) days.set(r.date, { date: r.date, spendTotal: r.spend, spendTipo: 0, results: 0, parcial: false });
  for (const r of dayT) {
    const d = days.get(r.date) ?? { date: r.date, spendTotal: 0, spendTipo: 0, results: 0, parcial: false };
    d.spendTipo = r.spend;
    d.results = resultsOf(r, T);
    days.set(r.date, d);
  }
  // Dias sem linha dentro da cobertura = 0 real (o Meta não devolve dia sem entrega)
  const missing = new Set(coverage.missingDays);
  if (coverage.firstDay) {
    for (const d of eachDay(dStart < coverage.firstDay ? coverage.firstDay : dStart, dEnd)) {
      if (coverage.lastDay && d > coverage.lastDay) break;
      if (!days.has(d) && !missing.has(d)) days.set(d, { date: d, spendTotal: 0, spendTipo: 0, results: 0, parcial: false });
    }
  }
  let liveAllToday: Sums | null = null;
  let liveTToday: Sums | null = null;
  if (live) {
    const la = aggLive(live.today, "campaignId");
    liveAllToday = sumAll(la.values());
    liveTToday = sumWhere(la, isT);
    if (P.inclui_hoje) days.set(today, { date: today, spendTotal: liveAllToday.spend, spendTipo: liveTToday.spend, results: resultsOf(liveTToday, T), parcial: true });
  }
  const noData = new Set<string>([...missing]);
  if (coverage.lastDay) for (const d of eachDay(addDays(coverage.lastDay, 1), y)) noData.add(d);
  if (!coverage.firstDay) for (const d of eachDay(P.inicio, y < P.fim ? y : P.fim)) noData.add(d);
  const diario: DiaDTO[] = buildDaily(days, P.inicio, P.fim, noData, T);

  // Mês atual
  const mc: MonthCtx = { spendToY: 0, resultsToY: 0, spendToday: liveAllToday?.spend ?? 0, resultsToday: liveTToday ? resultsOf(liveTToday, T) : 0 };
  for (const [d, v] of days) if (d >= monthStart && d <= y) { mc.spendToY += v.spendTotal; mc.resultsToY += v.results; }
  const mes_atual = mesAtual(mc, metas, today);

  // Ritmo
  let ritmo: RitmoDTO | null = null;
  if (live && liveAllToday) {
    const h = nowHour(live);
    ritmo = ritmoOf(liveAllToday.spend, activeDailyBudget(st), h.hour, h.minute);
  }

  // Decomposição
  const tpD = tpB ?? tp;
  const decomposicao = tpP ? decompose(
    { spend: tpD.spend, impressions: tpD.impressions, clicks: tpD.inlineLinkClicks, results: resultsOf(tpD, T) },
    { spend: tpP.spend, impressions: tpP.impressions, clicks: tpP.inlineLinkClicks, results: resultsOf(tpP, T) },
    resultado,
  ) : null;

  const mapa_calor = T === "leads" ? await heatmap(ctx, P, T, today) : await within(heatmap(ctx, P, T, today));

  // Mensal: histórico da conta (24 meses) + recorte por campanha onde há insights diários (ADS-5)
  const fullFrom = firstFullMonth(coverage.firstDay);
  const porTipo = fullFrom && fullFrom <= today.slice(0, 7) && y >= `${fullFrom}-01`
    ? splitMonthlyByType(await repo.sumInsightsByMonthCampaign(ctx.clientId, ctx.conta, `${fullFrom}-01`, y), (id) => types.get(id))
    : new Map<string, MesTipoDTO[]>();
  const mensal: MesDTO[] = monthly
    .filter((mm) => mm.month < today.slice(0, 7))
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-23)
    .map((mm): MesDTO => {
      const lista = porTipo.get(mm.month);
      if (lista && fullFrom && mm.month >= fullFrom) {
        // mesmo recorte dos KPIs: só campanhas do tipo principal (custo = gasto do tipo ÷ resultados do tipo)
        const t = lista.find((x) => x.tipo === T);
        return { mes: mm.month, investimento: round(mm.spend, 2)!, resultados: t?.resultados ?? 0, custo: t?.custo ?? null, fonte: "campanhas", por_tipo: lista };
      }
      const r = resultsOf({ ...mm, reach: mm.reach ?? undefined }, T); // alcance: o alcance mensal da conta vem da Meta (único no mês)
      return { mes: mm.month, investimento: round(mm.spend, 2)!, resultados: r, custo: round(costPerResult(mm.spend, r, T), 2), fonte: "conta" };
    });
  if (coverage.firstDay) {
    const sp = mc.spendToY + mc.spendToday;
    // Mês corrente: gasto e resultados só das campanhas do tipo principal (mesma base dos KPIs)
    let spT = 0;
    for (const [d, v] of days) if (d >= monthStart && d <= today) spT += v.spendTipo;
    const rT = mc.resultsToY + mc.resultsToday;
    mensal.push({
      mes: today.slice(0, 7), investimento: round(sp, 2)!, resultados: rT, custo: round(costPerResult(spT, rT, T), 2),
      fonte: "campanhas", por_tipo: porTipo.get(today.slice(0, 7)),
    });
  }

  return {
    periodo: P,
    resultado,
    kpis,
    diario,
    marcos: markers.map((mk) => ({ id: mk.id, data: mk.date, texto: mk.text })),
    ritmo,
    decomposicao,
    mapa_calor,
    mensal,
    mensal_campanhas_desde: fullFrom,
    restate_dias: RESTATE_DAYS,
    lacunas: groupGaps(coverage.missingDays, P.inicio, P.fim),
    mes_atual,
    metas,
    atualizado_em: sync?.lastOkAt ?? account?.lastFullSyncAt ?? null,
    ao_vivo_em: live?.fetchedAt ?? null,
  };
}

export class LiveUnavailable extends Error {
  constructor() { super("Dados ao vivo de hoje indisponíveis no momento."); }
}

function mesAtual(mc: MonthCtx, metas: MetasDTO, today: string): MesAtualDTO {
  const pg = projectMonth(mc.spendToY, today);
  const pr = projectMonth(mc.resultsToY, today);
  return {
    investido: round(mc.spendToY + mc.spendToday, 2)!,
    verba_mes: metas.verba_mes,
    projecao_gasto: round(pg.projecao, 2),
    resultados: mc.resultsToY + mc.resultsToday,
    meta_resultados: metas.meta_resultados_mes,
    projecao_resultados: pr.projecao != null ? Math.round(pr.projecao) : null,
    dias_passados: pg.diasPassados,
    dias_no_mes: pg.diasNoMes,
  };
}

function fmtBRL(v: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).format(v);
}

export function escopoTexto(info: ResultadoInfo, nCamp: number, spendT: number, spendAll: number, nTotal: number): string {
  const tipoNome = info.label.toLowerCase();
  const metr = `${info.custo_label}, CTR e CPM`;
  if (spendAll <= 0) return `${metr} consideram só as campanhas de ${tipoNome}. Sem investimento no período.`;
  if (nCamp === nTotal) return nTotal === 1 ? `${metr} consideram a única campanha com investimento, que é de ${tipoNome}.` : `${metr} consideram todas as ${nTotal} campanhas com investimento, todas de ${tipoNome}.`;
  return `${metr} consideram só as ${nCamp} campanha${nCamp === 1 ? "" : "s"} de ${tipoNome} (${fmtBRL(spendT)} de ${fmtBRL(spendAll)} investidos).`;
}

function buildKpis(
  T: ResultType, all: Sums, allP: Sums | null, tp: Sums, tpP: Sums | null,
  reach: number | null, reachP: number | null, curAgg: Agg, prevAgg: Agg | null, isT: (id: string) => boolean, info: ResultadoInfo, _c: ClientFallback,
): KpisDTO {
  const P = allP;
  const nCamp = [...curAgg].filter(([id, s]) => isT(id) && s.spend > 0).length;
  const nTotal = [...curAgg].filter(([, s]) => s.spend > 0).length;
  // alcance: com só campanhas de alcance investindo, o alcance único da conta (Meta) é o resultado;
  // senão, a soma diária do alcance das campanhas de alcance
  const soAlcance = T === "alcance" && nCamp === nTotal;
  const res = soAlcance && reach != null ? reach : resultsOf(tp, T);
  const resP = tpP ? (soAlcance && reachP != null ? reachP : resultsOf(tpP, T)) : null;
  const k: KpisDTO = {
    investimento: metric(all.spend, P?.spend ?? null, "neutro"),
    resultados: metric(res, resP, "maior", 0),
    custo_por_resultado: metric(costPerResult(tp.spend, res, T), tpP ? costPerResult(tpP.spend, resP, T) : null, "menor"),
    ctr: metric(pct(tp.inlineLinkClicks, tp.impressions), tpP ? pct(tpP.inlineLinkClicks, tpP.impressions) : null, "maior"),
    impressoes: metric(all.impressions, P?.impressions ?? null, "maior", 0),
    alcance: metric(reach, reachP, "maior", 0),
    frequencia: metric(reach != null ? ratio(all.impressions, reach) : null, reachP != null && P ? ratio(P.impressions, reachP) : null, "neutro"),
    cliques_link: metric(all.inlineLinkClicks, P?.inlineLinkClicks ?? null, "maior", 0),
    cpc: metric(ratio(all.spend, all.inlineLinkClicks), P ? ratio(P.spend, P.inlineLinkClicks) : null, "menor"),
    cpm: metric(cpmOf(tp.spend, tp.impressions), tpP ? cpmOf(tpP.spend, tpP.impressions) : null, "menor"),
    resultados_site: null,
    custo_site: null,
    receita: null,
    roas: null,
    escopo_resultado: escopoTexto(info, nCamp, tp.spend, all.spend, nTotal),
  };
  if (T === "leads" && (tp.leadsSite > 0 || (tpP?.leadsSite ?? 0) > 0)) {
    // custo do lead de site: investimento das campanhas de leads que trouxeram leads de site ÷ leads de site
    const siteSpend = (agg: Agg | null) => {
      if (!agg) return null;
      let s = 0;
      for (const [id, v] of agg) if (isT(id) && v.leadsSite > 0) s += v.spend;
      return s;
    };
    k.resultados_site = metric(tp.leadsSite, tpP ? tpP.leadsSite : null, "maior", 0);
    k.custo_site = metric(ratio(siteSpend(curAgg), tp.leadsSite), tpP ? ratio(siteSpend(prevAgg), tpP.leadsSite) : null, "menor");
  }
  if (T === "compras") {
    k.receita = metric(tp.purchaseValue, tpP?.purchaseValue ?? null, "maior");
    k.roas = metric(ratio(tp.purchaseValue, tp.spend), tpP ? ratio(tpP.purchaseValue, tpP.spend) : null, "maior");
  }
  return k;
}

async function heatmap(ctx: TrafficCtx, P: PeriodoDTO, T: ResultType, today: string): Promise<MapaCalorDTO | null> {
  let since = P.inicio;
  let until = P.fim;
  if (diffDays(since, until) + 1 < 14) {
    until = addDays(today, -1);
    since = addDays(until, -27);
  }
  const cells = new Map<string, number>();
  const put = (dow: number, hour: number, v: number) => {
    if (!(dow >= 0 && dow <= 6) || !(hour >= 0 && hour <= 23)) return;
    const k = `${dow}|${Math.floor(hour / 3)}`;
    cells.set(k, (cells.get(k) ?? 0) + v);
  };
  let fonte: MapaCalorDTO["fonte"];
  if (T === "leads") {
    fonte = "formularios";
    const rows = await repo.countLeadsByHour(ctx.clientId, ctx.conta, since, until);
    for (const r of rows) put(r.dow, r.hour, r.count);
  } else if (T === "alcance") {
    return null; // alcance por hora não soma (a mesma pessoa aparece em várias horas)
  } else {
    fonte = "insights_hora";
    const rows = await within(hourlyByDay(ctx, since, until, T));
    if (!rows) return null;
    for (const r of rows) put(dowOf(r.date), r.hour, r.value);
  }
  const celulas: MapaCalorDTO["celulas"] = [];
  let total = 0;
  for (let dow = 0; dow < 7; dow++) for (let f = 0; f < 8; f++) {
    const v = cells.get(`${dow}|${f}`) ?? 0;
    total += v;
    celulas.push({ dow, faixa: f, valor: v });
  }
  return { fonte, celulas, total };
}

// Resultados por dia × hora (o breakdown "hora" do sync agrega o período inteiro, sem dia da semana):
// GET read-only com time_increment=1 + hourly breakdown, cache em memória 6 h.
const hourlyCache = new Map<string, { at: number; rows: Array<{ date: string; hour: number; value: number }> }>();
const ACTION_KEYS: Record<Exclude<ResultType, "cliques" | "alcance">, string[]> = {
  leads: ["lead"],
  mensagens: ["onsite_conversion.messaging_conversation_started_7d"],
  compras: ["omni_purchase", "purchase"],
  cadastros: ["omni_complete_registration", "complete_registration"],
};
function actionValue(actions: unknown, keys: string[]): number {
  if (!Array.isArray(actions)) return 0;
  for (const k of keys) {
    const a = actions.find((x: any) => x?.action_type === k);
    if (a) return Number(a.value) || 0;
  }
  return 0;
}
async function hourlyByDay(ctx: TrafficCtx, since: string, until: string, T: ResultType): Promise<Array<{ date: string; hour: number; value: number }> | null> {
  const key = `${ctx.clientId}|${ctx.conta}|${since}|${until}|${T}`;
  const hit = hourlyCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.rows;
  const running = inflight.get(`h|${key}`);
  if (running) return running as Promise<Array<{ date: string; hour: number; value: number }> | null>;
  const p = hourlyFetch(ctx, since, until, T, key);
  inflight.set(`h|${key}`, p);
  p.finally(() => inflight.delete(`h|${key}`)).catch(() => undefined);
  return p;
}
async function hourlyFetch(ctx: TrafficCtx, since: string, until: string, T: ResultType, key: string): Promise<Array<{ date: string; hour: number; value: number }> | null> {
  try {
    const raw = await adsGetAll<any>(ctx.clientId, `${ctx.conta}/insights`, {
      level: "account", time_range: JSON.stringify({ since, until }), time_increment: 1,
      breakdowns: "hourly_stats_aggregated_by_advertiser_time_zone",
      fields: T === "cliques" ? "inline_link_clicks" : "actions", use_unified_attribution_setting: "true", limit: 500,
    }, 20, { interactive: true });
    const rows = raw.map((r) => ({
      date: String(r?.date_start ?? "").slice(0, 10),
      hour: Number(String(r?.hourly_stats_aggregated_by_advertiser_time_zone ?? "").slice(0, 2)),
      value: T === "cliques" ? Number(r?.inline_link_clicks) || 0 : T === "alcance" ? 0 : actionValue(r?.actions, ACTION_KEYS[T]),
    })).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && Number.isInteger(r.hour));
    if (hourlyCache.size > 100) hourlyCache.clear();
    hourlyCache.set(key, { at: Date.now(), rows });
    return rows;
  } catch (e) {
    logger.warn({ err: safeMessage(e) }, "[traffic] insights por hora indisponível");
    return null;
  }
}

// ==========================================
// Alertas
// ==========================================
export async function buildAlertas(ctx: TrafficCtx): Promise<AlertasResponse> {
  const today = todayBRT();
  const y = addDays(today, -1);
  const s7 = addDays(y, -6);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [account, st, live, creatives, adset7rows, ad7rows, campY, campMonth, coverage] = await Promise.all([
    repo.getAccount(ctx.clientId, ctx.conta),
    loadStructure(ctx),
    liveSafe(ctx),
    repo.listCreativeUniques(ctx.clientId, ctx.conta),
    repo.sumInsightsBy(ctx.clientId, ctx.conta, s7, y, "adsetId"),
    repo.sumInsightsBy(ctx.clientId, ctx.conta, s7, y, "adId"),
    repo.sumInsightsBy(ctx.clientId, ctx.conta, y, y, "campaignId"),
    monthStart <= y ? repo.sumInsightsBy(ctx.clientId, ctx.conta, monthStart, y, "campaignId") : Promise.resolve([]),
    repo.getDataCoverage(ctx.clientId, ctx.conta),
  ]);
  const metas = resolveMetas(account?.settings, ctx.client);
  // tipos pelo comportamento dos últimos 7 dias (por campanha)
  const camp7: Agg = new Map();
  const adsetCamp = new Map(st.adsets.map((a) => [a.id, a.campaignId]));
  for (const r of adset7rows) {
    const cid = adsetCamp.get(r.id);
    if (!cid) continue;
    addInto(camp7.get(cid) ?? (camp7.set(cid, emptySums()), camp7.get(cid)!), r);
  }
  const types = classify(st, camp7);
  const resultado = primaryOf(st, types, camp7, metas.tipo_resultado);
  const T = resultado.tipo;
  const isT = (id: string) => types.get(id) === T;

  // Fadiga dos criativos (até ontem)
  const fad = await fatigueByCreative(ctx, st.ads, creatives, coverage.firstDay, y);
  const alertCreatives: AlertCreative[] = creatives.map((c) => ({
    key: c.key, nome: creativeName(c), isDynamic: c.isDynamic, assetCount: c.assetCount,
    fadiga: fad.get(c.key)?.status ?? null, fadigaMotivo: fad.get(c.key)?.motivo ?? null,
  }));

  const liveCamp = live ? aggLive(live.today, "campaignId") : null;
  const mcAgg: Agg = new Map(campMonth.map((r) => [r.id, addInto(emptySums(), r)]));
  const mc: MonthCtx = {
    spendToY: sumAll(mcAgg.values()).spend,
    resultsToY: resultsOf(sumWhere(mcAgg, isT), T),
    spendToday: liveCamp ? sumAll(liveCamp.values()).spend : 0,
    resultsToday: liveCamp ? resultsOf(sumWhere(liveCamp, isT), T) : 0,
  };
  const ma = mesAtual(mc, metas, today);
  const h = nowHour(live);
  const rit = live && liveCamp ? ritmoOf(sumAll(liveCamp.values()).spend, activeDailyBudget(st), h.hour, h.minute) : null;
  const reach7 = await within(adsetReach(ctx, s7, y));
  const typeAccount7 = sumWhere(camp7, isT);

  return evaluateAlerts({
    now: new Date().toISOString(),
    hourBRT: h.hour,
    diaDoMes: Number(today.slice(8, 10)),
    moeda: account?.currency ?? "BRL",
    resultado,
    account: account ? { accountStatus: account.accountStatus, disableReason: account.disableReason, spendCap: account.spendCap, amountSpent: account.amountSpent } : null,
    campaigns: st.campaigns.map((c) => ({ ...c, tipo: types.get(c.id) ?? T })),
    adsets: st.adsets,
    ads: st.ads,
    creatives: alertCreatives,
    adset7: new Map(adset7rows.map((r) => [r.id, addInto(emptySums(), r)])),
    ad7: new Map(ad7rows.map((r) => [r.id, addInto(emptySums(), r)])),
    account7: typeAccount7,
    adsetReach7: reach7,
    campaignImprYesterday: new Map(campY.map((r) => [r.id, r.impressions])),
    campaignImprToday: liveCamp ? new Map([...liveCamp].map(([k, v]) => [k, v.impressions])) : null,
    ritmo: rit,
    metas,
    mes: { projecaoGasto: ma.projecao_gasto, projecaoResultados: ma.projecao_resultados },
    hasData7: adset7rows.length > 0,
  });
}

// ==========================================
// Criativos: vida diária e fadiga
// ==========================================
export function creativeName(c: CreativeUniqueRow): string {
  const t = c.title?.trim() || c.body?.trim().slice(0, 60);
  if (t) return t;
  const kind = { video: "Vídeo", imagem: "Imagem", carrossel: "Carrossel", outro: "Criativo" }[c.kind];
  return c.mediaId ? `${kind} ${c.mediaId.slice(0, 12)}` : kind;
}

/** Linhas diárias por criativo (vida, até `fim`), agregando os anúncios de cada arquivo. */
async function lifeByCreative(ctx: TrafficCtx, ads: AdRow[], firstDay: string | null, fim: string, onlyKey?: string): Promise<Map<string, Map<string, Sums>>> {
  const keyByAd = new Map<string, string>();
  for (const a of ads) if (a.creativeKey && (!onlyKey || a.creativeKey === onlyKey)) keyByAd.set(a.id, a.creativeKey);
  const out = new Map<string, Map<string, Sums>>();
  if (!firstDay || firstDay > fim || keyByAd.size === 0) return out;
  const rows: InsightRow[] = await repo.listInsights(ctx.clientId, ctx.conta, firstDay, fim, onlyKey ? { adIds: [...keyByAd.keys()] } : undefined);
  for (const r of rows) {
    const k = keyByAd.get(r.adId);
    if (!k) continue;
    const m = out.get(k) ?? (out.set(k, new Map()), out.get(k)!);
    addInto(m.get(r.date) ?? (m.set(r.date, emptySums()), m.get(r.date)!), r);
  }
  return out;
}

function fatigueDays(m: Map<string, Sums> | undefined): FatigueDay[] {
  if (!m) return [];
  return [...m].map(([date, s]) => ({ date, impressions: s.impressions, reach: s.reach, clicks: s.inlineLinkClicks, spend: s.spend }));
}

async function fatigueByCreative(ctx: TrafficCtx, ads: AdRow[], _cr: CreativeUniqueRow[], firstDay: string | null, fim: string) {
  const life = await lifeByCreative(ctx, ads, firstDay, fim);
  const out = new Map<string, ReturnType<typeof classifyFatigue>>();
  for (const [k, m] of life) out.set(k, classifyFatigue(fatigueDays(m), fim));
  return out;
}

export function thumbPath(clientId: string, conta: string, key: string): string {
  return `/api/traffic/${encodeURIComponent(clientId)}/midia/${encodeURIComponent(key)}/thumb?conta=${encodeURIComponent(conta)}`;
}
export function videoPath(clientId: string, conta: string, key: string): string {
  return `/api/traffic/${encodeURIComponent(clientId)}/midia/${encodeURIComponent(key)}/video?conta=${encodeURIComponent(conta)}`;
}

function creativeMetricas(s: Sums, T: ResultType, isVideo: boolean): CriativoCard["metricas"] {
  return {
    ...metricasLinha(s, T, null),
    gancho: isVideo ? round(pct(s.video3s, s.impressions), 2) : null,
    thruplays: isVideo ? s.thruplays : null,
    retencao_100: isVideo ? round(pct(s.videoP100, s.videoPlays), 2) : null,
  };
}

interface CreativeBase {
  P: PeriodoDTO; resultado: ResultadoInfo; st: Structure; creatives: CreativeUniqueRow[]; adAgg: Agg; today: string;
  coverage: { firstDay: string | null }; types: Map<string, ResultType>;
}

async function loadCreativeBase(ctx: TrafficCtx, key: TrafficPeriodKey): Promise<CreativeBase> {
  const P = resolvePeriodo(key);
  const today = todayBRT();
  const [account, st, creatives, coverage, live] = await Promise.all([
    repo.getAccount(ctx.clientId, ctx.conta),
    loadStructure(ctx),
    repo.listCreativeUniques(ctx.clientId, ctx.conta),
    repo.getDataCoverage(ctx.clientId, ctx.conta),
    P.inclui_hoje ? liveSafe(ctx) : Promise.resolve(null),
  ]);
  const metas = resolveMetas(account?.settings, ctx.client);
  const [{ agg: adAgg }, { agg: campAgg }] = await Promise.all([
    aggregate(ctx, P.inicio, P.fim, "adId", live, today),
    aggregate(ctx, P.inicio, P.fim, "campaignId", live, today),
  ]);
  const types = classify(st, campAgg);
  const resultado = primaryOf(st, types, campAgg, metas.tipo_resultado);
  return { P, resultado, st, creatives, adAgg, today, coverage, types };
}

function creativeCard(ctx: TrafficCtx, b: CreativeBase, c: CreativeUniqueRow, fad: FadigaStatus): CriativoCard {
  const ads = b.st.ads.filter((a) => a.creativeKey === c.key);
  const s = sumAll(ads.map((a) => b.adAgg.get(a.id)).filter((x): x is Sums => !!x));
  return {
    key: c.key,
    tipo: c.kind,
    thumb: c.thumbPath ? thumbPath(ctx.clientId, ctx.conta, c.key) : null,
    titulo: creativeName(c),
    anuncios: ads.length,
    campanhas: new Set(ads.map((a) => a.campaignId)).size,
    ativo: ads.some((a) => isActive(a.effectiveStatus)),
    dinamico: c.isDynamic,
    ativos_no_criativo: c.assetCount,
    metricas: creativeMetricas(s, b.resultado.tipo, c.kind === "video"),
    fadiga: fad,
  };
}

export async function buildCriativos(ctx: TrafficCtx, key: TrafficPeriodKey): Promise<CriativosResponse> {
  const b = await loadCreativeBase(ctx, key);
  const fimF = b.P.fim < b.today ? b.P.fim : addDays(b.today, -1);
  const fad = await fatigueByCreative(ctx, b.st.ads, b.creatives, b.coverage.firstDay, fimF);
  const cards = b.creatives.map((c) => creativeCard(ctx, b, c, fad.get(c.key)?.status ?? "pouco_volume"))
    .filter((c) => c.metricas.impressoes > 0 || c.ativo);
  const totalSpend = sumAll(b.adAgg.values()).spend;
  const pouco = (c: CriativoCard) => c.metricas.investimento < totalSpend * 0.01 && c.metricas.impressoes < 1000;
  const bySpend = (a: CriativoCard, z: CriativoCard) => z.metricas.investimento - a.metricas.investimento || a.key.localeCompare(z.key);
  return {
    periodo: b.P,
    resultado: b.resultado,
    criativos: cards.filter((c) => !pouco(c)).sort(bySpend),
    pouco_volume: cards.filter(pouco).sort(bySpend),
    criterio_volume: `Ficam em "pouco volume" os criativos com menos de 1% do investimento do período (${fmtBRL(totalSpend * 0.01)}) e menos de 1.000 impressões.`,
  };
}

export async function buildCriativoDetalhe(ctx: TrafficCtx, key: TrafficPeriodKey, ckey: string): Promise<CriativoDetalheResponse | null> {
  const cr = await repo.getCreativeUnique(ctx.clientId, ctx.conta, ckey);
  if (!cr) return null;
  const b = await loadCreativeBase(ctx, key);
  const T = b.resultado.tipo;
  const fimF = b.P.fim < b.today ? b.P.fim : addDays(b.today, -1);
  const life = (await lifeByCreative(ctx, b.st.ads, b.coverage.firstDay, b.P.fim < b.today ? b.P.fim : addDays(b.today, -1), ckey)).get(ckey) ?? new Map<string, Sums>();
  const fad = classifyFatigue(fatigueDays(life), fimF);
  const card = creativeCard(ctx, b, cr, fad.status);
  const ads = b.st.ads.filter((a) => a.creativeKey === ckey);
  const s = sumAll(ads.map((a) => b.adAgg.get(a.id)).filter((x): x is Sums => !!x));
  const isVideo = cr.kind === "video";

  // Diário do período (+6 dias antes para a faixa) a partir da vida; hoje ao vivo se aplicável
  const days = new Map<string, DayInput>();
  for (const [d, v] of life) days.set(d, { date: d, spendTotal: v.spend, spendTipo: v.spend, results: resultsOf(v, T), parcial: false });
  if (b.P.inclui_hoje) {
    const live = await liveSafe(ctx);
    if (live) {
      const ids = new Set(ads.map((a) => a.id));
      const t = sumAll(live.today.filter((r) => ids.has(r.adId)));
      days.set(b.today, { date: b.today, spendTotal: t.spend, spendTipo: t.spend, results: resultsOf(t, T), parcial: true });
    }
  }
  const diario = buildDaily(days, b.P.inicio, b.P.fim, new Set(), T);
  const camp = new Map(b.st.campaigns.map((c) => [c.id, c.name]));
  const adset = new Map(b.st.adsets.map((c) => [c.id, c.name]));
  return {
    periodo: b.P,
    resultado: b.resultado,
    criativo: {
      ...card,
      duracao_s: cr.durationS,
      video: isVideo && cr.mediaId ? videoPath(ctx.clientId, ctx.conta, ckey) : null,
      textos: (cr.texts.length ? cr.texts : [{ title: cr.title, body: cr.body, cta: cr.cta }]).map((t) => ({ titulo: t.title, corpo: t.body, cta: t.cta })),
      primeira_vez: cr.firstSeen,
      ultima_vez: cr.lastSeen,
    },
    retencao: isVideo && s.videoPlays > 0 ? {
      p25: round(pct(s.videoP25, s.videoPlays), 1), p50: round(pct(s.videoP50, s.videoPlays), 1),
      p75: round(pct(s.videoP75, s.videoPlays), 1), p100: round(pct(s.videoP100, s.videoPlays), 1), base: "reproducoes",
    } : null,
    diario,
    vida: {
      dias: [...life].sort((x, z) => x[0].localeCompare(z[0])).map(([d, v]) => ({
        data: d, ctr: round(pct(v.inlineLinkClicks, v.impressions), 2), custo: round(costPerResult(v.spend, resultsOf(v, T), T), 2),
        // alcance diário não se soma entre anúncios: frequência só quando o criativo tem um único anúncio
        frequencia: ads.length === 1 ? round(ratio(v.impressions, v.reach), 2) : null, investimento: round(v.spend, 2)!,
      })),
      fadiga: fad,
    },
    anuncios: ads.map((a) => {
      const as = b.adAgg.get(a.id) ?? emptySums();
      return { id: a.id, nome: a.name, campanha: camp.get(a.campaignId) ?? a.campaignId, conjunto: adset.get(a.adsetId) ?? a.adsetId, status: mapStatus(a.effectiveStatus), status_meta: a.effectiveStatus, status_config: a.status, metricas: metricasLinha(as, b.types.get(a.campaignId) ?? T, null) };
    }).sort((x, z) => z.metricas.investimento - x.metricas.investimento),
  };
}

// ==========================================
// Campanhas (árvore)
// ==========================================
export type NivelArvore = "campanha" | "conjunto" | "anuncio";

function problemsOf(issues: unknown, review?: unknown): string[] {
  const out: string[] = [];
  if (Array.isArray(issues)) {
    for (const i of issues) {
      const msg = i && typeof i === "object" ? ((i as any).error_summary || (i as any).error_message) : null;
      if (typeof msg === "string" && msg.trim()) out.push(msg.trim().slice(0, 300));
    }
  }
  if (review && typeof review === "object") {
    const walk = (o: unknown) => {
      if (!o || typeof o !== "object") return;
      for (const v of Object.values(o as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim()) out.push(v.trim().slice(0, 300));
        else walk(v);
      }
    };
    walk(review);
  }
  return [...new Set(out)];
}

export async function buildCampanhas(ctx: TrafficCtx, key: TrafficPeriodKey, nivel: NivelArvore, pai: string | null, filtro: "ativos" | "todos"): Promise<CampanhasResponse | null> {
  const P = resolvePeriodo(key);
  const today = todayBRT();
  const [account, st, creatives] = await Promise.all([
    repo.getAccount(ctx.clientId, ctx.conta),
    loadStructure(ctx),
    nivel === "anuncio" ? repo.listCreativeUniques(ctx.clientId, ctx.conta) : Promise.resolve([] as CreativeUniqueRow[]),
  ]);
  const metas = resolveMetas(account?.settings, ctx.client);
  const live = P.inclui_hoje ? await liveSafe(ctx) : null;
  const qualP: Promise<QualCounts | null> = loadLeadCounts(ctx.clientId, ctx.conta, P.inicio, P.fim).catch((e) => {
    logger.warn({ err: safeMessage(e) }, "[traffic] leads qualificados indisponível");
    return null;
  });
  const by = nivel === "campanha" ? "campaignId" : nivel === "conjunto" ? "adsetId" : "adId";
  const [{ agg: campAgg }, { agg }] = await Promise.all([
    aggregate(ctx, P.inicio, P.fim, "campaignId", live, today),
    nivel === "campanha" ? Promise.resolve({ agg: new Map() as Agg, liveOk: true }) : aggregate(ctx, P.inicio, P.fim, by, live, today),
  ]);
  const levelAgg = nivel === "campanha" ? campAgg : agg;
  const types = classify(st, campAgg);
  const resultado = primaryOf(st, types, campAgg, metas.tipo_resultado);
  const infoOf = (campaignId: string) => {
    const t = types.get(campaignId) ?? resultado.tipo;
    return t === resultado.tipo ? resultado : resultadoInfo(t, true, "Tipo de resultado pelo objetivo da campanha.");
  };
  const campById = new Map(st.campaigns.map((c) => [c.id, c]));
  const activeAds = new Set(st.ads.filter((a) => isActive(a.effectiveStatus)).map((a) => a.adsetId));
  const activeAdsets = new Set(st.adsets.filter((s) => isActive(s.effectiveStatus) && activeAds.has(s.id)).map((s) => s.campaignId));
  const creativeByKey = new Map(creatives.map((c) => [c.key, c]));

  let reach: Map<string, number> | null = null;
  if (nivel === "campanha") reach = await within(periodReach(ctx, P.inicio, P.fim, "campaign"));
  else if (nivel === "conjunto") reach = await within(adsetReach(ctx, P.inicio, P.fim));
  else if (pai && st.adsets.some((x) => x.id === pai)) reach = await within(entityReach(ctx, pai, "ad", P.inicio, P.fim));

  const qual = await qualP;
  const qualMap = qual ? qual[nivel === "campanha" ? "campanha" : nivel === "conjunto" ? "conjunto" : "anuncio"] : null;
  const linhas: EntidadeLinha[] = [];
  const mk = (base: Omit<EntidadeLinha, "metricas" | "resultado"> & { campaignId: string }, s: Sums): EntidadeLinha => {
    const { campaignId, ...rest } = base;
    const info = infoOf(campaignId);
    const metricas = metricasLinha(s, info.tipo, reach?.get(base.id) ?? null);
    if (qualMap && info.tipo === "leads") Object.assign(metricas, qualRatios(s.spend, qualMap.get(base.id)));
    return { ...rest, resultado: info, metricas };
  };
  if (nivel === "campanha") {
    for (const c of st.campaigns) {
      const s = levelAgg.get(c.id) ?? emptySums();
      const status = mapStatus(c.effectiveStatus, c.stopTime);
      const orc = c.dailyBudget != null && c.dailyBudget > 0 ? { tipo: "diario" as const, valor: c.dailyBudget }
        : c.lifetimeBudget != null && c.lifetimeBudget > 0 ? { tipo: "total" as const, valor: c.lifetimeBudget }
          : { tipo: "no_conjunto" as const, valor: null };
      const sets = st.adsets.filter((x) => x.campaignId === c.id);
      linhas.push(mk({
        id: c.id, campaignId: c.id, nivel: "campanha", nome: c.name, status, status_meta: c.effectiveStatus, status_config: c.status, entregando: status === "ativo" && activeAdsets.has(c.id),
        orcamento: orc, aprendizado: sets.some((x) => x.learningStage === "FAIL") ? "limitado" : sets.some((x) => x.learningStage === "LEARNING") ? "aprendendo" : null,
        objetivo: c.objective, objetivo_label: objectiveLabel(c.objective), filhos: sets.length, problemas: problemsOf(c.issuesInfo),
        thumb: null, criativo_key: null,
      }, s));
    }
  } else if (nivel === "conjunto") {
    const c = pai ? campById.get(pai) : undefined;
    if (!c) return null;
    for (const a of st.adsets.filter((x) => x.campaignId === c.id)) {
      const s = levelAgg.get(a.id) ?? emptySums();
      const status = mapStatus(a.effectiveStatus, a.endTime);
      const cbo = (c.dailyBudget ?? 0) > 0 || (c.lifetimeBudget ?? 0) > 0;
      const orc = cbo ? { tipo: "na_campanha" as const, valor: null }
        : a.dailyBudget != null && a.dailyBudget > 0 ? { tipo: "diario" as const, valor: a.dailyBudget }
          : a.lifetimeBudget != null && a.lifetimeBudget > 0 ? { tipo: "total" as const, valor: a.lifetimeBudget } : null;
      const probs = problemsOf(a.issuesInfo);
      if (a.learningStage === "FAIL") probs.unshift("Aprendizado limitado: o conjunto não está gerando eventos suficientes para otimizar.");
      linhas.push(mk({
        id: a.id, campaignId: c.id, nivel: "conjunto", nome: a.name, status, status_meta: a.effectiveStatus, status_config: a.status, entregando: status === "ativo" && activeAds.has(a.id),
        orcamento: orc, aprendizado: mapLearning(a.learningStage), objetivo: c.objective, objetivo_label: objectiveLabel(c.objective),
        filhos: st.ads.filter((x) => x.adsetId === a.id).length, problemas: probs, thumb: null, criativo_key: null,
      }, s));
    }
  } else {
    const a = pai ? st.adsets.find((x) => x.id === pai) : undefined;
    if (!a) return null;
    const c = campById.get(a.campaignId);
    for (const ad of st.ads.filter((x) => x.adsetId === a.id)) {
      const s = levelAgg.get(ad.id) ?? emptySums();
      const status = mapStatus(ad.effectiveStatus);
      const cr = ad.creativeKey ? creativeByKey.get(ad.creativeKey) : undefined;
      linhas.push(mk({
        id: ad.id, campaignId: a.campaignId, nivel: "anuncio", nome: ad.name, status, status_meta: ad.effectiveStatus, status_config: ad.status, entregando: status === "ativo",
        orcamento: null, aprendizado: null, objetivo: c?.objective ?? null, objetivo_label: objectiveLabel(c?.objective ?? null), filhos: 0,
        problemas: problemsOf(ad.issuesInfo, ad.reviewFeedback),
        thumb: cr?.thumbPath ? thumbPath(ctx.clientId, ctx.conta, cr.key) : null, criativo_key: ad.creativeKey,
      }, s));
    }
  }
  const visible = linhas.filter((l) => filtro === "todos" || l.status === "ativo" || l.metricas.investimento > 0);
  visible.sort((x, z) => z.metricas.investimento - x.metricas.investimento || Number(z.status === "ativo") - Number(x.status === "ativo") || x.nome.localeCompare(z.nome));
  // Totais: investimento etc. de todas as linhas; resultados/custo só das linhas do tipo principal (nível campanha)
  const tot = emptySums();
  const totT = emptySums();
  for (const l of visible) {
    const s = levelAgg.get(l.id);
    if (!s) continue;
    addInto(tot, s);
    if (l.resultado.tipo === resultado.tipo) addInto(totT, s);
  }
  // Alcance dos totais = alcance do pai (não se soma alcance): conta, campanha ou conjunto. "ativos" mantém toda linha com investimento.
  let totReach: number | null = null;
  if (nivel === "campanha") totReach = (await within(periodReach(ctx, P.inicio, P.fim, "account")))?.get("conta") ?? null;
  else if (nivel === "conjunto" && pai && campById.has(pai)) totReach = (await within(periodReach(ctx, P.inicio, P.fim, "campaign")))?.get(pai) ?? null;
  else if (pai && st.adsets.some((x) => x.id === pai)) totReach = (await within(adsetReach(ctx, P.inicio, P.fim)))?.get(pai) ?? null;
  const totais: MetricasLinha = { ...metricasLinha(tot, resultado.tipo, totReach) };
  totais.resultados = resultsOf(totT, resultado.tipo);
  totais.custo = round(costPerResult(totT.spend, totais.resultados, resultado.tipo), 2);
  if (qualMap && resultado.tipo === "leads") {
    Object.assign(totais, qualRatios(totT.spend, sumCounts(visible.filter((l) => l.resultado.tipo === "leads").map((l) => qualMap.get(l.id)))));
  }
  if (resultado.tipo === "compras") {
    totais.receita = round(totT.purchaseValue, 2);
    totais.roas = round(ratio(totT.purchaseValue, totT.spend), 2);
  }
  return { periodo: P, linhas: visible, totais };
}

// ==========================================
// Públicos
// ==========================================
const PLATFORM: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", audience_network: "Audience Network", messenger: "Messenger", threads: "Threads", whatsapp: "WhatsApp" };
const POSITION: Record<string, string> = {
  feed: "Feed", story: "Stories", facebook_stories: "Stories", instagram_stories: "Stories", reels: "Reels", instagram_reels: "Reels", facebook_reels: "Reels",
  facebook_reels_overlay: "Reels (sobreposição)", video_feeds: "Feed de vídeos", instream_video: "Vídeo in-stream", marketplace: "Marketplace",
  right_hand_column: "Coluna da direita", search: "Pesquisa", instagram_explore: "Explorar", instagram_explore_grid_home: "Explorar (início)",
  instagram_profile_feed: "Feed do perfil", messenger_inbox: "Caixa de entrada", messenger_stories: "Stories", an_classic: "Nativo/banner",
  rewarded_video: "Vídeo premiado", profile_feed: "Feed do perfil", notification: "Notificações", threads_feed: "Feed",
};
const GENDER: Record<string, string> = { male: "Homens", female: "Mulheres", unknown: "Não informado" };

function breakdownLabel(recorte: Recorte, keys: Record<string, string>): { chave: string; label: string } {
  if (recorte === "estado") {
    const r = keys.region ?? Object.values(keys)[0] ?? "";
    return { chave: r, label: r === "Unknown" || !r ? "Não informado" : r.replace(/^State of /, "").replace(/ \(state\)$/, "") };
  }
  if (recorte === "posicionamento") {
    const p = keys.publisher_platform ?? "";
    const pos = keys.platform_position ?? "";
    return { chave: `${p}|${pos}`, label: `${PLATFORM[p] ?? p} · ${POSITION[pos] ?? pos.replace(/_/g, " ")}` };
  }
  const age = keys.age ?? "";
  const g = keys.gender ?? "";
  return { chave: `${age}|${g}`, label: `${age === "Unknown" ? "Idade não informada" : age} · ${GENDER[g] ?? g}` };
}

export async function buildPublicos(ctx: TrafficCtx, key: TrafficPeriodKey, recorte: Recorte): Promise<PublicosResponse> {
  const P = resolvePeriodo(key);
  const today = todayBRT();
  const [account, st] = await Promise.all([repo.getAccount(ctx.clientId, ctx.conta), loadStructure(ctx)]);
  const metas = resolveMetas(account?.settings, ctx.client);
  const { agg: campAgg } = await aggregate(ctx, P.inicio, P.fim < today ? P.fim : addDays(today, -1), "campaignId", null, today);
  const types = classify(st, campAgg);
  const resultado = primaryOf(st, types, campAgg, metas.tipo_resultado);
  const T = resultado.tipo;
  const rows = await fetchBreakdown(ctx.clientId, ctx.conta, recorte, P.inicio, P.fim);
  const totSpend = rows.reduce((a, r) => a + r.spend, 0);
  const totRes = rows.reduce((a, r) => a + resultsOf(r as Partial<Sums>, T), 0);
  const linhas: PublicoLinha[] = rows.map((r) => {
    const res = resultsOf(r as Partial<Sums>, T);
    const { chave, label } = breakdownLabel(recorte, r.keys);
    return {
      chave, label, investimento: round(r.spend, 2)!, resultados: res, custo: round(costPerResult(r.spend, res, T), 2), impressoes: r.impressions,
      ctr: round(pct(r.inlineLinkClicks, r.impressions), 2), pct_investimento: totSpend > 0 ? round((r.spend / totSpend) * 100, 1)! : 0,
      pct_resultados: totRes > 0 ? round((res / totRes) * 100, 1) : null,
    };
  }).sort((a, b) => b.investimento - a.investimento);
  return {
    periodo: P, resultado, recorte, linhas,
    nota: `Investimento e ${resultado.label.toLowerCase()} são da conta inteira. O alcance não é somado entre recortes, porque a mesma pessoa aparece em vários.`,
    atualizado_em: null,
  };
}

// ==========================================
// Status
// ==========================================
const JOB_LABEL: Record<string, string> = {
  conta: "Situação da conta", estrutura: "Campanhas, conjuntos e anúncios", insights: "Métricas diárias (últimos 28 dias, que a Meta ainda corrige)",
  criativos: "Criativos e miniaturas", leads: "Leads dos formulários", backfill: "Histórico inicial (90 dias)", publicos: "Públicos",
};

/** Próxima execução prevista pelo agendador (§3.2). */
export function nextRun(job: string, lastRunAt: string | null, nowMs: number = Date.now()): string | null {
  if (process.env.TRAFFIC_SYNC_DISABLED === "1" || job === "backfill" || job === "publicos") return null;
  const now = brtNow(nowMs);
  if (job !== "leads") {
    // daily run from 01:30 BRT (insights, estrutura, conta, criativos; leads also get a full pass)
    let d = now.date;
    if (now.hour > 1 || (now.hour === 1 && now.minute >= 30)) d = addDays(d, 1);
    return new Date(Date.parse(`${d}T01:30:00-03:00`)).toISOString();
  }
  const step = leadsEveryMs(new Date(nowMs));
  const base = lastRunAt ? Date.parse(lastRunAt) + step : nowMs;
  return new Date(Math.max(base, nowMs)).toISOString();
}

function usagePct(u: unknown): number | null {
  let best: number | null = null;
  const walk = (o: unknown, depth: number) => {
    if (depth > 4 || o == null) return;
    if (Array.isArray(o)) return o.forEach((x) => walk(x, depth + 1));
    if (typeof o === "object") {
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        if (typeof v === "number" && /pct|call_count|total_cputime|total_time/.test(k)) best = Math.max(best ?? 0, v);
        else walk(v, depth + 1);
      }
    }
  };
  walk(u, 0);
  return best;
}

export async function buildStatus(ctx: TrafficCtx): Promise<StatusResponse> {
  const [account, sync, pages] = await Promise.all([
    repo.getAccount(ctx.clientId, ctx.conta),
    getAdsSyncStatus(ctx.clientId, ctx.conta),
    repo.countLeadsByPage(ctx.clientId, ctx.conta),
  ]);
  // page names come from lead forms; pages without forms get the name from me/accounts (cached 50 min)
  const pageNames = pages.some((p) => !p.pageName)
    ? new Map((await within(listManagedPages(ctx.clientId)).catch(() => null) ?? []).map((p) => [p.id, p.name]))
    : new Map<string, string | null>();
  const u = lastUsage(ctx.clientId);
  const cap = account?.spendCap ?? null;
  const spent = account?.amountSpent ?? null;
  const jobs: AdsJob[] = ["conta", "estrutura", "insights", "criativos", "leads", "backfill"];
  const byJob = new Map(sync.jobs.map((j) => [j.job, j]));
  return {
    conta: {
      id: ctx.conta, nome: account?.name ?? null, status: account?.accountStatus ?? null, status_label: accountStatusLabel(account?.accountStatus ?? null),
      motivo_bloqueio: account?.disableReason ? DISABLE_REASON_LABEL[account.disableReason] ?? `Motivo ${account.disableReason}` : null,
      limite_gasto: cap, gasto_total: spent,
      restante_pct: cap != null && cap > 0 && spent != null ? round(Math.max(0, ((cap - spent) / cap) * 100), 1) : null,
      moeda: account?.currency ?? null,
    },
    token: { valido: ctx.client.metaTokenOk, mensagem: ctx.client.metaTokenOk ? null : "Token do Meta ausente ou inválido. Reconecte o Meta no cadastro do cliente." },
    sync: {
      rodando: sync.running || isAdsSyncRunning(ctx.clientId, ctx.conta),
      ultima_ok: sync.lastOkAt,
      ultimo_erro: sync.lastError ? { em: sync.lastError.at, job: sync.lastError.job, mensagem: safeMessage(sync.lastError.message) } : null,
      rotinas: jobs.map((j) => {
        const r = byJob.get(j);
        return {
          job: j, label: JOB_LABEL[j] ?? j, ultima_execucao: r?.lastRunAt ?? null, status: r?.status ?? null, duracao_ms: r?.durationMs ?? null,
          linhas: r?.rows ?? null, mensagem: r?.message ? safeMessage(r.message) : null, proxima: nextRun(j, r?.lastRunAt ?? null),
        };
      }),
    },
    cobertura: { primeiro_dia: sync.coverage.firstDay, ultimo_dia: sync.coverage.lastDay, dias: sync.coverage.days, lacunas: groupGaps(sync.coverage.missingDays) },
    paginas: pages.map((p) => ({ id: p.pageId, nome: p.pageName ?? pageNames.get(p.pageId) ?? null, formularios: p.forms, leads_meta: p.leadsMeta, leads_baixados: p.leadsBaixados })),
    uso_api: u ? { conta_pct: usagePct(u.account), app_pct: usagePct(u.app), em: u.at } : null,
  };
}

// ==========================================
// Contas
// ==========================================
export async function contaInfo(clientId: string, conta: string, nomeCadastro: string | null): Promise<{ account: AdsAccountRow | null; sync: AdsSyncStatus | null; nome: string }> {
  const [account, sync] = await Promise.all([
    repo.getAccount(clientId, conta).catch(() => null),
    getAdsSyncStatus(clientId, conta).catch(() => null),
  ]);
  return { account, sync, nome: account?.name ?? nomeCadastro ?? conta };
}

export { fmtDate, daysInMonth, dowOf };
