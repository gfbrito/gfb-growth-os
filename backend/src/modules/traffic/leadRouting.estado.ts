/**
 * Estado persistido do roteamento do lead (FIX-lead-cliente, rodada 3).
 *
 * `ads_leads.routing_state` diz, linha a linha, se o lead pertence ao cliente da linha:
 *   - OWNED: provado (anúncio → conta → cliente com vínculo atual; sem anúncio conhecido, página de um cliente só);
 *   - BLOCKED_OTHER_OWNER: o dono provado é outro cliente (routing_owner_client_id);
 *   - QUARANTINED: sem dono único provado (routing_reason);
 *   - nulo: ainda sem prova (antes do backfill, ou vínculo mudado à espera da reavaliação).
 * Toda leitura, aviso, envio à Meta, CRM e automação só libera OWNED (leadRouting.ts, ownedWhere/isReleased).
 *
 * Quem grava o estado:
 *   - a busca e o webhook, na gravação (OWNED; o lead de outro dono ou sem dono não é gravado e vira pendência);
 *   - a reavaliação (job de 1 min + chute): linhas sujas (vínculo mudou), linhas retidas antigas, pendências;
 *   - o backfill (backend/scripts/backfill-fix-lead-cliente.mjs), só com o ok do dono, para as linhas sem estado.
 *
 * O que suja (retém e reavalia) uma linha:
 *   - mudança da foto do vínculo de algum cliente (vigente + contas selecionadas; lead_routing_links), seja qual for
 *     o caminho que mudou o cliente: as linhas dos clientes afetados voltam a nulo até a reavaliação;
 *   - estrutura sincronizada (anúncios e páginas de uma conta): linha OWNED de outro cliente com o mesmo anúncio,
 *     ou com dono pela mesma página, volta a nulo; linha retida com o anúncio é reavaliada.
 *
 * Pendência (ads_lead_quarantine): só ids. Aberta = sem dono; resolvida = dono provado, falta gravar nele; entregue
 * = o dono tem a linha. O replay relê o lead pela Graph com o token do dono e grava nele, mesmo sem busca agendada
 * do dono e com o webhook já respondido.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming, trackTimer } from "../../utils/shutdown.js";
import { registerScheduler, runTick, wake } from "../ops/heartbeat.js";
import {
  LeadRouter, ROUTING_OWNED, leadOwnerGuardOn, logLeadRouting, normAct, routeStoredLead, stateOf,
  type LeadRefs, type LeadRoute, type LiveClients, type StoredLeadRefs,
} from "./leadRouting.js";

type Fn = (args: any) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Marca do motivo de cancelamento na fila: aviso retido pelo roteamento (o lead volta a PENDING, retido). */
export const ROUTING_MARK = "retido pelo roteamento";
/** Pulos gravados pelas rodadas 1 e 2 (SKIPPED): a reavaliação que prova o dono reabre o aviso. */
export const NOT_OWNER_TEXT = "Não avisado: o anúncio do lead pertence a outro cliente (roteamento)";
export const QUARANTINE_TEXT = "Não avisado: lead em quarentena (página usada por mais de um cliente, sem anúncio de um cliente só)";

const OPEN_NOTIFY = ["PENDING", "SENDING", "RETRY"];
/** Linha OWNED reavaliada há menos que isto não é reavaliada pela varredura das retidas. */
const SWEEP_MIN_AGE_MS = 10 * 60_000;
/** Pendência sem Graph depois disto vira descartada (a Meta só devolve leads de 90 dias). */
const PENDENCY_MAX_AGE_MS = 90 * 86_400_000;

// ---------------------------------------------------------------------------
// Avaliação de linhas gravadas
// ---------------------------------------------------------------------------
export const EVAL_SELECT = {
  clientId: true, id: true, formId: true, adId: true, adsetId: true, campaignId: true, pageId: true,
  routingState: true, routingDirtyAt: true, routingVersion: true, notifiedAt: true, notifyStatus: true, notifyError: true,
} as const;

export type EvalRow = StoredLeadRefs & {
  routingState: string | null;
  routingDirtyAt: Date | null;
  /** versão lida: a escrita só vale se ainda for esta (compare-and-set) */
  routingVersion: bigint | number;
  notifiedAt: Date | null;
  notifyStatus: string;
  notifyError: string | null;
};

/**
 * Colunas do aviso quando a linha vira OWNED depois de retida. Aviso ainda aberto: a espera conta a partir de agora
 * (routing_released_at). Aviso pulado pelo roteamento das rodadas anteriores: volta para a fila.
 */
export function releaseData(row: Pick<EvalRow, "routingState" | "notifiedAt" | "notifyStatus" | "notifyError">, now: Date): Record<string, unknown> {
  if (row.routingState === ROUTING_OWNED) return {};
  if (!row.notifiedAt && OPEN_NOTIFY.includes(row.notifyStatus)) return { routingReleasedAt: now };
  if (row.notifyStatus === "SKIPPED" && (row.notifyError === NOT_OWNER_TEXT || row.notifyError === QUARANTINE_TEXT)) {
    return { routingReleasedAt: now, notifiedAt: null, notifyStatus: "PENDING", notifyError: null, notifyNextAt: null, notifyAttempts: 0 };
  }
  return {};
}

export interface EstadoDb {
  adsLead: { updateMany: Fn };
  adsLeadQuarantine: { findUnique: Fn; create: Fn; update: Fn };
}

export interface EvalStats {
  owned: number;
  blocked: number;
  quarantined: number;
  released: number;
  /** a linha mudou (sujou de novo ou foi apagada) entre a leitura e a escrita: fica para a próxima */
  raced: number;
}

const refsOfRow = (r: StoredLeadRefs): LeadRefs => ({ adId: r.adId ?? null, adsetId: r.adsetId ?? null, campaignId: r.campaignId ?? null, pageId: r.pageId ?? null });

/**
 * Roteia e grava o estado de cada linha. As linhas já foram lidas pelo chamador; o roteador é montado AQUI, depois
 * delas (as entradas lidas são no mínimo tão novas quanto a versão de cada linha). A escrita é compare-and-set na
 * versão lida e sobe a versão: retirada no meio (outra réplica, vínculo, estrutura) faz a escrita velha não valer.
 * Linha não OWNED gera/atualiza a pendência (ids).
 */
