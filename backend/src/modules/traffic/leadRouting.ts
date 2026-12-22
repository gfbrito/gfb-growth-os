/**
 * Roteamento do lead de formulário da Meta para o cliente dono (FIX-lead-cliente, H1-12 / DST-29).
 *
 * Regra: o dono do lead é o cliente dono do anúncio (`ad_id` → ads_ads → conta → cliente). Anúncio ainda não
 * lido pela estrutura cai no conjunto (`adset_id`) e depois na campanha (`campaign_id`), que a busca também traz.
 * Achado o objeto, o dono só vale com vínculo atual: o cliente existe e não está CANCELADO, a conta do objeto
 * está entre as contas selecionadas dele e nenhum outro cliente vigente seleciona a mesma conta (R4).
 * O vínculo atual filtra os donos ANTES de "vários donos": cópia histórica (cliente CANCELADO/apagado ou que não
 * seleciona mais a conta) não deixa o lead ambíguo. Sem objeto conhecido, a página decide só quando um único
 * cliente vigente a usa por uma conta que ele seleciona hoje. O resto fica em QUARENTENA: não é gravado em cliente
 * nenhum, não dispara aviso e vira pendência durável sem dado pessoal (ads_lead_quarantine, leadRouting.estado.ts).
 * Linha já gravada sem nenhuma referência usa a página do formulário; sem ela, quarentena (R2).
 *
 * Rodada 3: a decisão fica gravada na linha (ads_leads.routing_state = OWNED | BLOCKED_OTHER_OWNER | QUARANTINED,
 * mais dono, motivo e quando). Toda leitura libera só OWNED (ownedWhere/isReleased); linha sem estado fica retida
 * ("nunca libere sem prova"). Mudança de vínculo ou de estrutura retira a prova e o ciclo de 1 min reavalia.
 *
 * As consultas de vínculo são globais de propósito: página ou conta usada por cliente de outra organização
 * continua ambígua. Cliente apagado ou CANCELADO não conta (rastro histórico não decide).
 *
 * Chave: LEAD_OWNER_GUARD_DISABLED=1 volta ao comportamento anterior (leituras ignoram routing_state). Ligado por
 * padrão (privacidade).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { flag } from "../../config/flags.js";

/** false só com LEAD_OWNER_GUARD_DISABLED=1. */
export function leadOwnerGuardOn(): boolean {
  return !flag("LEAD_OWNER_GUARD_DISABLED");
}

export interface LeadRefs {
  adId: string | null;
  adsetId: string | null;
  campaignId: string | null;
  pageId: string | null;
}

export type QuarantineReason =
  /** o mesmo anúncio (ou conjunto/campanha) aparece em mais de um cliente */
  | "anuncio_em_varios_clientes"
  /** a conta do anúncio está selecionada por mais de um cliente vigente */
  | "conta_em_varios_clientes"
  /** o cliente do anúncio não existe mais, está CANCELADO ou não seleciona mais a conta */
  | "dono_sem_vinculo_atual"
  /** lead sem anúncio (orgânico) numa página usada por mais de um cliente */
  | "sem_anuncio_pagina_compartilhada"
  /** anúncio que nenhum cliente conhece, numa página usada por mais de um cliente */
  | "anuncio_desconhecido_pagina_compartilhada"
  /** página que nenhum cliente vigente usa */
  | "pagina_sem_cliente"
  /** lead sem anúncio, sem página e sem página no formulário */
  | "sem_referencia";

export type LeadRoute =
  | { ok: true; clientId: string; adAccountId: string | null; via: "anuncio" | "conjunto" | "campanha" | "pagina" }
  | { ok: false; reason: QuarantineReason; clientIds: string[] };

export interface ObjOwner {
  clientId: string;
  adAccountId: string;
}
export type Level = "anuncio" | "conjunto" | "campanha";

/** "123" e "act_123" viram "act_123" (mesma regra de traffic.scheduler normAct). */
export function normAct(id: string): string {
  const s = String(id ?? "").trim();
  return /^\d+$/.test(s) ? `act_${s}` : s;
}

/** Vínculos vigentes: cliente vigente → contas selecionadas (normalizadas). */
export type LiveClients = Map<string, Set<string>>;

/** Um uso de página no rastro da estrutura: cliente e a conta do conjunto/criativo que usa a página. */
export interface PageUse {
  clientId: string;
  adAccountId: string | null;
}

