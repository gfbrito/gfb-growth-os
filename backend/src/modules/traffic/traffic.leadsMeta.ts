/**
 * Envio das etapas dos leads para a Meta (API de Conversões, integração de CRM).
 * docs/PLANO_FUNIL_LEADS_META.md §2.3 e §4.
 *
 * - Fila em AdsLeadStageEvent (metaStatus PENDENTE/ERRO + metaNextAt); sem tabela nova.
 * - POST https://graph.facebook.com/{ADS_GRAPH_VERSION}/{dataset}/events, até 50 eventos por chamada/dataset.
 * - Token: client_pixels ativo do mesmo dataset com capiToken; senão Client.metaToken.
 *   Vai só no cabeçalho Authorization (nunca na URL), nunca é logado nem gravado; erros passam por redactToken.
 * - Tentativas: 1, 5, 15, 60 min; no máximo 5. Erros permanentes (token, permissão, prazo de 7 dias) viram ERRO final
 *   (metaNextAt = null).
 * - Cada envio "aluga" as linhas (metaNextAt = agora + 10 min) antes de chamar a Meta, para duas réplicas
 *   não mandarem o mesmo evento; se o processo cair, a linha volta para a fila sozinha.
 */
import { createHash, randomInt } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { normalizePhoneDigits as normalizePhone } from "../../utils/phone.js";
import { ADS_GRAPH_VERSION, adsGetAll, AdsGraphError, isRateLimitCode, redactToken } from "./traffic.graph.js";
import { STAGE_META_EVENT } from "./traffic.stages.js";
import type { LeadStage, MetaEventName, MetaEnvioStatus, LeadsDatasetTesteResponse, LeadsMetaStatusResponse } from "./traffic.types.js";
import { stopClaiming, trackTimer } from "../../utils/shutdown.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "../ops/heartbeat.js";
import { leadOwnerGuardOn, ownedWhere } from "./leadRouting.js";

const GRAPH_ORIGIN = "https://graph.facebook.com";
const CALL_TIMEOUT_MS = 30_000;
export const META_BATCH_SIZE = 50;
export const META_MAX_ATTEMPTS = 5;
/** Espera depois da 1ª, 2ª, 3ª e 4ª falha (minutos). */
export const META_RETRY_MINUTES = [1, 5, 15, 60] as const;
/** A Meta recusa eventos com mais de 7 dias; com folga, paramos de tentar em 6,5 dias. */
export const META_MAX_AGE_MS = 6.5 * 24 * 3600_000;
const LEASE_MS = 10 * 60_000;
/** Renova o aluguel antes de cada envio quando faltar menos que isto (cobre uma chamada de 30 s com folga). */
export const LEASE_RENEW_MARGIN_MS = 3 * 60_000;
const TICK_MS = 60_000;
const FIRST_TICK_MS = 20_000;
const MAX_ROWS_PER_RUN = 500;
const LEAD_EVENT_SOURCE = "GFB Growth OS";
const META_EVENTS: readonly MetaEventName[] = ["Contact", "QualifiedLead", "Purchase", "DisqualifiedLead"];

// ---------------------------------------------------------------------------
// Funções puras (testadas em traffic.leadsMeta.test.ts)
// ---------------------------------------------------------------------------

/** Status de um evento já gravado para o mesmo lead + evento (para o dedupe). */
export interface ExistingMetaEvent {
  metaStatus: string;
  metaNextAt: Date | null;
}

/**
 * Regra do contrato: evento da etapa; null → NAO_ENVIA; sem dataset → NAO_ENVIA;
 * já existe o mesmo evento para o lead ENVIADO, PENDENTE ou ERRO ainda com tentativas → IGNORADO; senão PENDENTE.
 */
export function decideMetaPlan(
  toStage: LeadStage,
  datasetId: string | null | undefined,
  existing: readonly ExistingMetaEvent[]
): { metaEvent: MetaEventName | null; metaStatus: MetaEnvioStatus; datasetId: string | null } {
  const metaEvent = STAGE_META_EVENT[toStage] ?? null;
  const ds = datasetId?.trim() || null;
  if (!metaEvent) return { metaEvent: null, metaStatus: "NAO_ENVIA", datasetId: ds };
  if (!ds) return { metaEvent, metaStatus: "NAO_ENVIA", datasetId: null };
  const blocks = existing.some(
    (e) => e.metaStatus === "ENVIADO" || e.metaStatus === "PENDENTE" || (e.metaStatus === "ERRO" && e.metaNextAt !== null)
  );
  return { metaEvent, metaStatus: blocks ? "IGNORADO" : "PENDENTE", datasetId: ds };
}