export async function evaluateRows(
  rows: EvalRow[],
  o: { router?: LeadRouter; now: Date; db?: EstadoDb; log?: Pick<typeof logger, "warn"> }
): Promise<EvalStats> {
  const db = o.db ?? (prisma as unknown as EstadoDb);
  const stats: EvalStats = { owned: 0, blocked: 0, quarantined: 0, released: 0, raced: 0 };
  if (!rows.length) return stats;
  // Época lida ANTES das entradas do roteador. A escrita roda sob routingLock e confere a época e a versão: retirada ou
  // mudança de entrada confirmada depois desta leitura faz a decisão não valer. Só com o banco real (o.db ausente).
  const e0 = o.db ? null : await readEpoch();
  const router = o.router ?? new LeadRouter();
  await router.prime(rows.map(refsOfRow));
  for (const r of rows) {
    const { refs, route } = await routeStoredLead(router, r);
    const st = stateOf(route, r.clientId);
    const rel = st.state === ROUTING_OWNED ? releaseData(r, o.now) : {};
    const args = {
      where: { clientId: r.clientId, id: r.id, routingVersion: BigInt(r.routingVersion) },
      data: {
        routingState: st.state, routingOwnerClientId: st.owner, routingReason: st.reason, routingCheckedAt: o.now, routingDirtyAt: null,
        routingEpoch: null, routingVersion: { increment: 1 }, ...rel,
      },
    };
    const upd: { count: number } = e0 === null
      ? await db.adsLead.updateMany(args)
      : await prisma.$transaction(async (tx) => {
          await routingLock(tx, 3000);
          if ((await readEpoch(tx)) !== e0) return { count: 0 };
          return tx.adsLead.updateMany(args as never);
        }, ROUTING_TX).catch((err: unknown) => {
          if (isLockFailure(err)) return { count: 0 };
          throw err;
        });
    if (!upd.count) {
      stats.raced++;
      continue;
    }
    if (st.state === ROUTING_OWNED) {
      stats.owned++;
      if (Object.keys(rel).length) stats.released++;
      continue;
    }
    if (st.state === "BLOCKED_OTHER_OWNER") stats.blocked++;
    else stats.quarantined++;
    await recordPendency(db, { leadgenId: r.id, refs, formId: r.formId ?? null, route, origin: "reavaliacao", seenBy: r.clientId, now: o.now });
    if (r.routingState !== st.state) {
      logLeadRouting(o.log ?? logger, { origem: "reavaliacao", leadgenId: r.id, jobClientId: r.clientId, refs, formId: r.formId, route, acao: "linha_retida" });
    }
  }
  return stats;
}

// ---------------------------------------------------------------------------
// Pendência sem dado pessoal (ads_lead_quarantine)
// ---------------------------------------------------------------------------
export type PendencyOrigin = "busca" | "webhook" | "reavaliacao";

/**
 * Cria ou atualiza a pendência do lead. Com dono provado (outro cliente): resolvida, para o replay gravar nele.
 * Sem dono: aberta. Pendência já entregue/descartada só registra que foi vista de novo.
 */
export async function recordPendency(
  db: Pick<EstadoDb, "adsLeadQuarantine">,
  p: { leadgenId: string; refs: LeadRefs; formId: string | null; route: LeadRoute; origin: PendencyOrigin; seenBy: string | null; now: Date }
): Promise<void> {
  const owner = p.route.ok ? p.route.clientId : null;
  const fields = {
    formId: p.formId, pageId: p.refs.pageId, adId: p.refs.adId, adsetId: p.refs.adsetId, campaignId: p.refs.campaignId,
    reason: p.route.ok ? "outro_dono" : p.route.reason,
    candidateClientIds: p.route.ok ? [p.route.clientId] : p.route.clientIds,
    lastSeenAt: p.now,
  };
  const cur = await db.adsLeadQuarantine.findUnique({ where: { leadgenId: p.leadgenId }, select: { state: true, ownerClientId: true } });
  if (!cur) {
    await db.adsLeadQuarantine.create({
      data: {
        leadgenId: p.leadgenId, ...fields, origin: p.origin, seenByClientId: p.seenBy,
        state: owner ? "resolvida" : "aberta", ownerClientId: owner, resolvedAt: owner ? p.now : null, nextAt: p.now, firstSeenAt: p.now,
      },
    }).catch(async (err: unknown) => {
      // corrida com outra réplica/busca: a linha nasceu no meio; segue como atualização
      if ((err as { code?: string })?.code !== "P2002") throw err;
      await recordPendency(db, p);
    });
    return;
  }
  // V4-4: entregue ao dono antigo e agora provado outro dono: reabre para o novo (o replay confere se ele já tem a
  // linha; o dono estável continua deduplicado)
  if (cur.state === "entregue" && owner && cur.ownerClientId !== owner) {
    await db.adsLeadQuarantine.update({
      where: { leadgenId: p.leadgenId },
      data: { ...fields, state: "resolvida", ownerClientId: owner, resolvedAt: p.now, nextAt: p.now, attempts: 0, lastError: null, deliveredAt: null },
    });
    return;
  }
  if (cur.state === "entregue" || cur.state === "descartada") {
    await db.adsLeadQuarantine.update({ where: { leadgenId: p.leadgenId }, data: { lastSeenAt: p.now } });
    return;
  }
  await db.adsLeadQuarantine.update({
    where: { leadgenId: p.leadgenId },
    data: {
      ...fields, ...(p.seenBy ? { seenByClientId: p.seenBy } : {}),
      state: owner ? "resolvida" : "aberta", ownerClientId: owner,
      ...(owner && cur.ownerClientId !== owner ? { resolvedAt: p.now, nextAt: p.now, attempts: 0, lastError: null } : {}),
    },
  });
}

/** Formulários com pendência aberta ou resolvida (a busca não pula esses pelo contador igual). */
export async function formsWithOpenPendency(formIds: string[]): Promise<Set<string>> {
  if (!formIds.length) return new Set();
  const rows = await prisma.adsLeadQuarantine.findMany({
    where: { formId: { in: formIds }, state: { in: ["aberta", "resolvida"] } },
    select: { formId: true },
    distinct: ["formId"],
  });
  return new Set(rows.map((r) => r.formId).filter((x): x is string => !!x));
}

// ---------------------------------------------------------------------------
// Retirada da prova (rodada 4): época global + versão por linha
// ---------------------------------------------------------------------------
//
// Entradas do roteador (tudo que muda o dono de um lead gravado), e quem retira a prova quando cada uma muda:
//   1. clients.status / clients.selected_ad_account_ids / cliente novo ou sumido → applyLinkChange (na transação da
//      rota do cliente e do encerramento) e, como rede, syncLinkSnapshot a cada ciclo;
//   2. ads_ads, ads_adsets, ads_campaigns (id → cliente, conta) e a página do conjunto (promoted_object.page_id) →
//      withStructureInvalidation em volta de cada lote gravado da estrutura;
//   3. ads_creatives.page_id (uso da página por conta) → withStructureInvalidation em cada lote dos criativos;
//   4. ads_lead_forms.page_id (linha sem anúncio nem página usa a página do formulário) → upsertFormRouted na busca;
//   5. as referências da própria linha → só a ingestão grava, junto com a decisão.
// Protocolo (rodada 6): toda transação que muda uma entrada ou o estado de roteamento toma routingLock primeiro.
// A retirada, na mesma transação da mudança, sobe a época e zera o estado das linhas afetadas (versão +1, sujas).
// Decisão calculada fora da trava (ingestão, reavaliação) carrega a época lida ANTES das entradas e só é gravada sob a
// trava se a época ainda for a mesma; a reavaliação grava ainda com compare-and-set na versão da linha. Sem trava a
// tempo (lock_timeout/deadlock), a ingestão grava a linha retida num único comando (referências + estado nulo + suja +
// versão +1) e a reavaliação desiste da passada.

type Tx = Prisma.TransactionClient;
type RawDb = Pick<typeof prisma, "$queryRaw" | "$executeRaw">;

/** Época atual (leitura simples, antes de montar o roteador). */
export async function readEpoch(db: RawDb = prisma): Promise<bigint> {
  const [r] = await db.$queryRaw<Array<{ value: bigint }>>(Prisma.sql`SELECT value FROM lead_routing_epoch WHERE id = 1`);
  return BigInt(r?.value ?? 0);
}