/** O cliente tem vínculo atual com a conta: existe, não está CANCELADO e seleciona a conta. */
const linked = (live: LiveClients, clientId: string, acct: string | null | undefined) => !!acct && !!live.get(clientId)?.has(normAct(acct));

/**
 * Decisão pura. `found`: donos do primeiro nível conhecido (anúncio, senão conjunto, senão campanha).
 * `pageUses`: quem usa a página (null = lead sem página); aceita id de cliente solto (testes antigos, sem conta).
 * `live`: vínculos vigentes; sem ele, não confere vínculo (só os testes da decisão básica).
 *
 * Com `live`, cópia histórica não decide: o dono do objeto só conta se o cliente é vigente e seleciona a conta do
 * objeto; depois disso, mais de um cliente = ambíguo. Na página, o mesmo: só conta o uso cuja conta o cliente
 * seleciona hoje (cliente que desmarcou a conta não divide mais a página).
 */
export function decideLeadRoute(found: { level: Level; owners: ObjOwner[] } | null, pageUses: Array<PageUse | string> | null, hasAdRef: boolean, live?: LiveClients): LeadRoute {
  if (found && found.owners.length) {
    const all = [...new Set(found.owners.map((o) => o.clientId))].sort();
    const current = live ? found.owners.filter((o) => linked(live, o.clientId, o.adAccountId)) : found.owners;
    const clients = [...new Set(current.map((o) => o.clientId))].sort();
    if (!clients.length) return { ok: false, reason: "dono_sem_vinculo_atual", clientIds: all };
    if (clients.length > 1) return { ok: false, reason: "anuncio_em_varios_clientes", clientIds: clients };
    const owner = clients[0];
    const accs = [...new Set(current.map((o) => normAct(o.adAccountId)))];
    if (live) {
      const others = new Set<string>();
      for (const [cid, set] of live) if (cid !== owner && accs.some((a) => set.has(a))) others.add(cid);
      if (others.size) return { ok: false, reason: "conta_em_varios_clientes", clientIds: [owner, ...others].sort() };
    }
    return { ok: true, clientId: owner, adAccountId: accs.length === 1 ? accs[0] : null, via: found.level };
  }
  if (pageUses === null) return { ok: false, reason: "sem_referencia", clientIds: [] };
  const uses = pageUses.map((u) => (typeof u === "string" ? { clientId: u, adAccountId: null } : u));
  const clients = [...new Set(uses.filter((u) => !live || (u.adAccountId ? linked(live, u.clientId, u.adAccountId) : live.has(u.clientId))).map((u) => u.clientId))].sort();
  if (clients.length === 1) return { ok: true, clientId: clients[0], adAccountId: null, via: "pagina" };
  if (clients.length === 0) return { ok: false, reason: "pagina_sem_cliente", clientIds: [] };
  return { ok: false, reason: hasAdRef ? "anuncio_desconhecido_pagina_compartilhada" : "sem_anuncio_pagina_compartilhada", clientIds: clients };
}

/** Consultas que o roteador usa (os testes passam falsas). */
export interface RoutingLookup {
  /** Donos (cliente, conta) de cada id, no nível dado, em todos os clientes. */
  owners: (level: Level, ids: string[]) => Promise<Map<string, ObjOwner[]>>;
  /** Quem usa a página, com a conta do uso (rastro de estrutura; o roteador filtra pelo vínculo atual). */
  pageClients: (pageId: string) => Promise<Array<PageUse | string>>;
  /** Clientes vigentes (existem e não CANCELADO) com as contas selecionadas. Sem ele, não confere vínculo. */
  liveClients?: () => Promise<LiveClients>;
  /** Página do formulário gravada para o cliente (linha antiga sem page_id). */
  formPage?: (clientId: string, formId: string) => Promise<string | null>;
}

const TABLE: Record<Level, string> = { anuncio: "ads_ads", conjunto: "ads_adsets", campanha: "ads_campaigns" };