/**
 * Purchase sem valor da venda não entra na fila: vira AGUARDANDO_VALOR (fora da fila, metaNextAt null)
 * e só é liberado quando o valor for informado (correção da Venda). Antes ia para a Meta com value 0
 * e o valor real nunca chegava (P1-15). Os outros eventos passam sem mudança.
 */
export function holdPurchaseWithoutValue<T extends { metaEvent: MetaEventName | null; metaStatus: MetaEnvioStatus }>(plan: T, value: number | null): T {
  if (plan.metaEvent === "Purchase" && plan.metaStatus === "PENDENTE" && value === null) return { ...plan, metaStatus: "AGUARDANDO_VALOR" };
  return plan;
}

export const MSG_SAIU_DA_VENDA = "Saiu da etapa Venda antes de receber o valor; a compra não foi enviada.";
export const MSG_SUBSTITUIDO = "Substituído por uma venda mais recente do mesmo lead.";

/** E-mail normalizado (minúsculas, sem espaços) ou null se não parece e-mail. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.replace(/\s+/g, "").toLowerCase();
  return /^[^@]+@[^@]+\.[^@]+$/.test(e) ? e : null;
}

/** Normalizador único está em utils/phone.ts (não insere o 9: casa com o hash da Meta). */
export { normalizePhone };

export function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

export interface MetaEventRow {
  id: string;
  leadId: string;
  metaEvent: string | null;
  createdAt: Date;
  reason?: string | null;
  value?: { toString(): string } | number | null;
  currency?: string | null;
}
export interface MetaLeadInfo {
  email?: string | null;
  phone?: string | null;
}
export interface MetaServerEvent {
  event_name: string;
  event_time: number;
  action_source: "system_generated";
  event_id: string;
  user_data: { lead_id: string; em?: string[]; ph?: string[] };
  custom_data: Record<string, string | number | boolean>;
}

export const isNumericLeadId = (id: string): boolean => /^\d{1,20}$/.test(id);

/**
 * Monta um evento da API de Conversões (CRM). `user_data.lead_id` fica como string aqui e vira número
 * exato em `serializeMetaBody` (ids de lead podem passar de 2^53).
 */
export function buildMetaEvent(row: MetaEventRow, lead: MetaLeadInfo | null): MetaServerEvent {
  if (!row.metaEvent) throw new Error("Evento sem nome");
  if (!isNumericLeadId(row.leadId)) throw new Error("Lead sem id numérico da Meta");
  const user_data: MetaServerEvent["user_data"] = { lead_id: row.leadId };
  const em = normalizeEmail(lead?.email);
  if (em) user_data.em = [sha256Hex(em)];
  const ph = normalizePhone(lead?.phone);
  if (ph) user_data.ph = [sha256Hex(ph)];
  const custom_data: MetaServerEvent["custom_data"] = { event_source: "crm", lead_event_source: LEAD_EVENT_SOURCE };
  if (row.metaEvent === "Purchase") {
    // A Meta exige currency + value no Purchase: sem valor da venda (ou inválido) vai 0; moeda do evento, senão BRL.
    const v = row.value === null || row.value === undefined ? NaN : Number(typeof row.value === "number" ? row.value : row.value.toString());
    custom_data.value = Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : 0;
    custom_data.currency = (row.currency?.trim() || "BRL").toUpperCase();
  }
  if (row.metaEvent === "DisqualifiedLead" && row.reason) custom_data.motivo = row.reason;
  return {
    event_name: row.metaEvent,
    event_time: Math.floor(row.createdAt.getTime() / 1000),
    action_source: "system_generated",
    event_id: row.id,
    user_data,
    custom_data,
  };
}

/** JSON do corpo, com `lead_id` como número exato (sem passar por double). */
export function serializeMetaBody(events: MetaServerEvent[], testEventCode?: string | null): string {
  const data = events.map((e) => ({ ...e, user_data: { ...e.user_data, lead_id: `__LEADID_${e.user_data.lead_id}__` } }));
  const body: Record<string, unknown> = { data };
  if (testEventCode) body.test_event_code = testEventCode;
  return JSON.stringify(body).replace(/"__LEADID_(\d{1,20})__"/g, "$1");
}

export interface MetaCallError {
  status: number;
  code: number | null;
  subcode: number | null;
  message: string;
}

