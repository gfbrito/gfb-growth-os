/**
 * Métrica principal de cada cliente na carteira (GET /api/agency/portfolio → mainMetric).
 *
 * Objetivo do cliente (clients.main_result_type): um tipo de resultado de anúncios (leads, compras, ...),
 * "faturamento" (compras avaliadas por ROAS) ou "seguidores" (orgânico). Sem objetivo no cadastro, o tipo
 * vem da configuração do painel de Tráfego das contas (se todas concordarem) ou é escolhido automaticamente
 * pelo investimento dos últimos 30 dias (mesma regra da aba Tráfego e do relatório).
 *
 * Janelas (BRT, dados até ontem): semana = D-7..D-1; mês = dia 1..D-1 (null no dia 1).
 * As funções de cálculo são puras; `loadMainMetric` busca os dados no banco.
 */
import { prisma } from "../../services/db.js";
import * as trafficRepo from "../traffic/traffic.repo.js";
import { classify, type Structure } from "../traffic/traffic.analytics.js";
import {
  addDays, addInto, costPerResult, daysInMonth, emptySums, isResultType, primaryResultType, resultadoInfo, resultsOf, round, todayBRT,
  type Sums,
} from "../traffic/traffic.metrics.js";
import type { ResultType } from "../traffic/traffic.types.js";
import { isClientObjective, objectiveResultType, readGoalProducts, type ClientObjective, type GoalProduct } from "../clients/clientGoals.js";

// ==========================================
// Contrato
// ==========================================
export type MetricStatus = "bom" | "atencao" | "ruim" | "sem_meta" | "sem_dados";
export interface MetricWindow {
  inicio: string;
  fim: string;
  investimento: number;
  resultados: number;
  custo: number | null;
  faturamento: number | null;
  roas: number | null;
  status: MetricStatus;
}
export interface MainMetric {
  objetivo: ClientObjective;
  objetivoLabel: string;
  /** Tipo de resultado das contas de anúncio; null só para seguidores */
  tipo: ResultType | null;
  label: string;
  labelSingular: string;
  custoLabel: string;
  auto: boolean;
  targetCost: number | null;
  targetRoas: number | null;
  metaSeguidoresMes: number | null;
  semana: MetricWindow;
  mes: MetricWindow | null;
  produtos: Array<{ id: string; name: string; targetCost: number | null; semana: MetricWindow; mes: MetricWindow | null }>;
  outros: { semana: number; mes: number | null } | null;
}

export const OBJETIVO_LABELS: Record<ClientObjective, string> = {
  leads: "Leads",
  mensagens: "Conversas",
  compras: "Vendas",
  cadastros: "Cadastros",
  cliques: "Tráfego",
  alcance: "Alcance",
  faturamento: "Faturamento (ROAS)",
  seguidores: "Seguidores",
};

// ==========================================
// Janelas
// ==========================================
export interface Janela { inicio: string; fim: string }
export interface Janelas { semana: Janela; mes: Janela | null; decisao: Janela }

export function metricWindows(today: string): Janelas {
  const ontem = addDays(today, -1);
  return {
    semana: { inicio: addDays(today, -7), fim: ontem },
    mes: today.slice(8, 10) === "01" ? null : { inicio: `${today.slice(0, 7)}-01`, fim: ontem },
    decisao: { inicio: addDays(today, -30), fim: ontem },
  };
}

// ==========================================
// Produtos
// ==========================================
/** Sem acento, maiúsculas, sem espaços nas pontas. */
export function normalizeName(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim();
}

/** campanha → id do produto (o primeiro produto da lista que casar vence). */
export function assignProducts(campaigns: Array<{ id: string; name: string }>, products: GoalProduct[]): Map<string, string> {
  const ps = products.map((p) => ({ id: p.id, m: normalizeName(p.match) })).filter((p) => p.m);
  const out = new Map<string, string>();
  for (const c of campaigns) {
    const n = normalizeName(c.name ?? "");
    const hit = ps.find((p) => n.includes(p.m));
    if (hit) out.set(c.id, hit.id);
  }
  return out;
}

