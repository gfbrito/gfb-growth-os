/**
 * Leads qualificados por campanha/conjunto/anúncio (docs/PLANO_FUNIL_LEADS_META.md §5.4).
 * Conta leads pela data do lead (dia BRT), etapa em QUALIFIED_STAGES, atribuídos por AdsLead.campaignId/adsetId/adId,
 * no mesmo escopo de formulários da conta que as rotas de leads. Razões sempre como razão das somas.
 */
import { QUALIFIED_STAGES } from "./traffic.stages.js";
import { metric, ratio, round } from "./traffic.metrics.js";
import type { Metric, MetricasLinha } from "./traffic.types.js";

export interface LeadCount { leads: number; qualificados: number; }
/** Linha agrupada do banco: um grupo (campanha, conjunto, anúncio, etapa) com n leads. */
export interface LeadGroupRow { campaignId: string | null; adsetId: string | null; adId: string | null; stage: string; n: number; }
export interface QualCounts {
  total: LeadCount;
  campanha: Map<string, LeadCount>;
  conjunto: Map<string, LeadCount>;
  anuncio: Map<string, LeadCount>;
}

const isQualified = (stage: string) => (QUALIFIED_STAGES as readonly string[]).includes(stage);
const bump = (m: Map<string, LeadCount>, id: string | null, n: number, q: boolean) => {
  if (!id) return;
  const c = m.get(id) ?? { leads: 0, qualificados: 0 };
  c.leads += n;
  if (q) c.qualificados += n;
  m.set(id, c);
};

export function emptyCounts(): QualCounts {
  return { total: { leads: 0, qualificados: 0 }, campanha: new Map(), conjunto: new Map(), anuncio: new Map() };
}

/** Agrega as linhas agrupadas por nível. Leads sem atribuição entram só no total. */
export function aggregateLeadGroups(rows: LeadGroupRow[]): QualCounts {
  const out = emptyCounts();
  for (const r of rows) {
    if (!Number.isFinite(r.n) || r.n <= 0) continue;
    const q = isQualified(r.stage);
    out.total.leads += r.n;
    if (q) out.total.qualificados += r.n;
    bump(out.campanha, r.campaignId, r.n, q);
    bump(out.conjunto, r.adsetId, r.n, q);
    bump(out.anuncio, r.adId, r.n, q);
  }
  return out;
}

export function sumCounts(items: Array<LeadCount | undefined>): LeadCount {
  const t = { leads: 0, qualificados: 0 };
  for (const c of items) if (c) { t.leads += c.leads; t.qualificados += c.qualificados; }
  return t;
}

/** Soma as contagens só das campanhas `ids` (mesmo recorte do investimento); ids repetidos contam uma vez. */
export function sumForIds(m: Map<string, LeadCount>, ids: Iterable<string>): LeadCount {
  return sumCounts([...new Set(ids)].map((id) => m.get(id)));
}

/** custo = investimento ÷ qualificados (null se 0); taxa = qualificados ÷ leads, em % (null se 0 leads). */
export function qualRatios(spend: number, c: LeadCount | undefined): Pick<MetricasLinha, "qualificados" | "custo_qualificado" | "taxa_qualificacao"> {
  const q = c?.qualificados ?? 0;
  const l = c?.leads ?? 0;
  const taxa = ratio(q, l);
  return { qualificados: q, custo_qualificado: round(ratio(spend, q), 2), taxa_qualificacao: taxa == null ? null : round(taxa * 100, 2) };
}

/** KPIs da Visão geral. `prev` null = sem comparação. `cur`/`prev` são somas de leads; gastos já no mesmo recorte. */
export function qualKpis(cur: LeadCount, curSpend: number, prev: LeadCount | null, prevSpend: number | null) {
  const a = qualRatios(curSpend, cur);
  const b = prev ? qualRatios(prevSpend ?? 0, prev) : null;
  return {
    qualificados: metric(a.qualificados ?? 0, b?.qualificados ?? null, "maior", 0),
    custo_qualificado: metric(a.custo_qualificado ?? null, b?.custo_qualificado ?? null, "menor"),
    taxa_qualificacao: metric(a.taxa_qualificacao ?? null, b?.taxa_qualificacao ?? null, "maior"),
  } satisfies Record<string, Metric>;
}

const brtStart = (d: string) => new Date(`${d}T03:00:00.000Z`);
const brtEndExcl = (d: string) => new Date(brtStart(d).getTime() + 86400_000);

/**
 * Leads do período (dias BRT inclusivos) no escopo de formulários da conta, agrupados por atribuição e etapa.
 * Leads orgânicos ficam de fora (não têm custo). Escopo igual ao leadScope de traffic.routes.ts.
 */
export async function loadLeadCounts(clientId: string, conta: string, since: string, until: string): Promise<QualCounts> {
  // import tardio: os helpers puros acima são testáveis sem banco/ambiente
  const [{ prisma }, repo, { ownedWhere }] = await Promise.all([import("../../services/db.js"), import("./traffic.repo.js"), import("./leadRouting.js")]);
  const [acc, all] = await Promise.all([repo.listLeadForms(clientId, conta), repo.listLeadForms(clientId)]);
  const ids = new Set(acc.map((f) => f.id));
  if (ids.size === 0 || since > until) return emptyCounts();
  const allIds = new Set(all.map((f) => f.id));
  const sameAsAll = ids.size === allIds.size && [...allIds].every((id) => ids.has(id));
  // FIX-lead-cliente: só linha com prova de dono conta
  const groups = await prisma.adsLead.groupBy({
    by: ["campaignId", "adsetId", "adId", "stage"],
    where: {
      clientId, isOrganic: false,
      ...ownedWhere(),
      createdTime: { gte: brtStart(since), lt: brtEndExcl(until) },
      ...(sameAsAll ? {} : { formId: { in: [...ids] } }),
    },
    _count: { _all: true },
  });
  return aggregateLeadGroups(groups.map((g) => ({ campaignId: g.campaignId, adsetId: g.adsetId, adId: g.adId, stage: g.stage, n: g._count._all })));
}