export const dbRoutingLookup: RoutingLookup = {
  owners: async (level, ids) => {
    const out = new Map<string, ObjOwner[]>();
    if (!ids.length) return out;
    // 1 consulta por lote e por nível, pelo índice só de id (ads_*_id_idx, FIX-lead-cliente).
    const rows = await prisma.$queryRaw<Array<{ id: string; client_id: string; ad_account_id: string }>>(Prisma.sql`
      SELECT DISTINCT id, client_id, ad_account_id FROM ${Prisma.raw(`"${TABLE[level]}"`)} WHERE id = ANY(${ids}::text[])`);
    for (const r of rows) {
      const list = out.get(r.id) ?? [];
      list.push({ clientId: r.client_id, adAccountId: r.ad_account_id });
      out.set(r.id, list);
    }
    return out;
  },
  pageClients: async (pageId) => {
    const rows = await prisma.$queryRaw<Array<{ client_id: string; ad_account_id: string | null }>>(Prisma.sql`
      SELECT client_id, ad_account_id FROM ads_adsets WHERE promoted_object->>'page_id' = ${pageId}
      UNION
      SELECT client_id, ad_account_id FROM ads_creatives WHERE page_id = ${pageId}`);
    return rows.map((r) => ({ clientId: r.client_id, adAccountId: r.ad_account_id }));
  },
  liveClients: async () => {
    const rows = await prisma.client.findMany({ where: { status: { not: "CANCELADO" } }, select: { id: true, selectedAdAccountIds: true } });
    return new Map(rows.map((c) => [c.id, new Set((c.selectedAdAccountIds ?? []).map(normAct))]));
  },
  formPage: async (clientId, formId) =>
    (await prisma.adsLeadForm.findUnique({ where: { clientId_id: { clientId, id: formId } }, select: { pageId: true } }))?.pageId ?? null,
};

const LEVELS: Array<[Level, keyof LeadRefs]> = [["anuncio", "adId"], ["conjunto", "adsetId"], ["campanha", "campaignId"]];
const NO_REFS: LeadRefs = { adId: null, adsetId: null, campaignId: null, pageId: null };

/**
 * Roteador com cache (um por execução do job, do webhook ou do ciclo do aviso). `prime` busca em lote:
 * anúncios de todos; conjunto só de quem tem anúncio desconhecido; campanha só de quem segue sem dono.
 */
export class LeadRouter {
  private cache: Record<Level, Map<string, ObjOwner[]>> = { anuncio: new Map(), conjunto: new Map(), campanha: new Map() };
  private pages = new Map<string, Promise<Array<PageUse | string>>>();
  private live: Promise<LiveClients | undefined> | null = null;
  constructor(private lookup: RoutingLookup = dbRoutingLookup) {}

  private known(level: Level, id: string | null): boolean {
    return !!id && (this.cache[level].get(id)?.length ?? 0) > 0;
  }

  async prime(refs: LeadRefs[]): Promise<void> {
    let pending = refs;
    for (const [level, key] of LEVELS) {
      const ids = [...new Set(pending.map((r) => r[key]).filter((x): x is string => !!x && !this.cache[level].has(x)))];
      if (ids.length) {
        const found = await this.lookup.owners(level, ids);
        for (const id of ids) this.cache[level].set(id, found.get(id) ?? []);
      }
      pending = pending.filter((r) => !this.known(level, r[key]));
      if (!pending.length) break;
    }
  }

  liveClients(): Promise<LiveClients | undefined> {
    if (!this.live) this.live = this.lookup.liveClients ? this.lookup.liveClients() : Promise.resolve(undefined);
    return this.live;
  }

  async pageClientsOf(pageId: string): Promise<Array<PageUse | string>> {
    if (!this.pages.has(pageId)) this.pages.set(pageId, this.lookup.pageClients(pageId));
    return this.pages.get(pageId)!;
  }

  async route(r: LeadRefs): Promise<LeadRoute> {
    let found: { level: Level; owners: ObjOwner[] } | null = null;
    for (const [level, key] of LEVELS) {
      const id = r[key];
      if (!id) continue;
      if (!this.cache[level].has(id)) await this.prime([{ ...NO_REFS, [key]: id }]);
      const owners = this.cache[level].get(id) ?? [];
      if (owners.length) {
        found = { level, owners };
        break;
      }
    }
    const pageClients = !found && r.pageId ? await this.pageClientsOf(r.pageId) : null;
    return decideLeadRoute(found, pageClients, !!(r.adId || r.adsetId || r.campaignId), await this.liveClients());
  }