/** true = não adianta repetir (token inválido, sem permissão no dataset, dado do evento recusado). */
export function isPermanentMetaError(e: MetaCallError): boolean {
  const { code, status } = e;
  if (code !== null && isRateLimitCode(code)) return false;
  if (code === 190 || code === 102) return true; // token inválido/expirado
  if (code === 10 || (code !== null && code >= 200 && code <= 299)) return true; // permissão
  if (code === 100) return true; // parâmetro inválido / objeto inexistente ou sem acesso
  if (code === 1 || code === 2) return false; // erro temporário da Meta
  if (status === 429 || status >= 500 || status === 0 || status === 599) return false;
  return status >= 400 && status < 500 && code !== null;
}

/** Espera até a próxima tentativa (ms) depois de `attempts` falhas; null = acabou (ERRO final). */
export function nextRetryDelayMs(attempts: number): number | null {
  if (attempts >= META_MAX_ATTEMPTS) return null;
  const i = Math.min(Math.max(attempts, 1), META_RETRY_MINUTES.length) - 1;
  return META_RETRY_MINUTES[i] * 60_000;
}

export const isTooOldForMeta = (createdAt: Date, now: number = Date.now()): boolean => now - createdAt.getTime() > META_MAX_AGE_MS;

export const MSG_PRAZO = "Passou do prazo da Meta (eventos com mais de 7 dias não são aceitos).";
export const MSG_SEM_TOKEN = "Cliente sem token da Meta cadastrado.";
export const MSG_ROTEAMENTO = "Retido pelo roteamento: lead sem prova de dono (outro cliente, quarentena ou ainda sem estado). Fica pendente e sai quando o dono for provado.";
/** Espera do evento retido pelo roteamento antes de olhar de novo. */
export const ROTEAMENTO_RETRY_MS = 15 * 60_000;
export const MSG_SEM_DATASET = "Nenhum conjunto de dados escolhido para os leads.";
export const MSG_SEM_LEAD_ID = "Lead sem id da Meta (não veio de formulário de anúncio).";

/** Mensagem curta em português, sem token, para a tela. */
export function friendlyMetaError(e: MetaCallError): string {
  const { code, subcode, status } = e;
  if (code === 190 || code === 102) return "Token da Meta inválido ou vencido. Gere um novo token do usuário de sistema.";
  if (code === 10 || (code !== null && code >= 200 && code <= 299) || (code === 100 && subcode === 33))
    return "Sem permissão no conjunto de dados. Dê acesso ao usuário de sistema no Gerenciador de Negócios.";
  if ((code !== null && isRateLimitCode(code)) || status === 429) return "A Meta pediu para esperar (limite de chamadas). Vamos tentar de novo.";
  if (status === 599 || status === 0) return "Falha de rede ao falar com a Meta. Vamos tentar de novo.";
  if (status >= 500 || code === 1 || code === 2) return "A Meta está instável no momento. Vamos tentar de novo.";
  const msg = redactToken(String(e.message || "")).replace(/\s+/g, " ").trim().slice(0, 300);
  return msg ? `A Meta recusou o evento: ${msg}` : `A Meta recusou o evento (HTTP ${status}).`;
}

export function generateTestEventCode(): string {
  return `TEST${randomInt(10000, 100000)}`;
}

// ---------------------------------------------------------------------------
// Chamada à Meta
// ---------------------------------------------------------------------------
export type PostEventsResult =
  | { ok: true; eventsReceived: number | null; traceId: string | null }
  | { ok: false; error: MetaCallError; traceId: string | null };

/** POST {dataset}/events. Nunca lança; o token vai só no cabeçalho Authorization. */
export async function postMetaEvents(datasetId: string, token: string, events: MetaServerEvent[], testEventCode?: string | null): Promise<PostEventsResult> {
  if (!/^\d{5,25}$/.test(datasetId)) return { ok: false, traceId: null, error: { status: 400, code: 100, subcode: null, message: "Conjunto de dados inválido" } };
  const url = `${GRAPH_ORIGIN}/${ADS_GRAPH_VERSION}/${datasetId}/events`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: serializeMetaBody(events, testEventCode),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (err) {
    const e = err as Error;
    const message = e?.name === "TimeoutError" ? "Tempo esgotado ao chamar a Meta" : `Falha de rede: ${redactToken(String(e?.message || err))}`;
    return { ok: false, traceId: null, error: { status: 599, code: 2, subcode: null, message } };
  }
  const text = await res.text().catch(() => "");
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  const traceId = typeof json?.fbtrace_id === "string" ? json.fbtrace_id : typeof json?.error?.fbtrace_id === "string" ? json.error.fbtrace_id : null;
  if (!res.ok || !json || typeof json !== "object" || json.error) {
    const e = json?.error || {};
    return {
      ok: false,
      traceId,
      error: {
        status: res.status,
        code: typeof e.code === "number" ? e.code : null,
        subcode: typeof e.error_subcode === "number" ? e.error_subcode : null,
        message: redactToken(String(e.error_user_msg || e.message || `HTTP ${res.status}`)),
      },
    };
  }
  const n = Number(json.events_received);
  return { ok: true, eventsReceived: Number.isFinite(n) ? n : null, traceId };
}

