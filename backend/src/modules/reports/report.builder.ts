/**
 * Monta os dados do relatório mensal de um cliente (aba Relatórios, link público e envio agendado).
 * Só consultas e composição: os cálculos puros estão em report.metrics.ts e os destaques em report.insights.ts.
 *
 * Fontes (cada seção é null quando o cliente não usa a fonte):
 * - vendas: tabela Order, mesma semântica do dashboard (CONFIRMED = faturado, bruto, mês/dia em BRT UTC−3 fixo);
 * - tráfego: ads_insights_daily das contas selecionadas no cadastro, tipo de resultado igual ao da aba Tráfego
 *   (classify + primaryResultType), dados até ontem (sem chamada ao vivo para a Meta);
 * - funil: impressões → cliques → leads (Meta) → qualificados/vendas (etapas de ads_leads, quando o funil é usado);
 * - instagram: boletim do orgânico (mesma função da rota /boletim/:mes) + seguidores por dia;
 * - linha do tempo/entregas: AdsMarker do mês e tarefas concluídas visíveis ao cliente.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { brtDay, brtDayStartIso } from "../dashboard/dashboard.metrics.js";
import { REVENUE_STATUS } from "../dashboard/dashboard.revenue.js";
import * as trafficRepo from "../traffic/traffic.repo.js";
import { classify, creativeName, loadStructure, resolveMetas } from "../traffic/traffic.analytics.js";
import type { ClientFallback, Structure } from "../traffic/traffic.analytics.js";
import { addInto, costPerResult, cpmOf, emptySums, pct, primaryResultType, resultsOf, sumAll } from "../traffic/traffic.metrics.js";
import type { Sums } from "../traffic/traffic.metrics.js";
import type { CreativeUniqueRow } from "../traffic/traffic.repo.js";
import { QUALIFIED_STAGES } from "../traffic/traffic.stages.js";
import type { ResultadoInfo, ResultType } from "../traffic/traffic.types.js";
import { buildBoletim, kpisDoIntervalo, loadOrganicBase } from "../organic/organic.routes.js";
import { listDailyMetrics } from "../organic/organic.repo.js";
import type { BoletimResponse, OrganicKpisDTO } from "../organic/organic.types.js";
import {
  REPORT_MONTH_RE, TRAFFIC_REPROCESS_NOTE, addDaysIso, avaliarMeta, daysInMonthOf, div, janelaVazia, janelasDoMes, lastDayOf,
  metrica, montarFunil, preencherDias, rotuloMes, round, somaOuNull, somaTodosOuNull, trafficMayChange,
  logoDoPerfil,
} from "./report.metrics.js";
import type { EtapaInput, Janela, Janelas, MetaAvaliada } from "./report.metrics.js";
import { buildDestaques } from "./report.insights.js";
import type { CriativoDestaque, PostDestaque, Sujeito } from "./report.insights.js";
import type { Metric, ReportData } from "./report.types.js";
import { ownedWhere } from "../traffic/leadRouting.js";

/** Entrada inválida (mês fora do formato/futuro, cliente inexistente). `status` sugere o HTTP. */
export class ReportInputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

type Trio<T> = { atual: T; anterior: T; ano_anterior: T };
const PERIODOS = ["atual", "anterior", "ano_anterior"] as const;
type Periodo = (typeof PERIODOS)[number];

const brtStart = (d: string) => new Date(brtDayStartIso(d));
/** [início do dia `inicio`, início do dia seguinte a `fim`) em BRT, como Date (colunas timestamptz). */
const rangeTs = (j: Janela) => ({ gte: brtStart(j.inicio), lt: brtStart(addDaysIso(j.fim, 1)) });

const ACT_RE = /^act_\d{3,25}$/;
function normAct(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  const id = /^\d+$/.test(s) ? `act_${s}` : s;
  return ACT_RE.test(id) ? id : null;
}

// ===========================================================================
// Vendas (Order)
// ===========================================================================
interface VendasTotais { faturamento: number; pedidos: number; deduzidos: number; valorDeduzido: number; pendentes: number }
const DEDUCAO = ["REFUNDED", "CHARGEBACK", "CANCELED"];
const reais = (c: bigint | number | null | undefined) => Number(c ?? 0) / 100;

async function totaisVendas(clientId: string, j: Janela): Promise<VendasTotais | null> {
  if (janelaVazia(j)) return null;
  const g = await prisma.order.groupBy({
    by: ["status"],
    where: { clientId, createdAt: rangeTs(j) },
    _sum: { grossAmountCents: true },
    _count: { _all: true },
  });
  const row = (s: string) => g.find((x) => x.status === s);
  const ded = g.filter((x) => DEDUCAO.includes(x.status));
  return {
    faturamento: reais(row(REVENUE_STATUS)?._sum.grossAmountCents),
    pedidos: row(REVENUE_STATUS)?._count._all ?? 0,
    deduzidos: ded.reduce((a, x) => a + x._count._all, 0),
    valorDeduzido: ded.reduce((a, x) => a + reais(x._sum.grossAmountCents), 0),
    pendentes: row("PENDING")?._count._all ?? 0,
  };
}

interface VendasCarregadas {
  secao: NonNullable<ReportData["vendas"]>;
  totais: Trio<VendasTotais | null>;
}

