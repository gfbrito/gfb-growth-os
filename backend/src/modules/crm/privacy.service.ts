/**
 * LGPD do CRM (item 9 do bloco CRM e vendas).
 * - eraseSubject: exclusão real do titular (LGPD-1) em todas as tabelas com cópia dos dados dele.
 *   Pedidos são anonimizados, não apagados (obrigação fiscal, art. 16, I).
 * - exportSubject: tudo o que temos do titular, em JSON (LGPD-10, art. 18, II e V).
 * - eraseClientData: offboarding do cliente da agência (LGPD-12).
 * - maskCpf / canMessageLead: CPF mascarado na listagem (LGPD-5) e opt-out aplicado (LGPD-4, AUTO-5).
 * Os logs levam ids e contagens, nunca PII.
 */
import { createHash } from "node:crypto";
import type { Lead, Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { identityService } from "../../services/identityService.js";
import { normalizePhoneE164, phoneVariants } from "../../utils/phone.js";
import { logger } from "../../utils/logger.js";

type Tx = Prisma.TransactionClient;

/** "12345678900" → "***.456.789-**". Qualquer outro formato vira só os 3 dígitos do meio visíveis. */
export function maskCpf(cpf: string | null | undefined): string | null {
  if (!cpf) return null;
  const d = cpf.replace(/\D/g, "");
  if (d.length !== 11) return "***";
  return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
}

/** Pode mandar mensagem de WhatsApp para este contato? (opt-out e telefone válido). Para todo envio. */
export function canMessageLead(lead: Pick<Lead, "phone" | "whatsappOptOut"> | null | undefined): { ok: boolean; reason?: string } {
  if (!lead) return { ok: false, reason: "contato não encontrado" };
  if (lead.whatsappOptOut) return { ok: false, reason: "opt-out: o contato pediu para não receber mensagens" };
  if (!normalizePhoneE164(lead.phone)) return { ok: false, reason: "telefone inválido" };
  return { ok: true };
}

/** Bloqueio de envio por opt-out, pelo telefone (para quem só tem o telefone, ex.: grupos e réguas). */
export async function isPhoneOptedOut(clientId: string, phone: string): Promise<boolean> {
  const e164 = normalizePhoneE164(phone);
  if (!e164) return false;
  const hit = await prisma.lead.findFirst({ where: { clientId, whatsappOptOut: true, phone: { in: phoneVariants(e164) } }, select: { id: true } });
  return !!hit;
}

interface SubjectKeys {
  leadIds: string[];
  emails: string[];
  phones: string[];
}

async function subjectKeys(tx: Tx, lead: Lead): Promise<SubjectKeys> {
  const emails = [lead.email, ...(lead.secondaryEmails || [])].map((e) => (e || "").trim().toLowerCase()).filter(Boolean);
  const e164 = normalizePhoneE164(lead.phone);
  const phones = e164 ? phoneVariants(e164) : [];
  return { leadIds: [lead.id], emails, phones };
}

const anyContact = (k: SubjectKeys, f: { email?: string; phone?: string; leadId?: string }): any[] => {
  const or: any[] = [];
  if (f.leadId) or.push({ [f.leadId]: { in: k.leadIds } });
  if (f.email && k.emails.length) or.push(...k.emails.map((e) => ({ [f.email!]: { equals: e, mode: "insensitive" } })));
  if (f.phone && k.phones.length) or.push({ [f.phone]: { in: [...k.phones, ...k.phones.map((p) => p.replace(/^\+/, ""))] } });
  return or;
};

/** Exclusão do titular. Devolve contagens por tabela (sem PII) para o registro. */
export async function eraseSubject(clientId: string, leadId: string): Promise<Record<string, number> | null> {
  const counts = await prisma.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({ where: { id: leadId, clientId } });
    if (!lead) return null;
    const k = await subjectKeys(tx, lead);
    const c: Record<string, number> = {};
    const launchIds = (await tx.launch.findMany({ where: { clientId }, select: { id: true } })).map((l) => l.id);

    const orderWhere = { clientId, OR: anyContact(k, { leadId: "leadId", email: "leadEmail" }) };
    const orderRows = await tx.order.findMany({ where: orderWhere, select: { id: true, capiIdxMatched: true } });
    const orderIds = orderRows.map((o) => o.id);
    const intentIdxs = orderRows.map((o) => o.capiIdxMatched).filter((x): x is string => !!x);
    c.orders = (await tx.order.updateMany({ where: { id: { in: orderIds } }, data: { leadName: "[removido]", leadEmail: "", leadId: null, capiIdxMatched: null } })).count;
    c.capiOutbox = (await tx.capiOutbox.deleteMany({ where: { clientId, source: "ORDER", sourceId: { in: orderIds } } })).count;
    c.recoveryItems = (await tx.recoveryItem.deleteMany({ where: { clientId, OR: anyContact(k, { email: "customerEmail", phone: "customerPhone" }) } })).count;
    c.subscriptions = (await tx.subscriptionItem.deleteMany({ where: { clientId, OR: anyContact(k, { leadId: "leadId", email: "customerEmail", phone: "customerPhone" }) } })).count;
    c.chats = (await tx.chatConversation.deleteMany({ where: { clientId, OR: anyContact(k, { leadId: "leadId", phone: "phone" }) } })).count;
    // Itens de mensagens em massa do CRM guardam telefone (só dígitos) e nome do titular
    c.broadcastItems = k.phones.length
      ? (await tx.whatsAppOutbox.deleteMany({ where: { clientId, sourceType: "CRM_BROADCAST", recipient: { in: k.phones.map((p) => p.replace(/\D/g, "")) } } })).count
      : 0;
    if (launchIds.length) {
      c.launchParticipants = (
        await tx.launchParticipant.updateMany({
          where: { launchId: { in: launchIds }, OR: anyContact(k, { leadId: "crmLeadId", phone: "phone" }) },
          data: { name: "[removido]", phone: `removido_${lead.id}`, crmLeadId: null },
        })
      ).count;
      c.launchInbox = (await tx.launchInboxMessage.deleteMany({ where: { launchId: { in: launchIds }, OR: anyContact(k, { phone: "participantPhone" }) } })).count;
    }
    // Checkout do titular: pelo pedido (capiIdx), pelo contato em claro ou pelo hash que a retenção grava
    const sha = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");
    const intentOr: any[] = [...anyContact(k, { email: "leadEmail", phone: "leadPhone" })];
    if (intentIdxs.length) intentOr.push({ capiIdx: { in: intentIdxs } });
    if (k.emails.length) intentOr.push({ leadEmail: { in: k.emails.map((e) => sha(e.trim().toLowerCase())) } });
    if (k.phones.length) intentOr.push({ leadPhone: { in: k.phones.map((p) => sha(p.replace(/\D/g, ""))) } });
    c.checkoutIntents = intentOr.length ? (await tx.checkoutIntent.deleteMany({ where: { OR: intentOr } })).count : 0;
    c.reviewQueue = (await tx.conversionReviewQueueItem.deleteMany({ where: { clientId, leadId: lead.id } })).count;
    c.auditLogs = (await tx.conversionAuditLog.updateMany({ where: { clientId, leadId: lead.id }, data: { leadName: "[removido]", metaResponse: undefined } })).count;
    c.dispatchedRules = (await tx.dispatchedRule.deleteMany({ where: { leadId: lead.id } })).count;
    c.notifications = (await tx.operationalNotification.updateMany({ where: { clientId, leadId: lead.id }, data: { leadId: null } })).count;
    // Lead do formulário Meta ligado a este contato: anonimiza (a sincronização só cria leads novos)
    c.adsLeads = (
      await tx.adsLead.updateMany({
        where: { clientId, OR: [{ crmLeadId: lead.id }, ...anyContact(k, { email: "email" }), ...(k.phones.length ? [{ phone: { in: [...k.phones, ...k.phones.map((p) => p.replace(/^\+/, ""))] } }] : [])] },
        data: { name: "[removido]", email: null, phone: null, fieldData: [], crmLeadId: null },
      })
    ).count;
    // LeadIdentity sai em cascata
    await tx.lead.delete({ where: { id: lead.id } });
    c.leads = 1;
    return c;
  });
  if (!counts) return null;
  identityService.forgetTimeline(leadId);
  logger.info({ clientId, leadId, counts }, "LGPD: titular excluído");
  return counts;
}