// ---------------------------------------------------------------------------
// Token
// ---------------------------------------------------------------------------
async function resolveToken(clientId: string, datasetId: string): Promise<string | null> {
  const pixel = await prisma.clientPixel.findFirst({
    where: { clientId, pixelId: datasetId, isActive: true },
    select: { capiToken: true },
    orderBy: { createdAt: "desc" },
  });
  const capi = pixel?.capiToken?.trim();
  if (capi) return capi;
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { metaToken: true } });
  return c?.metaToken?.trim() || null;
}

// ---------------------------------------------------------------------------
// Dedupe dentro da transação do PATCH
// ---------------------------------------------------------------------------
/** Decide o evento/status de uma mudança de etapa, dentro da transação do PATCH (dedupe por lead+evento). */
export async function planMetaEvent(
  tx: Prisma.TransactionClient,
  clientId: string,
  leadId: string,
  toStage: LeadStage
): Promise<{ metaEvent: MetaEventName | null; metaStatus: MetaEnvioStatus; datasetId: string | null }> {
  const metaEvent = STAGE_META_EVENT[toStage] ?? null;
  if (!metaEvent) return decideMetaPlan(toStage, null, []);
  const client = await tx.client.findUnique({ where: { id: clientId }, select: { leadsDatasetId: true } });
  const datasetId = client?.leadsDatasetId?.trim() || null;
  if (!datasetId) return decideMetaPlan(toStage, null, []);
  // Serializa mudanças do mesmo lead (duas abas/lote ao mesmo tempo) até o fim da transação.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"leadsMeta|" + clientId + "|" + leadId}))`;
  const existing = await tx.adsLeadStageEvent.findMany({
    where: { clientId, leadId, metaEvent, metaStatus: { in: ["ENVIADO", "PENDENTE", "ERRO"] } },
    select: { metaStatus: true, metaNextAt: true },
  });
  return decideMetaPlan(toStage, datasetId, existing);
}

/** true quando o aluguel vence em menos de LEASE_RENEW_MARGIN_MS (ou já venceu). */
export function shouldRenewLease(leaseUntil: Date, now: number): boolean {
  return leaseUntil.getTime() - now < LEASE_RENEW_MARGIN_MS;
}

// ---------------------------------------------------------------------------
// Fila
// ---------------------------------------------------------------------------
const dueWhere = (now: Date): Prisma.AdsLeadStageEventWhereInput => ({
  metaStatus: { in: ["PENDENTE", "ERRO"] },
  metaNextAt: { not: null, lte: now },
  metaAttempts: { lt: META_MAX_ATTEMPTS },
});

type QueueRow = {
  id: string;
  leadId: string;
  metaEvent: string | null;
  metaAttempts: number;
  createdAt: Date;
  datasetId: string | null;
  reason: string | null;
  value: Prisma.Decimal | null;
  currency: string | null;
};

async function markFinal(ids: string[], message: string, attemptsInc = 0): Promise<void> {
  if (!ids.length) return;
  await prisma.adsLeadStageEvent.updateMany({
    where: { id: { in: ids } },
    data: { metaStatus: "ERRO", metaNextAt: null, metaError: message, ...(attemptsInc ? { metaAttempts: { increment: attemptsInc } } : {}) },
  });
}

async function markFailure(rows: QueueRow[], err: MetaCallError, traceId: string | null): Promise<void> {
  const message = friendlyMetaError(err);
  const permanent = isPermanentMetaError(err);
  const now = Date.now();
  // Linhas com o mesmo número de tentativas recebem o mesmo próximo horário.
  const byAttempts = new Map<number, string[]>();
  for (const r of rows) {
    const after = r.metaAttempts + 1;
    const list = byAttempts.get(after) ?? [];
    list.push(r.id);
    byAttempts.set(after, list);
  }
  for (const [after, ids] of byAttempts) {
    const delay = permanent ? null : nextRetryDelayMs(after);
    await prisma.adsLeadStageEvent.updateMany({
      where: { id: { in: ids } },
      data: {
        metaStatus: "ERRO",
        metaAttempts: after,
        metaNextAt: delay === null ? null : new Date(now + delay),
        metaError: message,
        metaTraceId: traceId,
      },
    });
  }
}