async function carregarVendas(clientId: string, w: Janelas): Promise<VendasCarregadas | null> {
  const primeiro = await prisma.order.aggregate({ where: { clientId }, _min: { createdAt: true } });
  const primeiroEm = primeiro._min.createdAt;
  if (!primeiroEm) return null;
  const primeiroDia = brtDay(primeiroEm).date;
  // Janela que termina antes do primeiro pedido = sem histórico (null), não zero
  const comHistorico = (j: Janela) => (j.fim >= primeiroDia ? j : null);
  const jA = w.atual;
  const [atual, anterior, ano_anterior, diario, top] = await Promise.all([
    totaisVendas(clientId, jA),
    comHistorico(w.anterior) ? totaisVendas(clientId, w.anterior) : Promise.resolve(null),
    comHistorico(w.ano_anterior) ? totaisVendas(clientId, w.ano_anterior) : Promise.resolve(null),
    janelaVazia(jA)
      ? Promise.resolve([] as Array<{ data: string; pedidos: number; cents: bigint | number }>)
      : prisma.$queryRaw<Array<{ data: string; pedidos: number; cents: bigint | number }>>`
          SELECT to_char(((created_at AT TIME ZONE 'UTC') - interval '3 hours')::date, 'YYYY-MM-DD') AS data,
                 COUNT(*)::int AS pedidos, COALESCE(SUM(gross_amount_cents), 0)::bigint AS cents
          FROM orders
          WHERE client_id = ${clientId} AND status = ${REVENUE_STATUS}
            AND created_at >= ${rangeTs(jA).gte} AND created_at < ${rangeTs(jA).lt}
          GROUP BY 1 ORDER BY 1`,
    janelaVazia(jA)
      ? Promise.resolve([])
      : prisma.order.groupBy({
          by: ["productName"],
          where: { clientId, status: REVENUE_STATUS, createdAt: rangeTs(jA) },
          _sum: { grossAmountCents: true },
          _count: { _all: true },
          orderBy: { _sum: { grossAmountCents: "desc" } },
          take: 5,
        }),
  ]);
  const totais: Trio<VendasTotais | null> = { atual, anterior, ano_anterior };
  const v = (f: (t: VendasTotais) => number | null) => ({
    valor: atual ? f(atual) : null,
    anterior: anterior ? f(anterior) : null,
    ano_anterior: ano_anterior ? f(ano_anterior) : null,
  });
  const metricas: Metric[] = [
    metrica({
      chave: "faturamento", rotulo: "Faturamento", formato: "moeda", polaridade: "maior_melhor", origem: "vendas",
      ajuda: "Soma do valor bruto das vendas confirmadas no mês (horário de Brasília). Reembolsos, chargebacks e cancelamentos não entram.",
      ...v((t) => t.faturamento),
    }),
    metrica({
      chave: "pedidos", rotulo: "Vendas confirmadas", formato: "numero", polaridade: "maior_melhor", origem: "vendas",
      ajuda: "Quantidade de pedidos com pagamento confirmado no mês.",
      ...v((t) => t.pedidos),
    }),
    metrica({
      chave: "ticket_medio", rotulo: "Ticket médio", formato: "moeda", polaridade: "maior_melhor", origem: "vendas",
      ajuda: "Valor médio de cada venda: faturamento ÷ vendas confirmadas.",
      ...v((t) => div(t.faturamento, t.pedidos)),
    }),
    metrica({
      chave: "reembolsos", rotulo: "Reembolsos e cancelamentos", formato: "moeda", polaridade: "menor_melhor", origem: "vendas",
      ajuda: "Valor dos pedidos do mês que foram reembolsados, contestados (chargeback) ou cancelados. Já ficam fora do faturamento.",
      ...v((t) => t.valorDeduzido),
    }),
  ];
  const porDia = new Map(diario.map((r) => [r.data, { data: r.data, valor: round(reais(r.cents), 2)!, pedidos: Number(r.pedidos) }]));
  return {
    totais,
    secao: {
      metricas,
      diario: janelaVazia(jA) ? [] : preencherDias(jA.inicio, jA.fim, porDia, (data) => ({ data, valor: 0, pedidos: 0 })),
      top_produtos: top.map((t) => ({ nome: t.productName, valor: round(reais(t._sum?.grossAmountCents), 2)!, pedidos: t._count?._all ?? 0 })),
      pendentes: atual?.pendentes ?? 0,
    },
  };
}

// ===========================================================================
// Tráfego (ads_insights_daily)
// ===========================================================================
type Agg = Map<string, Sums>;

interface ContaCarregada {
  id: string;
  nome: string;
  st: Structure;
  settings: Record<string, unknown>;
  firstDay: string | null;
  agg: Trio<Agg | null>; // por campanha; null = janela sem dado/histórico
  adAgg: Agg; // por anúncio, mês atual
  alcanceMensal: Map<string, number | null>; // AAAA-MM → alcance único da conta (meses fechados)
}

async function somaPorCampanha(clientId: string, conta: string, j: Janela | null): Promise<Agg | null> {
  if (!j || janelaVazia(j)) return null;
  const rows = await trafficRepo.sumInsightsBy(clientId, conta, j.inicio, j.fim, "campaignId");
  return new Map(rows.map((r) => [r.id, addInto(emptySums(), r)]));
}

async function carregarConta(clientId: string, conta: { id: string; nome: string }, w: Janelas, fallback: ClientFallback): Promise<ContaCarregada> {
  const [account, coverage] = await Promise.all([trafficRepo.getAccount(clientId, conta.id), trafficRepo.getDataCoverage(clientId, conta.id)]);
  const first = coverage.firstDay;
  // Janela que termina antes do primeiro dia baixado da Meta = sem histórico
  const ok = (j: Janela) => (first && j.fim >= first ? j : null);
  const [st, atual, anterior, ano_anterior, adRows, mensal] = await Promise.all([
    loadStructure({ clientId, conta: conta.id, client: fallback }),
    somaPorCampanha(clientId, conta.id, ok(w.atual)),
    somaPorCampanha(clientId, conta.id, ok(w.anterior)),
    somaPorCampanha(clientId, conta.id, ok(w.ano_anterior)),
    ok(w.atual) ? trafficRepo.sumInsightsBy(clientId, conta.id, w.atual.inicio, w.atual.fim, "adId") : Promise.resolve([]),
    trafficRepo.getMonthlyHistory(clientId, conta.id).catch(() => []),
  ]);
  return {
    id: conta.id,
    nome: account?.name || conta.nome,
    st,
    settings: account?.settings ?? {},
    firstDay: first,
    agg: { atual, anterior, ano_anterior },
    adAgg: new Map(adRows.map((r) => [r.id, addInto(emptySums(), r)])),
    alcanceMensal: new Map(mensal.map((m) => [m.month, m.reach])),
  };
}

function juntar(aggs: Array<Agg | null>): Agg | null {
  const presentes = aggs.filter((a): a is Agg => a != null);
  if (!presentes.length) return null;
  const out: Agg = new Map();
  for (const a of presentes) for (const [k, v] of a) addInto(out.get(k) ?? (out.set(k, emptySums()), out.get(k)!), v);
  return out;
}

function somaOnde(agg: Agg | null, pred: (id: string) => boolean): Sums | null {
  if (!agg) return null;
  const s = emptySums();
  for (const [id, v] of agg) if (pred(id)) addInto(s, v);
  return s;
}

