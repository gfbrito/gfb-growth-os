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
  const [{ prisma }, repo] = await Promise.all([import("../../services/db.js"), import("./traffic.repo.js")]);
  const [acc, all] = await Promise.all([repo.listLeadForms(clientId, conta), repo.listLeadForms(clientId)]);
  const ids = new Set(acc.map((f) => f.id));
  if (ids.size === 0 || since > until) return emptyCounts();
  const allIds = new Set(all.map((f) => f.id));
  const sameAsAll = ids.size === allIds.size && [...allIds].every((id) => ids.has(id));
  const groups = await prisma.adsLead.groupBy({
    by: ["campaignId", "adsetId", "adId", "stage"],
    where: {
      clientId, isOrganic: false,
      createdTime: { gte: brtStart(since), lt: brtEndExcl(until) },
      ...(sameAsAll ? {} : { formId: { in: [...ids] } }),
    },
    _count: { _all: true },
  });
  return aggregateLeadGroups(groups.map((g) => ({ campaignId: g.campaignId, adsetId: g.adsetId, adId: g.adId, stage: g.stage, n: g._count._all })));
}