/**
 * Trava única do roteamento (rodada 6). Toda transação que muda estado de roteamento ou uma entrada do roteador a toma
 * como PRIMEIRA trava: retirada (invalidate), reavaliação, formulário, estrutura, vínculo do cliente, gravação da
 * ingestão e replay. Ordem fixa: trava global → cliente → linhas. Entre transações do roteamento não há ciclo de
 * espera; a época vira um contador lido sob a trava (a decisão calculada fora dela carrega a época lida antes).
 *
 * `waitMs`: espera máxima pela trava (lock_timeout). Depois dela, as travas de linha esperam no máximo ROW_WAIT, para
 * a transação nunca ficar presa (ex.: exclusão LGPD segurando a linha) com a trava global na mão.
 */
export async function routingLock(tx: RawDb, waitMs: number): Promise<void> {
  // Rodada 9/10: teto duro imposto pelo servidor a quem segura a trava. Os três SET LOCAL vão ANTES da aquisição, na
  // mesma transação: no instante em que o servidor concede a trava, a sessão já tem teto ocioso. Se a réplica parar
  // logo depois (antes de mandar qualquer outro comando), o servidor encerra a sessão (25P03) e solta a trava; comando
  // que passa do teto é cancelado (57014). A ingestão cai no fallback retido; os jobs tentam de novo.
  // statement_timeout cobre também o próprio comando de aquisição: durante ele vale max(teto, espera), para não
  // encurtar a política de espera (lock_timeout = waitMs); concedida a trava, volta ao teto.
  const ceiling = routingTxCeilingMs();
  const wait = Math.max(1, Math.floor(waitMs));
  await tx.$executeRaw(Prisma.raw(`SET LOCAL idle_in_transaction_session_timeout = '${ceiling}ms'`));
  await tx.$executeRaw(Prisma.raw(`SET LOCAL statement_timeout = '${Math.max(ceiling, wait)}ms'`));
  await tx.$executeRaw(Prisma.raw(`SET LOCAL lock_timeout = '${wait}ms'`));
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('growthos:lead_routing', 0))`);
  // Já com a trava (e já protegida pelo teto ocioso): travas de linha esperam no máximo ROW_WAIT; comandos, o teto.
  await tx.$executeRaw(Prisma.raw(`SET LOCAL lock_timeout = '${ROW_WAIT_MS}ms'`));
  if (wait > ceiling) await tx.$executeRaw(Prisma.raw(`SET LOCAL statement_timeout = '${ceiling}ms'`));
}

/** Teto (ms) de cada comando e da espera ociosa numa transação com a trava (LEAD_ROUTING_TX_CEILING_MS, padrão 20 s). */
export function routingTxCeilingMs(): number {
  const v = Number(process.env.LEAD_ROUTING_TX_CEILING_MS);
  return Number.isFinite(v) && v >= 10 ? Math.floor(v) : 20_000;
}
const ROW_WAIT_MS = 3000;
/** Espera pela trava das transações de fundo (estrutura, vínculo, formulário); as de ingestão/reavaliação usam 3 s. */
export const ROUTING_LOCK_WAIT_MS = 30_000;
/** Transação com a trava: curta (o trabalho pesado é feito fora). */
export const ROUTING_TX = { timeout: 20_000, maxWait: 30_000 } as const;

export async function bumpEpoch(tx: RawDb): Promise<void> {
  await tx.$executeRaw(Prisma.sql`UPDATE lead_routing_epoch SET value = value + 1 WHERE id = 1`);
}

/** Falha de espera/conflito de trava (lock_timeout, deadlock, conflito de escrita, transação sem conexão a tempo). */
export function isLockFailure(err: unknown): boolean {
  const e = err as { code?: string; meta?: { code?: string }; message?: string };
  const pg = e?.meta?.code ?? "";
  // 57014 (teto do comando) e 25P03 (transação ociosa encerrada): o teto da rodada 9 venceu, a trava foi solta
  if (pg === "55P03" || pg === "40P01" || pg === "40001" || pg === "57014" || pg === "25P03") return true;
  if (e?.code === "55P03" || e?.code === "40P01" || e?.code === "57014" || e?.code === "25P03" || e?.code === "P2034" || e?.code === "P2028") return true;
  return /55P03|40P01|57014|25P03|lock timeout|lock_not_available|deadlock detected|could not serialize|statement timeout|canceling statement|idle-in-transaction timeout/i.test(String(e?.message ?? ""));
}

export interface InvalidationSel {
  clientIds?: string[];
  adIds?: string[];
  adsetIds?: string[];
  campaignIds?: string[];
  pageIds?: string[];
  /** linhas sem anúncio nem página destes formulários (de qualquer cliente) */
  formIds?: string[];
  /** retidas que apontam para estes donos */
  ownerIds?: string[];
}

const nonEmpty = (sel: InvalidationSel) => Object.values(sel).some((v) => Array.isArray(v) && v.length > 0);
const arr = (v: string[] | undefined) => [...new Set((v ?? []).filter(Boolean))];

/**
 * Retira a prova das linhas afetadas (estado nulo, versão +1, sujas, sem época), na transação do chamador, DEPOIS da
 * mudança das entradas e sob routingLock (tomada no início da transação). Sobe a época. Seleção vazia: nada.
 */
/** Filtros (um por coluna, cada um pelo seu índice) e a seleção das pendências dependentes. */
async function selectionWhere(db: RawDb, sel: InvalidationSel): Promise<{ wheres: Prisma.Sql[]; quarantine: Prisma.AdsLeadQuarantineWhereInput }> {
  const clients = arr(sel.clientIds), ads = arr(sel.adIds), sets = arr(sel.adsetIds), camps = arr(sel.campaignIds);
  const pages = arr(sel.pageIds), forms = arr(sel.formIds), owners = arr(sel.ownerIds);
  // linhas sem anúncio nem página usam a página do formulário (de qualquer cliente)
  const formsOfPages = pages.length
    ? (await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT DISTINCT id FROM ads_lead_forms WHERE page_id = ANY(${pages}::text[])`)).map((r) => r.id)
    : [];
  const allForms = [...new Set([...forms, ...formsOfPages])];
  const wheres: Prisma.Sql[] = [];
  if (clients.length) wheres.push(Prisma.sql`client_id = ANY(${clients}::text[])`);
  if (ads.length) wheres.push(Prisma.sql`ad_id = ANY(${ads}::text[])`);
  if (sets.length) wheres.push(Prisma.sql`adset_id = ANY(${sets}::text[])`);
  if (camps.length) wheres.push(Prisma.sql`campaign_id = ANY(${camps}::text[])`);
  if (pages.length) wheres.push(Prisma.sql`page_id = ANY(${pages}::text[])`);
  if (allForms.length) wheres.push(Prisma.sql`(ad_id IS NULL AND page_id IS NULL AND form_id = ANY(${allForms}::text[]))`);
  // só cliente sumido: retidas que apontam para ele (sem índice; raro)
  if (owners.length) wheres.push(Prisma.sql`routing_owner_client_id = ANY(${owners}::text[])`);
  // pendências que dependem do mesmo (dono pode ter aparecido ou sumido): olhar logo
  const quarantine: Prisma.AdsLeadQuarantineWhereInput = {
    state: { in: ["aberta", "resolvida"] },
    OR: [{ adId: { in: ads } }, { adsetId: { in: sets } }, { campaignId: { in: camps } }, { pageId: { in: pages } }, { formId: { in: forms } },
      { candidateClientIds: { hasSome: [...clients, ...owners] } }, { ownerClientId: { in: [...clients, ...owners] } }],
  };
  return { wheres, quarantine };
}

