/**
 * LGPD do CRM (item 9 do bloco CRM e vendas).
 * - eraseSubject: exclusão real do titular (LGPD-1) em todas as tabelas com cópia dos dados dele.
 * - eraseSubjectByKey: o mesmo pela chave do canal (telefone, IGSID ou @usuario), com ou sem Lead.
 *   Pedidos são anonimizados, não apagados (obrigação fiscal, art. 16, I).
 * - exportSubject: tudo o que temos do titular (inclui as sugestões de IA, 6.10), em JSON (LGPD-10, art. 18, II e V).
 * - eraseClientData: offboarding do cliente da agência (LGPD-12).
 * - maskCpf / canMessageLead: CPF mascarado na listagem (LGPD-5) e opt-out aplicado (LGPD-4, AUTO-5).
 * Os logs levam ids e contagens, nunca PII. Cada pedido atendido grava em privacy_requests (0.29).
 */
import { createHash, randomUUID } from "node:crypto";
import type { Lead, Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { identityService } from "../../services/identityService.js";
import { contactKey, normalizePhoneE164, phoneVariants } from "../../utils/phone.js";
import { logger } from "../../utils/logger.js";
import { eraseHubEpisodesClient } from "../hub/baseline/episodeLedger.erase.js";
import { eraseHubRegistryClient } from "../hub/registry/registry.erase.js";
import { getPrivacyHandlers, type ContactRef, type PrivacyHandler } from "../registry/index.js";
import { eraseAiSuggestions, eraseAiSuggestionsClient, exportAiSuggestions } from "./privacyAi.js";
import { linhaDoPedido, registrarPedido, type KindPedido, type PedidoOpts } from "./privacyRequests.js";
// Nome gravado no lugar do titular excluído. A busca de leads (traffic.sync) não atualiza linha com esse nome.
export const ERASED_NAME = "[removido]";

type Tx = Prisma.TransactionClient;
/** Costura para teste: as funções de LGPD recebem o cliente do banco (padrão: prisma). */
type Db = typeof prisma;

/**
 * chat_messages não tem client_id: sai pelos ids das conversas, em lotes de 1.000 dentro da
 * transação. A transação ganha prazo maior para cliente com muitas mensagens.
 */
const MSG_BATCH = 1000;
const ERASE_TX = { timeout: 120_000, maxWait: 30_000 };

/**
 * 6.5/1 (R6/R7 da rev2, classificador da rev3): a exclusão vence conflito com escritor concorrente. Conflito
 * identificado refaz a transação INTEIRA (até 3 tentativas, espera curta). Lista fechada, só por código estruturado:
 * - P2034 do Prisma (conflito de escrita ou deadlock na transação);
 * - SQLSTATE 40P01 (deadlock) e 40001 (serialização), no `code` do erro do driver ou no `meta.code` do P2010;
 * - FK 23503 só das restrições RESTRICT de ai_suggestions (sugestão nascida no meio), pelo nome exato da restrição;
 * - ConflitoExclusao (lead apagado no meio por outra exclusão).
 * A cadeia `cause` é percorrida (o runModuleErase embrulha o erro do módulo). Código estruturado fora da lista
 * decide na hora: não refaz, nem se a mensagem citar outro código. Sem código, só o diagnóstico do Postgres no
 * PrismaClientUnknownRequestError (`PostgresError { code: "40P01" ...`) vale. Log: operação, código e tentativa.
 */
export class ConflitoExclusao extends Error {
  override name = "ConflitoExclusao";
  constructor(readonly codigo: string) { super(`LGPD: conflito na exclusão (${codigo})`); }
}
export const ERASE_TENTATIVAS = 3;
const PG_CONFLITO = new Set(["40P01", "40001"]);
/** FKs RESTRICT para lead/contato que uma sugestão nascida no meio da exclusão viola. */
const FK_CONFLITO = new Set(["ai_suggestions_lead_id_client_id_fkey", "ai_suggestions_channel_contact_id_client_id_fkey"]);

const nomeRestricao = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const m = /^"?([a-z0-9_]+)"?(?: \(index\))?$/.exec(v.trim());
  return m ? m[1] : null;
};