// ---------------------------------------------------------------------------
// ADS-7: vendas do CRM (Orders ligados aos leads de anúncio por ads_leads.crm_lead_id)
// ---------------------------------------------------------------------------
export interface CrmSales { vendas: number; receita: number; /** pedidos em outra moeda, fora do cálculo (ADS-7) */ foraDaMoeda?: number; }

/**
 * Soma só os pedidos na moeda da conta de anúncios (ADS-7). Não há tabela de câmbio no sistema:
 * pedido em outra moeda fica fora do cálculo e é contado em `foraDaMoeda`. Conta sem moeda
 * conhecida = BRL (default da conta e do pedido). Pura.
 */
export function crmSalesInCurrency(groups: Array<{ currency: string | null; n: number; grossCents: bigint | number | null }>, accountCurrency: string | null | undefined): CrmSales {
  const target = (accountCurrency || "BRL").trim().toUpperCase();
  const out: CrmSales = { vendas: 0, receita: 0, foraDaMoeda: 0 };
  for (const g of groups) {
    if ((g.currency || "BRL").trim().toUpperCase() === target) {
      out.vendas += g.n;
      out.receita += Number(g.grossCents ?? 0) / 100;
    } else out.foraDaMoeda! += g.n;
  }
  out.receita = Math.round(out.receita * 100) / 100;
  return out;
}

/** Aviso dos pedidos que ficaram fora do ROAS do CRM por estarem em outra moeda. Pura. */
export function crmCurrencyNotice(s: CrmSales | null): string | null {
  const n = s?.foraDaMoeda ?? 0;
  if (n <= 0) return null;
  return n === 1 ? "1 pedido em outra moeda fora do cálculo" : `${n} pedidos em outra moeda fora do cálculo`;
}

/** vendas, receita (R$), custo por venda = investimento ÷ vendas, ROAS = receita ÷ investimento. Pura. */
export function crmSalesKpis(cur: CrmSales, curSpend: number, prev: CrmSales | null, prevSpend: number | null) {
  const cpv = (s: CrmSales, spend: number) => round(ratio(spend, s.vendas), 2);
  const roas = (s: CrmSales, spend: number) => round(ratio(s.receita, spend), 2);
  return {
    vendas_crm: metric(cur.vendas, prev ? prev.vendas : null, "maior", 0),
    receita_crm: metric(cur.receita, prev ? prev.receita : null, "maior"),
    custo_venda_crm: metric(cpv(cur, curSpend), prev ? cpv(prev, prevSpend ?? 0) : null, "menor"),
    roas_crm: metric(roas(cur, curSpend), prev ? roas(prev, prevSpend ?? 0) : null, "maior"),
  } satisfies Record<string, Metric>;
}

/**
 * Pedidos CONFIRMED do período (data do pedido, dias BRT) cujo contato veio de um lead de anúncio desta
 * conta (escopo de formulários igual ao de loadLeadCounts). Receita = bruto, só dos pedidos na moeda da
 * conta de anúncios (os demais ficam em `foraDaMoeda`).
 */
export async function loadCrmSales(clientId: string, conta: string, since: string, until: string): Promise<CrmSales> {
  const [{ prisma }, repo, { ownedWhere }] = await Promise.all([import("../../services/db.js"), import("./traffic.repo.js"), import("./leadRouting.js")]);
  if (since > until) return { vendas: 0, receita: 0 };
  const [acc, all, account] = await Promise.all([repo.listLeadForms(clientId, conta), repo.listLeadForms(clientId), repo.getAccount(clientId, conta)]);
  const ids = new Set(acc.map((f) => f.id));
  if (ids.size === 0) return { vendas: 0, receita: 0 };
  const allIds = new Set(all.map((f) => f.id));
  const sameAsAll = ids.size === allIds.size && [...allIds].every((id) => ids.has(id));
  const linked = await prisma.adsLead.findMany({
    where: { clientId, isOrganic: false, crmLeadId: { not: null }, ...ownedWhere(), ...(sameAsAll ? {} : { formId: { in: [...ids] } }) },
    select: { crmLeadId: true },
    distinct: ["crmLeadId"],
  });
  const leadIds = linked.map((l) => l.crmLeadId).filter((x): x is string => !!x);
  if (!leadIds.length) return { vendas: 0, receita: 0 };
  const groups = await prisma.order.groupBy({
    by: ["currency"],
    where: {
      clientId,
      status: "CONFIRMED",
      leadId: { in: leadIds },
      // orders.created_at é timestamptz: intervalo [início do dia, fim do dia) de Brasília em Date
      createdAt: { gte: brtStart(since), lt: brtEndExcl(until) },
    },
    _count: { _all: true },
    _sum: { grossAmountCents: true },
  });
  return crmSalesInCurrency(groups.map((g) => ({ currency: g.currency, n: g._count._all, grossCents: g._sum.grossAmountCents })), account?.currency);
}