/** Rótulo para leigo do custo por resultado ("Custo por lead", "Custo por mil pessoas alcançadas"). */
function custoRotulo(info: ResultadoInfo): string {
  if (info.tipo === "alcance") return "Custo por mil pessoas alcançadas";
  if (info.tipo === "cliques") return "Custo por clique";
  return `Custo por ${info.label_singular}`;
}

const SUJEITO_RESULTADO: Record<ResultType, Sujeito> = {
  leads: { texto: "os leads", plural: true },
  mensagens: { texto: "as conversas iniciadas", plural: true },
  compras: { texto: "as compras pelos anúncios", plural: true },
  cadastros: { texto: "os cadastros", plural: true },
  cliques: { texto: "os cliques no link", plural: true },
  alcance: { texto: "o alcance dos anúncios", plural: false },
};

interface TrafegoCarregado {
  secao: NonNullable<ReportData["trafego"]>;
  info: ResultadoInfo;
  investimento: Trio<number | null>;
  resultados: Trio<number | null>;
  custo: Trio<number | null>;
  leads: Trio<number | null>;
  qualificados: Trio<number | null> | null; // null = funil de leads não usado
  custoQualificado: Trio<number | null> | null;
  funil: NonNullable<ReportData["funil"]>;
  metas: { verba: number | null; resultados: number | null; custo: number | null };
  melhorCriativo: CriativoDestaque | null;
  diasComDado: number;
}

/** Leads de anúncio (não orgânicos) por campanha e etapa, criados na janela (dias BRT). */
async function leadsPorEtapa(clientId: string, campanhas: string[], j: Janela | null): Promise<Map<string, Map<string, number>> | null> {
  if (!j || janelaVazia(j) || !campanhas.length) return null;
  // FIX-lead-cliente: só linha com prova de dono conta
  const g = await prisma.adsLead.groupBy({
    by: ["campaignId", "stage"],
    where: { clientId, isOrganic: false, campaignId: { in: campanhas }, createdTime: rangeTs(j), ...ownedWhere() },
    _count: { _all: true },
  });
  const out = new Map<string, Map<string, number>>();
  for (const r of g) {
    if (!r.campaignId) continue;
    const m = out.get(r.campaignId) ?? new Map<string, number>();
    m.set(r.stage, (m.get(r.stage) ?? 0) + r._count._all);
    out.set(r.campaignId, m);
  }
  return out;
}

function contarEtapas(m: Map<string, Map<string, number>> | null, ids: Iterable<string>, etapas: readonly string[]): number | null {
  if (!m) return null;
  let n = 0;
  for (const id of new Set(ids)) {
    const e = m.get(id);
    if (e) for (const s of etapas) n += e.get(s) ?? 0;
  }
  return n;
}

/** Concordância do particípio com o rótulo do resultado ("Compras geradas", "Leads gerados"). */
function geradosDe(label: string): string {
  return /^(compras|conversas|mensagens)$/i.test(label.trim()) ? "geradas" : "gerados";
}