/** Tudo do titular em JSON (para atender ao pedido de acesso/portabilidade). */
export async function exportSubject(clientId: string, leadId: string): Promise<Record<string, unknown> | null> {
  const lead = await prisma.lead.findFirst({ where: { id: leadId, clientId }, include: { identities: true } });
  if (!lead) return null;
  const k = await subjectKeys(prisma as unknown as Tx, lead);
  const launchIds = (await prisma.launch.findMany({ where: { clientId }, select: { id: true } })).map((l) => l.id);
  const [orders, recoveryItems, subscriptions, chats, launchParticipants, adsLeads, conversionLogs] = await Promise.all([
    prisma.order.findMany({ where: { clientId, OR: anyContact(k, { leadId: "leadId", email: "leadEmail" }) } }),
    prisma.recoveryItem.findMany({ where: { clientId, OR: anyContact(k, { email: "customerEmail", phone: "customerPhone" }) } }),
    prisma.subscriptionItem.findMany({ where: { clientId, OR: anyContact(k, { leadId: "leadId", email: "customerEmail", phone: "customerPhone" }) } }),
    prisma.chatConversation.findMany({ where: { clientId, OR: anyContact(k, { leadId: "leadId", phone: "phone" }) } }),
    launchIds.length ? prisma.launchParticipant.findMany({ where: { launchId: { in: launchIds }, OR: anyContact(k, { leadId: "crmLeadId", phone: "phone" }) } }) : Promise.resolve([]),
    prisma.adsLead.findMany({ where: { clientId, OR: [{ crmLeadId: lead.id }, ...anyContact(k, { email: "email" })] } }),
    prisma.conversionAuditLog.findMany({ where: { clientId, leadId: lead.id } }),
  ]);
  return {
    geradoEm: new Date().toISOString(),
    titular: lead,
    pedidos: orders,
    recuperacao: recoveryItems,
    assinaturas: subscriptions,
    conversasWhatsApp: chats,
    participacoesEmLancamentos: launchParticipants,
    leadsDeAnuncio: adsLeads,
    conversoesEnviadas: conversionLogs,
  };
}

