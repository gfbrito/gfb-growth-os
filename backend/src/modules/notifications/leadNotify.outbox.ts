/**
 * V3.16a (1B.4): aviso de lead e reenvio pela fila do WhatsApp (whatsapp_outbox, sourceType LEAD_NOTIFY).
 * Só com LEAD_NOTIFY_OUTBOX_ENABLED=1 (leadNotifyOutboxEnabled). Desligada, nada aqui é chamado.
 *
 * - Chip: DECISAO PROVISÓRIA conservadora (D102 parcial). Sai só pelo chip EvoGo/Evolution que o OWNER apontar em
 *   app_settings "leadNotify.outboxChip" { instanceKey } da organização. Sem apontamento, chip inexistente, chip da
 *   conta mestre (V3.11d) ou chip de outro cliente: o aviso segue pelo caminho direto de hoje (nada se perde).
 *   O número mestre (Meta) fica para a V3.16b.
 * - Uma linha por destino: sourceId = id do lead (1º aviso) ou "<lead>#r<marca>" (reenvio, linha nova).
 *   A chave única (source_type, source_id, recipient) faz o mesmo lead nunca gerar duas linhas por destino.
 * - Reserva e linhas na mesma transação: o lead vira QUEUED (fora de OPEN_STATUSES) e as linhas nascem juntas.
 *   O e-mail (enviado na hora, como hoje) fica em notify_channels.email; o WhatsApp em notify_channels.whatsapp.
 * - Volta: o executor chama syncLeadNotify ao fechar cada linha; com todas as linhas do envio fechadas, o lead
 *   recebe SENT, PARTIAL ou FAILED (mesmas regras e textos de notifyOutcome).
 * - Varredura: lead QUEUED com notify_next_at vencido (15 min) é reconferido; sem linha nenhuma volta a RETRY.
 */
import { prisma, genId } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { MAX_HOLD_MS } from "../whatsapp/sendGate.js";
import { outboxPriorityData } from "../whatsapp/outboxPriority.js";
import { chipCompartilhadoServe, chipPertenceAoCliente } from "../whatsapp/sharedChip.js";
import { MAX_ATTEMPTS, notifyOutcome, type NotifyResult } from "./leadNotify.js";

export const LEAD_NOTIFY_SOURCE = "LEAD_NOTIFY";
/** Destinatário da linha: número da equipe do cliente (não é contato do CRM; o portão não confere opt-out de CONTACT). */
export const LEAD_NOTIFY_RECIPIENT_KIND = "TEAM";
export const OUTBOX_CHIP_KEY = "leadNotify.outboxChip";
/** Lead em QUEUED é reconferido depois disto (varredura). */
export const QUEUED_CHECK_MS = 15 * 60_000;

const RESEND_SEP = "#r";

export const leadSourceId = (leadId: string, resendTag?: string) => (resendTag ? `${leadId}${RESEND_SEP}${resendTag}` : leadId);
export const leadIdOfSource = (sourceId: string) => {
  const i = sourceId.indexOf(RESEND_SEP);
  return i < 0 ? sourceId : sourceId.slice(0, i);
};

/**
 * Validade da linha: agora + MAX_HOLD_MS (6 h). LEAD_NOTIFY é "sem_janela" no portão (o aviso de lead nunca é
 * segurado por janela; o horário, quando ligado, fica no despachante como hoje).
 */
export function leadExpiresAt(now: Date): Date {
  return new Date(now.getTime() + MAX_HOLD_MS);
}

type Fn = (args: any) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Chip do aviso para o cliente, ou null (segue o caminho direto). Nunca lança: erro de leitura = null. */
export async function resolveOutboxChip(organizationId: string, clientId: string, db: { appSetting: { findUnique: Fn }; whatsAppInstance: { findUnique: Fn } } = prisma): Promise<string | null> {
  try {
    const s = await db.appSetting.findUnique({ where: { organizationId_key: { organizationId, key: OUTBOX_CHIP_KEY } } });
    const v = s?.value as { instanceKey?: unknown } | undefined;
    const instanceKey = typeof v?.instanceKey === "string" ? v.instanceKey.trim() : "";
    if (!instanceKey) return null;
    const chip = await db.whatsAppInstance.findUnique({
      where: { instanceKey },
      select: { clientId: true, organizationId: true, channelAccount: { select: { scope: true } } },
    });
    if (!chip || chip.channelAccount?.scope === "MASTER") return null;
    if (!chipPertenceAoCliente(chip, { organizationId })) return null;
    if (!chipCompartilhadoServe({ chipClientId: chip.clientId, rowClientId: clientId, sourceType: LEAD_NOTIFY_SOURCE })) return null;
    return instanceKey;
  } catch (err) {
    logger.error({ organizationId, clientId, err: (err as Error)?.message }, "Aviso de lead: falha ao ler o chip da fila");
    return null;
  }
}