// ==========================================
// Status
// ==========================================
/** a <= b com folga de arredondamento (ex.: 3 * 0.8 = 2.4000000000000004). */
const le = (a: number, b: number) => a <= b + 1e-9;
/** Custo por resultado vs custo-meta (reais; alcance por mil). */
export function statusCusto(investimento: number, resultados: number, custo: number | null, target: number | null): MetricStatus {
  if (investimento === 0 && resultados === 0) return "sem_dados";
  if (target == null || target <= 0) return "sem_meta";
  if (resultados === 0) return investimento >= target ? "ruim" : "atencao";
  if (custo == null) return "sem_dados";
  if (le(custo, target)) return "bom";
  if (le(custo, target * 1.2)) return "atencao";
  return "ruim";
}

/** ROAS vs ROAS-meta. */
export function statusRoas(investimento: number, roas: number | null, target: number | null): MetricStatus {
  if (investimento <= 0) return "sem_dados";
  if (target == null || target <= 0) return "sem_meta";
  const r = roas ?? 0;
  if (le(target, r)) return "bom";
  if (le(target * 0.8, r)) return "atencao";
  return "ruim";
}

/** Saldo de seguidores vs meta proporcional da janela. */
export function statusSeguidores(saldo: number | null, target: number | null): MetricStatus {
  if (saldo == null) return "sem_dados";
  if (target == null || target <= 0) return "sem_meta";
  if (le(target, saldo)) return "bom";
  if (le(target * 0.8, saldo)) return "atencao";
  return "ruim";
}

// ==========================================
// Cálculo (anúncios)
// ==========================================
type Agg = Map<string, Sums>;

export interface ContaMetric {
  campaigns: Array<{ id: string; name: string; effectiveStatus: string | null }>;
  /** Tipo de cada campanha (classify sobre os 30 dias) */
  types: Map<string, ResultType>;
  /** Somas por campanha em cada janela */
  decisao: Agg;
  semana: Agg;
  mes: Agg | null;
  /** settings.tipoResultado da conta, se válido */
  tipoConta: ResultType | null;
}

export interface MainMetricInput {
  objetivo: string | null;            // clients.main_result_type
  targetCplCents: bigint | number | null;
  targetRoas: number | null;
  monthlyFollowersGoal: number | null;
  products: GoalProduct[];
  janelas: Janelas;
}

const r2 = (v: number) => round(v, 2) ?? 0;

function sumWhere(aggs: Agg[], pred: (id: string) => boolean): Sums {
  const s = emptySums();
  for (const a of aggs) for (const [id, v] of a) if (pred(id)) addInto(s, v);
  return s;
}

function janelaDe(j: Janela, s: Sums, tipo: ResultType, objetivo: ClientObjective, targetCost: number | null, targetRoas: number | null): MetricWindow {
  const investimento = r2(s.spend);
  const resultados = resultsOf(s, tipo);
  const custo = round(costPerResult(s.spend, resultados, tipo), 2);
  const fat = s.purchaseValue > 0 || tipo === "compras" ? r2(s.purchaseValue) : null;
  const roas = fat != null && s.spend > 0 ? round(s.purchaseValue / s.spend, 2) : null;
  const status = objetivo === "faturamento" ? statusRoas(investimento, roas, targetRoas) : statusCusto(investimento, resultados, custo, targetCost);
  return { inicio: j.inicio, fim: j.fim, investimento, resultados, custo, faturamento: fat, roas, status };
}

/** Decide o tipo de resultado: cadastro do cliente > painel (todas as contas que definem concordam) > automático. */
export function decideTipo(objetivo: string | null, contas: ContaMetric[]): { tipo: ResultType; auto: boolean } {
  const forced = objectiveResultType(objetivo);
  if (forced) return { tipo: forced, auto: false };
  const painel = [...new Set(contas.map((c) => c.tipoConta).filter((t): t is ResultType => t != null))];
  if (painel.length === 1) return { tipo: painel[0], auto: false };
  const porCampanha: Array<{ tipo: ResultType; spend: number; ativo: boolean }> = [];
  for (const c of contas) {
    const status = new Map(c.campaigns.map((x) => [x.id, x.effectiveStatus]));
    for (const [id, tipo] of c.types) porCampanha.push({ tipo, spend: c.decisao.get(id)?.spend ?? 0, ativo: (status.get(id) ?? "") === "ACTIVE" });
  }
  return { tipo: primaryResultType(porCampanha, "auto").tipo, auto: true };
}