/**
 * Offboarding do cliente da agência (LGPD-12): apaga os dados pessoais do CRM do cliente
 * (contatos, pedidos, recuperação, assinaturas, conversas, conversões, fila da Meta) e os segredos de
 * webhook. Exige o cliente já CANCELADO. Exporte antes (CSV de leads / export por titular).
 */
export async function eraseClientData(clientId: string): Promise<Record<string, number>> {
  const c: Record<string, number> = {};
  await prisma.$transaction(async (tx) => {
    c.capiOutbox = (await tx.capiOutbox.deleteMany({ where: { clientId } })).count;
    c.orders = (await tx.order.deleteMany({ where: { clientId } })).count;
    c.recoveryItems = (await tx.recoveryItem.deleteMany({ where: { clientId } })).count;
    c.subscriptions = (await tx.subscriptionItem.deleteMany({ where: { clientId } })).count;
    c.chats = (await tx.chatConversation.deleteMany({ where: { clientId } })).count;
    c.broadcastItems = (await tx.whatsAppOutbox.deleteMany({ where: { clientId, sourceType: "CRM_BROADCAST" } })).count;
    c.broadcasts = (await tx.crmBroadcast.deleteMany({ where: { clientId } })).count;
    c.reviewQueue = (await tx.conversionReviewQueueItem.deleteMany({ where: { clientId } })).count;
    c.auditLogs = (await tx.conversionAuditLog.deleteMany({ where: { clientId } })).count;
    c.notifications = (await tx.operationalNotification.deleteMany({ where: { clientId } })).count;
    const leadIds = (await tx.lead.findMany({ where: { clientId }, select: { id: true } })).map((l) => l.id);
    c.dispatchedRules = (await tx.dispatchedRule.deleteMany({ where: { leadId: { in: leadIds } } })).count;
    c.leads = (await tx.lead.deleteMany({ where: { clientId } })).count;
    await tx.client.update({
      where: { id: clientId },
      data: { salesWebhookSecret: null, kiwifyWebhookToken: null, hotmartHottok: null, eduzzWebhookKey: null, metaToken: null, metaTokenValid: false },
    });
  });
  logger.info({ clientId, counts: c }, "LGPD: dados do CRM do cliente apagados (offboarding)");
  return c;
}