export interface QueueLeadInput {
  clientId: string;
  leadId: string;
  sourceId: string;
  instanceKey: string;
  phones: string[];
  text: string;
  /** Condição extra do UPDATE do lead (dispatcher: o aluguel deste ciclo). */
  guard: Record<string, unknown>;
  /** Resultado do e-mail deste envio (vai para notify_channels.email). */
  email: { sent: number; failed: number };
  /** Notas do e-mail (notifyOutcome só do e-mail). */
  note: string | null;
  now: Date;
}

/** Lead QUEUED e linhas LEAD_NOTIFY na mesma transação. false = o lead não era mais deste ciclo (nada gravado). */
export async function queueLeadNotify(i: QueueLeadInput, db: { $transaction: typeof prisma.$transaction } = prisma): Promise<boolean> {
  const expiresAt = leadExpiresAt(i.now);
  try {
    await db.$transaction(async (tx) => {
      const r = await tx.adsLead.updateMany({
        where: { clientId: i.clientId, id: i.leadId, ...i.guard },
        data: {
          notifyStatus: "QUEUED",
          notifyError: i.note,
          notifyNextAt: new Date(i.now.getTime() + QUEUED_CHECK_MS),
          notifyChannels: {
            email: { status: i.email.sent ? "SENT" : i.email.failed ? "FAILED" : "SKIPPED", em: i.now.toISOString() },
            // sourceId do envio corrente: só o resultado dele é gravado no lead (reenvio vence o 1º aviso)
            whatsapp: { status: "QUEUED", em: i.now.toISOString(), destinos: i.phones.length, sourceId: i.sourceId },
          },
        },
      });
      if (!r.count) throw new LeaseLost();
      await tx.whatsAppOutbox.createMany({
        data: i.phones.map((p) => ({
          id: genId("wob"),
          clientId: i.clientId,
          instanceKey: i.instanceKey,
          sourceType: LEAD_NOTIFY_SOURCE,
          ...outboxPriorityData(LEAD_NOTIFY_SOURCE),
          sourceId: i.sourceId,
          recipient: p,
          recipientKind: LEAD_NOTIFY_RECIPIENT_KIND,
          recipientName: null,
          text: i.text,
          status: "PENDING",
          nextAttemptAt: i.now,
          expiresAt,
        })),
        skipDuplicates: true,
      });
    });
    return true;
  } catch (err) {
    if (err instanceof LeaseLost) return false;
    throw err;
  }
}
class LeaseLost extends Error {}

const OPEN_ROW = new Set(["PENDING", "SENDING", "RETRY"]);

/**
 * Estado final do lead a partir das linhas de um envio. null = ainda há linha aberta.
 * Linha SENT conta como enviada; qualquer outro fim (FAILED, NOT_SENT, SKIPPED, CANCELED) como falha.
 * O e-mail (já resolvido na hora) entra por notify_channels.email e pela nota gravada em QUEUED.
 */
export function finalLeadOutcome(
  rows: Array<{ status: string; statusReason: string | null }>,
  lead: { emailStatus: string | null; note: string | null },
): { status: "SENT" | "PARTIAL" | "FAILED"; error: string | null } | null {
  if (!rows.length || rows.some((r) => OPEN_ROW.has(r.status))) return null;
  const sent = rows.filter((r) => r.status === "SENT").length;
  const failedRows = rows.filter((r) => r.status !== "SENT");
  const r: NotifyResult = {
    app: false,
    whatsapp: { sent, failed: failedRows.length, skipped: null, error: failedRows[0]?.statusReason ?? undefined },
    email: { sent: lead.emailStatus === "SENT" ? 1 : 0, failed: lead.emailStatus === "FAILED" ? 1 : 0, skipped: null },
  };
  const o = notifyOutcome(r, MAX_ATTEMPTS);
  const waPart = failedRows.length ? (o.error ?? "").split(" · ").find((s) => s.startsWith("WhatsApp")) ?? null : null;
  const error = [waPart, lead.note].filter(Boolean).join(" · ").slice(0, 500) || null;
  return { status: o.status as "SENT" | "PARTIAL" | "FAILED", error };
}

const waChannelStatus = (rows: Array<{ status: string }>) => {
  const sent = rows.filter((x) => x.status === "SENT").length;
  return sent === rows.length ? "SENT" : sent ? "PARTIAL" : "FAILED";
};

export interface LeadSyncDb {
  whatsAppOutbox: { findMany: Fn };
  adsLead: { findUnique: Fn; updateMany: Fn };
}