/** Métrica principal a partir das contas de anúncio já carregadas (pura). */
export function buildAdsMetric(inp: MainMetricInput, contas: ContaMetric[]): MainMetric {
  const { tipo: T, auto } = decideTipo(inp.objetivo, contas);
  // Objetivo escolhido no cadastro (faturamento, compras, ...) ou, sem ele, o próprio tipo de resultado
  const objetivo: ClientObjective = isClientObjective(inp.objetivo) && inp.objetivo !== "seguidores" ? inp.objetivo : T;
  const info = resultadoInfo(T, auto, "");
  const targetCost = inp.targetCplCents != null && Number(inp.targetCplCents) > 0 ? r2(Number(inp.targetCplCents) / 100) : null;
  const targetRoas = inp.targetRoas != null && inp.targetRoas > 0 ? inp.targetRoas : null;
  const { semana: jS, mes: jM } = inp.janelas;

  const types = new Map<string, ResultType>();
  for (const c of contas) for (const [id, t] of c.types) types.set(id, t);
  // Campanha só nas métricas (sem estrutura) ainda não classificada: fica fora do total do tipo
  const isT = (id: string) => types.get(id) === T;
  const aggS = contas.map((c) => c.semana);
  const aggM = jM ? contas.map((c) => c.mes ?? new Map<string, Sums>()) : null;

  const semana = janelaDe(jS, sumWhere(aggS, isT), T, objetivo, targetCost, targetRoas);
  const mes = jM && aggM ? janelaDe(jM, sumWhere(aggM, isT), T, objetivo, targetCost, targetRoas) : null;

  let produtos: MainMetric["produtos"] = [];
  let outros: MainMetric["outros"] = null;
  if (inp.products.length) {
    const prodOf = assignProducts(contas.flatMap((c) => c.campaigns), inp.products);
    produtos = inp.products.map((p) => {
      // Produto sem custo-meta próprio usa o do cliente
      const tc = p.targetCostCents != null && p.targetCostCents > 0 ? r2(p.targetCostCents / 100) : targetCost;
      const is = (id: string) => prodOf.get(id) === p.id;
      return {
        id: p.id,
        name: p.name,
        targetCost: tc,
        semana: janelaDe(jS, sumWhere(aggS, is), T, objetivo, tc, targetRoas),
        mes: jM && aggM ? janelaDe(jM, sumWhere(aggM, is), T, objetivo, tc, targetRoas) : null,
      };
    });
    const fora = (id: string) => !prodOf.has(id);
    outros = { semana: r2(sumWhere(aggS, fora).spend), mes: aggM ? r2(sumWhere(aggM, fora).spend) : null };
  }

  return {
    objetivo,
    objetivoLabel: OBJETIVO_LABELS[objetivo],
    tipo: T,
    label: info.label,
    labelSingular: info.label_singular,
    custoLabel: info.custo_label,
    auto,
    targetCost,
    targetRoas,
    metaSeguidoresMes: inp.monthlyFollowersGoal != null && inp.monthlyFollowersGoal > 0 ? inp.monthlyFollowersGoal : null,
    semana,
    mes,
    produtos,
    outros,
  };
}

// ==========================================
// Cálculo (seguidores, orgânico)
// ==========================================
export interface OrganicDay {
  igUserId: string;
  date: string;
  newFollowers: number | null;
  lostFollowers: number | null;
  followersCount: number | null;
}

/**
 * Saldo de seguidores na janela, somado entre as contas do Instagram. Por conta: ganhos − perdidos
 * diários (follows_and_unfollows, como na aba Orgânico); sem esses números, a diferença entre o
 * snapshot de followers_count do fim da janela e o do dia anterior ao início (até 7 dias antes).
 * null = nenhuma conta com dado na janela.
 */