export async function invalidate(tx: RawDb & { adsLeadQuarantine?: { updateMany: Fn } }, sel: InvalidationSel, now: Date): Promise<number> {
  if (!nonEmpty(sel)) return 0;
  const { wheres, quarantine } = await selectionWhere(tx, sel);
  if (tx.adsLeadQuarantine) await tx.adsLeadQuarantine.updateMany({ where: quarantine, data: { nextAt: now } });
  // época e linhas
  await bumpEpoch(tx);
  let n = 0;
  for (const w of wheres) {
    n += await tx.$executeRaw(Prisma.sql`
      UPDATE ads_leads SET routing_state = NULL, routing_owner_client_id = NULL, routing_reason = NULL, routing_epoch = NULL,
        routing_version = routing_version + 1, routing_dirty_at = ${now}
      WHERE ${w}`);
  }
  return n;
}

export interface LinkSnap {
  live: boolean;
  accounts: Set<string>;
}

/** Contas cujo "quem seleciona" mudou entre duas fotos de um cliente (status vigente/CANCELADO conta todas). */
export function changedAccounts(before: LinkSnap | null | undefined, after: LinkSnap | null | undefined): Set<string> {
  const live = (s: LinkSnap | null | undefined) => (s?.live ? s.accounts : new Set<string>());
  const a = live(before);
  const b = live(after);
  return new Set([...a].filter((x) => !b.has(x)).concat([...b].filter((x) => !a.has(x))));
}

const accVariants = (accs: Iterable<string>) => [...new Set([...accs].flatMap((a) => [a, normAct(a), a.replace(/^act_/, "")]).filter(Boolean))];

/**
 * Seleção das linhas cuja decisão depende de quem seleciona estas contas: objetos (anúncio, conjunto, campanha) de
 * qualquer cliente nessas contas, as páginas que esses objetos e criativos usam, e as linhas sem referência de
 * formulários dessas páginas. Também as retidas que apontam para os clientes dados.
 */