/** Volta do executor: com todas as linhas do envio fechadas, grava o estado no lead (só se ainda QUEUED). */
export async function syncLeadNotify(db: LeadSyncDb, row: { clientId: string; sourceId: string }, now = new Date()): Promise<boolean> {
  const rows = await db.whatsAppOutbox.findMany({
    where: { clientId: row.clientId, sourceType: LEAD_NOTIFY_SOURCE, sourceId: row.sourceId },
    select: { status: true, statusReason: true },
  });
  const leadId = leadIdOfSource(row.sourceId);
  const lead = await db.adsLead.findUnique({
    where: { clientId_id: { clientId: row.clientId, id: leadId } },
    select: { notifyStatus: true, notifiedAt: true, notifyError: true, notifyChannels: true },
  });
  if (!lead || lead.notifyStatus !== "QUEUED") return false;
  const ch = (lead.notifyChannels && typeof lead.notifyChannels === "object" ? lead.notifyChannels : {}) as Record<string, { status?: unknown; sourceId?: unknown } | undefined>;
  // Linha de um envio que não é mais o corrente (reenvio feito com o lead em QUEUED): não grava
  const corrente = ch.whatsapp?.sourceId;
  if (typeof corrente === "string" && corrente !== row.sourceId) return false;
  const emailStatus = typeof ch.email?.status === "string" ? ch.email.status : null;
  const fin = finalLeadOutcome(rows, { emailStatus, note: lead.notifyError });
  if (!fin) return false;
  const r = await db.adsLead.updateMany({
    where: { clientId: row.clientId, id: leadId, notifyStatus: "QUEUED" },
    data: {
      notifyStatus: fin.status,
      notifyError: fin.error,
      notifyNextAt: null,
      notifyChannels: { ...ch, whatsapp: { status: waChannelStatus(rows), em: now.toISOString(), destinos: rows.length, sourceId: row.sourceId } },
      ...(fin.status !== "FAILED" && !lead.notifiedAt ? { notifiedAt: now } : {}),
    },
  });
  return r.count > 0;
}

/** sourceId do envio corrente gravado em notify_channels.whatsapp, ou null (gravação antiga). */
export function currentSourceId(notifyChannels: unknown): string | null {
  const w = notifyChannels && typeof notifyChannels === "object" ? (notifyChannels as Record<string, { sourceId?: unknown } | undefined>).whatsapp : undefined;
  return typeof w?.sourceId === "string" ? w.sourceId : null;
}

/**
 * Varredura (1B.4 c). Roda com a chave ligada ou desligada (lead já em QUEUED não pode ficar preso):
 * lead QUEUED com notify_next_at vencido.
 * Sem linha do envio corrente (algo apagou as linhas): volta a RETRY agora, sem somar tentativa (caminho de hoje).
 * Com linha aberta: reconfere em 15 min (o executor segue mandando, com ou sem a chave).
 * Tudo fechado: grava o resultado (a volta do executor se perdeu); não volta a RETRY para não repetir o aviso.
 */
export async function reconcileQueuedLeads(now = new Date(), db: typeof prisma = prisma): Promise<{ finalizados: number; devolvidos: number }> {
  const out = { finalizados: 0, devolvidos: 0 };
  const leads = await db.adsLead.findMany({
    where: { notifyStatus: "QUEUED", notifyNextAt: { lte: now } },
    select: { clientId: true, id: true, notifyChannels: true },
    take: 50,
  });
  for (const l of leads) {
    const corrente = currentSourceId(l.notifyChannels);
    const rows = await db.whatsAppOutbox.findMany({
      where: {
        clientId: l.clientId, sourceType: LEAD_NOTIFY_SOURCE,
        ...(corrente ? { sourceId: corrente } : { OR: [{ sourceId: l.id }, { sourceId: { startsWith: `${l.id}${RESEND_SEP}` } }] }),
      },
      select: { sourceId: true, status: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    if (!rows.length) {
      const r = await db.adsLead.updateMany({
        where: { clientId: l.clientId, id: l.id, notifyStatus: "QUEUED" },
        data: { notifyStatus: "RETRY", notifyNextAt: now, notifiedAt: null },
      });
      if (r.count) out.devolvidos++;
      continue;
    }
    if (await syncLeadNotify(db, { clientId: l.clientId, sourceId: corrente ?? (rows[0].sourceId as string) }, now)) out.finalizados++;
    else {
      await db.adsLead.updateMany({
        where: { clientId: l.clientId, id: l.id, notifyStatus: "QUEUED" },
        data: { notifyNextAt: new Date(now.getTime() + QUEUED_CHECK_MS) },
      });
    }
  }
  return out;
}