async function carregarTrafego(
  clientId: string,
  contasSel: Array<{ id: string; nome: string }>,
  w: Janelas,
  fallback: ClientFallback,
  hoje: string,
): Promise<TrafegoCarregado | null> {
  if (!contasSel.length) return null;
  const contas = await Promise.all(contasSel.map((c) => carregarConta(clientId, c, w, fallback)));
  if (!contas.some((c) => c.firstDay)) return null; // nenhuma conta sincronizada: sem fonte

  const agg: Trio<Agg | null> = {
    atual: juntar(contas.map((c) => c.agg.atual)),
    anterior: juntar(contas.map((c) => c.agg.anterior)),
    ano_anterior: juntar(contas.map((c) => c.agg.ano_anterior)),
  };

  // Tipo de resultado: o mesmo da aba Tráfego (por conta), combinado pelo investimento quando há várias contas
  const tipos = new Map<string, ResultType>();
  const porCampanha: Array<{ tipo: ResultType; spend: number; ativo: boolean }> = [];
  for (const c of contas) {
    const outros = new Map([...(c.agg.ano_anterior ?? []), ...(c.agg.anterior ?? [])]);
    const t = classify(c.st, c.agg.atual ?? new Map(), outros);
    for (const [id, tipo] of t) {
      tipos.set(id, tipo);
      const camp = c.st.campaigns.find((x) => x.id === id);
      porCampanha.push({ tipo, spend: c.agg.atual?.get(id)?.spend ?? 0, ativo: (camp?.effectiveStatus ?? "") === "ACTIVE" });
    }
  }
  const metasConta = contas.map((c) => ({ c, m: resolveMetas(c.settings, { ...fallback, targetCplCents: null, adBudgetCents: null, monthlyLeadsGoal: null }) }));
  const forcados = [...new Set(metasConta.map((x) => x.m.tipo_resultado))];
  const info = primaryResultType(porCampanha, forcados.length === 1 ? forcados[0] : "auto");
  const T = info.tipo;
  const isT = (id: string) => tipos.get(id) === T;
  const typeIds = [...tipos].filter(([, t]) => t === T).map(([id]) => id);
  const todasCampanhas = [...new Set([...tipos.keys(), ...contas.flatMap((c) => c.st.campaigns.map((x) => x.id))])];

  // Funil de leads em uso? (alguma etapa além de "Novo" já usada pelo cliente)
  const [funilEmUso, ...etapas] = await Promise.all([
    prisma.adsLead.findFirst({ where: { clientId, stage: { not: "NOVO" }, ...ownedWhere() }, select: { id: true } }).then((r) => !!r),
    ...PERIODOS.map((p) => leadsPorEtapa(clientId, todasCampanhas, agg[p] ? w[p] : null)),
  ]);
  const etapasPor: Record<Periodo, Map<string, Map<string, number>> | null> = { atual: etapas[0], anterior: etapas[1], ano_anterior: etapas[2] };

  // Série diária do mês (todas as campanhas no investimento; resultados só do tipo principal)
  const jA = w.atual;
  const diasRows = agg.atual
    ? await Promise.all(
        contas
          .filter((c) => c.agg.atual)
          .flatMap((c) => [
            trafficRepo.sumInsightsByDay(clientId, c.id, jA.inicio, jA.fim).then((rows) => ({ tipo: "all" as const, rows })),
            trafficRepo.sumInsightsByDay(clientId, c.id, jA.inicio, jA.fim, { campaignIds: typeIds }).then((rows) => ({ tipo: "T" as const, rows })),
          ]),
      )
    : [];
  const porDia = new Map<string, { data: string; investimento: number; resultados: number }>();
  for (const { tipo, rows } of diasRows) {
    for (const r of rows) {
      const d = porDia.get(r.date) ?? { data: r.date, investimento: 0, resultados: 0 };
      if (tipo === "all") d.investimento += r.spend;
      else d.resultados += resultsOf(r, T);
      porDia.set(r.date, d);
    }
  }
  const diario = agg.atual
    ? preencherDias(jA.inicio, jA.fim, porDia, (data) => ({ data, investimento: 0, resultados: 0 })).map((d) => ({ ...d, investimento: round(d.investimento, 2)! }))
    : [];

  // Números por período
  const calc = (p: Periodo) => {
    const a = agg[p];
    if (!a) return null;
    const all = sumAll(a.values());
    const tp = somaOnde(a, isT)!;
    const res = resultsOf(tp, T);
    // Alcance único: só mês fechado e inteiro, do relatório mensal da conta (a soma diária repete pessoas)
    const j = w[p];
    const alcance = !w.parcial && j.fim === lastDayOf(j.mes)
      ? somaTodosOuNull(contas.filter((c) => c.agg[p]).map((c) => c.alcanceMensal.get(j.mes) ?? null))
      : null;
    const et = etapasPor[p];
    const qual = funilEmUso ? contarEtapas(et, typeIds, QUALIFIED_STAGES) : null;
    return {
      all, tp, res, alcance,
      custo: costPerResult(tp.spend, res, T),
      qualificados: qual,
      custoQualificado: qual != null ? div(tp.spend, qual) : null,
      qualTodos: funilEmUso ? contarEtapas(et, todasCampanhas, QUALIFIED_STAGES) : null,
      vendasFunil: funilEmUso ? contarEtapas(et, todasCampanhas, ["VENDA"]) : null,
    };
  };
  const n: Trio<ReturnType<typeof calc>> = { atual: calc("atual"), anterior: calc("anterior"), ano_anterior: calc("ano_anterior") };
  const trio = (f: (x: NonNullable<ReturnType<typeof calc>>) => number | null): { valor: number | null; anterior: number | null; ano_anterior: number | null } => ({
    valor: n.atual ? f(n.atual) : null,
    anterior: n.anterior ? f(n.anterior) : null,
    ano_anterior: n.ano_anterior ? f(n.ano_anterior) : null,
  });
  const asTrio = (t: { valor: number | null; anterior: number | null; ano_anterior: number | null }): Trio<number | null> => ({ atual: t.valor, anterior: t.anterior, ano_anterior: t.ano_anterior });

  const escopoTipo = T === "leads" ? "das campanhas de leads" : `das campanhas de ${info.label.toLowerCase()}`;
  const metricas: Metric[] = [
    metrica({ chave: "investimento", rotulo: "Investimento", formato: "moeda", polaridade: "neutro", origem: "pago",
      ajuda: "Quanto foi gasto em anúncios na Meta (Facebook e Instagram) no período, somando todas as campanhas.", ...trio((x) => x.all.spend) }),
    metrica({ chave: "resultados", rotulo: info.label, formato: "numero", polaridade: "maior_melhor", origem: "pago",
      ajuda: `${info.label} ${geradosDe(info.label)} pelos anúncios, contados pela Meta, só ${escopoTipo} (o tipo de resultado principal da conta).`, ...trio((x) => x.res) }),
    metrica({ chave: "custo_por_resultado", rotulo: custoRotulo(info), formato: "moeda", polaridade: "menor_melhor", origem: "pago",
      ajuda: `Investimento ${escopoTipo} ÷ ${info.label.toLowerCase()}${T === "alcance" ? " × 1.000" : ""}. Quanto menor, melhor.`, ...trio((x) => x.custo) }),
    metrica({ chave: "alcance", rotulo: "Alcance", formato: "numero", polaridade: "maior_melhor", origem: "pago",
      ajuda: "Pessoas diferentes que viram os anúncios no mês (número único da Meta). Só aparece com o mês fechado.", ...trio((x) => x.alcance) }),
    metrica({ chave: "impressoes", rotulo: "Impressões", formato: "numero", polaridade: "maior_melhor", origem: "pago",
      ajuda: "Quantas vezes os anúncios apareceram na tela (a mesma pessoa pode ver mais de uma vez).", ...trio((x) => x.all.impressions) }),
    metrica({ chave: "frequencia", rotulo: "Frequência", formato: "decimal", polaridade: "neutro", origem: "pago",
      ajuda: "Quantas vezes, em média, cada pessoa viu os anúncios: impressões ÷ alcance.", ...trio((x) => div(x.all.impressions, x.alcance)) }),
    metrica({ chave: "cliques_link", rotulo: "Cliques no link", formato: "numero", polaridade: "maior_melhor", origem: "pago",
      ajuda: "Cliques que levaram a pessoa para o destino do anúncio (site, WhatsApp, formulário).", ...trio((x) => x.all.inlineLinkClicks) }),
    metrica({ chave: "ctr", rotulo: "CTR (taxa de cliques)", formato: "pct", polaridade: "maior_melhor", origem: "pago",
      ajuda: `De cada 100 impressões, quantas viraram clique no link: cliques ÷ impressões × 100, ${escopoTipo}.`, ...trio((x) => pct(x.tp.inlineLinkClicks, x.tp.impressions)) }),
    metrica({ chave: "cpc", rotulo: "CPC (custo por clique)", formato: "moeda", polaridade: "menor_melhor", origem: "pago",
      ajuda: "Investimento ÷ cliques no link. Quanto menor, melhor.", ...trio((x) => div(x.all.spend, x.all.inlineLinkClicks)) }),
    metrica({ chave: "cpm", rotulo: "CPM (custo por mil impressões)", formato: "moeda", polaridade: "menor_melhor", origem: "pago",
      ajuda: `Quanto custa aparecer mil vezes: investimento ÷ impressões × 1.000, ${escopoTipo}.`, ...trio((x) => cpmOf(x.tp.spend, x.tp.impressions)) }),
  ];
  if (T !== "leads" && (n.atual?.all.leads ?? 0) > 0) {
    metricas.push(metrica({ chave: "leads", rotulo: "Leads", formato: "numero", polaridade: "maior_melhor", origem: "pago",
      ajuda: "Contatos (formulário ou site) gerados pelos anúncios, contados pela Meta.", ...trio((x) => x.all.leads) }));
  }
  if (T === "compras") {
    metricas.push(
      metrica({ chave: "receita_meta", rotulo: "Receita das compras (Meta)", formato: "moeda", polaridade: "maior_melhor", origem: "pago",
        ajuda: "Valor das compras que a Meta atribuiu aos anúncios (pixel/API de conversões). Pode diferir do faturamento real.", ...trio((x) => x.tp.purchaseValue) }),
      metrica({ chave: "roas_meta", rotulo: "ROAS (Meta)", formato: "decimal", polaridade: "maior_melhor", origem: "pago",
        ajuda: "Receita atribuída pela Meta ÷ investimento das campanhas de compras. 3,0 = cada R$ 1 voltou R$ 3.", ...trio((x) => div(x.tp.purchaseValue, x.tp.spend)) }),
    );
  }
  const temQual = T === "leads" && funilEmUso && [n.atual, n.anterior, n.ano_anterior].some((x) => (x?.qualificados ?? 0) > 0);
  if (temQual) {
    metricas.push(
      metrica({ chave: "qualificados", rotulo: "Leads qualificados", formato: "numero", polaridade: "maior_melhor", origem: "crm",
        ajuda: "Leads de anúncio do mês que a equipe marcou como Qualificado ou Venda no funil de leads.", ...trio((x) => x.qualificados) }),
      metrica({ chave: "custo_qualificado", rotulo: "Custo por lead qualificado", formato: "moeda", polaridade: "menor_melhor", origem: "crm",
        ajuda: "Investimento das campanhas de leads ÷ leads qualificados.", ...trio((x) => x.custoQualificado) }),
    );
  }

  // Top 5 campanhas por investimento (resultado = o tipo de cada campanha, como na aba Campanhas)
  const nomeCampanha = new Map(contas.flatMap((c) => c.st.campaigns.map((x) => [x.id, x.name] as const)));
  const campanhas = [...(agg.atual ?? new Map<string, Sums>())]
    .filter(([, s]) => s.spend > 0)
    .sort((a, b) => b[1].spend - a[1].spend || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([id, s]) => {
      const tipo = tipos.get(id) ?? T;
      const r = resultsOf(s, tipo);
      return { id, nome: nomeCampanha.get(id) ?? id, investimento: round(s.spend, 2)!, resultados: r, custo_por_resultado: round(costPerResult(s.spend, r, tipo), 2), ctr: round(pct(s.inlineLinkClicks, s.impressions), 2) };
    });

  // Top 6 criativos por investimento (anúncios agrupados pelo arquivo; resultado = tipo principal, como na aba Criativos)
  const porCriativo = new Map<string, { conta: string; s: Sums }>();
  for (const c of contas) {
    const keyDoAnuncio = new Map(c.st.ads.map((a) => [a.id, a.creativeKey]));
    for (const [adId, s] of c.adAgg) {
      const key = keyDoAnuncio.get(adId);
      if (!key) continue;
      const cur = porCriativo.get(key) ?? { conta: c.id, s: emptySums() };
      addInto(cur.s, s);
      porCriativo.set(key, cur);
    }
  }
  const topKeys = [...porCriativo]
    .filter(([, v]) => v.s.spend > 0)
    .sort((a, b) => b[1].s.spend - a[1].s.spend || a[0].localeCompare(b[0]))
    .slice(0, 6);
  const uniques = topKeys.length
    ? await prisma.adsCreativeUnique.findMany({
        where: { clientId, adAccountId: { in: contas.map((c) => c.id) }, key: { in: topKeys.map(([k]) => k) } },
        select: { adAccountId: true, key: true, kind: true, mediaId: true, thumbPath: true, title: true, body: true },
      })
    : [];
  const criativos = topKeys.map(([key, v]) => {
    const u = uniques.find((x) => x.key === key && x.adAccountId === v.conta) ?? uniques.find((x) => x.key === key);
    const kind = u && (u.kind === "video" || u.kind === "imagem" || u.kind === "carrossel") ? u.kind : "outro";
    const r = resultsOf(v.s, T);
    return {
      key,
      titulo: creativeName({ title: u?.title ?? null, body: u?.body ?? null, kind, mediaId: u?.mediaId ?? null } as CreativeUniqueRow),
      tipo: kind,
      // "<conta>|<key>": a rota de miniatura exige a conta (combinado com o frontend)
      thumb_key: u?.thumbPath ? `${u.adAccountId}|${key}` : null,
      investimento: round(v.s.spend, 2)!,
      resultados: r,
      custo_por_resultado: round(costPerResult(v.s.spend, r, T), 2),
      ctr: round(pct(v.s.inlineLinkClicks, v.s.impressions), 2),
    };
  });
  const melhor = [...criativos].filter((c) => c.resultados > 0 && T !== "alcance")
    .sort((a, b) => b.resultados - a.resultados || (a.custo_por_resultado ?? Infinity) - (b.custo_por_resultado ?? Infinity))[0];

  // Funil ponta a ponta do mês
  const at = n.atual;
  const etapasFunil: EtapaInput[] = [
    { chave: "impressoes", rotulo: "Impressões", valor: at ? at.all.impressions : null, ajuda: "Vezes em que os anúncios apareceram." },
    { chave: "cliques_link", rotulo: "Cliques no link", valor: at ? at.all.inlineLinkClicks : null, ajuda: "Pessoas que clicaram para ir ao destino do anúncio." },
  ];
  // A etapa final segue o resultado principal da conta (o mesmo do resumo); um lead avulso numa conta de
  // compras/mensagens não pode trocar "46 compras" por "1 lead". Leads só entram sozinhos quando o
  // resultado principal não é de conversão (alcance, tráfego...).
  if (T === "mensagens" || T === "cadastros" || T === "compras") {
    etapasFunil.push({ chave: "resultados", rotulo: info.label, valor: at ? at.res : null, ajuda: `${info.label} ${geradosDe(info.label)} pelos anúncios, contados pela Meta.` });
  } else if (T === "leads" || (at?.all.leads ?? 0) > 0) {
    etapasFunil.push({ chave: "leads", rotulo: "Leads", valor: at ? at.all.leads : null, ajuda: "Contatos deixados no formulário ou no site, contados pela Meta." });
  }
  if (at?.qualTodos != null) {
    etapasFunil.push({ chave: "qualificados", rotulo: "Qualificados", valor: at.qualTodos, ajuda: "Leads de formulário do mês que a equipe marcou como Qualificado ou Venda." });
    etapasFunil.push({ chave: "vendas", rotulo: "Vendas", valor: at.vendasFunil, ajuda: "Leads de formulário do mês marcados como Venda no funil de leads." });
  }

  // Metas de tráfego: configuradas no painel de cada conta (somadas); sem nenhuma, as do cadastro do cliente
  let verba = somaOuNull(metasConta.map((x) => x.m.verba_mes));
  let metaRes = somaOuNull(metasConta.map((x) => x.m.meta_resultados_mes));
  const custos = metasConta.map((x) => x.m.custo_meta).filter((v): v is number => v != null);
  let custoMeta = custos.length === 1 || (custos.length > 1 && custos.every((v) => v === custos[0])) ? custos[0] : null;
  if (verba == null && metaRes == null && custoMeta == null) {
    const cad = resolveMetas({}, fallback);
    verba = cad.verba_mes;
    metaRes = cad.meta_resultados_mes;
    custoMeta = cad.custo_meta;
  }

  const mesFechadoHaPouco = trafficMayChange(w.atual.mes, hoje);
  return {
    info,
    investimento: asTrio(trio((x) => x.all.spend)),
    resultados: asTrio(trio((x) => x.res)),
    custo: asTrio(trio((x) => x.custo)),
    leads: asTrio(trio((x) => x.all.leads)),
    qualificados: temQual ? asTrio(trio((x) => x.qualificados)) : null,
    custoQualificado: temQual ? asTrio(trio((x) => x.custoQualificado)) : null,
    funil: { etapas: montarFunil(etapasFunil) },
    metas: { verba, resultados: metaRes, custo: custoMeta },
    melhorCriativo: melhor
      ? { titulo: melhor.titulo, resultados: melhor.resultados, custo_por_resultado: melhor.custo_por_resultado, label_plural: info.label.toLowerCase(), label_singular: info.label_singular }
      : null,
    diasComDado: agg.atual ? w.dias : 0,
    secao: {
      contas: contas.map((c) => ({ id: c.id, nome: c.nome })),
      tipo_resultado: info.label,
      metricas,
      diario,
      campanhas,
      criativos,
      aviso_reprocessamento: mesFechadoHaPouco ? TRAFFIC_REPROCESS_NOTE : null,
    },
  };
}