async function sendChunk(
  clientId: string, datasetId: string, token: string, rows: QueueRow[], leads: Map<string, MetaLeadInfo>, beforeSend: () => Promise<void>,
  authorize: (rows: QueueRow[]) => Promise<QueueRow[]> = async (r) => r,
): Promise<{ sent: number; failed: number }> {
  await beforeSend();
  // FIX-lead-cliente r5: cada POST (inclusive o reenvio individual depois de lote recusado) confere a prova antes
  rows = await authorize(rows);
  if (!rows.length) return { sent: 0, failed: 0 };
  const events = rows.map((r) => buildMetaEvent(r, leads.get(r.leadId) ?? null));
  const res = await postMetaEvents(datasetId, token, events);
  if (res.ok) {
    if (res.eventsReceived !== null && res.eventsReceived !== rows.length)
      logger.warn({ clientId, datasetId, enviados: rows.length, recebidos: res.eventsReceived, fbtrace_id: res.traceId }, "Leads→Meta: a Meta recebeu menos eventos que o enviado");
    await prisma.adsLeadStageEvent.updateMany({
      where: { id: { in: rows.map((r) => r.id) } },
      data: { metaStatus: "ENVIADO", metaSentAt: new Date(), metaTraceId: res.traceId, metaError: null, metaNextAt: null, metaAttempts: { increment: 1 } },
    });
    return { sent: rows.length, failed: 0 };
  }
  // Dado inválido em um evento derruba o lote inteiro: separa e manda um por um para isolar o culpado.
  if (rows.length > 1 && res.error.code === 100 && res.error.subcode !== 33) {
    let sent = 0;
    let failed = 0;
    for (const r of rows) {
      const one = await sendChunk(clientId, datasetId, token, [r], leads, beforeSend, authorize);
      sent += one.sent;
      failed += one.failed;
    }
    return { sent, failed };
  }
  logger.warn({ clientId, datasetId, eventos: rows.length, code: res.error.code, subcode: res.error.subcode, status: res.error.status, fbtrace_id: res.traceId, err: redactToken(res.error.message) }, "Leads→Meta: envio falhou");
  await markFailure(rows, res.error, res.traceId);
  return { sent: 0, failed: rows.length };
}