export function followersGain(days: OrganicDay[], j: Janela): number | null {
  const byStore = new Map<string, OrganicDay[]>();
  for (const d of days) (byStore.get(d.igUserId) ?? (byStore.set(d.igUserId, []), byStore.get(d.igUserId)!)).push(d);
  let total: number | null = null;
  for (const rows of byStore.values()) {
    const dentro = rows.filter((r) => r.date >= j.inicio && r.date <= j.fim);
    const ganhos = dentro.filter((r) => typeof r.newFollowers === "number");
    const perdas = dentro.filter((r) => typeof r.lostFollowers === "number");
    let saldo: number | null = null;
    if (ganhos.length && perdas.length) {
      saldo = ganhos.reduce((a, r) => a + r.newFollowers!, 0) - perdas.reduce((a, r) => a + r.lostFollowers!, 0);
    } else {
      const snaps = rows.filter((r) => typeof r.followersCount === "number").sort((a, b) => (a.date < b.date ? -1 : 1));
      const fim = [...snaps].reverse().find((r) => r.date >= j.inicio && r.date <= j.fim);
      const antes = addDays(j.inicio, -1);
      const ini = [...snaps].reverse().find((r) => r.date <= antes && r.date >= addDays(antes, -7));
      if (fim && ini) saldo = fim.followersCount! - ini.followersCount!;
    }
    if (saldo != null) total = (total ?? 0) + saldo;
  }
  return total;
}

function janelaSeguidores(j: Janela, saldo: number | null, target: number | null): MetricWindow {
  return {
    inicio: j.inicio, fim: j.fim, investimento: 0, resultados: saldo ?? 0, custo: null, faturamento: null, roas: null,
    status: statusSeguidores(saldo, target),
  };
}

/** Métrica de seguidores (pura): meta mensal proporcional aos dias da janela. */
export function buildFollowersMetric(inp: MainMetricInput, days: OrganicDay[], today: string): MainMetric {
  const goal = inp.monthlyFollowersGoal != null && inp.monthlyFollowersGoal > 0 ? inp.monthlyFollowersGoal : null;
  const dim = daysInMonth(today.slice(0, 7));
  const { semana: jS, mes: jM } = inp.janelas;
  const diasMes = jM ? Number(jM.fim.slice(8, 10)) : 0;
  return {
    objetivo: "seguidores",
    objetivoLabel: OBJETIVO_LABELS.seguidores,
    tipo: null,
    label: "Seguidores",
    labelSingular: "seguidor",
    custoLabel: "Custo por seguidor",
    auto: false,
    targetCost: null,
    targetRoas: inp.targetRoas != null && inp.targetRoas > 0 ? inp.targetRoas : null,
    metaSeguidoresMes: goal,
    semana: janelaSeguidores(jS, followersGain(days, jS), goal != null ? (goal * 7) / dim : null),
    mes: jM ? janelaSeguidores(jM, followersGain(days, jM), goal != null ? (goal * diasMes) / dim : null) : null,
    produtos: [],
    outros: null,
  };
}

// ==========================================
// Carregamento
// ==========================================
export interface MetricClient {
  id: string;
  mainResultType: string | null;
  targetCplCents: bigint | number | null;
  targetRoas: number | null;
  monthlyFollowersGoal: number | null;
  goalProducts: unknown;
  selectedAdAccountIds: string[];
  selectedInstagramAccounts: unknown;
}

const ACT_RE = /^act_\d{3,25}$/;
export function normAct(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  const id = /^\d+$/.test(s) ? `act_${s}` : s;
  return ACT_RE.test(id) ? id : null;
}

async function somar(clientId: string, conta: string, j: Janela | null): Promise<Agg | null> {
  if (!j || j.inicio > j.fim) return null;
  const rows = await trafficRepo.sumInsightsBy(clientId, conta, j.inicio, j.fim, "campaignId");
  return new Map(rows.map((r) => [r.id, addInto(emptySums(), r)]));
}

/** O que a carteira precisa saber além da métrica para não chamar "ativa sem entrega" de "sem dados" (GT.16). */
export interface SinaisEntrega {
  /** Há campanha ativa, com orçamento, iniciada antes de ontem e não encerrada. */
  entregaEsperada: boolean;
  /** Gasto de todas as campanhas (não só do tipo da métrica) em cada janela. */
  gastoSemana: number;
  gastoMes: number;
}