// ===========================================================================
// Instagram (boletim do orgânico)
// ===========================================================================
interface InstagramCarregado {
  secao: NonNullable<ReportData["instagram"]>;
  kpis: Trio<Array<OrganicKpisDTO | null>>;
  boletins: BoletimResponse[];
  /** profile_picture_url de cada conta (na ordem das contas), para o logo da capa */
  fotos: Array<string | null>;
}

const FORMATO_ROTULO: Record<string, string> = { REELS: "Reels", CAROUSEL: "Carrossel", IMAGE: "Imagem", FEED_VIDEO: "Vídeo", STORY: "Story" };

async function carregarInstagram(clientId: string, contas: Array<{ id: string; username: string }>, mes: string, w: Janelas): Promise<InstagramCarregado | null> {
  if (!contas.length) return null;
  const porConta = await Promise.all(
    contas.map(async (c) => {
      const base = await loadOrganicBase({ clientId, igUserId: c.id, igUsername: c.username });
      const kp = (j: Janela) => (janelaVazia(j) ? Promise.resolve(null) : kpisDoIntervalo(base, j.inicio, j.fim));
      const [boletim, anterior, ano_anterior, diarias] = await Promise.all([
        buildBoletim(base, mes),
        kp(w.anterior),
        kp(w.ano_anterior),
        janelaVazia(w.atual) ? Promise.resolve([]) : listDailyMetrics(clientId, c.id, w.atual.inicio, w.atual.fim),
      ]);
      return {
        conta: {
          id: c.id,
          username: boletim.perfil || c.username,
          boletim: boletim as unknown,
          seguidores_diario: diarias.filter((r) => r.followersCount != null).map((r) => ({ data: r.date, seguidores: r.followersCount! })),
        },
        boletim,
        foto: base.data?.profilePictureUrl ?? null,
        kpis: { atual: boletim.kpis, anterior, ano_anterior },
      };
    }),
  );
  return {
    secao: { contas: porConta.map((x) => x.conta) },
    boletins: porConta.map((x) => x.boletim),
    fotos: porConta.map((x) => x.foto),
    kpis: {
      atual: porConta.map((x) => x.kpis.atual),
      anterior: porConta.map((x) => x.kpis.anterior),
      ano_anterior: porConta.map((x) => x.kpis.ano_anterior),
    },
  };
}