/** Uma passada pelos eventos vencidos de um cliente. Não lança para fora de runClient. */
async function processClient(clientId: string): Promise<void> {
  for (let round = 0; round < 10; round++) {
    if (stopClaiming()) {
      logger.info({ clientId, rodada: round }, "Desligando: envio de etapas para a Meta parou de pegar envio novo");
      return;
    }
    const now = new Date();
    const due = await prisma.adsLeadStageEvent.findMany({
      where: { clientId, ...dueWhere(now) },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: MAX_ROWS_PER_RUN,
    });
    if (!due.length) return;
    // Aluga as linhas (outra réplica não pega as mesmas); lease único por passada.
    const lease = new Date(now.getTime() + LEASE_MS + randomInt(0, 1000));
    await prisma.adsLeadStageEvent.updateMany({ where: { id: { in: due.map((d) => d.id) }, ...dueWhere(now) }, data: { metaNextAt: lease } });
    const rows: QueueRow[] = await prisma.adsLeadStageEvent.findMany({
      where: { id: { in: due.map((d) => d.id) }, metaNextAt: lease },
      select: { id: true, leadId: true, metaEvent: true, metaAttempts: true, createdAt: true, datasetId: true, reason: true, value: true, currency: true },
      orderBy: { createdAt: "asc" },
    });
    if (!rows.length) return;

    // Renova o aluguel das linhas desta passada que ainda estão reservadas (metaNextAt = aluguel atual; as já
    // finalizadas têm outro metaNextAt). Evita que o lote reenviado um a um passe dos 10 min e outra réplica pegue.
    const reservedIds = rows.map((r) => r.id);
    let leaseUntil = lease;
    const renewLease = async () => {
      if (!shouldRenewLease(leaseUntil, Date.now())) return;
      const next = new Date(Date.now() + LEASE_MS + randomInt(0, 1000));
      await prisma.adsLeadStageEvent.updateMany({ where: { id: { in: reservedIds }, metaNextAt: leaseUntil }, data: { metaNextAt: next } });
      leaseUntil = next;
    };

    const ts = Date.now();
    const old = rows.filter((r) => isTooOldForMeta(r.createdAt, ts));
    const noDataset = rows.filter((r) => !old.includes(r) && !r.datasetId);
    const noLeadId = rows.filter((r) => !old.includes(r) && r.datasetId && !isNumericLeadId(r.leadId));
    const noEvent = rows.filter((r) => !old.includes(r) && r.datasetId && isNumericLeadId(r.leadId) && !r.metaEvent);
    await markFinal(old.map((r) => r.id), MSG_PRAZO);
    await markFinal(noDataset.map((r) => r.id), MSG_SEM_DATASET);
    await markFinal(noLeadId.map((r) => r.id), MSG_SEM_LEAD_ID);
    await markFinal(noEvent.map((r) => r.id), "Etapa sem evento para a Meta.");
    // FIX-lead-cliente: evento de lead sem prova de dono (estado persistido diferente de OWNED) não vai à Meta e NÃO
    // termina: fica PENDENTE/ERRO como estava, com a próxima olhada em 15 min (sai quando o dono for provado).
    const candidates = rows.filter((r) => !old.includes(r) && !noDataset.includes(r) && !noLeadId.includes(r) && !noEvent.includes(r));
    // FIX-lead-cliente r4: estado e contatos na MESMA leitura (filtrada por OWNED): contato só sai de linha provada
    const leadRows = candidates.length
      ? await prisma.adsLead.findMany({ where: { clientId, id: { in: [...new Set(candidates.map((r) => r.leadId))] }, ...ownedWhere() }, select: { id: true, email: true, phone: true } })
      : [];
    const leads = new Map<string, MetaLeadInfo>(leadRows.map((l) => [l.id, { email: l.email, phone: l.phone }]));
    const holdRouted = async (list: QueueRow[]) => {
      if (!list.length) return;
      await prisma.adsLeadStageEvent.updateMany({
        where: { id: { in: list.map((r) => r.id) } },
        data: { metaNextAt: new Date(Date.now() + ROTEAMENTO_RETRY_MS), metaError: MSG_ROTEAMENTO },
      });
    };
    const routed = leadOwnerGuardOn() ? candidates.filter((r) => !leads.has(r.leadId)) : [];
    await holdRouted(routed);
    const skip = new Set([...old, ...noDataset, ...noLeadId, ...noEvent, ...routed].map((r) => r.id));
    const sendable = rows.filter((r) => !skip.has(r.id));

    const byDataset = new Map<string, QueueRow[]>();
    for (const r of sendable) {
      const list = byDataset.get(r.datasetId!) ?? [];
      list.push(r);
      byDataset.set(r.datasetId!, list);
    }
    for (const [datasetId, list] of byDataset) {
      const token = await resolveToken(clientId, datasetId);
      if (!token) {
        await markFinal(list.map((r) => r.id), MSG_SEM_TOKEN, 1);
        continue;
      }
      for (let i = 0; i < list.length; i += META_BATCH_SIZE) {
        const chunk = list.slice(i, i + META_BATCH_SIZE);
        // FIX-lead-cliente: ponto final de cada POST: a prova ainda vale (retida no meio fica para depois, sem gastar tentativa)
        // V6-7: nenhuma escrita nossa entre a última conferência e o POST. Quem perdeu a prova é retido (escrita) e a
        // conferência é REFEITA depois; só a leitura sem nenhuma retenção nova devolve o lote (é o último await antes
        // do POST). Termina: cada volta retém ao menos uma linha ou devolve.
        const authorize = async (rs: QueueRow[]) => {
          if (!leadOwnerGuardOn()) return rs;
          let cur = rs;
          while (cur.length) {
            const ok = new Set((await prisma.adsLead.findMany({ where: { clientId, id: { in: [...new Set(cur.map((r) => r.leadId))] }, ...ownedWhere() }, select: { id: true } })).map((l) => l.id));
            const lost = cur.filter((r) => !ok.has(r.leadId));
            if (!lost.length) return cur;
            await holdRouted(lost);
            cur = cur.filter((r) => ok.has(r.leadId));
          }
          return cur;
        };
        try {
          const r = await sendChunk(clientId, datasetId, token, chunk, leads, renewLease, authorize);
          if (r.sent) logger.info({ clientId, datasetId, enviados: r.sent, falhas: r.failed }, "Leads→Meta: eventos enviados");
        } catch (err) {
          // Erro nosso (banco, montagem): devolve para a fila com espera, sem perder a linha.
          const msg = redactToken(String((err as Error)?.message || err));
          logger.error({ clientId, datasetId, err: msg }, "Leads→Meta: erro interno no envio");
          await markFailure(chunk, { status: 0, code: null, subcode: null, message: msg }, null).catch(() => undefined);
        }
      }
    }
    if (due.length < MAX_ROWS_PER_RUN) return;
  }
}