  /** Página do formulário (linha sem referência); null sem a consulta ou sem página. */
  async formPage(clientId: string, formId: string | null | undefined): Promise<string | null> {
    if (!formId || !this.lookup.formPage) return null;
    return this.lookup.formPage(clientId, formId);
  }
}

export interface StoredLeadRefs {
  clientId: string;
  id: string;
  formId?: string | null;
  adId?: string | null;
  adsetId?: string | null;
  campaignId?: string | null;
  pageId?: string | null;
}

/**
 * Dono de uma linha já gravada em ads_leads. Sem nenhuma referência, usa a página do formulário (R2);
 * sem ela, quarentena (ausência de referência não prova dono).
 */
export async function routeStoredLead(router: LeadRouter, l: StoredLeadRefs): Promise<{ refs: LeadRefs; route: LeadRoute }> {
  const refs: LeadRefs = { adId: l.adId ?? null, adsetId: l.adsetId ?? null, campaignId: l.campaignId ?? null, pageId: l.pageId ?? null };
  if (!refs.adId && !refs.adsetId && !refs.campaignId && !refs.pageId) refs.pageId = await router.formPage(l.clientId, l.formId);
  if (!refs.adId && !refs.adsetId && !refs.campaignId && !refs.pageId) return { refs, route: { ok: false, reason: "sem_referencia", clientIds: [] } };
  return { refs, route: await router.route(refs) };
}

/** true = a linha pertence ao próprio cliente. */
export const ownsStoredLead = (r: LeadRoute, clientId: string) => r.ok && r.clientId === clientId;

// ---------------------------------------------------------------------------
// Estado persistido (ads_leads.routing_state): toda leitura do cliente só libera OWNED
// ---------------------------------------------------------------------------
export type RoutingState = "OWNED" | "BLOCKED_OTHER_OWNER" | "QUARANTINED";
export const ROUTING_OWNED: RoutingState = "OWNED";

/** Estado da linha gravada no cliente `clientId` a partir da rota. */
export function stateOf(route: LeadRoute, clientId: string): { state: RoutingState; owner: string | null; reason: string } {
  if (route.ok) return route.clientId === clientId ? { state: "OWNED", owner: clientId, reason: route.via } : { state: "BLOCKED_OTHER_OWNER", owner: route.clientId, reason: "outro_dono" };
  return { state: "QUARANTINED", owner: null, reason: route.reason };
}

/**
 * Filtro do Prisma para toda leitura de ads_leads de um cliente: só linha com prova de dono (OWNED). Linha sem estado
 * (antes do backfill, ou com vínculo mudado à espera da reavaliação) fica retida. Guarda desligada: sem filtro.
 */
export function ownedWhere(): { routingState?: string } {
  return leadOwnerGuardOn() ? { routingState: ROUTING_OWNED } : {};
}

/** true = a linha pode ser liberada (OWNED, ou guarda desligada). */
export function isReleased(routingState: string | null | undefined): boolean {
  return !leadOwnerGuardOn() || routingState === ROUTING_OWNED;
}

/** Valor para `AND (${guardaDesligada()} OR l.routing_state = 'OWNED')` nas consultas SQL. */
export function guardaDesligada(): boolean {
  return !leadOwnerGuardOn();
}

type Log = Pick<typeof logger, "warn">;

/**
 * Evento de quarentena ou de lead de outro cliente. Sem PII: só ids da Meta e ids internos de cliente.
 */
export function logLeadRouting(
  log: Log,
  e: { origem: "busca" | "webhook" | "aviso" | "fila" | "funil" | "reavaliacao"; leadgenId: string; jobClientId: string | null; refs: LeadRefs; formId?: string | null; route: LeadRoute; acao: string }
): void {
  log.warn(
    {
      tipo: "lead_roteamento",
      origem: e.origem,
      leadgen_id: e.leadgenId,
      cliente_job: e.jobClientId,
      page_id: e.refs.pageId,
      form_id: e.formId ?? null,
      ad_id: e.refs.adId,
      adset_id: e.refs.adsetId,
      campaign_id: e.refs.campaignId,
      ...(e.route.ok ? { dono: e.route.clientId, via: e.route.via } : { quarentena: e.route.reason, clientes: e.route.clientIds }),
      acao: e.acao,
    },
    e.route.ok ? "Lead de outro cliente: gravado/avisado só no dono" : "Lead em quarentena: sem cliente, sem aviso"
  );
}