/** Alcance orgânico quando a Meta separa o pago; senão o alcance da conta (pode incluir anúncios). */
const alcanceOrg = (k: OrganicKpisDTO | null) => (k ? (k.pago ? k.pago.alcanceOrganico : k.alcance.valor) : null);

// ===========================================================================
// Tarefas e marcos
// ===========================================================================
async function carregarTarefas(clientId: string, mes: string) {
  const ini = `${mes}-01`;
  return prisma.task.findMany({
    where: {
      clientId,
      deletedAt: null,
      status: "DONE",
      visibility: "CLIENT", // relatório vai para o cliente: só o que ele já enxerga
      completedAt: { gte: brtStart(ini), lt: brtStart(addDaysIso(lastDayOf(mes), 1)) },
    },
    select: { title: true, completedAt: true, kind: true },
    orderBy: { completedAt: "desc" },
    take: 300,
  });
}

async function carregarMarcos(clientId: string, contas: string[], mes: string) {
  if (!contas.length) return [];
  return prisma.adsMarker.findMany({
    where: { clientId, adAccountId: { in: contas }, date: { gte: new Date(`${mes}-01T00:00:00Z`), lte: new Date(`${lastDayOf(mes)}T00:00:00Z`) } },
    select: { date: true, text: true },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });
}