const running = new Map<string, Promise<void>>();
const again = new Set<string>();

function runClient(clientId: string): Promise<void> {
  const cur = running.get(clientId);
  if (cur) {
    again.add(clientId);
    return cur;
  }
  const p = (async () => {
    try {
      do {
        again.delete(clientId);
        await processClient(clientId);
      } while (again.has(clientId));
    } catch (err) {
      logger.error({ clientId, err: redactToken(String((err as Error)?.message || err)) }, "Leads→Meta: falha na fila");
    } finally {
      running.delete(clientId);
    }
  })();
  running.set(clientId, p);
  return p;
}

/** Dispara (sem esperar) o envio dos pendentes do cliente. Nunca lança. */
export function kickLeadsMetaSender(clientId: string): void {
  try {
    if (!clientId || stopClaiming()) return;
    void runClient(clientId).catch(() => undefined);
  } catch {
    /* nunca lança */
  }
}

let started = false;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  beatStart("leads-meta");
  try {
    const clients = await prisma.adsLeadStageEvent.findMany({
      where: dueWhere(new Date()),
      select: { clientId: true },
      distinct: ["clientId"],
      take: 200,
    });
    for (const c of clients) {
      if (stopClaiming()) break;
      await runClient(c.clientId);
    }
    beatOk("leads-meta");
  } catch (err) {
    beatFail("leads-meta", err);
    logger.error({ err: redactToken(String((err as Error)?.message || err)) }, "Leads→Meta: falha no ciclo");
  } finally {
    ticking = false;
  }
}

/** Loop de 1 min: reenvia PENDENTE/ERRO vencidos. Chamado no boot (server.ts). */
export function startLeadsMetaSender(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.LEADS_META_SENDER_DISABLED === "1") return;
  started = true;
  registerScheduler("leads-meta", { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: 15 * 60_000 });
  const first = trackTimer(setTimeout(() => {
    void tick();
    const iv = trackTimer(setInterval(() => void tick(), TICK_MS));
    iv.unref?.();
  }, FIRST_TICK_MS));
  first.unref?.();
}

// ---------------------------------------------------------------------------
// Configuração / tela
// ---------------------------------------------------------------------------
/** Conjuntos de dados que o token do cliente enxerga na conta de anúncios. */
export async function listDatasets(clientId: string, adAccountId: string): Promise<{ disponiveis: Array<{ id: string; nome: string }> | null; erro: string | null }> {
  if (!/^act_\d+$/.test(adAccountId)) return { disponiveis: null, erro: "Conta de anúncios inválida." };
  try {
    const rows = await adsGetAll<{ id?: string; name?: string }>(clientId, `${adAccountId}/adspixels`, { fields: "id,name", limit: 100 }, 10);
    const disponiveis = rows
      .filter((r) => r?.id)
      .map((r) => ({ id: String(r.id), nome: r.name?.trim() || String(r.id) }))
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
    return { disponiveis, erro: null };
  } catch (err) {
    const e = err instanceof AdsGraphError ? err : null;
    const erro = e
      ? friendlyMetaError({ status: e.status, code: e.code, subcode: e.subcode, message: e.message }).replace("A Meta recusou o evento", "A Meta recusou a consulta")
      : "Não foi possível listar os conjuntos de dados agora.";
    logger.warn({ clientId, adAccountId, code: e?.code ?? null, err: redactToken(String((err as Error)?.message || err)) }, "Leads→Meta: falha ao listar datasets");
    return { disponiveis: null, erro };
  }
}

/**
 * Evento de teste (test_event_code) no dataset configurado do cliente. Usa um lead_id falso e marca
 * custom_data.teste = true. Devolve também `codigo_teste` (campo extra ao DTO) para a tela mostrar.
 */
