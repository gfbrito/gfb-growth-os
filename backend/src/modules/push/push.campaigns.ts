/**
 * Mensagens push manuais e agendadas da agência (push_campaigns).
 *
 * - Criação (POST /api/push/campaigns): status "agendada" com send_at = horário pedido ou agora.
 *   Envio imediato dispara na hora (dispatchCampaign); as agendadas saem pelo agendador de 1 min.
 * - Sem envio duplo: a passagem "agendada" → "enviando" é um UPDATE condicional (status = 'agendada'
 *   e send_at vencido); só quem mudou a linha envia (vale entre réplicas e reinícios).
 * - Linha presa em "enviando" (processo caiu no meio) por mais de STALE_MS vira "falhou", sem reenviar
 *   (melhor faltar do que repetir para todo mundo).
 * - Mensagem manual ignora as preferências de evento, mas só vai para usuários ativos da organização.
 * - PUSH_CAMPAIGNS_DISABLED=1 ou PUSH_DISABLED=1 não sobem o agendador (as linhas ficam esperando).
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { trackTimer } from "../../utils/shutdown.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "../ops/heartbeat.js";
import { loadAudienceMembers, parseAudience, resolveAudience, type Audience, type AudienceMember } from "./push.audience.js";
import { sendToUsers, type SendSummary } from "./push.service.js";
import { isAllowedPushUrl, type ParseResult, type PushPayload } from "./push.validation.js";

export const CAMPAIGN_STATUSES = ["agendada", "enviando", "enviada", "cancelada", "falhou"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export const MAX_TITLE = 60;
export const MAX_BODY = 200;
export const MAX_SCHEDULE_DAYS = 90;
export const STALE_MS = 15 * 60_000;
const TICK_MS = 60_000;
const FIRST_TICK_MS = 20_000;
const BATCH = 5;

export interface CampaignInput {
  title: string;
  body: string;
  url: string;
  audience: Audience;
  /** null = agora */
  sendAt: Date | null;
}

const clean = (v: unknown) => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : "");

/** Corpo do POST /api/push/campaigns: { title, body, url?, audience, sendAt?: ISO | null }. */
export function parseCampaignBody(b: unknown, now: Date): ParseResult<CampaignInput> {
  const o = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
  const title = clean(o.title);
  const body = clean(o.body);
  if (!title || title.length > MAX_TITLE) return { ok: false, error: `Título obrigatório, até ${MAX_TITLE} caracteres` };
  if (!body || body.length > MAX_BODY) return { ok: false, error: `Mensagem obrigatória, até ${MAX_BODY} caracteres` };
  const url = o.url === undefined || o.url === null || o.url === "" ? "/" : o.url;
  if (!isAllowedPushUrl(url)) return { ok: false, error: "Link inválido: use um caminho do painel (/...) ou um endereço https://" };
  const a = parseAudience(o.audience);
  if (!a.ok) return a;
  let sendAt: Date | null = null;
  if (o.sendAt !== undefined && o.sendAt !== null && o.sendAt !== "") {
    const d = typeof o.sendAt === "string" ? new Date(o.sendAt) : null;
    if (!d || Number.isNaN(d.getTime())) return { ok: false, error: "Data de envio inválida" };
    if (d.getTime() > now.getTime() + MAX_SCHEDULE_DAYS * 86400_000) return { ok: false, error: `Agendamento até ${MAX_SCHEDULE_DAYS} dias à frente` };
    // Data no passado ou agora = enviar já
    if (d.getTime() > now.getTime() + 30_000) sendAt = d;
  }
  return { ok: true, value: { title, body, url, audience: a.value, sendAt } };
}

export interface CampaignRow {
  id: string;
  organizationId: string;
  createdBy: string | null;
  title: string;
  body: string;
  url: string;
  audience: unknown;
  sendAt: Date | null;
  status: string;
}

/** O que o despacho usa (os testes passam falsos, sem banco). */
export interface CampaignDeps {
  /** "agendada" → "enviando" se ainda agendada e vencida. true = é minha. */
  claim(id: string, now: Date): Promise<boolean>;
  dueIds(now: Date, limit: number): Promise<string[]>;
  load(id: string): Promise<CampaignRow | null>;
  finish(id: string, data: { status: CampaignStatus; sentCount: number; failedCount: number; recipientsCount: number; error: string | null; sentAt: Date | null }): Promise<void>;
  failStale(before: Date): Promise<number>;
  members(organizationId: string): Promise<AudienceMember[]>;
  send(userIds: string[], payload: PushPayload): Promise<SendSummary>;
  now(): Date;
}