// ===========================================================================
// Montagem
// ===========================================================================
export interface BuildOptions {
  /** Relógio (testes). Padrão: agora. */
  now?: Date;
}

/** Monta todos os dados do relatório de um cliente num mês (AAAA-MM). Sem notas/config (ver report.service). */
export async function buildReportData(clientId: string, mes: string, opts: BuildOptions = {}): Promise<ReportData> {
  const now = opts.now ?? new Date();
  const hoje = brtDay(now).date;
  if (typeof mes !== "string" || !REPORT_MONTH_RE.test(mes)) throw new ReportInputError("Mês inválido (use AAAA-MM).");
  if (mes > hoje.slice(0, 7)) throw new ReportInputError("Mês futuro: ainda não há dados.");

  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: {
      id: true, name: true, revenueGoalCents: true, currentRevenueCents: true,
      selectedAdAccountIds: true, selectedAdAccounts: true, selectedInstagramAccounts: true,
      targetCplCents: true, adBudgetCents: true, monthlyLeadsGoal: true, mainResultType: true, metaToken: true, metaTokenValid: true,
    },
  });
  if (!client) throw new ReportInputError("Cliente não encontrado.", 404);

  const t0 = Date.now();
  // Vendas, orgânico e tarefas: dados até hoje. Tráfego: até ontem (o dia de hoje só existe ao vivo na Meta).
  const w = janelasDoMes(mes, hoje);
  const wAds = janelasDoMes(mes, addDaysIso(hoje, -1));
  const parcial = w.parcial;

  const nomes = new Map<string, string>();
  if (Array.isArray(client.selectedAdAccounts)) {
    for (const a of client.selectedAdAccounts as Array<Record<string, unknown>>) {
      const id = normAct(a?.id ?? a?.account_id);
      if (id && typeof a?.name === "string") nomes.set(id, a.name);
    }
  }
  const contasAds = [...new Set((client.selectedAdAccountIds ?? []).map(normAct).filter((x): x is string => !!x))].map((id) => ({ id, nome: nomes.get(id) ?? id }));
  const contasIg = (Array.isArray(client.selectedInstagramAccounts) ? (client.selectedInstagramAccounts as Array<Record<string, unknown>>) : [])
    .filter((a) => a && /^\d{5,20}$/.test(String(a.id ?? "")))
    .map((a) => ({ id: String(a.id), username: typeof a.username === "string" ? a.username : "" }));
  const fallback: ClientFallback = {
    targetCplCents: client.targetCplCents,
    adBudgetCents: client.adBudgetCents,
    monthlyLeadsGoal: client.monthlyLeadsGoal,
    mainResultType: client.mainResultType,
    metaTokenOk: Boolean(client.metaToken) && client.metaTokenValid,
  };

  // Uma seção que falha não derruba o relatório: vira "sem dados" e fica no log
  const seguro = <T>(nome: string, p: Promise<T>): Promise<T | null> =>
    p.catch((e) => {
      logger.warn({ err: e instanceof Error ? e.message : String(e), clientId, mes, secao: nome }, "[reports] seção indisponível");
      return null;
    });
  const [vendas, trafego, instagram, tarefas, marcos] = await Promise.all([
    seguro("vendas", carregarVendas(client.id, w)),
    seguro("trafego", carregarTrafego(client.id, contasAds, wAds, fallback, hoje)),
    seguro("instagram", carregarInstagram(client.id, contasIg, mes, w)),
    seguro("tarefas", carregarTarefas(client.id, mes)),
    seguro("marcos", carregarMarcos(client.id, contasAds.map((c) => c.id), mes)),
  ]);

  // ---------- Resumo ----------
  const resumo: Metric[] = [];
  const pegar = (chave: string, lista: Metric[] | undefined) => lista?.find((m) => m.chave === chave);
  const sujeitos: Record<string, Sujeito> = {};
  if (trafego) {
    for (const k of ["investimento", "resultados", "custo_por_resultado", "leads", "qualificados", "custo_qualificado"]) {
      const m = pegar(k, trafego.secao.metricas);
      if (m) resumo.push(m);
    }
    sujeitos.resultados = SUJEITO_RESULTADO[trafego.info.tipo];
    sujeitos.custo_por_resultado = { texto: `o ${custoRotulo(trafego.info).toLocaleLowerCase("pt-BR")}`, plural: false };
  }
  if (vendas) {
    const fat = pegar("faturamento", vendas.secao.metricas)!;
    const ped = pegar("pedidos", vendas.secao.metricas)!;
    resumo.push(fat, { ...ped, chave: "vendas" });
    if (trafego) {
      // ROAS real e custo por venda: vendas confirmadas (todas, não só as atribuídas) contra o investimento em anúncios.
      // Mesmo recorte de dias nos dois lados só no mês fechado; no corrente o tráfego vai até ontem.
      const rv = (p: Periodo) => div(vendas.totais[p]?.faturamento ?? null, trafego.investimento[p]);
      const cv = (p: Periodo) => div(trafego.investimento[p], vendas.totais[p]?.pedidos || null);
      resumo.push(
        metrica({ chave: "roas", rotulo: "ROAS real", formato: "decimal", polaridade: "maior_melhor", origem: "misto",
          ajuda: "Faturamento confirmado ÷ investimento em anúncios. 3,0 = cada R$ 1 investido voltou R$ 3 em vendas (todas as vendas do mês, não só as que vieram dos anúncios).",
          valor: rv("atual"), anterior: rv("anterior"), ano_anterior: rv("ano_anterior") }),
        metrica({ chave: "custo_por_venda", rotulo: "Custo por venda", formato: "moeda", polaridade: "menor_melhor", origem: "misto",
          ajuda: "Investimento em anúncios ÷ vendas confirmadas no mês. Quanto menor, melhor.",
          valor: cv("atual"), anterior: cv("anterior"), ano_anterior: cv("ano_anterior") }),
      );
    }
  }
  if (instagram) {
    const k = instagram.kpis;
    const temSplit = k.atual.length > 0 && k.atual.every((x) => x?.pago != null);
    resumo.push(
      metrica({ chave: "seguidores", rotulo: "Seguidores", formato: "numero", polaridade: "maior_melhor", origem: "organico", escopo: "total",
        ajuda: "Total de seguidores do Instagram no fim do período (último registro do mês).",
        valor: somaTodosOuNull(k.atual.map((x) => x?.seguidores.total)), anterior: somaTodosOuNull(k.anterior.map((x) => x?.seguidores.total)),
        ano_anterior: somaTodosOuNull(k.ano_anterior.map((x) => x?.seguidores.total)) }),
      metrica({ chave: "novos_seguidores", rotulo: "Novos seguidores", formato: "numero", polaridade: "maior_melhor", origem: "organico",
        ajuda: "Pessoas que começaram a seguir o perfil no período (sem descontar quem deixou de seguir).",
        valor: somaOuNull(k.atual.map((x) => x?.seguidores.ganhos)), anterior: somaOuNull(k.anterior.map((x) => x?.seguidores.ganhos)),
        ano_anterior: somaOuNull(k.ano_anterior.map((x) => x?.seguidores.ganhos)) }),
      metrica({ chave: "alcance_organico", rotulo: temSplit ? "Alcance orgânico" : "Alcance no Instagram", formato: "numero", polaridade: "maior_melhor", origem: "organico",
        ajuda: temSplit
          ? "Contas diferentes alcançadas pelo conteúdo do perfil sem contar os anúncios."
          : "Contas diferentes alcançadas pelo perfil no período. Pode incluir pessoas alcançadas por anúncios que usam publicações do perfil.",
        valor: somaOuNull(k.atual.map(alcanceOrg)), anterior: somaOuNull(k.anterior.map(alcanceOrg)), ano_anterior: somaOuNull(k.ano_anterior.map(alcanceOrg)) }),
    );
  }

  // ---------- Metas ----------
  const dim = daysInMonthOf(mes);
  const metas: MetaAvaliada[] = [];
  const goal = Number(client.revenueGoalCents) / 100;
  if (goal > 0) {
    // Sem pedidos registrados: o valor digitado à mão no cadastro (só vale para o mês atual), como no dashboard
    const manual = !vendas && mes === hoje.slice(0, 7) && Number(client.currentRevenueCents) > 0 ? Number(client.currentRevenueCents) / 100 : null;
    metas.push(avaliarMeta({ rotulo: "Faturamento", formato: "moeda", tipo: "atingir", alvo: goal, atual: vendas?.totais.atual?.faturamento ?? manual,
      parcial, diasDecorridos: w.dias, diasNoMes: dim }));
  }
  if (trafego) {
    const mt = trafego.metas;
    if (mt.verba != null && mt.verba > 0) metas.push(avaliarMeta({ rotulo: "Verba de anúncios", formato: "moeda", tipo: "orcamento", alvo: mt.verba,
      atual: trafego.investimento.atual, parcial, diasDecorridos: trafego.diasComDado, diasNoMes: dim }));
    if (mt.resultados != null && mt.resultados > 0) metas.push(avaliarMeta({ rotulo: trafego.info.label, formato: "numero", tipo: "atingir", alvo: mt.resultados,
      atual: trafego.resultados.atual, parcial, diasDecorridos: trafego.diasComDado, diasNoMes: dim }));
    if (mt.custo != null && mt.custo > 0) metas.push(avaliarMeta({ rotulo: custoRotulo(trafego.info), formato: "moeda", tipo: "teto", alvo: mt.custo,
      atual: trafego.custo.atual, parcial, diasDecorridos: trafego.diasComDado, diasNoMes: dim }));
  }

  // ---------- Destaques ----------
  let melhorPost: PostDestaque | null = null;
  for (const b of instagram?.boletins ?? []) {
    const p = b.extras.topAlcance[0];
    if (p?.reach != null && (!melhorPost || p.reach > melhorPost.alcance)) melhorPost = { alcance: p.reach, formato: FORMATO_ROTULO[p.formato] ?? null };
  }
  const destaques = buildDestaques({ mes, parcial, metricas: resumo, metas, sujeitos, melhorCriativo: trafego?.melhorCriativo ?? null, melhorPost });

  // ---------- Linha do tempo e entregas ----------
  const diaBrt = (d: Date) => brtDay(d).date;
  const linha: ReportData["linha_do_tempo"] = [
    ...(marcos ?? []).map((m) => ({ data: m.date.toISOString().slice(0, 10), texto: m.text, origem: "marco" as const })),
    // Rotinas recorrentes ficam só em "Entregas"; na linha do tempo entram as entregas pontuais (projetos, avulsas)
    ...(tarefas ?? []).filter((t) => t.completedAt && t.kind !== "RECURRING").map((t) => ({ data: diaBrt(t.completedAt!), texto: `Concluído: ${t.title}`, origem: "tarefa" as const })),
  ].sort((a, b) => a.data.localeCompare(b.data) || (a.origem === b.origem ? 0 : a.origem === "marco" ? -1 : 1));
  const entregas = (tarefas ?? []).filter((t) => t.completedAt).map((t) => ({ titulo: t.title, concluida_em: t.completedAt!.toISOString() }));

  const ms = Date.now() - t0;
  if (ms > 2000) logger.warn({ clientId, mes, ms }, "[reports] relatório lento");

  return {
    versao: 1,
    // Sem campo de logo no cliente: foto de perfil do Instagram (1ª conta com URL ainda válida); senão a inicial
    cliente: { id: client.id, nome: client.name, logo_url: (instagram?.fotos ?? []).map((f) => logoDoPerfil(f, now.getTime())).find((f) => f != null) ?? null },
    mes,
    rotulo_mes: rotuloMes(mes),
    periodo: { inicio: `${mes}-01`, fim: parcial ? hoje : lastDayOf(mes) },
    parcial,
    emitido_em: now.toISOString(),
    resumo: { metricas: resumo, destaques },
    metas: { itens: metas.map(({ tipo: _tipo, ...m }) => m) },
    vendas: vendas?.secao ?? null,
    trafego: trafego?.secao ?? null,
    funil: trafego && trafego.funil.etapas.length ? trafego.funil : null,
    instagram: instagram?.secao ?? null,
    linha_do_tempo: linha,
    entregas,
  };
}