export async function sendTestEvent(clientId: string): Promise<LeadsDatasetTesteResponse> {
  const base = { ok: false, eventos_recebidos: null, trace_id: null } as const;
  try {
    const client = await prisma.client.findUnique({ where: { id: clientId }, select: { leadsDatasetId: true } });
    const datasetId = client?.leadsDatasetId?.trim();
    if (!datasetId) return { ...base, erro: MSG_SEM_DATASET };
    const token = await resolveToken(clientId, datasetId);
    if (!token) return { ...base, erro: MSG_SEM_TOKEN };
    const pixel = await prisma.clientPixel.findFirst({ where: { clientId, pixelId: datasetId, isActive: true }, select: { testCode: true }, orderBy: { createdAt: "desc" } });
    const code = pixel?.testCode?.trim() || generateTestEventCode();
    const ev = buildMetaEvent(
      { id: `teste-${Date.now()}-${randomInt(1000, 10000)}`, leadId: String(900000000000000 + randomInt(0, 99999999)), metaEvent: "QualifiedLead", createdAt: new Date() },
      null
    );
    ev.custom_data.teste = true;
    const res = await postMetaEvents(datasetId, token, [ev], code);
    const out: LeadsDatasetTesteResponse & { codigo_teste: string } = res.ok
      ? { ok: true, eventos_recebidos: res.eventsReceived, trace_id: res.traceId, erro: null, codigo_teste: code }
      : { ok: false, eventos_recebidos: null, trace_id: res.traceId, erro: friendlyMetaError(res.error), codigo_teste: code };
    if (!res.ok) logger.warn({ clientId, datasetId, code: res.error.code, fbtrace_id: res.traceId, err: res.error.message }, "Leads→Meta: teste falhou");
    return out;
  } catch (err) {
    logger.error({ clientId, err: redactToken(String((err as Error)?.message || err)) }, "Leads→Meta: erro no teste");
    return { ...base, erro: "Não foi possível enviar o teste agora." };
  }
}

/** Resumo para o cartão "Retorno para a Meta" (tela Status). */
export async function leadsMetaStatus(clientId: string): Promise<LeadsMetaStatusResponse> {
  const since = new Date(Date.now() - 7 * 24 * 3600_000);
  const errWhere: Prisma.AdsLeadStageEventWhereInput = { clientId, metaStatus: "ERRO", OR: [{ createdAt: { gte: since } }, { metaNextAt: { not: null } }] };
  const [client, grouped, pendentes, erros, ultimos, last, aguardandoValor] = await Promise.all([
    prisma.client.findUnique({ where: { id: clientId }, select: { leadsDatasetId: true } }),
    prisma.adsLeadStageEvent.groupBy({ by: ["metaEvent"], where: { clientId, metaStatus: "ENVIADO", metaSentAt: { gte: since } }, _count: { _all: true } }),
    prisma.adsLeadStageEvent.count({ where: { clientId, metaStatus: "PENDENTE" } }),
    prisma.adsLeadStageEvent.count({ where: errWhere }),
    prisma.adsLeadStageEvent.findMany({
      where: errWhere,
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { leadId: true, metaEvent: true, metaError: true, createdAt: true },
    }),
    prisma.adsLeadStageEvent.findFirst({ where: { clientId, metaStatus: "ENVIADO", metaSentAt: { not: null } }, orderBy: { metaSentAt: "desc" }, select: { metaSentAt: true } }),
    prisma.adsLeadStageEvent.count({ where: { clientId, metaStatus: "AGUARDANDO_VALOR" } }),
  ]);
  const enviados_7d = Object.fromEntries(META_EVENTS.map((e) => [e, 0])) as Record<MetaEventName, number>;
  for (const g of grouped) if (g.metaEvent && (META_EVENTS as readonly string[]).includes(g.metaEvent)) enviados_7d[g.metaEvent as MetaEventName] = g._count._all;
  // FIX-lead-cliente (V2-3b): nome só de lead com prova de dono; erro de lead retido não aparece na lista deste cliente
  const names = ultimos.length
    ? await prisma.adsLead.findMany({ where: { clientId, id: { in: [...new Set(ultimos.map((u) => u.leadId))] }, ...ownedWhere() }, select: { id: true, name: true } })
    : [];
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  return {
    dataset_id: client?.leadsDatasetId ?? null,
    enviados_7d,
    pendentes,
    aguardando_valor: aguardandoValor,
    erros,
    ultimos_erros: ultimos
      .filter((u) => u.metaEvent && (META_EVENTS as readonly string[]).includes(u.metaEvent) && (!leadOwnerGuardOn() || nameOf.has(u.leadId)))
      .map((u) => ({
        lead_id: u.leadId,
        lead_nome: nameOf.get(u.leadId) ?? null,
        evento: u.metaEvent as MetaEventName,
        erro: redactToken(u.metaError || "Erro desconhecido"),
        em: u.createdAt.toISOString(),
      })),
    ultimo_envio: last?.metaSentAt?.toISOString() ?? null,
  };
}
