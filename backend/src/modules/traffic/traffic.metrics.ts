/**
 * Funções puras do painel de tráfego pago: períodos (BRT), tipo de resultado,
 * somas e razões (sempre razão das somas), faixa de Poisson, decomposição do custo,
 * ritmo, Wilson e fadiga. Sem prisma, sem repo, sem rede.
 */

import type {
  TrafficPeriodKey,
  TrafficPresetKey,
  CustomPeriodKey,
  ResultType,
  PeriodoDTO,
  Metric,
  ResultadoInfo,
  MetricasLinha,
  DecomposicaoDTO,
  RitmoDTO,
  LacunaDTO,
  EntityStatus,
  Aprendizado,
  FadigaStatus,
  MesTipoDTO,
} from "./traffic.types.js";

// ==========================================
// Datas (BRT = UTC−3 fixo)
// ==========================================
const TZ_OFFSET_MS = -3 * 3600_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function brtNow(nowMs: number = Date.now()): { date: string; hour: number; minute: number } {
  const d = new Date(nowMs + TZ_OFFSET_MS);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

export function todayBRT(nowMs: number = Date.now()): string {
  return brtNow(nowMs).date;
}

export function brtDate(iso: string): string {
  return new Date(Date.parse(iso) + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(d: string, n: number): string {
  const x = new Date(`${d}T12:00:00.000Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

/** b − a em dias. */
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
}

export function isValidDate(d: unknown): d is string {
  if (typeof d !== "string" || !DATE_RE.test(d)) return false;
  const t = Date.parse(`${d}T12:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
}

export function daysInMonth(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0, 12)).getUTCDate();
}

export function lastDayOfMonth(ym: string): string {
  return `${ym}-${String(daysInMonth(ym)).padStart(2, "0")}`;
}

export function prevMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function fmtDate(d: string): string {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
}

export function rangeLabel(from: string, to: string): string {
  return from === to ? fmtDate(from) : `${fmtDate(from)} a ${fmtDate(to)}`;
}

/** Dia da semana BRT de uma data YYYY-MM-DD, 0 = domingo. */
export function dowOf(d: string): number {
  return new Date(`${d}T12:00:00Z`).getUTCDay();
}

// ==========================================
// Períodos
// ==========================================
export const PERIOD_KEYS: readonly TrafficPresetKey[] = ["hoje", "ontem", "7d", "14d", "30d", "este_mes", "mes_passado", "90d"];

/** Recorte de mês qualquer: `mes:AAAA-MM` (relatório do mês). */
export const MES_KEY_RE = /^mes:(\d{4})-(0[1-9]|1[0-2])$/;

/** Maior intervalo aceito num período personalizado (dias). */
export const CUSTOM_MAX_DAYS = 731;

/** "AAAA-MM-DD~AAAA-MM-DD" → {inicio, fim} quando bem formado (não checa limites de hoje). */
export function parseCustomPeriod(x: unknown): { inicio: string; fim: string } | null {
  if (typeof x !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})$/.exec(x);
  if (!m || !isValidDate(m[1]) || !isValidDate(m[2]) || m[1] > m[2]) return null;
  return { inicio: m[1], fim: m[2] };
}

export function isCustomPeriod(x: unknown): x is CustomPeriodKey {
  return parseCustomPeriod(x) !== null;
}

/**
 * Chave de período válida: um dos atalhos, um `mes:AAAA-MM`, ou um personalizado que não termina
 * depois de hoje (BRT) e tem no máximo CUSTOM_MAX_DAYS dias.
 */
export function isPeriodKey(x: unknown, nowMs: number = Date.now()): x is TrafficPeriodKey {
  if (typeof x !== "string") return false;
  if ((PERIOD_KEYS as readonly string[]).includes(x) || MES_KEY_RE.test(x)) return true;
  const c = parseCustomPeriod(x);
  return !!c && c.fim <= todayBRT(nowMs) && diffDays(c.inicio, c.fim) + 1 <= CUSTOM_MAX_DAYS;
}

const ROLLING: Partial<Record<TrafficPresetKey, number>> = { "7d": 7, "14d": 14, "30d": 30, "90d": 90 };
const ROLLING_LABEL: Partial<Record<TrafficPresetKey, string>> = { "7d": "Últimos 7 dias", "14d": "Últimos 14 dias", "30d": "Últimos 30 dias", "90d": "Últimos 90 dias" };

/** Janela móvel (7d/14d/30d/90d)? */
export function isRollingPeriod(key: TrafficPeriodKey): boolean {
  return ROLLING[key as TrafficPresetKey] !== undefined;
}

/**
 * Período da lista de LEADS (aba Leads, CSV, funil). Igual a resolvePeriodo, mas as
 * janelas móveis vão até HOJE (BRT): lead chega o dia todo e quem atende quer ver o
 * de hoje. Métricas/insights continuam terminando ontem (convenção da Meta).
 */
export function resolveLeadsPeriodo(key: TrafficPeriodKey, nowMs: number = Date.now()): { inicio: string; fim: string; inclui_hoje: boolean } {
  const P = resolvePeriodo(key, nowMs);
  if (!isRollingPeriod(key)) return { inicio: P.inicio, fim: P.fim, inclui_hoje: P.inclui_hoje };
  return { inicio: P.inicio, fim: brtNow(nowMs).date, inclui_hoje: true };
}

/**
 * Resolve o período. Janelas móveis terminam ONTEM; só 'hoje' e 'este_mes' incluem hoje (ao vivo).
 * Comparação = janela de mesmo tamanho imediatamente anterior; 'hoje' compara com ontem até a mesma hora;
 * 'mes_passado' compara com o mês anterior a ele (mês civil inteiro).
 */
export function resolvePeriodo(key: TrafficPeriodKey, nowMs: number = Date.now()): PeriodoDTO {
  const now = brtNow(nowMs);
  const t = now.date;
  const y = addDays(t, -1);
  const mk = (inicio: string, fim: string, label: string, comp: { inicio: string; fim: string; label: string } | null, inclui_hoje: boolean, hora_corte: number | null): PeriodoDTO =>
    ({ key, inicio, fim, label, comparacao: comp, inclui_hoje, hora_corte });
  const before = (inicio: string, fim: string) => {
    const len = diffDays(inicio, fim) + 1;
    const cf = addDays(inicio, -1);
    const ci = addDays(cf, -(len - 1));
    return { inicio: ci, fim: cf, label: rangeLabel(ci, cf) };
  };
  const mesKey = MES_KEY_RE.test(key) ? key.slice(4) : null;
  if (mesKey) {
    const atual = t.slice(0, 7);
    if (mesKey === atual) return resolvePeriodo("este_mes", nowMs);
    const ini = `${mesKey}-01`;
    const fim = lastDayOfMonth(mesKey);
    const pm = prevMonth(mesKey);
    const comp = { inicio: `${pm}-01`, fim: lastDayOfMonth(pm), label: rangeLabel(`${pm}-01`, lastDayOfMonth(pm)) };
    // Mês futuro: janela vazia (inicio > hoje), sem dados
    return mk(ini, fim, `Mês ${mesKey.slice(5)}/${mesKey.slice(0, 4)} (${rangeLabel(ini, fim)})`, comp, false, null);
  }
  const custom = parseCustomPeriod(key);
  if (custom) {
    const { inicio: ini, fim } = custom;
    const label = `Personalizado (${rangeLabel(ini, fim)})`;
    if (fim < t) return mk(ini, fim, label, before(ini, fim), false, null);
    // Só hoje: igual a 'hoje' (compara com ontem até a mesma hora)
    if (ini === t) return mk(t, t, label, { inicio: y, fim: y, label: `Ontem até ${now.hour}h` }, true, now.hour);
    // Termina hoje: como 'este_mes', a variação compara início..ontem (dias completos) com a janela anterior
    const b = before(ini, y);
    return mk(ini, t, label, { ...b, label: `${b.label} (variação até ontem; hoje fica fora da comparação)` }, true, null);
  }
  switch (key) {
    case "hoje":
      return mk(t, t, `Hoje (${fmtDate(t)})`, { inicio: y, fim: y, label: `Ontem até ${now.hour}h` }, true, now.hour);
    case "ontem":
      return mk(y, y, `Ontem (${fmtDate(y)})`, before(y, y), false, null);
    case "este_mes": {
      const ini = `${t.slice(0, 7)}-01`;
      const label = `Este mês (${rangeLabel(ini, t)})`;
      // Dia 1: só hoje (parcial) → compara com ontem até a mesma hora, como 'hoje'
      if (ini === t) return mk(ini, t, label, { inicio: y, fim: y, label: `Ontem até ${now.hour}h` }, true, now.hour);
      // Demais dias: a variação compara 1º..ontem (dias completos) com os mesmos N−1 dias antes do dia 1º
      const b = before(ini, y);
      return mk(ini, t, label, { ...b, label: `${b.label} (variação até ontem; hoje fica fora da comparação)` }, true, null);
    }
    case "mes_passado": {
      const pm = prevMonth(t.slice(0, 7));
      const ppm = prevMonth(pm);
      const ini = `${pm}-01`;
      const fim = lastDayOfMonth(pm);
      return mk(ini, fim, `Mês passado (${rangeLabel(ini, fim)})`, { inicio: `${ppm}-01`, fim: lastDayOfMonth(ppm), label: rangeLabel(`${ppm}-01`, lastDayOfMonth(ppm)) }, false, null);
    }
    default: {
      const k = key as TrafficPresetKey;
      const n = ROLLING[k]!;
      const ini = addDays(y, -(n - 1));
      return mk(ini, y, `${ROLLING_LABEL[k]} (${rangeLabel(ini, y)})`, before(ini, y), false, null);
    }
  }
}

export function periodDays(p: { inicio: string; fim: string }): number {
  return diffDays(p.inicio, p.fim) + 1;
}

// ==========================================
// Somas
// ==========================================
export interface Sums {
  spend: number; impressions: number; reach: number; clicks: number; inlineLinkClicks: number;
  leads: number; leadsForm: number; leadsSite: number; messages: number; purchases: number; purchaseValue: number;
  registrations: number; landingPageViews: number; video3s: number; thruplays: number;
  videoP25: number; videoP50: number; videoP75: number; videoP100: number; videoPlays: number;
}
export const SUM_FIELDS: ReadonlyArray<keyof Sums> = [
  "spend", "impressions", "reach", "clicks", "inlineLinkClicks", "leads", "leadsForm", "leadsSite", "messages", "purchases",
  "purchaseValue", "registrations", "landingPageViews", "video3s", "thruplays", "videoP25", "videoP50", "videoP75", "videoP100", "videoPlays",
];

export function emptySums(): Sums {
  const s = {} as Sums;
  for (const f of SUM_FIELDS) s[f] = 0;
  return s;
}

export function addInto(acc: Sums, r: Partial<Sums>): Sums {
  for (const f of SUM_FIELDS) {
    const v = r[f];
    if (typeof v === "number" && Number.isFinite(v)) acc[f] += v;
  }
  return acc;
}

export function sumAll(rows: Iterable<Partial<Sums>>): Sums {
  const acc = emptySums();
  for (const r of rows) addInto(acc, r);
  return acc;
}

/** Divisão segura: null quando o denominador é 0/ausente. */
export function ratio(num: number | null | undefined, den: number | null | undefined): number | null {
  if (num == null || den == null || !Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

export function round(v: number | null, digits = 2): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

// ==========================================
// Tipo de resultado
// ==========================================
export const RESULT_TYPES: readonly ResultType[] = ["leads", "mensagens", "compras", "cadastros", "cliques", "alcance"];

export function isResultType(x: unknown): x is ResultType {
  return typeof x === "string" && (RESULT_TYPES as readonly string[]).includes(x);
}

const RESULT_LABELS: Record<ResultType, { label: string; label_singular: string; custo_label: string }> = {
  leads: { label: "Leads", label_singular: "lead", custo_label: "CPL" },
  mensagens: { label: "Conversas", label_singular: "conversa", custo_label: "Custo por conversa" },
  compras: { label: "Compras", label_singular: "compra", custo_label: "Custo por compra" },
  cadastros: { label: "Cadastros", label_singular: "cadastro", custo_label: "Custo por cadastro" },
  cliques: { label: "Cliques no link", label_singular: "clique", custo_label: "CPC" },
  // reconhecimento/alcance: o resultado da Meta é o alcance; o custo é por mil pessoas alcançadas
  alcance: { label: "Alcance", label_singular: "pessoa alcançada", custo_label: "Custo por mil alcançadas" },
};

/** Multiplicador do custo por resultado: alcance é custo por MIL pessoas alcançadas (como no Gerenciador). */
export function costScale(tipo: ResultType): number {
  return tipo === "alcance" ? 1000 : 1;
}

/** Custo por resultado (null sem resultados); alcance em custo por mil. */
export function costPerResult(spend: number | null | undefined, results: number | null | undefined, tipo: ResultType): number | null {
  const r = ratio(spend, results);
  return r == null ? null : r * costScale(tipo);
}

export function resultadoInfo(tipo: ResultType, auto: boolean, motivo: string): ResultadoInfo {
  return { tipo, ...RESULT_LABELS[tipo], auto, motivo };
}

export function resultsOf(s: Partial<Sums>, tipo: ResultType): number {
  switch (tipo) {
    case "leads": return s.leads ?? 0;
    case "mensagens": return s.messages ?? 0;
    case "compras": return s.purchases ?? 0;
    case "cadastros": return s.registrations ?? 0;
    case "cliques": return s.inlineLinkClicks ?? 0;
    // soma de alcances: exato num dia; em vários dias/entidades é a soma (o alcance único vem da Meta quando disponível)
    case "alcance": return s.reach ?? 0;
  }
}

const LEAD_OBJ = new Set(["OUTCOME_LEADS", "LEAD_GENERATION"]);
const SALES_OBJ = new Set(["OUTCOME_SALES", "CONVERSIONS", "PRODUCT_CATALOG_SALES"]);
const TRAFFIC_OBJ = new Set(["OUTCOME_TRAFFIC", "LINK_CLICKS"]);
const ENGAGEMENT_OBJ = new Set(["OUTCOME_ENGAGEMENT", "POST_ENGAGEMENT", "PAGE_LIKES", "EVENT_RESPONSES", "VIDEO_VIEWS"]);
const MESSAGE_GOALS = new Set(["CONVERSATIONS"]);

/**
 * Tipo de resultado de uma campanha (§4.1). `totals` = somas da campanha (período) para decidir
 * vendas → compras/cadastros/leads; `adsetGoals` = optimization_goal dos conjuntos.
 */
export function campaignResultType(objective: string | null, adsetGoals: Array<string | null>, totals: Partial<Sums> | null): ResultType {
  const obj = (objective ?? "").toUpperCase();
  const goals = adsetGoals.filter((g): g is string => !!g).map((g) => g.toUpperCase());
  const anyConv = goals.some((g) => MESSAGE_GOALS.has(g));
  const allConv = goals.length > 0 && goals.every((g) => MESSAGE_GOALS.has(g));
  if (obj === "MESSAGES") return "mensagens";
  if (LEAD_OBJ.has(obj)) return allConv ? "mensagens" : "leads";
  if (SALES_OBJ.has(obj)) {
    if ((totals?.purchases ?? 0) > 0) return "compras";
    if ((totals?.registrations ?? 0) > 0) return "cadastros";
    if ((totals?.leadsSite ?? 0) > 0 || (totals?.leads ?? 0) > 0) return "leads";
    return "compras";
  }
  if (TRAFFIC_OBJ.has(obj)) return allConv ? "mensagens" : "cliques";
  if (ENGAGEMENT_OBJ.has(obj)) return anyConv ? "mensagens" : "cliques";
  if (obj === "OUTCOME_AWARENESS" || obj === "BRAND_AWARENESS" || obj === "REACH") return "alcance";
  return anyConv ? "mensagens" : "cliques";
}

const OBJECTIVE_LABELS: Record<string, string> = {
  OUTCOME_LEADS: "Leads", LEAD_GENERATION: "Geração de cadastros", OUTCOME_SALES: "Vendas", CONVERSIONS: "Conversões",
  PRODUCT_CATALOG_SALES: "Vendas do catálogo", OUTCOME_TRAFFIC: "Tráfego", LINK_CLICKS: "Cliques no link",
  OUTCOME_ENGAGEMENT: "Engajamento", POST_ENGAGEMENT: "Engajamento com a publicação", PAGE_LIKES: "Curtidas na página",
  EVENT_RESPONSES: "Respostas ao evento", VIDEO_VIEWS: "Visualizações do vídeo", MESSAGES: "Mensagens",
  OUTCOME_AWARENESS: "Reconhecimento", BRAND_AWARENESS: "Reconhecimento da marca", REACH: "Alcance",
  OUTCOME_APP_PROMOTION: "Promoção do app", APP_INSTALLS: "Instalações do app", STORE_VISITS: "Visitas ao estabelecimento",
};

export function objectiveLabel(obj: string | null): string | null {
  if (!obj) return null;
  return OBJECTIVE_LABELS[obj.toUpperCase()] ?? obj;
}

export function isAwarenessObjective(obj: string | null): boolean {
  const o = (obj ?? "").toUpperCase();
  return o === "OUTCOME_AWARENESS" || o === "BRAND_AWARENESS" || o === "REACH";
}

/**
 * Tipo principal da conta: o tipo com mais investimento no período. `forced` (configuração) vence.
 */
export function primaryResultType(
  byCampaign: Array<{ tipo: ResultType; spend: number; ativo: boolean }>,
  forced: ResultType | "auto" | null | undefined,
): ResultadoInfo {
  if (forced && forced !== "auto" && isResultType(forced)) {
    return resultadoInfo(forced, false, `Definido nas metas (painel de Tráfego ou cadastro do cliente): ${RESULT_LABELS[forced].label.toLowerCase()}.`);
  }
  const spendBy = new Map<ResultType, number>();
  for (const c of byCampaign) spendBy.set(c.tipo, (spendBy.get(c.tipo) ?? 0) + (c.spend > 0 ? c.spend : 0));
  const total = [...spendBy.values()].reduce((a, b) => a + b, 0);
  if (total > 0) {
    let best: ResultType = "leads";
    let bestV = -1;
    for (const t of RESULT_TYPES) {
      const v = spendBy.get(t) ?? 0;
      if (v > bestV) { best = t; bestV = v; }
    }
    const pct = Math.round((bestV / total) * 100);
    return resultadoInfo(best, true, `Automático: campanhas de ${RESULT_LABELS[best].label.toLowerCase()} receberam a maior parte do investimento do período (${pct}%).`);
  }
  // Sem investimento: maioria das campanhas ativas
  const countBy = new Map<ResultType, number>();
  for (const c of byCampaign) if (c.ativo) countBy.set(c.tipo, (countBy.get(c.tipo) ?? 0) + 1);
  let best: ResultType | null = null;
  let bestN = 0;
  for (const t of RESULT_TYPES) {
    const n = countBy.get(t) ?? 0;
    if (n > bestN) { best = t; bestN = n; }
  }
  if (best) return resultadoInfo(best, true, `Automático: sem investimento no período; a maioria das campanhas ativas é de ${RESULT_LABELS[best].label.toLowerCase()}.`);
  return resultadoInfo("leads", true, "Automático: sem investimento nem campanhas ativas; usando leads como padrão.");
}

// ==========================================
// Métricas
// ==========================================
export function metric(valor: number | null, anterior: number | null, melhor: Metric["melhor"], digits = 2): Metric {
  const v = round(valor, digits);
  const a = round(anterior, digits);
  const variacao = valor != null && anterior != null && anterior !== 0 ? round(((valor - anterior) / Math.abs(anterior)) * 100, 1) : null;
  return { valor: v, anterior: a, variacao_pct: variacao, melhor };
}

/**
 * Linha de métricas de uma entidade. `reach` (alcance do período, não somável) vem à parte; null se desconhecido.
 */
export function metricasLinha(s: Sums, tipo: ResultType, reach: number | null): MetricasLinha {
  // alcance: o alcance único da linha (Meta), quando disponível, em vez da soma diária
  const resultados = tipo === "alcance" && reach != null ? reach : resultsOf(s, tipo);
  const receita = tipo === "compras" ? s.purchaseValue : null;
  return {
    investimento: round(s.spend, 2)!,
    resultados,
    custo: round(costPerResult(s.spend, resultados, tipo), 2),
    impressoes: s.impressions,
    alcance: reach,
    frequencia: reach != null ? round(ratio(s.impressions, reach), 2) : null,
    cliques_link: s.inlineLinkClicks,
    ctr: round(pct(s.inlineLinkClicks, s.impressions), 2),
    cpc: round(ratio(s.spend, s.inlineLinkClicks), 2),
    cpm: round(cpmOf(s.spend, s.impressions), 2),
    receita: receita != null ? round(receita, 2) : null,
    roas: receita != null ? round(ratio(receita, s.spend), 2) : null,
  };
}

/** num ÷ den × 100 (porcentagem). */
export function pct(num: number, den: number): number | null {
  const r = ratio(num, den);
  return r == null ? null : r * 100;
}

export function cpmOf(spend: number, impressions: number): number | null {
  const r = ratio(spend, impressions);
  return r == null ? null : r * 1000;
}

// ==========================================
// Estatística: gama incompleta, qui-quadrado, Poisson, Wilson
// ==========================================
const LANCZOS = [
  676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

export function lnGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const xx = x - 1;
  let a = 0.99999999999980993;
  const t = xx + 7.5;
  for (let i = 0; i < 8; i++) a += LANCZOS[i] / (xx + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (xx + 0.5) * Math.log(t) - t + Math.log(a);
}

/** P(a, x): gama incompleta inferior regularizada. */
export function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  if (!Number.isFinite(x)) return 1;
  const lnPre = -x + a * Math.log(x) - lnGamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let del = sum;
    let ap = a;
    for (let n = 0; n < 1000; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break;
    }
    return Math.min(1, sum * Math.exp(lnPre));
  }
  // Fração contínua (Lentz) para Q(a, x)
  const FPMIN = 1e-300;
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.max(0, 1 - Math.exp(lnPre) * h);
}

/** Inverso de P(a, ·): x tal que P(a, x) = p. Bisseção com passos de Newton. */
export function gammaPInv(p: number, a: number): number {
  if (!(a > 0)) throw new Error("gammaPInv: a deve ser > 0");
  if (p <= 0) return 0;
  if (p >= 1) return Infinity;
  let lo = 0;
  let hi = Math.max(1, a);
  while (gammaP(a, hi) < p) hi *= 2;
  let x = (lo + hi) / 2;
  const lnGa = lnGamma(a);
  for (let i = 0; i < 200; i++) {
    const f = gammaP(a, x) - p;
    if (Math.abs(f) < 1e-13) break;
    if (f < 0) lo = x; else hi = x;
    // Newton: dP/dx = x^(a-1) e^-x / Γ(a)
    const dens = Math.exp((a - 1) * Math.log(x) - x - lnGa);
    let nx = dens > 0 ? x - f / dens : NaN;
    if (!(nx > lo && nx < hi)) nx = (lo + hi) / 2;
    if (Math.abs(nx - x) < 1e-12 * Math.max(1, x)) { x = nx; break; }
    x = nx;
  }
  return x;
}

/** Quantil da qui-quadrado com k graus de liberdade. */
export function chi2Quantile(p: number, k: number): number {
  return 2 * gammaPInv(p, k / 2);
}

/** Intervalo exato (Garwood) de Poisson para a contagem n, confiança `conf` (ex.: 0.8). */
export function poissonInterval(n: number, conf: number): { lower: number; upper: number } {
  const alpha = 1 - conf;
  const lower = n <= 0 ? 0 : chi2Quantile(alpha / 2, 2 * n) / 2;
  const upper = chi2Quantile(1 - alpha / 2, 2 * n + 2) / 2;
  return { lower, upper };
}

/** Faixa do custo por resultado de 7 dias: spend/upper .. spend/lower (Poisson 80%). */
export function costBand(spend7: number, results7: number, conf = 0.8): { min: number; max: number } | null {
  if (!(results7 > 0) || !(spend7 > 0)) return null;
  const { lower, upper } = poissonInterval(results7, conf);
  if (!(lower > 0)) return null;
  return { min: round(spend7 / upper, 2)!, max: round(spend7 / lower, 2)! };
}

const Z90 = 1.6448536269514722;

/** Intervalo de Wilson para proporção (conf. 90% por padrão). */
export function wilson(successes: number, n: number, z: number = Z90): { p: number; lower: number; upper: number } | null {
  if (!(n > 0)) return null;
  const p = Math.min(1, Math.max(0, successes / n));
  const z2 = z * z;
  const den = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / den;
  return { p, lower: Math.max(0, center - half), upper: Math.min(1, center + half) };
}

// ==========================================
// Série diária com faixa
// ==========================================
export interface DayInput { date: string; spendTotal: number; spendTipo: number; results: number; parcial: boolean }

/**
 * Para cada dia em [inicio, fim] presente em `days` (mapa por data), calcula a faixa dos 7 dias
 * terminando no dia (inclui até 6 dias antes do período, se fornecidos).
 */
export function buildDaily(
  days: Map<string, DayInput>,
  inicio: string,
  fim: string,
  skip: Set<string>,
  tipo: ResultType = "leads",
): Array<{ data: string; investimento: number; resultados: number; custo: number | null; faixa: { min: number; max: number } | null; parcial: boolean }> {
  const out = [];
  for (const d of eachDay(inicio, fim)) {
    if (skip.has(d)) continue;
    const cur = days.get(d);
    if (!cur) continue;
    let s7 = 0;
    let r7 = 0;
    for (let i = 0; i < 7; i++) {
      const x = days.get(addDays(d, -i));
      if (x) { s7 += x.spendTipo; r7 += x.results; }
    }
    out.push({
      data: d,
      investimento: round(cur.spendTotal, 2)!,
      resultados: cur.results,
      custo: round(costPerResult(cur.spendTipo, cur.results, tipo), 2),
      faixa: scaleBand(costBand(s7, r7), costScale(tipo)),
      parcial: cur.parcial,
    });
  }
  return out;
}

function scaleBand(b: { min: number; max: number } | null, k: number): { min: number; max: number } | null {
  return b && k !== 1 ? { min: round(b.min * k, 2)!, max: round(b.max * k, 2)! } : b;
}

// ==========================================
// Decomposição do custo por resultado
// ==========================================
export interface FunnelSums { spend: number; impressions: number; clicks: number; results: number }

const FACTOR_NAMES = { cpm: "o CPM", ctr: "a CTR", conversao: "a conversão" } as const;

function fmtNum(v: number, digits: number): string {
  return new Intl.NumberFormat("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
}
function fmtMoney(v: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
}

/**
 * custo = CPM ÷ (1000 × CTR × conversão), conversão = resultados ÷ cliques no link.
 * Contribuição: termo assinado de cada fator no log da variação do custo (CPM +, CTR −, conversão −),
 * normalizado para que a soma dos valores absolutos seja 100.
 */
export function decompose(cur: FunnelSums, prev: FunnelSums, info: ResultadoInfo): DecomposicaoDTO | null {
  const part = (s: FunnelSums) => ({
    custo: costPerResult(s.spend, s.results, info.tipo),
    cpm: cpmOf(s.spend, s.impressions),
    ctr: ratio(s.clicks, s.impressions),
    conversao: ratio(s.results, s.clicks),
  });
  const a = part(cur);
  const b = part(prev);
  const view = (x: ReturnType<typeof part>) => ({
    custo: round(x.custo, 2),
    cpm: round(x.cpm, 2),
    ctr: x.ctr != null ? round(x.ctr * 100, 2) : null,
    conversao: x.conversao != null ? round(x.conversao * 100, 2) : null,
  });
  const atual = view(a);
  const anterior = view(b);
  const complete = [a.custo, a.cpm, a.ctr, a.conversao, b.custo, b.cpm, b.ctr, b.conversao].every((v) => v != null && v > 0);
  const lbl = info.custo_label;
  if (info.tipo === "alcance") {
    // o resultado (alcance) não passa por clique: CTR e conversão não explicam o custo
    return { atual, anterior, contribuicao: null, principal: null, texto: `A decomposição em CPM, CTR e conversão não se aplica ao alcance: o ${lbl} depende do CPM e da frequência.` };
  }
  if (!complete) {
    return { atual, anterior, contribuicao: null, principal: null, texto: `Sem dados suficientes nos dois períodos para decompor o ${lbl}.` };
  }
  const tCpm = Math.log(a.cpm! / b.cpm!);
  const tCtr = -Math.log(a.ctr! / b.ctr!);
  const tConv = -Math.log(a.conversao! / b.conversao!);
  const totalLog = Math.log(a.custo! / b.custo!);
  const absSum = Math.abs(tCpm) + Math.abs(tCtr) + Math.abs(tConv);
  const varPct = (a.custo! / b.custo! - 1) * 100;
  if (absSum < 1e-9 || Math.abs(totalLog) < 1e-9) {
    return { atual, anterior, contribuicao: absSum < 1e-9 ? null : { cpm: round((tCpm / absSum) * 100, 1)!, ctr: round((tCtr / absSum) * 100, 1)!, conversao: round((tConv / absSum) * 100, 1)! }, principal: null, texto: `O ${lbl} ficou estável (${fmtMoney(a.custo!)}).` };
  }
  const contribuicao = { cpm: round((tCpm / absSum) * 100, 1)!, ctr: round((tCtr / absSum) * 100, 1)!, conversao: round((tConv / absSum) * 100, 1)! };
  const up = totalLog > 0;
  const terms: Array<["cpm" | "ctr" | "conversao", number]> = [["cpm", tCpm], ["ctr", tCtr], ["conversao", tConv]];
  // Principal: o fator que mais empurrou na direção da variação
  const sameDir = terms.filter(([, v]) => (up ? v > 0 : v < 0)).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
  const principal = sameDir.length ? sameDir[0][0] : null;
  const verbo = up ? "subiu" : "caiu";
  let texto = `O ${lbl} ${verbo} ${fmtNum(Math.abs(varPct), 0)}% (de ${fmtMoney(b.custo!)} para ${fmtMoney(a.custo!)})`;
  if (principal) {
    const desc = (() => {
      if (principal === "cpm") return `${FACTOR_NAMES.cpm} ${a.cpm! > b.cpm! ? "subiu" : "caiu"} (de ${fmtMoney(b.cpm!)} para ${fmtMoney(a.cpm!)})`;
      if (principal === "ctr") return `${FACTOR_NAMES.ctr} ${a.ctr! > b.ctr! ? "subiu" : "caiu"} (de ${fmtNum(b.ctr! * 100, 2)}% para ${fmtNum(a.ctr! * 100, 2)}%)`;
      const nome = info.tipo === "leads" ? "a conversão do clique em lead" : `a conversão do clique em ${info.label_singular}`;
      return `${nome} ${a.conversao! > b.conversao! ? "subiu" : "caiu"} (de ${fmtNum(b.conversao! * 100, 1)}% para ${fmtNum(a.conversao! * 100, 1)}%)`;
    })();
    texto += `, principalmente porque ${desc}.`;
  } else texto += ".";
  return { atual, anterior, contribuicao, principal, texto };
}

// ==========================================
// Ritmo
// ==========================================
export function ritmo(gastoHoje: number, orcamento: number | null, hour: number, minute = 0): RitmoDTO {
  const pctDia = round(((hour + minute / 60) / 24) * 100, 1)!;
  const g = round(gastoHoje, 2)!;
  if (orcamento == null || !(orcamento > 0)) {
    return { gasto_hoje: g, orcamento_diario_ativo: null, pct_gasto: null, pct_dia_decorrido: pctDia, hora: hour, status: "sem_orcamento", texto: "Nenhuma campanha ou conjunto ativo com orçamento diário." };
  }
  const pctGasto = round((gastoHoje / orcamento) * 100, 1)!;
  const diff = pctGasto - pctDia;
  const status: RitmoDTO["status"] = Math.abs(diff) <= 15 ? "no_ritmo" : diff > 0 ? "adiantado" : "atrasado";
  const txt = `${fmtMoney(gastoHoje)} gastos de ${fmtMoney(orcamento)} de orçamento diário (${fmtNum(pctGasto, 0)}%), com ${fmtNum(pctDia, 0)}% do dia decorrido`;
  const fim = status === "no_ritmo" ? "no ritmo." : status === "adiantado" ? "gasto adiantado." : "entrega atrasada.";
  return { gasto_hoje: g, orcamento_diario_ativo: round(orcamento, 2), pct_gasto: pctGasto, pct_dia_decorrido: pctDia, hora: hour, status, texto: `${txt}: ${fim}` };
}

// ==========================================
// Lacunas
// ==========================================
export function groupGaps(days: string[], from?: string, to?: string): LacunaDTO[] {
  const sorted = [...new Set(days)].filter((d) => isValidDate(d) && (!from || d >= from) && (!to || d <= to)).sort();
  const out: LacunaDTO[] = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && addDays(last.fim, 1) === d) {
      last.fim = d;
      last.dias += 1;
    } else out.push({ inicio: d, fim: d, dias: 1 });
  }
  return out;
}

// ==========================================
// Mês atual / projeção
// ==========================================
/** Projeção linear pelos dias completos (até ontem). null no dia 1. */
export function projectMonth(valueUntilYesterday: number, today: string): { diasPassados: number; diasNoMes: number; projecao: number | null } {
  const dia = Number(today.slice(8, 10));
  const diasNoMes = daysInMonth(today.slice(0, 7));
  const diasPassados = dia - 1;
  return { diasPassados, diasNoMes, projecao: diasPassados > 0 ? (valueUntilYesterday / diasPassados) * diasNoMes : null };
}

// ==========================================
// Status / aprendizado
// ==========================================
export function mapStatus(effective: string | null, stopTime?: string | null, nowMs: number = Date.now()): EntityStatus {
  const s = (effective ?? "").toUpperCase();
  if (s === "ACTIVE" && stopTime && Date.parse(stopTime) < nowMs) return "concluido";
  switch (s) {
    case "ACTIVE": return "ativo";
    case "PAUSED": case "CAMPAIGN_PAUSED": case "ADSET_PAUSED": return "pausado";
    case "ARCHIVED": case "DELETED": return "arquivado";
    case "DISAPPROVED": return "reprovado";
    case "PENDING_REVIEW": case "IN_PROCESS": case "PREAPPROVED": return "em_revisao";
    case "WITH_ISSUES": case "PENDING_BILLING_INFO": return "com_problema";
    case "COMPLETED": return "concluido";
    default: return "outro";
  }
}

export function mapLearning(stage: string | null | undefined): Aprendizado {
  switch (stage) {
    case "LEARNING": return "aprendendo";
    case "FAIL": return "limitado";
    case "SUCCESS": return "concluido";
    default: return null;
  }
}

// ==========================================
// Fadiga
// ==========================================
export interface FatigueDay { date: string; impressions: number; reach: number; clicks: number; spend: number }

export const FATIGUE_MIN_IMPRESSIONS = 3000;
export const FATIGUE_MIN_ACTIVE_DAYS = 7;

/**
 * Fadiga de um criativo. `days` = vida do criativo (dias com dados) até `fim`.
 * Base = primeiros 7 dias ativos (com impressões); recente = últimos 7 dias corridos até `fim`.
 * Frequência = impressões ÷ alcance diário somado (frequência média diária; o alcance não é deduplicado entre dias).
 */
export function classifyFatigue(days: FatigueDay[], fim: string): { status: FadigaStatus; motivo: string; ctr_inicio: number | null; ctr_recente: number | null } {
  const active = days.filter((d) => d.date <= fim && d.impressions > 0).sort((a, b) => a.date.localeCompare(b.date));
  const totalImpr = active.reduce((a, d) => a + d.impressions, 0);
  if (totalImpr < FATIGUE_MIN_IMPRESSIONS || active.length < FATIGUE_MIN_ACTIVE_DAYS) {
    return {
      status: "pouco_volume",
      motivo: `Pouco volume para avaliar fadiga: precisa de ao menos ${fmtNum(FATIGUE_MIN_IMPRESSIONS, 0)} impressões e ${FATIGUE_MIN_ACTIVE_DAYS} dias ativos (tem ${fmtNum(totalImpr, 0)} impressões em ${active.length} dias).`,
      ctr_inicio: null,
      ctr_recente: null,
    };
  }
  const base = active.slice(0, 7);
  const recentStart = addDays(fim, -6);
  const recent = active.filter((d) => d.date >= recentStart);
  const agg = (xs: FatigueDay[]) => xs.reduce((a, d) => ({ i: a.i + d.impressions, r: a.r + d.reach, c: a.c + d.clicks }), { i: 0, r: 0, c: 0 });
  const B = agg(base);
  const R = agg(recent);
  const ctrB = ratio(B.c, B.i);
  const ctrR = ratio(R.c, R.i);
  const out = (status: FadigaStatus, motivo: string) => ({ status, motivo, ctr_inicio: ctrB != null ? round(ctrB * 100, 2) : null, ctr_recente: ctrR != null ? round(ctrR * 100, 2) : null });
  if (base[base.length - 1].date >= recentStart) {
    return out("sem_sinal", "Criativo recente: os primeiros 7 dias ainda se sobrepõem aos últimos 7 dias, então não há como comparar.");
  }
  if (R.i === 0 || ctrR == null || ctrB == null) {
    return out("sem_sinal", "Sem impressões nos últimos 7 dias do período.");
  }
  const wb = wilson(B.c, B.i)!;
  const wr = wilson(R.c, R.i)!;
  const queda = ctrB > 0 ? (1 - ctrR / ctrB) * 100 : 0;
  const fB = ratio(B.i, B.r);
  const fR = ratio(R.i, R.r);
  const freqSobe = fB != null && fR != null && fR > fB;
  const ctrTxt = `A CTR foi de ${fmtNum(ctrB * 100, 2)}% nos primeiros 7 dias para ${fmtNum(ctrR * 100, 2)}% nos últimos 7`;
  const freqTxt = fB != null && fR != null ? `frequência diária de ${fmtNum(fB, 2)} para ${fmtNum(fR, 2)}` : "frequência indisponível";
  if (wr.upper < wb.lower && freqSobe) {
    return out("fadiga", `${ctrTxt} (queda de ${fmtNum(queda, 0)}%, fora da margem de erro) e a ${freqTxt}: o público está cansando deste criativo.`);
  }
  if (queda > 20) {
    const porque = wr.upper < wb.lower ? `queda fora da margem de erro, mas a ${freqTxt} não subiu` : "queda ainda dentro da margem de erro";
    return out("atencao", `${ctrTxt} (−${fmtNum(queda, 0)}%; ${porque}). Vale acompanhar.`);
  }
  return out("sem_sinal", `${ctrTxt}; sem queda relevante.`);
}


// ==========================================
// Histórico mensal por tipo de resultado (ADS-5)
// ==========================================
export interface MonthCampaignRow { month: string; campaignId: string; sums: Sums }

/** Campanha sem objetivo conhecido (já arquivada/removida): o tipo vem do que ela de fato entregou. */
function inferTypeFromSums(s: Sums | undefined): ResultType {
  if (!s) return "cliques";
  if (s.purchases > 0) return "compras";
  if (s.leads > 0) return "leads";
  if (s.messages > 0) return "mensagens";
  if (s.registrations > 0) return "cadastros";
  return "cliques";
}

/**
 * Agrupa insights mensais por campanha em custo por tipo de resultado. O tipo da campanha vem de `typeOf`;
 * campanha sem tipo conhecido é classificada pelo que entregou (compras > leads > conversas > cadastros > cliques).
 * Alcance: soma dos alcances diários (não é o alcance único do mês), por isso o rótulo da tela avisa.
 */
export function splitMonthlyByType(rows: MonthCampaignRow[], typeOf: (campaignId: string) => ResultType | undefined): Map<string, MesTipoDTO[]> {
  const life = new Map<string, Sums>();
  for (const r of rows) {
    const cur = life.get(r.campaignId) ?? emptySums();
    addInto(cur, r.sums);
    life.set(r.campaignId, cur);
  }
  const tipoDe = (id: string): ResultType => typeOf(id) ?? inferTypeFromSums(life.get(id));
  const acc = new Map<string, Map<ResultType, { spend: number; results: number; ids: Set<string> }>>();
  for (const r of rows) {
    const t = tipoDe(r.campaignId);
    const m = acc.get(r.month) ?? new Map();
    const a = m.get(t) ?? { spend: 0, results: 0, ids: new Set<string>() };
    a.spend += r.sums.spend;
    a.results += resultsOf(r.sums, t);
    if (r.sums.spend > 0) a.ids.add(r.campaignId);
    m.set(t, a);
    acc.set(r.month, m);
  }
  const out = new Map<string, MesTipoDTO[]>();
  for (const [month, m] of acc) {
    const list: MesTipoDTO[] = [];
    for (const [tipo, a] of m) {
      if (a.spend <= 0 && a.results <= 0) continue;
      const info = RESULT_LABELS[tipo];
      list.push({
        tipo, label: info.label, custo_label: info.custo_label, campanhas: a.ids.size,
        investimento: Math.round(a.spend * 100) / 100, resultados: a.results,
        custo: (() => { const c = costPerResult(a.spend, a.results, tipo); return c == null ? null : Math.round(c * 100) / 100; })(),
      });
    }
    list.sort((x, y) => y.investimento - x.investimento);
    out.set(month, list);
  }
  return out;
}

/**
 * Primeiro mês inteiro coberto pelos insights diários (o mês de `firstDay` só conta se começa no dia 1)
 * e, para o histórico mensal, quais meses podem usar o recorte por campanha.
 */
export function firstFullMonth(firstDay: string | null): string | null {
  if (!firstDay) return null;
  const m = firstDay.slice(0, 7);
  if (firstDay.endsWith("-01")) return m;
  const [y, mo] = m.split("-").map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
}