export const prismaCampaignDeps: CampaignDeps = {
  claim: async (id, now) =>
    (await prisma.pushCampaign.updateMany({
      where: { id, status: "agendada", OR: [{ sendAt: null }, { sendAt: { lte: now } }] },
      data: { status: "enviando", claimedAt: now },
    })).count === 1,
  dueIds: async (now, limit) =>
    (await prisma.pushCampaign.findMany({
      where: { status: "agendada", OR: [{ sendAt: null }, { sendAt: { lte: now } }] },
      orderBy: { sendAt: "asc" },
      take: limit,
      select: { id: true },
    })).map((r) => r.id),
  load: (id) => prisma.pushCampaign.findUnique({ where: { id }, select: { id: true, organizationId: true, createdBy: true, title: true, body: true, url: true, audience: true, sendAt: true, status: true } }),
  finish: async (id, data) => {
    await prisma.pushCampaign.updateMany({ where: { id, status: "enviando" }, data });
  },
  failStale: async (before) =>
    (await prisma.pushCampaign.updateMany({
      where: { status: "enviando", claimedAt: { lt: before } },
      data: { status: "falhou", error: "Envio interrompido (reinício do servidor); não reenviado para evitar duplicidade" },
    })).count,
  members: loadAudienceMembers,
  send: (userIds, payload) => sendToUsers(userIds, payload, { ttl: 24 * 3600, urgency: "normal" }),
  now: () => new Date(),
};

/** Envia uma mensagem se ela ainda estiver agendada e vencida. Nunca lança. true = enviou (é minha). */
export async function dispatchCampaign(id: string, d: CampaignDeps = prismaCampaignDeps): Promise<boolean> {
  let claimed = false;
  try {
    claimed = await d.claim(id, d.now());
    if (!claimed) return false;
    const row = await d.load(id);
    if (!row) return false;
    const a = parseAudience(row.audience);
    if (!a.ok) {
      await d.finish(id, { status: "falhou", sentCount: 0, failedCount: 0, recipientsCount: 0, error: a.error, sentAt: null });
      return true;
    }
    const userIds = resolveAudience(a.value, await d.members(row.organizationId));
    const r = userIds.length ? await d.send(userIds, { title: row.title, body: row.body, url: row.url, tag: `msg-${row.id}` }) : { sent: 0, failed: 0, removed: 0 };
    await d.finish(id, { status: "enviada", sentCount: r.sent, failedCount: r.failed, recipientsCount: userIds.length, error: null, sentAt: d.now() });
    logger.info({ campaignId: id, recipients: userIds.length, sent: r.sent, failed: r.failed }, "Web Push: mensagem enviada");
    return true;
  } catch (err) {
    logger.error({ campaignId: id, err: (err as Error)?.message }, "Web Push: falha ao enviar mensagem");
    if (claimed) {
      await d.finish(id, { status: "falhou", sentCount: 0, failedCount: 0, recipientsCount: 0, error: String((err as Error)?.message ?? err).slice(0, 300), sentAt: null }).catch(() => undefined);
    }
    return claimed;
  }
}

/** Um ciclo do agendador: encerra as presas e envia as vencidas. */
export async function runCampaignsOnce(d: CampaignDeps = prismaCampaignDeps): Promise<{ sent: number; stale: number }> {
  const now = d.now();
  const stale = await d.failStale(new Date(now.getTime() - STALE_MS));
  if (stale) logger.warn({ stale }, "Web Push: mensagens presas em 'enviando' marcadas como falhou");
  let sent = 0;
  for (const id of await d.dueIds(now, BATCH)) if (await dispatchCampaign(id, d)) sent++;
  return { sent, stale };
}

let started = false;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  beatStart("push-campaigns");
  try {
    await runCampaignsOnce();
    beatOk("push-campaigns");
  } catch (err) {
    beatFail("push-campaigns", err);
    logger.error({ err: (err as Error)?.message }, "Web Push: falha no agendador de mensagens");
  } finally {
    ticking = false;
  }
}

/** Boot (server.ts). PUSH_CAMPAIGNS_DISABLED=1 ou PUSH_DISABLED=1 desligam. */
export function startPushCampaignsScheduler(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.PUSH_CAMPAIGNS_DISABLED === "1" || process.env.PUSH_DISABLED === "1") return;
  started = true;
  registerScheduler("push-campaigns", { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: 10 * 60_000 });
  const first = trackTimer(setTimeout(() => {
    void tick();
    const iv = trackTimer(setInterval(() => void tick(), TICK_MS));
    iv.unref?.();
  }, FIRST_TICK_MS));
  first.unref?.();
}

export function campaignDTO(r: {
  id: string; title: string; body: string; url: string; audience: unknown; sendAt: Date | null; status: string;
  sentCount: number; failedCount: number; recipientsCount: number; error: string | null; createdAt: Date; sentAt: Date | null; createdBy: string | null;
}, createdByName?: string | null) {
  return {
    id: r.id, title: r.title, body: r.body, url: r.url, audience: r.audience,
    sendAt: r.sendAt?.toISOString() ?? null, status: r.status,
    sentCount: r.sentCount, failedCount: r.failedCount, recipientsCount: r.recipientsCount, error: r.error,
    createdAt: r.createdAt.toISOString(), sentAt: r.sentAt?.toISOString() ?? null,
    createdBy: r.createdBy, createdByName: createdByName ?? null,
  };
}