async function carregarConta(clientId: string, conta: string, w: Janelas, agoraMs: number): Promise<{ conta: ContaMetric; sincronizada: boolean; entregaEsperada: boolean }> {
  const [account, campaigns, adsets, decisao, semana, mes] = await Promise.all([
    trafficRepo.getAccount(clientId, conta),
    trafficRepo.listCampaigns(clientId, conta),
    trafficRepo.listAdsets(clientId, conta),
    somar(clientId, conta, w.decisao),
    somar(clientId, conta, w.semana),
    somar(clientId, conta, w.mes),
  ]);
  const st: Structure = { campaigns, adsets, ads: [] };
  const dec = decisao ?? new Map<string, Sums>();
  const tipoConta = account?.settings && isResultType(account.settings.tipoResultado) ? account.settings.tipoResultado : null;
  const ontem = addDays(todayBRT(agoraMs), -1);
  const entregaEsperada = campaigns.some((c) =>
    c.effectiveStatus === "ACTIVE" &&
    !(c.stopTime && Date.parse(c.stopTime) < agoraMs) &&
    !(c.startTime && c.startTime.slice(0, 10) >= ontem) &&
    ((c.dailyBudget ?? 0) > 0 || (c.lifetimeBudget ?? 0) > 0 ||
      adsets.some((a) => a.campaignId === c.id && a.effectiveStatus === "ACTIVE" && ((a.dailyBudget ?? 0) > 0 || (a.lifetimeBudget ?? 0) > 0))));
  return {
    entregaEsperada,
    sincronizada: Boolean(account) && (campaigns.length > 0 || dec.size > 0),
    conta: {
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name, effectiveStatus: c.effectiveStatus })),
      types: classify(st, dec, mes),
      decisao: dec,
      semana: semana ?? new Map(),
      mes,
      tipoConta,
    },
  };
}

export function igIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((a) => (a && typeof a === "object" ? String((a as { id?: unknown }).id ?? "") : "")).filter((id) => /^\d{5,20}$/.test(id)))];
}

/**
 * Métrica principal de um cliente. null quando não há fonte: sem contas de anúncio vinculadas ou
 * nenhuma conta sincronizada (para "seguidores", sempre devolve; sem dado do orgânico as janelas ficam sem_dados).
 */
export async function loadMainMetric(c: MetricClient, nowMs: number = Date.now(), sinais?: SinaisEntrega): Promise<MainMetric | null> {
  const today = todayBRT(nowMs);
  const janelas = metricWindows(today);
  const inp: MainMetricInput = {
    objetivo: c.mainResultType,
    targetCplCents: c.targetCplCents,
    targetRoas: c.targetRoas,
    monthlyFollowersGoal: c.monthlyFollowersGoal,
    products: readGoalProducts(c.goalProducts),
    janelas,
  };

  if (c.mainResultType === "seguidores") {
    const ids = igIds(c.selectedInstagramAccounts);
    if (!ids.length) return buildFollowersMetric(inp, [], today);
    const desde = addDays(janelas.mes && janelas.mes.inicio < janelas.semana.inicio ? janelas.mes.inicio : janelas.semana.inicio, -8);
    const rows = await prisma.organicDailyMetric.findMany({
      where: { clientId: c.id, igUserId: { in: ids }, date: { gte: new Date(`${desde}T00:00:00Z`), lte: new Date(`${janelas.semana.fim}T00:00:00Z`) } },
      select: { igUserId: true, date: true, newFollowers: true, lostFollowers: true, followersCount: true },
    });
    const days: OrganicDay[] = rows.map((r) => ({
      igUserId: r.igUserId, date: r.date.toISOString().slice(0, 10), newFollowers: r.newFollowers, lostFollowers: r.lostFollowers, followersCount: r.followersCount,
    }));
    return buildFollowersMetric(inp, days, today);
  }

  const contasIds = [...new Set((c.selectedAdAccountIds ?? []).map(normAct).filter((x): x is string => !!x))];
  if (!contasIds.length) return null;
  const carregadas = await Promise.all(contasIds.map((id) => carregarConta(c.id, id, janelas, nowMs)));
  if (sinais) {
    const gasto = (aggs: Array<Agg | null>) => r2(sumWhere(aggs.filter((a): a is Agg => !!a), () => true).spend);
    sinais.entregaEsperada = carregadas.some((x) => x.entregaEsperada);
    sinais.gastoSemana = gasto(carregadas.map((x) => x.conta.semana));
    sinais.gastoMes = gasto(carregadas.map((x) => x.conta.mes));
  }
  if (!carregadas.some((x) => x.sincronizada)) return null;
  return buildAdsMetric(inp, carregadas.map((x) => x.conta));
}

/** Executa `fn` sobre os itens com no máximo `limit` em paralelo, preservando a ordem. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