/** Decide por um elo da cadeia: código permitido, "nao" (código estruturado fora da lista) ou null (sem código). */
function codigoDoElo(x: Record<string, unknown>): string | "nao" | null {
  if (x instanceof ConflitoExclusao) return x.codigo;
  const code = typeof x.code === "string" ? x.code : null;
  const meta = (x.meta && typeof x.meta === "object" ? x.meta : {}) as Record<string, unknown>;
  if (code === "P2034") return "P2034";
  if (code === "P2010" && typeof meta.code === "string") {
    if (PG_CONFLITO.has(meta.code)) return meta.code;
    if (meta.code === "23503") {
      const m = /violates foreign key constraint "([a-z0-9_]+)"/.exec(typeof meta.message === "string" ? meta.message : "");
      return m && FK_CONFLITO.has(m[1]) ? "23503" : "nao";
    }
    return "nao";
  }
  if (code === "P2003") {
    const n = nomeRestricao(meta.constraint) ?? nomeRestricao(meta.field_name);
    return n && FK_CONFLITO.has(n) ? "23503" : "nao";
  }
  if (code !== null) {
    // Erro do driver do Postgres: `code` é o SQLSTATE e `constraint` o nome da restrição.
    if (PG_CONFLITO.has(code)) return code;
    if (code === "23503") return FK_CONFLITO.has(String(x.constraint ?? "")) ? "23503" : "nao";
    return "nao";
  }
  if (x.name === "PrismaClientUnknownRequestError" && typeof x.message === "string") {
    const m = /PostgresError \{ code: "(40P01|40001)"/.exec(x.message);
    if (m) return m[1];
  }
  return null;
}

/** Código do conflito que justifica refazer a exclusão, ou null. Pura (testada). */
export function conflitoDeExclusao(e: unknown): string | null {
  let x: unknown = e;
  for (let i = 0; i < 8 && x && typeof x === "object"; i++) {
    const c = codigoDoElo(x as Record<string, unknown>);
    if (c === "nao") return null;
    if (c) return c;
    x = (x as { cause?: unknown }).cause;
  }
  return null;
}

/** Roda a transação da exclusão com retentativa limitada nos conflitos de conflitoDeExclusao. */
export async function comRetentativa<T>(op: string, clientId: string, fn: () => Promise<T>,
  a: { tentativas?: number; esperar?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const max = a.tentativas ?? ERASE_TENTATIVAS;
  const esperar = a.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let tentativa = 1; ; tentativa++) {
    try {
      return await fn();
    } catch (e) {
      const codigo = conflitoDeExclusao(e);
      if (!codigo || tentativa >= max) {
        if (codigo) logger.error({ lgpd: "exclusao_conflito", op, codigo, tentativa, clientId }, "LGPD: exclusão desistiu depois das retentativas");
        throw e;
      }
      logger.warn({ lgpd: "exclusao_retentativa", op, codigo, tentativa, clientId }, "LGPD: conflito na exclusão; refazendo a transação");
      await esperar(25 * 2 ** (tentativa - 1) + Math.floor(Math.random() * 25));
    }
  }
}

/**
 * Barreira por cliente (R7 da rev2). Ordem canônica (rev3): cliente, lead, demais linhas. Exclusão do titular trava o
 * cliente FOR KEY SHARE (como os escritores que passam por identityService.travarClienteELeadTx/resolveOrCreateLeadTx e
 * a qualificação) e o lead FOR UPDATE antes de tudo; o offboarding trava o cliente FOR UPDATE no começo e assim espera
 * quem já está em curso e segura qualquer INSERT com FK para o cliente (lead, sugestão, job) até terminar.
 */
async function travarCliente(tx: Tx, clientId: string, modo: "compartilhada" | "exclusiva"): Promise<void> {
  if (modo === "exclusiva") await tx.$executeRaw`SELECT id FROM clients WHERE id = ${clientId} FOR UPDATE`;
  else await tx.$executeRaw`SELECT id FROM clients WHERE id = ${clientId} FOR KEY SHARE`;
}

/**
 * 6.8/2 (R1b da 3ª revisão e rev5): o cancelamento pelo descadastro (descadastroFila.ts) trava as mensagens da IA em ordem
 * de id; a exclusão tem de pegar as mesmas linhas na mesma ordem, senão duas mensagens do mesmo contato fecham ciclo.
 * Vale para todos os chamadores, inclusive o offboarding: o descadastro de organização (número mestre, botão da Meta
 * MASTER) não passa pela barreira do cliente, então o cliente FOR UPDATE não o segura.
 * Um único SELECT ... ORDER BY id FOR UPDATE trava todas as mensagens das conversas (ordem global, sem trazer as
 * linhas para o Node: $executeRaw) e depois o DELETE sai em lotes de MSG_BATCH conversas, como antes. As conversas já
 * estão travadas FOR UPDATE (lockChats) por quem chama: não nasce mensagem nova entre a trava e o DELETE.
 */
async function deleteChatMessages(tx: Tx, conversationIds: string[]): Promise<number> {
  if (!conversationIds.length) return 0;
  await tx.$executeRaw`SELECT id FROM chat_messages WHERE conversation_id = ANY(${conversationIds}::text[]) ORDER BY id FOR UPDATE`;
  let n = 0;
  for (let i = 0; i < conversationIds.length; i += MSG_BATCH) {
    n += (await tx.chatMessage.deleteMany({ where: { conversationId: { in: conversationIds.slice(i, i + MSG_BATCH) } } })).count;
  }
  return n;
}


/**
 * 1.12-3: mídia recebida (fila inbound_media_jobs e media_assets INBOUND) das conversas do titular. Sai antes das
 * mensagens (o job aponta para a mensagem). Só a linha: o arquivo sem registro é apagado pela limpeza diária
 * (media.cleanup.ts, folga de 1 h). Job que um worker está baixando perde o lock e o worker apaga o que baixou.
 * Em lotes de MSG_BATCH conversas. A fila nunca cria job sem a chave INBOUND_MEDIA_QUEUE_ENABLED, mas a exclusão não depende dela.
 */
/**
 * Trava as conversas (FOR UPDATE, em ordem de id, em lotes). A entrada grava a mensagem (FK da conversa) e atualiza a
 * conversa na mesma transação do job: quem chega depois da trava espera o apagamento e falha na FK (sem job); quem já
 * estava gravando segura a linha e o apagamento espera o commit e então vê a mensagem e o job novos.
 */
async function lockChats(tx: Tx, conversationIds: string[]): Promise<void> {
  for (let i = 0; i < conversationIds.length; i += MSG_BATCH) {
    await tx.$executeRaw`SELECT id FROM chat_conversations WHERE id = ANY(${conversationIds.slice(i, i + MSG_BATCH)}::text[]) ORDER BY id FOR UPDATE`;
  }
}

async function deleteInboundMediaByChats(tx: Tx, clientId: string, conversationIds: string[]): Promise<{ jobs: number; assets: number }> {
  let jobs = 0;
  let assets = 0;
  await lockChats(tx, conversationIds); // antes de ler os jobs: nenhum job novo da conversa nasce depois daqui
  for (let i = 0; i < conversationIds.length; i += MSG_BATCH) {
    const lote = conversationIds.slice(i, i + MSG_BATCH);
    const rows = await tx.$queryRaw<Array<{ id: bigint; asset_id: string | null }>>`
      SELECT j.id, j.asset_id FROM inbound_media_jobs j
      WHERE j.client_id = ${clientId}
        AND j.message_id IN (SELECT m.id FROM chat_messages m WHERE m.conversation_id = ANY(${lote}::text[]))
      FOR UPDATE OF j`;
    if (!rows.length) continue;
    const ids = rows.map((r) => r.id);
    const assetIds = rows.map((r) => r.asset_id).filter((x): x is string => !!x);
    jobs += await tx.$executeRaw`DELETE FROM inbound_media_jobs WHERE id = ANY(${ids}::bigint[])`;
    if (assetIds.length) assets += await tx.$executeRaw`DELETE FROM media_assets WHERE id = ANY(${assetIds}::text[]) AND client_id = ${clientId} AND source = 'INBOUND'`;
  }
  return { jobs, assets };
}

/**
 * Handlers `privacy` dos módulos registrados, na ordem de registro, dentro da transação.
 * eraseContact recebe { leadId } ou { channel, key }.
 * Retorno: número vira `<modulo>`, objeto de contagens vira `<modulo>.<chave>`.
 * Handler que lança desfaz a transação; o erro sobe com o nome do módulo.
 */
async function runModuleErase(
  c: Record<string, number>,
  call: (h: PrivacyHandler) => Promise<unknown> | undefined,
): Promise<void> {
  for (const { module, handler } of getPrivacyHandlers()) {
    let out: unknown;
    try {
      out = await call(handler);
    } catch (err) {
      throw new Error(`LGPD: privacy do módulo "${module}" falhou: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    if (typeof out === "number") c[module] = out;
    else if (out && typeof out === "object") {
      for (const [k, v] of Object.entries(out)) if (typeof v === "number") c[`${module}.${k}`] = v;
    }
  }
}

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

const sha = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");

/** Apaga o titular dentro da transação. Devolve contagens por tabela (sem PII). */
async function eraseLeadTx(tx: Tx, clientId: string, lead: Lead): Promise<Record<string, number>> {
  // 6.5/1 (rev3): lead travado antes de qualquer outra linha do titular (ordem canônica cliente, lead, resto, a mesma
  // dos escritores de venda e da qualificação). Gravação de sugestão em curso (FOR KEY SHARE no lead) termina antes e sai
  // no DELETE das sugestões; a que chega depois espera e acha o lead apagado (R5).
  await tx.$executeRaw`SELECT id FROM leads WHERE id = ${lead.id} AND client_id = ${clientId} FOR UPDATE`;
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
  const chatIds = (
    await tx.chatConversation.findMany({ where: { clientId, OR: anyContact(k, { leadId: "leadId", phone: "phone" }) }, select: { id: true } })
  ).map((x) => x.id);
  { const m = await deleteInboundMediaByChats(tx, clientId, chatIds); c.inboundMediaJobs = m.jobs; c.inboundMedia = m.assets; }
  c.chatMessages = await deleteChatMessages(tx, chatIds); c.chatNotes = await deleteChatNotes(tx, chatIds); // 2.1c: notas antes da conversa
  // As colunas antigas messages e notes saem junto com a linha
  c.chats = (await tx.chatConversation.deleteMany({ where: { clientId, id: { in: chatIds } } })).count;
  // Outbox guarda o telefone só com dígitos. Apagar a linha pendente cancela o envio.
  const recipients = k.phones.map((p) => p.replace(/\D/g, ""));
  c.broadcastItems = recipients.length
    ? (await tx.whatsAppOutbox.deleteMany({ where: { clientId, sourceType: "CRM_BROADCAST", recipient: { in: recipients } } })).count
    : 0;
  c.outboxItems = recipients.length ? (await tx.whatsAppOutbox.deleteMany({ where: { clientId, recipient: { in: recipients } } })).count : 0;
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
  const intentOr: any[] = [...anyContact(k, { email: "leadEmail", phone: "leadPhone" })];
  if (intentIdxs.length) intentOr.push({ capiIdx: { in: intentIdxs } });
  if (k.emails.length) intentOr.push({ leadEmail: { in: k.emails.map((e) => sha(e.trim().toLowerCase())) } });
  if (k.phones.length) intentOr.push({ leadPhone: { in: k.phones.map((p) => sha(p.replace(/\D/g, ""))) } });
  c.checkoutIntents = intentOr.length ? (await tx.checkoutIntent.deleteMany({ where: { OR: intentOr } })).count : 0;
  c.reviewQueue = (await tx.conversionReviewQueueItem.deleteMany({ where: { clientId, leadId: lead.id } })).count;
  c.auditLogs = (await tx.conversionAuditLog.updateMany({ where: { clientId, leadId: lead.id }, data: { leadName: "[removido]", metaResponse: undefined } })).count;
  c.dispatchedRules = (await tx.dispatchedRule.deleteMany({ where: { leadId: lead.id } })).count;
  c.notifications = (await tx.operationalNotification.updateMany({ where: { clientId, leadId: lead.id }, data: { leadId: null } })).count;
  // Lead do formulário Meta ligado a este contato: anonimiza; a busca de leads pula a linha anonimizada
  c.adsLeads = (
    await tx.adsLead.updateMany({
      where: { clientId, OR: [{ crmLeadId: lead.id }, ...anyContact(k, { email: "email" }), ...(k.phones.length ? [{ phone: { in: [...k.phones, ...k.phones.map((p) => p.replace(/^\+/, ""))] } }] : [])] },
      data: { name: ERASED_NAME, email: null, phone: null, fieldData: [], crmLeadId: null },
    })
  ).count;
  // 6.10: sugestões de IA do lead e dos contatos dele, antes dos módulos e do lead (FK RESTRICT nos dois)
  const chaveIa = contactKey(lead.phone);
  c.aiSuggestions = await eraseAiSuggestions(tx, clientId, [lead.id], [{ leadId: lead.id }, ...(chaveIa ? [{ channel: "whatsapp", key: chaveIa }] : [])]);
  await runModuleErase(c, (h) => h.eraseContact?.(tx, clientId, { leadId: lead.id }));
  // 1.21 (R3 da 1.21-e): contato do WhatsApp sem lead_ref, pela chave do telefone do titular (com a prova
  // de permissão dele). Mesmo caminho da exclusão pela chave; as contagens somam às de cima.
  const chaveWa = contactKey(lead.phone);
  if (chaveWa) {
    const t: Record<string, number> = {};
    await runModuleErase(t, (h) => h.eraseContact?.(tx, clientId, { channel: "whatsapp", key: chaveWa }));
    for (const [k, n] of Object.entries(t)) c[k] = (c[k] ?? 0) + n;
  }
  // LeadIdentity sai em cascata; whatsappOptInAt/Source/TextVersion/Category saem com a linha (1.21).
  try {
    await tx.lead.delete({ where: { id: lead.id } });
  } catch (e) {
    // Outra exclusão (titular ou offboarding) apagou o lead no meio: refaz; a releitura acha o lead já apagado.
    if ((e as { code?: unknown })?.code === "P2025") throw new ConflitoExclusao("lead_sumiu");
    throw e;
  }
  c.leads = 1;
  return c;
}

/** Exclusão do titular. Devolve contagens por tabela (sem PII) para o registro. */
export async function eraseSubject(clientId: string, leadId: string, db: Db = prisma, pedido?: PedidoOpts): Promise<Record<string, number> | null> {
  const counts = await comRetentativa("apagar_titular", clientId, () => db.$transaction(async (tx) => {
    await travarCliente(tx, clientId, "compartilhada");
    const lead = await tx.lead.findFirst({ where: { id: leadId, clientId } });
    return lead ? gravarPedido(tx, clientId, "apagar_titular", lead.id, await eraseLeadTx(tx, clientId, lead), pedido) : null;
  }, ERASE_TX));
  if (!counts) return null;
  identityService.forgetTimeline(leadId);
  logger.info({ clientId, leadId, counts }, "LGPD: titular excluído");
  return counts;
}

export type ChannelKey = Extract<ContactRef, { channel: string }>;

export class SubjectKeyError extends Error {
  override name = "SubjectKeyError";
}

/**
 * Normaliza a chave do canal ou lança SubjectKeyError.
 * WhatsApp: telefone com 10 dígitos ou mais. Os módulos recebem a contactKey (dígitos com DDI e o
 * nono dígito); a busca no CRM usa o E.164 da chave crua, para número estrangeiro não ganhar 55.
 * Instagram: IGSID (5 a 20 dígitos) ou @usuario; a chave perde os espaços e vai para minúsculas,
 * e depois do @ só aceita letra, dígito, ponto e sublinhado (até 30).
 */
function normalizeChannelKey(ref: ChannelKey): { key: ChannelKey; e164: string } {
  const raw = typeof ref?.key === "string" ? ref.key : "";
  if (ref?.channel === "whatsapp") {
    const d = raw.replace(/\D/g, "").length >= 10 ? contactKey(raw) : null;
    const e164 = normalizePhoneE164(raw);
    if (!d || !e164) throw new SubjectKeyError("LGPD: telefone inválido (precisa de 10 dígitos ou mais)");
    return { key: { channel: "whatsapp", key: d }, e164 };
  }
  if (ref?.channel === "instagram") {
    const t = raw.replace(/\s+/g, "").toLowerCase();
    if (/^\d{5,20}$/.test(t) || /^@[a-z0-9._]{1,30}$/.test(t)) return { key: { channel: "instagram", key: t }, e164: "" };
    throw new SubjectKeyError("LGPD: chave do Instagram inválida (use o IGSID só com dígitos ou @usuario)");
  }
  throw new SubjectKeyError("LGPD: canal inválido (use whatsapp ou instagram)");
}

/** Sem Lead: apaga pelo telefone o que eraseSubject acha por telefone. */
async function erasePhoneTx(tx: Tx, clientId: string, e164: string): Promise<Record<string, number>> {
  const k: SubjectKeys = { leadIds: [], emails: [], phones: phoneVariants(e164) };
  const c: Record<string, number> = {};
  const byPhone = (field: string) => anyContact(k, { phone: field });
  c.recoveryItems = (await tx.recoveryItem.deleteMany({ where: { clientId, OR: byPhone("customerPhone") } })).count;
  c.subscriptions = (await tx.subscriptionItem.deleteMany({ where: { clientId, OR: byPhone("customerPhone") } })).count;
  const chatIds = (await tx.chatConversation.findMany({ where: { clientId, OR: byPhone("phone") }, select: { id: true } })).map((x) => x.id);
  { const m = await deleteInboundMediaByChats(tx, clientId, chatIds); c.inboundMediaJobs = m.jobs; c.inboundMedia = m.assets; }
  c.chatMessages = await deleteChatMessages(tx, chatIds); c.chatNotes = await deleteChatNotes(tx, chatIds); // 2.1c: notas antes da conversa
  c.chats = (await tx.chatConversation.deleteMany({ where: { clientId, id: { in: chatIds } } })).count;
  const recipients = k.phones.map((p) => p.replace(/\D/g, ""));
  c.broadcastItems = (await tx.whatsAppOutbox.deleteMany({ where: { clientId, sourceType: "CRM_BROADCAST", recipient: { in: recipients } } })).count;
  c.outboxItems = (await tx.whatsAppOutbox.deleteMany({ where: { clientId, recipient: { in: recipients } } })).count;
  const launchIds = (await tx.launch.findMany({ where: { clientId }, select: { id: true } })).map((l) => l.id);
  if (launchIds.length) {
    c.launchParticipants = (
      await tx.launchParticipant.updateMany({
        where: { launchId: { in: launchIds }, OR: byPhone("phone") },
        data: { name: "[removido]", phone: `removido_${randomUUID()}`, crmLeadId: null },
      })
    ).count;
    c.launchInbox = (await tx.launchInboxMessage.deleteMany({ where: { launchId: { in: launchIds }, OR: byPhone("participantPhone") } })).count;
  }
  const intentOr = [...byPhone("leadPhone"), { leadPhone: { in: k.phones.map((p) => sha(p.replace(/\D/g, ""))) } }];
  // CheckoutIntent não tem clientId: só os pixels deste cliente
  const pixelKeys = [
    ...(await tx.clientPixel.findMany({ where: { clientId }, select: { pixelKey: true } })).map((p) => p.pixelKey),
    ...(await tx.client.findMany({ where: { id: clientId }, select: { pixelKey: true } })).map((x) => x.pixelKey),
  ].filter((x): x is string => !!x);
  c.checkoutIntents = pixelKeys.length
    ? (await tx.checkoutIntent.deleteMany({ where: { pixelKey: { in: pixelKeys }, OR: intentOr } })).count
    : 0;
  c.adsLeads = (
    await tx.adsLead.updateMany({
      where: { clientId, OR: byPhone("phone") },
      data: { name: ERASED_NAME, email: null, phone: null, fieldData: [], crmLeadId: null },
    })
  ).count;
  return c;
}

/**
 * Exclusão pela chave do canal, para quem não tem Lead.
 * WhatsApp com Lead no telefone: o mesmo que eraseSubject para cada Lead (contagens somadas).
 * WhatsApp sem Lead: apaga pelo telefone e chama eraseContact dos módulos com { channel, key }.
 * Instagram: só os módulos (não há tabela do Instagram com dado pessoal no CRM).
 * Chave inválida lança SubjectKeyError antes de abrir a transação.
 */
export async function eraseSubjectByKey(clientId: string, ref: ChannelKey, db: Db = prisma, pedido?: PedidoOpts): Promise<Record<string, number>> {
  const { key, e164 } = normalizeChannelKey(ref);
  let leadIds: string[] = [];
  const counts = await comRetentativa("apagar_titular_chave", clientId, () => db.$transaction(async (tx) => {
    leadIds = [];
    const c: Record<string, number> = {};
    await travarCliente(tx, clientId, "compartilhada");
    if (key.channel === "whatsapp") {
      // R6 da rev2: vários leads do mesmo telefone em ordem fixa de id (duas exclusões travam na mesma ordem).
      const leads = await tx.lead.findMany({ where: { clientId, phone: { in: phoneVariants(e164) } }, orderBy: { id: "asc" } });
      if (leads.length) {
        // rev3: todos os leads do titular travados de uma vez, em ordem de id, antes de qualquer outra linha.
        await tx.$executeRaw`SELECT id FROM leads WHERE id = ANY(${leads.map((l) => l.id)}::text[]) ORDER BY id FOR UPDATE`;
        for (const lead of leads) {
          leadIds.push(lead.id);
          for (const [t, n] of Object.entries(await eraseLeadTx(tx, clientId, lead))) c[t] = (c[t] ?? 0) + n;
        }
        return gravarPedido(tx, clientId, "apagar_titular", leads[0].id, c, pedido);
      }
      Object.assign(c, await erasePhoneTx(tx, clientId, e164));
      c.leads = 0;
    }
    c.aiSuggestions = await eraseAiSuggestions(tx, clientId, [], [key]); // 6.10: antes do contato (FK RESTRICT)
    await runModuleErase(c, (h) => h.eraseContact?.(tx, clientId, key));
    return gravarPedido(tx, clientId, "apagar_titular", null, c, pedido); // sem Lead: a chave do canal não vai para o registro
  }, ERASE_TX));
  for (const id of leadIds) identityService.forgetTimeline(id);
  logger.info({ clientId, channel: key.channel, leadIds, counts }, "LGPD: titular excluído pela chave do canal");
  return counts;
}

/** Tudo do titular em JSON (para atender ao pedido de acesso/portabilidade). */
export async function exportSubject(clientId: string, leadId: string, db: Db = prisma, pedido?: PedidoOpts): Promise<Record<string, unknown> | null> {
  const lead = await db.lead.findFirst({ where: { id: leadId, clientId }, include: { identities: true } });
  if (!lead) return null;
  const k = await subjectKeys(db as unknown as Tx, lead);
  const launchIds = (await db.launch.findMany({ where: { clientId }, select: { id: true } })).map((l) => l.id);
  const [orders, recoveryItems, subscriptions, chats, launchParticipants, adsLeads, conversionLogs] = await Promise.all([
    db.order.findMany({ where: { clientId, OR: anyContact(k, { leadId: "leadId", email: "leadEmail" }) } }),
    db.recoveryItem.findMany({ where: { clientId, OR: anyContact(k, { email: "customerEmail", phone: "customerPhone" }) } }),
    db.subscriptionItem.findMany({ where: { clientId, OR: anyContact(k, { leadId: "leadId", email: "customerEmail", phone: "customerPhone" }) } }),
    db.chatConversation.findMany({ where: { clientId, OR: anyContact(k, { leadId: "leadId", phone: "phone" }) } }),
    launchIds.length ? db.launchParticipant.findMany({ where: { launchId: { in: launchIds }, OR: anyContact(k, { leadId: "crmLeadId", phone: "phone" }) } }) : Promise.resolve([]),
    import("../traffic/leadRouting.js").then(({ ownedWhere }) => db.adsLead.findMany({ where: { clientId, OR: [{ crmLeadId: lead.id }, ...anyContact(k, { email: "email" })], ...ownedWhere() } })), // FIX-lead-cliente: só a cópia OWNED
    db.conversionAuditLog.findMany({ where: { clientId, leadId: lead.id } }),
  ]);
  const chatIds = chats.map((x) => x.id);
  const chaveIa = contactKey(lead.phone);
  const sugestoesDeIa = await exportAiSuggestions(db as unknown as Tx, clientId, lead.id, [{ leadId: lead.id }, ...(chaveIa ? [{ channel: "whatsapp", key: chaveIa }] : [])]);
  const messages = chatIds.length
    ? await db.chatMessage.findMany({
        where: { conversationId: { in: chatIds } },
        select: { id: true, conversationId: true, sender: true, text: true, status: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      })
    : [];
  return exportado(db, clientId, lead.id, pedido, {
    geradoEm: new Date().toISOString(),
    titular: lead,
    pedidos: orders,
    recuperacao: recoveryItems,
    assinaturas: subscriptions,
    conversasWhatsApp: chats.map((x) => ({ ...x, mensagens: messages.filter((m) => m.conversationId === x.id) })),
    participacoesEmLancamentos: launchParticipants,
    leadsDeAnuncio: adsLeads,
    conversoesEnviadas: conversionLogs,
    sugestoesDeIa,
  });
}

/**
 * Offboarding do cliente da agência (LGPD-12): apaga os dados pessoais do CRM do cliente
 * (contatos, pedidos, recuperação, assinaturas, conversas e mensagens, outbox, lançamentos, leads de
 * anúncio, registros de mídia, conversões, fila da Meta) e os segredos de webhook. Arquivos de mídia no
 * disco ficam. Exige o cliente já CANCELADO. Exporte antes (CSV de leads / export por titular).
 */
export async function eraseClientData(clientId: string, db: Db = prisma, pedido?: PedidoOpts): Promise<Record<string, number>> {
  let c: Record<string, number> = {};
  await comRetentativa("apagar_cliente", clientId, () => db.$transaction(async (tx) => {
    c = {};
    // R7 da rev2: trava o cliente primeiro. Exclusão do titular e qualificação em curso terminam antes; nenhum lead,
    // sugestão ou job novo do cliente nasce até o fim (todo INSERT com FK para clients espera esta trava).
    await travarCliente(tx, clientId, "exclusiva");
    c.capiOutbox = (await tx.capiOutbox.deleteMany({ where: { clientId } })).count;
    c.orders = (await tx.order.deleteMany({ where: { clientId } })).count;
    c.recoveryItems = (await tx.recoveryItem.deleteMany({ where: { clientId } })).count;
    c.subscriptions = (await tx.subscriptionItem.deleteMany({ where: { clientId } })).count;
    const chatIds = (await tx.chatConversation.findMany({ where: { clientId }, select: { id: true } })).map((x) => x.id);
    // Offboarding: toda a fila do cliente (inclusive job sem mensagem) e toda mídia INBOUND; media_assets sai abaixo.
    await lockChats(tx, chatIds); // a entrada em andamento termina antes; a que chega depois falha na FK da conversa
    c.inboundMediaJobs = await tx.$executeRaw`DELETE FROM inbound_media_jobs WHERE client_id = ${clientId}`;
    c.inboundMedia = await tx.$executeRaw`DELETE FROM media_assets WHERE client_id = ${clientId} AND source = 'INBOUND'`;
    c.chatMessages = await deleteChatMessages(tx, chatIds); c.chatNotes = (await deleteChatNotes(tx, chatIds)) + (await tx.chatConversationNote.deleteMany({ where: { clientId } })).count;
    c.chats = (await tx.chatConversation.deleteMany({ where: { clientId } })).count;
    c.broadcastItems = (await tx.whatsAppOutbox.deleteMany({ where: { clientId, sourceType: "CRM_BROADCAST" } })).count;
    c.outboxItems = (await tx.whatsAppOutbox.deleteMany({ where: { clientId } })).count;
    const launchIds = (await tx.launch.findMany({ where: { clientId }, select: { id: true } })).map((l) => l.id);
    c.launchParticipants = launchIds.length ? (await tx.launchParticipant.deleteMany({ where: { launchId: { in: launchIds } } })).count : 0;
    c.launchInbox = launchIds.length ? (await tx.launchInboxMessage.deleteMany({ where: { launchId: { in: launchIds } } })).count : 0;
    c.adsLeads = (await tx.adsLead.deleteMany({ where: { clientId } })).count;
    c.mediaAssets = (await tx.mediaAsset.deleteMany({ where: { clientId } })).count; // só UPLOAD: a INBOUND saiu acima
    c.mediaUploads = (await tx.mediaUpload.deleteMany({ where: { clientId } })).count;
    c.broadcasts = (await tx.crmBroadcast.deleteMany({ where: { clientId } })).count;
    c.reviewQueue = (await tx.conversionReviewQueueItem.deleteMany({ where: { clientId } })).count;
    c.auditLogs = (await tx.conversionAuditLog.deleteMany({ where: { clientId } })).count;
    c.notifications = (await tx.operationalNotification.deleteMany({ where: { clientId } })).count;
    // HUB.6: retro horário e progresso do backfill (só números da conta de anúncio, sem pessoa). Sem filhas; FK RESTRICT
    // para clients, que aqui só é atualizado. Backfill em curso que já leu o token espera a trava do cliente na FK.
    c.hubRetroHoras = (await tx.hubRetroAccountHour.deleteMany({ where: { clientId } })).count;
    c.hubBackfillProgresso = (await tx.hubBackfillProgress.deleteMany({ where: { clientId } })).count;
    Object.assign(c, await eraseHubRegistryClient(tx, clientId)); // HUB.10: cadastro do hub (telefones de loja)
    c.hubEpisodios = await eraseHubEpisodesClient(tx, clientId); // HUB.20: livro de episódios
    c.aiSuggestions = await eraseAiSuggestionsClient(tx, clientId); // 6.10: antes dos contatos e dos leads (FK RESTRICT); ai_usage fica, sem pessoa
    await runModuleErase(c, (h) => h.eraseClient?.(tx, clientId));
    const leadIds = (await tx.lead.findMany({ where: { clientId }, select: { id: true } })).map((l) => l.id);
    c.dispatchedRules = (await tx.dispatchedRule.deleteMany({ where: { leadId: { in: leadIds } } })).count;
    c.leads = (await tx.lead.deleteMany({ where: { clientId } })).count; // Inclui whatsappOptInAt/Source/TextVersion/Category (1.21).
    await tx.client.update({
      where: { id: clientId },
      data: { salesWebhookSecret: null, kiwifyWebhookToken: null, hotmartHottok: null, eduzzWebhookKey: null, metaToken: null, metaTokenValid: false },
    });
    await gravarPedido(tx, clientId, "apagar_cliente", null, c, pedido);
  }, ERASE_TX));
  logger.info({ clientId, counts: c }, "LGPD: dados do CRM do cliente apagados (offboarding)");
  return c;
}

/** Grava o pedido atendido e devolve result. A organização é lida na mesma transação. */
async function gravarPedido<T extends Record<string, unknown>>(
  tx: Tx,
  clientId: string,
  kind: KindPedido,
  subjectRef: string | null,
  result: T,
  pedido?: PedidoOpts,
): Promise<T> {
  const cli = await tx.client.findUnique({ where: { id: clientId }, select: { organizationId: true } });
  if (!cli) throw new Error("LGPD: cliente não encontrado para registrar o pedido");
  await registrarPedido(
    tx,
    linhaDoPedido({ kind, organizationId: cli.organizationId, clientId, subjectRef, result, requestedByUserId: pedido?.requestedByUserId, agora: new Date() }),
  );
  return result;
}

const SECOES_EXPORT = ["pedidos", "recuperacao", "assinaturas", "conversasWhatsApp", "participacoesEmLancamentos", "leadsDeAnuncio", "conversoesEnviadas", "sugestoesDeIa"] as const;

/** Registra a exportação com quantos itens saíram em cada seção e devolve o JSON sem mudança. */
async function exportado(db: Db, clientId: string, leadId: string, pedido: PedidoOpts | undefined, out: Record<string, unknown>): Promise<Record<string, unknown>> {
  const itens: Record<string, number> = {};
  for (const k of SECOES_EXPORT) itens[k] = (out[k] as unknown[]).length;
  itens.mensagens = (out.conversasWhatsApp as Array<{ mensagens: unknown[] }>).reduce((n, x) => n + x.mensagens.length, 0);
  await db.$transaction((tx) => gravarPedido(tx, clientId, "exportar_titular", leadId, itens, pedido));
  return out;
}

/**
 * 2.1c: notas internas das conversas saem antes da conversa (FK RESTRICT), em lotes como as mensagens.
 * Antes, trava as conversas (FOR UPDATE, em ordem de id): nota nova em voo segura a linha com a trava da FK
 * (FOR KEY SHARE), então o apagamento espera o commit dela e o deleteMany seguinte a vê; nota que chega
 * depois da trava espera o apagamento e falha na FK (criarNota responde 404). Sem isso a nota nova
 * derrubaria o DELETE da conversa pela FK RESTRICT.
 */
async function deleteChatNotes(tx: Tx, conversationIds: string[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < conversationIds.length; i += MSG_BATCH) {
    const lote = conversationIds.slice(i, i + MSG_BATCH);
    await tx.$executeRaw`SELECT id FROM chat_conversations WHERE id = ANY(${lote}::text[]) ORDER BY id FOR UPDATE`;
    n += (await tx.chatConversationNote.deleteMany({ where: { conversationId: { in: lote } } })).count;
  }
  return n;
}