export async function selectionForAccounts(tx: RawDb, accounts: Set<string>, ownerIds: string[] = []): Promise<InvalidationSel> {
  if (!accounts.size) return { ownerIds };
  const accs = accVariants(accounts);
  const holders = (await tx.$queryRaw<Array<{ client_id: string }>>(Prisma.sql`
    SELECT DISTINCT client_id FROM ads_accounts WHERE ad_account_id = ANY(${accs}::text[])
    UNION SELECT id FROM clients WHERE selected_ad_account_ids && ${accs}::text[]`)).map((r) => r.client_id);
  const ids = async (table: string) => (await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM ${Prisma.raw(table)} WHERE client_id = ANY(${holders}::text[]) AND ad_account_id = ANY(${accs}::text[])`)).map((r) => r.id);
  const pages = (await tx.$queryRaw<Array<{ page_id: string }>>(Prisma.sql`
    SELECT DISTINCT promoted_object->>'page_id' AS page_id FROM ads_adsets
      WHERE client_id = ANY(${holders}::text[]) AND ad_account_id = ANY(${accs}::text[]) AND promoted_object->>'page_id' IS NOT NULL
    UNION
    SELECT DISTINCT page_id FROM ads_creatives
      WHERE client_id = ANY(${holders}::text[]) AND ad_account_id = ANY(${accs}::text[]) AND page_id IS NOT NULL`)).map((r) => r.page_id);
  return { adIds: await ids("ads_ads"), adsetIds: await ids("ads_adsets"), campaignIds: await ids("ads_campaigns"), pageIds: pages, ownerIds };
}

const snapOf = (c: { status: string | null; selectedAdAccountIds: string[] | null } | null): LinkSnap | null =>
  c ? { live: c.status !== "CANCELADO", accounts: new Set((c.selectedAdAccountIds ?? []).map(normAct).filter(Boolean)) } : null;
/** Vínculo de um cliente lido (status e contas selecionadas). */
export const linkSnapOf = (c: { status: string | null; selectedAdAccountIds: string[] | null }): LinkSnap => snapOf(c)!;

/** Vínculo do cliente travado (FOR UPDATE) para a transação que vai mudá-lo. */
export async function lockClientLink(tx: RawDb, clientId: string): Promise<LinkSnap | null> {
  const [c] = await tx.$queryRaw<Array<{ status: string | null; selected_ad_account_ids: string[] | null }>>(Prisma.sql`
    SELECT status, selected_ad_account_ids FROM clients WHERE id = ${clientId} FOR UPDATE`);
  return c ? snapOf({ status: c.status, selectedAdAccountIds: c.selected_ad_account_ids }) : null;
}

/**
 * Na transação que muda status/contas do cliente (rota do cliente, encerramento, criação): retira a prova das linhas
 * cuja decisão depende das contas que mudaram e grava a foto nova (a rede de 1 min não repete a retenção).
 */
export async function applyLinkChange(tx: Tx, clientId: string, before: LinkSnap | null, after: LinkSnap | null, now = new Date()): Promise<number> {
  const accounts = changedAccounts(before, after);
  const n = accounts.size || (!!before !== !!after)
    ? await invalidate(tx, await selectionForAccounts(tx, accounts, after ? [] : [clientId]), now)
    : 0;
  if (after) {
    const data = { live: after.live, accounts: [...after.accounts].sort(), updatedAt: now };
    await tx.leadRoutingLink.upsert({ where: { clientId }, create: { clientId, ...data }, update: data });
  } else {
    await tx.leadRoutingLink.deleteMany({ where: { clientId } });
  }
  if (n) logger.info({ tipo: "lead_roteamento_vinculo", clientId, contas: accounts.size, linhas: n }, "Roteamento do lead: vínculo mudou, linhas retidas até a reavaliação");
  return n;
}

async function writeLinkPhoto(tx: Tx, clientId: string, after: LinkSnap | null, now: Date): Promise<void> {
  if (after) {
    const data = { live: after.live, accounts: [...after.accounts].sort(), updatedAt: now };
    await tx.leadRoutingLink.upsert({ where: { clientId }, create: { clientId, ...data }, update: data });
  } else {
    await tx.leadRoutingLink.deleteMany({ where: { clientId } });
  }
}

const storedLink = async (db: Pick<typeof prisma, "leadRoutingLink">, clientId: string): Promise<LinkSnap | null> =>
  db.leadRoutingLink.findUnique({ where: { clientId } }).then((s) => (s ? { live: s.live, accounts: new Set(s.accounts ?? []) } : null));

/** Foto atual do vínculo de todos os clientes. */
async function currentLinks(db: Pick<typeof prisma, "client"> = prisma): Promise<Map<string, LinkSnap>> {
  const rows = await db.client.findMany({ select: { id: true, status: true, selectedAdAccountIds: true } });
  return new Map(rows.map((c) => [c.id, snapOf(c)!]));
}

const sameSnap = (a: LinkSnap | undefined, b: LinkSnap | undefined) =>
  !!a && !!b && a.live === b.live && a.accounts.size === b.accounts.size && [...a.accounts].every((x) => b.accounts.has(x));

/**
 * Rede de segurança (a cada ciclo): compara a foto gravada com a atual e aplica a retirada de quem mudou por um
 * caminho que não passou por applyLinkChange. Primeira vez (tabela vazia): retira a prova de toda linha com estado
 * (decidida antes de existir foto) e grava a foto. Cada cliente numa transação.
 */
/** V6-8: linhas por transação na primeira foto do vínculo. */
export const LINK_PHOTO_BATCH = 500;
export async function syncLinkSnapshot(now: Date): Promise<{ clients: number; rows: number }> {
  const cur = await currentLinks();
  const stored = await prisma.leadRoutingLink.findMany();
  const prev = new Map(stored.map((s) => [s.clientId, { live: s.live, accounts: new Set(s.accounts ?? []) } as LinkSnap]));
  let rows = 0;
  let clients = 0;
  if (!cur.size) return { clients: 0, rows: 0 };
  if (!stored.length) {
    // V6-8: primeira foto em lotes curtos sob a trava (mesmo padrão da estrutura): cada transação retira a prova de
    // até LINK_PHOTO_BATCH linhas, em ordem de chave (cursor: cada linha uma vez; a reavaliada no meio já decidiu
    // com o vínculo atual e não volta ao laço), e sobe a época (avaliação que leu antes não grava). A foto só é
    // gravada depois do último lote, relida sob a trava; se cair no meio, o próximo ciclo recomeça (só refaz trabalho).
    let cursor: { c: string; i: string } | null = null;
    for (;;) {
      const r: { n: number; last: { c: string; i: string } | null } = await prisma.$transaction(async (tx) => {
        await routingLock(tx, ROUTING_LOCK_WAIT_MS);
        const keys = await tx.$queryRaw<Array<{ c: string; i: string }>>(Prisma.sql`
          SELECT client_id AS c, id AS i FROM ads_leads
          WHERE routing_state IS NOT NULL ${cursor ? Prisma.sql`AND (client_id, id) > (${cursor.c}, ${cursor.i})` : Prisma.empty}
          ORDER BY client_id, id LIMIT ${LINK_PHOTO_BATCH}`);
        if (!keys.length) return { n: 0, last: null };
        await tx.$executeRaw(Prisma.sql`UPDATE lead_routing_epoch SET value = value + 1 WHERE id = 1`);
        const n = await tx.$executeRaw(Prisma.sql`
          UPDATE ads_leads SET routing_state = NULL, routing_owner_client_id = NULL, routing_reason = NULL,
            routing_epoch = NULL, routing_version = routing_version + 1, routing_dirty_at = ${now}
          WHERE (client_id, id) IN (${Prisma.join(keys.map((k) => Prisma.sql`(${k.c}, ${k.i})`))}) AND routing_state IS NOT NULL`);
        return { n, last: keys[keys.length - 1] };
      }, ROUTING_TX);
      rows += r.n;
      if (!r.last) break;
      cursor = r.last;
    }
    // V7-1: a foto também em lotes (cada lote relê seus clientes sob a trava). Caiu no meio: o próximo ciclo vê a foto
    // parcial e trata os clientes que faltam como vínculo novo (retirada conservadora, pela rede cercada).
    const ids = [...cur.keys()].sort();
    for (let k = 0; k < ids.length; k += STRUCTURE_BATCH) {
      const part = ids.slice(k, k + STRUCTURE_BATCH);
      await prisma.$transaction(async (tx) => {
        await routingLock(tx, ROUTING_LOCK_WAIT_MS);
        const rowsNow = await tx.client.findMany({ where: { id: { in: part } }, select: { id: true, status: true, selectedAdAccountIds: true } });
        for (const c of rowsNow) await writeLinkPhoto(tx, c.id, snapOf(c)!, now);
      }, ROUTING_TX);
    }
    if (rows) logger.info({ tipo: "lead_roteamento_vinculo", primeira_foto: true, linhas: rows }, "Roteamento do lead: primeira foto do vínculo, linhas reavaliadas");
    return { clients: cur.size, rows };
  }
  for (const id of new Set([...prev.keys(), ...cur.keys()])) {
    if (sameSnap(prev.get(id), cur.get(id))) continue;
    clients++;
    rows += await prisma.$transaction(async (tx) => {
      await routingLock(tx, ROUTING_LOCK_WAIT_MS);
      const before = await storedLink(tx, id);
      const after = cur.has(id) ? await lockClientLink(tx, id) : null;
      if (before && after && sameSnap(before, after)) return 0; // outra réplica ou a rota já aplicou
      return applyLinkChange(tx, id, before, after, now);
    }, ROUTING_TX);
  }
  return { clients, rows };
}

// ---------------------------------------------------------------------------
// Estrutura e criativos
// ---------------------------------------------------------------------------
export interface StructureSnap {
  ads: Map<string, string>;
  adsets: Map<string, string>;
  campaigns: Map<string, string>;
  /** "página|conta" (conjunto e criativo) */
  pages: Set<string>;
}

/** Foto das entradas do roteador vindas da estrutura de um cliente (id → conta; usos de página por conta). */
export async function structureSnap(tx: RawDb, clientId: string): Promise<StructureSnap> {
  const m = async (table: string) => new Map((await tx.$queryRaw<Array<{ id: string; acc: string }>>(Prisma.sql`
    SELECT id, ad_account_id AS acc FROM ${Prisma.raw(table)} WHERE client_id = ${clientId}`)).map((r) => [r.id, r.acc] as const));
  const pages = (await tx.$queryRaw<Array<{ k: string }>>(Prisma.sql`
    SELECT (promoted_object->>'page_id') || '|' || ad_account_id AS k FROM ads_adsets WHERE client_id = ${clientId} AND promoted_object->>'page_id' IS NOT NULL
    UNION SELECT page_id || '|' || ad_account_id FROM ads_creatives WHERE client_id = ${clientId} AND page_id IS NOT NULL`)).map((r) => r.k);
  return { ads: await m("ads_ads"), adsets: await m("ads_adsets"), campaigns: await m("ads_campaigns"), pages: new Set(pages) };
}

/** O que mudou entre duas fotos: id novo, sumido ou com outra conta; página com uso novo ou sumido. */
export function structureDelta(a: StructureSnap, b: StructureSnap): InvalidationSel {
  const d = (x: Map<string, string>, y: Map<string, string>) => [...new Set([...x.keys(), ...y.keys()])].filter((k) => x.get(k) !== y.get(k));
  const pk = [...a.pages].filter((k) => !b.pages.has(k)).concat([...b.pages].filter((k) => !a.pages.has(k))).map((k) => k.split("|")[0]);
  return { adIds: d(a.ads, b.ads), adsetIds: d(a.adsets, b.adsets), campaignIds: d(a.campaigns, b.campaigns), pageIds: [...new Set(pk)] };
}

/**
 * Grava um LOTE da estrutura (ou dos criativos) de um cliente com a retirada da prova das linhas que dependiam do que
 * mudou (V7-1: todo trabalho sob a trava global é limitado):
 *   - a diferença é calculada pelos itens do lote (no máximo STRUCTURE_BATCH): conta/página atuais desses ids e, para
 *     os pares página|conta que entram ou saem, se outro objeto do cliente ainda os usa (consultas por id/par, com
 *     índice, nunca a estrutura inteira);
 *   - sem diferença: transação curta que confere a diferença de novo sob a trava e grava o lote;
 *   - com diferença: cerca, retenção em lotes FORA da transação final, e a transação final (sob a trava, cerca
 *     conferida) confere que a diferença é a mesma, grava o lote e sobe a época. Diferença mudou no meio: refaz.
 * `fn` recebe a transação e grava por ela; a busca na Graph e a montagem das linhas ficam fora.
 */
export const STRUCTURE_BATCH = 200;
export type StructureTable = "ads_campaigns" | "ads_adsets" | "ads_ads" | "ads_creatives";
/** O que o lote vai gravar, no que importa ao roteador: id, conta e página (conjunto e criativo). */
export interface StructureItem { id: string; acc: string; page?: string | null }

const ID_SEL: Partial<Record<StructureTable, keyof InvalidationSel>> = { ads_ads: "adIds", ads_adsets: "adsetIds", ads_campaigns: "campaignIds" };
const PAGE_EXPR: Partial<Record<StructureTable, string>> = { ads_adsets: `promoted_object->>'page_id'`, ads_creatives: "page_id" };

/** Diferença do lote contra o gravado (limitada pelos itens). `key` muda se qualquer coisa lida mudar. */
export async function structureBatchDelta(db: RawDb, clientId: string, table: StructureTable, items: StructureItem[]): Promise<{ sel: InvalidationSel; key: string }> {
  const ids = [...new Set(items.map((i) => i.id))];
  const pe = PAGE_EXPR[table];
  const cur = new Map((await db.$queryRaw<Array<{ id: string; acc: string; page: string | null }>>(Prisma.sql`
    SELECT id, ad_account_id AS acc, ${pe ? Prisma.raw(pe) : Prisma.sql`NULL::text`} AS page FROM ${Prisma.raw(table)}
    WHERE client_id = ${clientId} AND id = ANY(${ids}::text[]) ORDER BY id`)).map((r) => [r.id, r] as const));
  const sel: InvalidationSel = {};
  const idKey = ID_SEL[table];
  if (idKey) sel[idKey] = ids.filter((id) => cur.get(id)?.acc !== items.find((i) => i.id === id)!.acc);
  let others: string[] = [];
  if (pe) {
    const pair = (page: string | null | undefined, acc: string) => (page ? `${page}|${acc}` : null);
    const oldSet = new Set([...cur.values()].map((r) => pair(r.page, r.acc)).filter((x): x is string => !!x));
    const newSet = new Set(items.map((i) => pair(i.page, i.acc)).filter((x): x is string => !!x));
    const moved = [...new Set([...oldSet, ...newSet])].filter((k) => oldSet.has(k) !== newSet.has(k)).sort();
    if (moved.length) {
      const pp = moved.map((k) => k.split("|")[0]);
      const aa = moved.map((k) => k.slice(k.indexOf("|") + 1));
      // pares que outro objeto do cliente (fora deste lote) ainda usa: não mudam
      others = (await db.$queryRaw<Array<{ k: string }>>(Prisma.sql`
        SELECT p.page || '|' || p.acc AS k FROM unnest(${pp}::text[], ${aa}::text[]) AS p(page, acc)
        WHERE EXISTS (SELECT 1 FROM ads_adsets a WHERE a.promoted_object->>'page_id' = p.page AND a.client_id = ${clientId} AND a.ad_account_id = p.acc
                        AND NOT (${table} = 'ads_adsets' AND a.id = ANY(${ids}::text[])))
           OR EXISTS (SELECT 1 FROM ads_creatives r WHERE r.page_id = p.page AND r.client_id = ${clientId} AND r.ad_account_id = p.acc
                        AND NOT (${table} = 'ads_creatives' AND r.id = ANY(${ids}::text[])))
        ORDER BY 1`)).map((r) => r.k);
      const keep = new Set(others);
      sel.pageIds = [...new Set(moved.filter((k) => !keep.has(k)).map((k) => k.split("|")[0]))];
    }
  }
  return { sel, key: JSON.stringify([[...cur.values()], others]) };
}

export class StructureRace extends Error {}
const RETRY = Symbol("refaz");

export async function withStructureInvalidation<T>(
  clientId: string, table: StructureTable, items: StructureItem[], fn: (tx: Tx) => Promise<T>, now = () => new Date(),
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    // diferença calculada fora (consultas por id/par do lote); sob a trava, conferida de novo antes de gravar
    const plan = await structureBatchDelta(prisma, clientId, table, items);
    let held = 0;
    const r = await prisma.$transaction(async (tx) => {
      await routingLock(tx, ROUTING_LOCK_WAIT_MS);
      if ((await structureBatchDelta(tx, clientId, table, items)).key !== plan.key) return RETRY;
      const out = await fn(tx);
      // Retirada na mesma transação (atômica com a gravação). O volume acompanha o histórico das linhas afetadas:
      // limitação aceita (rodada 9), com o teto da transação (routingTxCeilingMs) garantindo que a trava sai.
      held = await invalidate(tx, plan.sel, now());
      return { out };
    }, ROUTING_TX);
    if (r === RETRY) continue;
    if (held) {
      logger.info({ tipo: "lead_roteamento_estrutura", clientId, linhas: held }, "Roteamento do lead: estrutura mudou o dono possível, linhas retidas até a reavaliação");
      kickLeadRouting();
    }
    return r.out;
  }
  throw new StructureRace("estrutura mudou durante o lote três vezes; fica para o próximo ciclo");
}

/**
 * Grava o formulário (V5-1). Sob routingLock, lê a página ATUAL do formulário: se a gravação muda a página (ou o
 * formulário já existia sem página), a troca e a retirada da prova das linhas sem anúncio nem página dele vão na mesma
 * transação. A comparação nunca usa o que foi lido antes da trava.
 */
export async function upsertFormRouted(upsert: Prisma.AdsLeadFormUpsertArgs, now = new Date()): Promise<number> {
  const key = upsert.where.clientId_id!;
  const page = (upsert.update as { pageId?: string | null }).pageId ?? null;
  const n = await prisma.$transaction(async (tx) => {
    await routingLock(tx, ROUTING_LOCK_WAIT_MS);
    const cur = await tx.adsLeadForm.findUnique({ where: { clientId_id: key }, select: { pageId: true } });
    await tx.adsLeadForm.upsert(upsert);
    return cur && cur.pageId !== page ? invalidate(tx, { formIds: [key.id] }, now) : 0;
  }, ROUTING_TX);
  if (n) kickLeadRouting();
  return n;
}

// ---------------------------------------------------------------------------
// Replay da pendência: relê o lead pela Graph e grava no dono
// ---------------------------------------------------------------------------
export interface ReplayDeps {
  /** Lead pela Graph com o token do cliente para a página. */
  fetchLead: (clientId: string, pageId: string, leadgenId: string) => Promise<unknown>;
  /** Página do formulário gravada para o cliente. */
  formPage: (clientId: string, formId: string) => Promise<string | null>;
  /** Contas do cliente que usam a página (conta da linha quando o dono veio pela página). */
  pageAccounts: (clientId: string, pageId: string) => Promise<string[]>;
  /** Linha já gravada no cliente. */
  existing: (clientId: string, leadgenId: string) => Promise<{ routingState: string | null } | null>;
  /** Época atual (lida antes de montar o roteador). */
  epoch: () => Promise<bigint>;
  /**
   * Grava a linha (ordem de LEAD_COLS) no dono, já com estado OWNED, numa transação sob routingLock que confere que a
   * época é a lida antes de rotear; se mudou (ou a trava não veio a tempo), não grava ("vinculo_mudou").
   */
  write: (clientId: string, lead: unknown, ctx: { adAccountId: string | null; pageId: string; formId: string; now: Date; via: string; epoch: bigint }) => Promise<"gravado" | "invalido" | "vinculo_mudou">;
  /** Suja a linha para a reavaliação. */
  dirty: (clientId: string, leadgenId: string, now: Date) => Promise<void>;
  kick: (clientId: string) => void;
  db: { adsLeadQuarantine: { findMany: Fn; update: Fn; updateMany: Fn } };
}

const backoffMs = (attempts: number) => Math.min(6 * 3600_000, 5 * 60_000 * 2 ** Math.max(0, attempts - 1));
const graphCode = (err: unknown) => {
  const e = err as { isTokenError?: boolean; isRateLimit?: boolean; code?: unknown; status?: unknown };
  return e?.isTokenError ? "token" : e?.isRateLimit ? "limite" : e?.code != null || e?.status != null ? `graph_${e.code ?? e.status}` : "erro";
};
const ID_RE = /^\d{1,30}$/;

export interface ReplayStats {
  entregues: number;
  abertas: number;
  falhas: number;
  descartadas: number;
}

/** Processa as pendências vencidas (aberta ou resolvida). Nunca lança por pendência: registra e agenda de novo. */
export async function processPendencies(o: { router?: LeadRouter; now: Date; limit?: number; deps: ReplayDeps }): Promise<ReplayStats> {
  const { deps, now } = o;
  const stats: ReplayStats = { entregues: 0, abertas: 0, falhas: 0, descartadas: 0 };
  const due: Array<{ leadgenId: string; formId: string | null; pageId: string | null; adId: string | null; adsetId: string | null; campaignId: string | null; attempts: number; firstSeenAt: Date }> =
    await deps.db.adsLeadQuarantine.findMany({
      where: { state: { in: ["aberta", "resolvida"] }, nextAt: { lte: now } },
      orderBy: { nextAt: "asc" },
      take: o.limit ?? 50,
      select: { leadgenId: true, formId: true, pageId: true, adId: true, adsetId: true, campaignId: true, attempts: true, firstSeenAt: true },
    });
  for (const p of due) {
    if (stopClaiming()) break;
    const set = (data: Record<string, unknown>) => deps.db.adsLeadQuarantine.update({ where: { leadgenId: p.leadgenId }, data });
    const retry = async (code: string, extra: Record<string, unknown> = {}) => {
      const attempts = p.attempts + 1;
      if (now.getTime() - p.firstSeenAt.getTime() > PENDENCY_MAX_AGE_MS) {
        await set({ ...extra, state: "descartada", ownerClientId: null, attempts, lastError: code });
        stats.descartadas++;
        return;
      }
      await set({ ...extra, attempts, lastError: code, nextAt: new Date(now.getTime() + backoffMs(attempts)) });
    };
    try {
      // V3-3: por pendência, época lida ANTES de montar um roteador novo (sem cache de outra pendência); a gravação
      // confere sob trava que a época não mudou (senão não grava)
      const epoch = await deps.epoch();
      const router = o.router ?? new LeadRouter();
      const refs: LeadRefs = { adId: p.adId, adsetId: p.adsetId, campaignId: p.campaignId, pageId: p.pageId };
      const route = await router.route(refs);
      if (!route.ok) {
        stats.abertas++;
        await retry("sem_dono", { state: "aberta", ownerClientId: null, reason: route.reason, candidateClientIds: route.clientIds });
        continue;
      }
      const owner = route.clientId;
      const have = await deps.existing(owner, p.leadgenId);
      if (have) {
        if (have.routingState !== ROUTING_OWNED) await deps.dirty(owner, p.leadgenId, now);
        await set({ state: "entregue", ownerClientId: owner, deliveredAt: now, lastError: null });
        stats.entregues++;
        continue;
      }
      const pageId = p.pageId ?? (p.formId ? await deps.formPage(owner, p.formId) : null);
      if (!pageId || !p.formId) {
        stats.falhas++;
        await retry("sem_pagina", { state: "resolvida", ownerClientId: owner });
        continue;
      }
      let lead: unknown;
      try {
        lead = await deps.fetchLead(owner, pageId, p.leadgenId);
      } catch (err) {
        stats.falhas++;
        await retry(graphCode(err), { state: "resolvida", ownerClientId: owner });
        continue;
      }
      // Confere com o que a Graph devolveu: o dono tem de ser o mesmo
      const g = (lead ?? {}) as { ad_id?: unknown; adset_id?: unknown; campaign_id?: unknown };
      const id = (v: unknown) => ((typeof v === "string" || typeof v === "number") && ID_RE.test(String(v)) ? String(v) : null);
      const graphRefs: LeadRefs = { adId: id(g.ad_id) ?? p.adId, adsetId: id(g.adset_id) ?? p.adsetId, campaignId: id(g.campaign_id) ?? p.campaignId, pageId };
      const again = await router.route(graphRefs);
      if (!again.ok || again.clientId !== owner) {
        stats.abertas++;
        await retry("roteamento_divergente", {
          adId: graphRefs.adId, adsetId: graphRefs.adsetId, campaignId: graphRefs.campaignId, pageId,
          ...(again.ok ? { state: "resolvida", ownerClientId: again.clientId } : { state: "aberta", ownerClientId: null, reason: again.reason, candidateClientIds: again.clientIds }),
        });
        continue;
      }
      let acct = again.via === "pagina" ? null : again.adAccountId;
      if (!acct) {
        const accs = await deps.pageAccounts(owner, pageId);
        acct = accs.length === 1 ? accs[0] : null;
      }
      const w = await deps.write(owner, lead, { adAccountId: acct, pageId, formId: p.formId, now, via: again.via, epoch });
      if (w === "vinculo_mudou") {
        // o vínculo/estrutura mudou durante a Graph: não grava; volta já no próximo ciclo, sem gastar tentativa
        stats.abertas++;
        await set({ lastError: "vinculo_mudou", nextAt: now });
        continue;
      }
      if (w !== "gravado") {
        stats.falhas++;
        await retry("lead_invalido", { state: "resolvida", ownerClientId: owner });
        continue;
      }
      await set({ state: "entregue", ownerClientId: owner, deliveredAt: now, lastError: null, adId: graphRefs.adId, adsetId: graphRefs.adsetId, campaignId: graphRefs.campaignId, pageId });
      stats.entregues++;
      logger.info({ tipo: "lead_roteamento_replay", leadgen_id: p.leadgenId, dono: owner }, "Roteamento do lead: pendência gravada no dono");
      deps.kick(owner);
    } catch (err) {
      stats.falhas++;
      logger.warn({ tipo: "lead_roteamento_replay", leadgen_id: p.leadgenId, erro: graphCode(err) }, "Roteamento do lead: pendência falhou");
      await retry("erro_interno").catch(() => undefined);
    }
  }
  return stats;
}

export function dbReplayDeps(): ReplayDeps {
  return {
    fetchLead: async (clientId, pageId, leadgenId) => {
      const [{ pageGet }, { LEAD_FIELDS }] = await Promise.all([import("./traffic.graph.js"), import("./traffic.sync.js")]);
      return pageGet(clientId, pageId, leadgenId, { fields: LEAD_FIELDS });
    },
    formPage: async (clientId, formId) =>
      (await prisma.adsLeadForm.findUnique({ where: { clientId_id: { clientId, id: formId } }, select: { pageId: true } }))?.pageId
        ?? (await prisma.adsLeadForm.findFirst({ where: { id: formId }, select: { pageId: true } }))?.pageId
        ?? null,
    pageAccounts: async (clientId, pageId) =>
      (await prisma.$queryRaw<Array<{ ad_account_id: string }>>(Prisma.sql`
        SELECT ad_account_id FROM ads_adsets WHERE client_id = ${clientId} AND promoted_object->>'page_id' = ${pageId}
        UNION
        SELECT ad_account_id FROM ads_creatives WHERE client_id = ${clientId} AND page_id = ${pageId}`)).map((r) => r.ad_account_id),
    existing: (clientId, leadgenId) => prisma.adsLead.findUnique({ where: { clientId_id: { clientId, id: leadgenId } }, select: { routingState: true } }),
    epoch: () => readEpoch(),
    write: async (clientId, lead, ctx) => {
      const { LEAD_COLS, leadRowFromGraph, writeLeadRows } = await import("./traffic.sync.js");
      const row = leadRowFromGraph(lead, { clientId, adAccountId: ctx.adAccountId, pageId: ctx.pageId, formId: ctx.formId, now: ctx.now, routing: { state: "OWNED", owner: clientId, reason: ctx.via, epoch: ctx.epoch } });
      if (!row) return "invalido";
      const w = await writeLeadRows(clientId, LEAD_COLS, [row], { strictEpoch: ctx.epoch });
      if (w === "vinculo_mudou") return w;
      // lead retido pelo roteamento: o aviso não é "antigo" por ter esperado a prova (a espera conta de agora)
      await prisma.adsLead.updateMany({ where: { clientId, id: String((lead as { id?: unknown }).id), notifiedAt: null }, data: { routingReleasedAt: ctx.now } });
      return "gravado";
    },
    dirty: async (clientId, leadgenId, now) => {
      await prisma.adsLead.updateMany({ where: { clientId, id: leadgenId, routingDirtyAt: null }, data: { routingDirtyAt: now } });
    },
    kick: (clientId) => {
      void import("../notifications/leadNotify.js").then((m) => m.kickLeadNotify({ clientId, rows: 1 })).catch(() => undefined);
    },
    db: prisma as unknown as ReplayDeps["db"],
  };
}

// ---------------------------------------------------------------------------
// Ciclo de reavaliação (1 min + chute)
// ---------------------------------------------------------------------------
const DIRTY_BATCH = 500;
const DIRTY_MAX_BATCHES = 10;
const SWEEP_BATCH = 200;

export interface TickStats {
  vinculo: { clients: number; rows: number };
  sujas: EvalStats;
  retidas: EvalStats;
  pendencias: ReplayStats;
}

const addStats = (a: EvalStats, b: EvalStats): EvalStats => ({
  owned: a.owned + b.owned, blocked: a.blocked + b.blocked, quarantined: a.quarantined + b.quarantined, released: a.released + b.released, raced: a.raced + b.raced,
});
const zero = (): EvalStats => ({ owned: 0, blocked: 0, quarantined: 0, released: 0, raced: 0 });

/** Um ciclo: foto do vínculo, linhas sujas, retidas antigas e pendências. Guarda desligada: nada. */
export async function runLeadRoutingOnce(now = new Date(), replay: ReplayDeps = dbReplayDeps()): Promise<TickStats | null> {
  if (!leadOwnerGuardOn()) return null;
  const out: TickStats = { vinculo: await syncLinkSnapshot(now), sujas: zero(), retidas: zero(), pendencias: { entregues: 0, abertas: 0, falhas: 0, descartadas: 0 } };
  for (let i = 0; i < DIRTY_MAX_BATCHES && !stopClaiming(); i++) {
    const rows = (await prisma.adsLead.findMany({
      where: { routingDirtyAt: { not: null } },
      orderBy: { routingDirtyAt: "asc" },
      take: DIRTY_BATCH,
      select: EVAL_SELECT,
    })) as EvalRow[];
    if (!rows.length) break;
    out.sujas = addStats(out.sujas, await evaluateRows(rows, { now }));
    if (rows.length < DIRTY_BATCH) break;
  }
  const old = (await prisma.adsLead.findMany({
    where: { routingState: { in: ["BLOCKED_OTHER_OWNER", "QUARANTINED"] }, routingDirtyAt: null, routingCheckedAt: { lt: new Date(now.getTime() - SWEEP_MIN_AGE_MS) } },
    orderBy: { routingCheckedAt: "asc" },
    take: SWEEP_BATCH,
    select: EVAL_SELECT,
  })) as EvalRow[];
  out.retidas = await evaluateRows(old, { now });
  out.pendencias = await processPendencies({ now, deps: replay });
  return out;
}

/**
 * Backfill (script separado, só com o ok do dono): avalia um lote de linhas SEM estado e sem sujeira, em ordem de
 * chave. Devolve a última chave para continuar (retomável) e as contagens. `aplicar` falso = só calcula, não grava.
 */
export async function backfillBatch(o: { after: { clientId: string; id: string } | null; limit: number; aplicar: boolean; now?: Date; clientIds?: string[] }): Promise<{ rows: number; last: { clientId: string; id: string } | null; stats: EvalStats & { would: Record<string, number> } }> {
  const now = o.now ?? new Date();
  const rows = (await prisma.adsLead.findMany({
    where: {
      routingState: null, routingDirtyAt: null,
      ...(o.clientIds ? { clientId: { in: o.clientIds } } : {}),
      ...(o.after ? { OR: [{ clientId: { gt: o.after.clientId } }, { clientId: o.after.clientId, id: { gt: o.after.id } }] } : {}),
    },
    orderBy: [{ clientId: "asc" }, { id: "asc" }],
    take: o.limit,
    select: EVAL_SELECT,
  })) as EvalRow[];
  const last = rows.length ? { clientId: rows[rows.length - 1].clientId, id: rows[rows.length - 1].id } : null;
  const would: Record<string, number> = {};
  if (!o.aplicar) {
    const router = new LeadRouter();
    await router.prime(rows.map(refsOfRow));
    for (const r of rows) {
      const { route } = await routeStoredLead(router, r);
      const st = stateOf(route, r.clientId);
      const k = st.state === ROUTING_OWNED ? "OWNED" : `${st.state}:${st.reason}`;
      would[k] = (would[k] ?? 0) + 1;
    }
    return { rows: rows.length, last, stats: { ...zero(), would } };
  }
  const stats = await evaluateRows(rows, { now });
  return { rows: rows.length, last, stats: { ...stats, would } };
}

let started = false;
const TICK_MS = 60_000;
const MAX_RUN_MS = 15 * 60_000;

/** Um ciclo por runTick("lead-routing"): sem ciclos sobrepostos no processo, prazo e sinal de vida. */
async function tick(): Promise<void> {
  await runTick("lead-routing", async () => {
    const s = await runLeadRoutingOnce();
    if (s && (s.vinculo.rows || s.sujas.owned + s.sujas.blocked + s.sujas.quarantined || s.retidas.released || s.pendencias.entregues)) {
      logger.info({ tipo: "lead_roteamento_ciclo", ...s }, "Roteamento do lead: reavaliação");
    }
  }, { maxRunMs: MAX_RUN_MS });
}

/** Chute: reavalia logo (vínculo mudou, estrutura chegou); chutes durante um ciclo viram uma rodada a mais. Sem o agendador (teste/desligado), não faz nada. */
export function kickLeadRouting(): void {
  if (!started) return;
  if (!wake("lead-routing")) void tick();
}

/** Loop de 1 min da reavaliação. Chamado no boot (boot/schedulers.ts). */
export function startLeadRoutingJob(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test") return;
  started = true;
  registerScheduler("lead-routing", { intervalMs: TICK_MS, firstDelayMs: 20_000, maxRunMs: MAX_RUN_MS });
  const first = trackTimer(setTimeout(() => {
    void tick();
    const iv = trackTimer(setInterval(() => void tick(), TICK_MS));
    iv.unref?.();
  }, 20_000));
  first.unref?.();
}

/** Para os testes: liga o chute sem o loop. */
export function _setLeadRoutingStartedForTest(on: boolean): void {
  started = on;
}

/** Mapa de vínculo para os testes e o backfill. */
export type { LiveClients };
