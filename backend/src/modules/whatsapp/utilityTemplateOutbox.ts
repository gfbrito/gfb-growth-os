/**
 * V3.15b (1B.5): envio por modelo de utilidade pela fila (whatsapp_outbox) via WhatsApp Cloud API.
 * - Linha de fila usa mediaType = "TEMPLATE", instanceKey = null, channelAccountId = conta oficial e
 *   text = JSON versionado { v: 1, templateName, languageCode, components?, channelContactId? }.
 * - Atrás de WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED=1 (desligada por padrão).
 * - Só chama sendTemplate com modelo sincronizado, presente na Meta, status APPROVED, categoria UTILITY
 *   e parâmetros conferidos; fora disso grava NOT_SENT com motivo, sem chamar a Meta.
 * - Isolamento: conta oficial, modelo e contato (quando informado) precisam ser do mesmo cliente/organização.
 * - Portão preservado: freio global, pausa do cliente, chaves de envio, opt-out, horário 08h-21h e teto diário.
 * - Nunca registra telefone, valor de parâmetro ou token em log ou motivo.
 */
import { prisma, genId } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming } from "../../utils/shutdown.js";
import { normalizePhoneDigits } from "../../utils/phone.js";
import {
  sendTemplate as cloudSendTemplate,
  redactCloudApiText,
  type CloudApiAccount,
  type SendTemplateInput,
  type SendTemplateResult,
  type TemplateComponent,
} from "../channels/cloudApiGateway.js";
import { classifyMetaError } from "../channels/metaErrors.js";
import { validateTemplateParams, type ParamSlot } from "../channels/templateParams.js";
import { sendSwitchesEnabled, switchHoldText } from "../channels/sendAllowed.js";
import { outboxPriorityData } from "./outboxPriority.js";
import { modelosMotorOn } from "../automations/modeloMotor.js";
import { liberarEnvioAutomacao, paradasOn, type DbTransacao } from "../automations/parada.js";
import { provaMarketingExigida, temProvaDeMarketing } from "../crm/permissaoWhatsapp.js";
import {
  CLIENT_DAILY_CAP,
  MAX_HOLD_MS,
  NOT_SENT_WHY,
  brtDayStart,
  isWithinSendingHours,
  nextBrtMidnight,
  nextSendingWindow,
  notSentText,
  respectsSendingHours,
  sendsGloballyDisabled,
} from "./sendGate.js";
import {
  GATEWAY_LOAD_HOLD,
  LEASE_MS,
  MAX_ATTEMPTS,
  RETRY_DELAYS_MS,
  outboxParallelEnabled,
  applyRoutingVerdict,
  routingAtGateway,
  type OutboxDeps,
  type OutboxRow,
  type OutboxStatus,
} from "./outbox.executor.js";
import type { TickContext } from "./tickContext.js";
import { routingVerdict, type RoutingVerdict } from "./outbox.routing.js";

export const UTILITY_TEMPLATE_MEDIA_TYPE = "TEMPLATE";
export const UTILITY_TEMPLATE_SOURCE = "UTILITY_TEMPLATE";
export const UTILITY_TEMPLATE_CATEGORY = "UTILITY";
/** 4.10: categoria de marketing, aceita só no passo de modelo do motor (source_type AUTOMATION, chave ligada). */
export const MARKETING_TEMPLATE_CATEGORY = "MARKETING";
/** 4.10: mesmo valor de automationOutbox.ts SOURCE_AUTOMACAO (import direto faria ciclo com outbox.executor). */
const AUTOMATION_SOURCE_TYPE = "AUTOMATION";

/**
 * 4.10: categorias aceitas para a linha. Utilidade sempre; marketing só no passo de modelo do motor com
 * AUTOMATION_WHATSAPP_TEMPLATES_ENABLED=1 (e, com WHATSAPP_MARKETING_PROOF_ENABLED=1, só para quem tem prova).
 */
export function categoriasDoEnvio(sourceType: string): readonly string[] {
  return sourceType === AUTOMATION_SOURCE_TYPE && modelosMotorOn()
    ? [UTILITY_TEMPLATE_CATEGORY, MARKETING_TEMPLATE_CATEGORY]
    : [UTILITY_TEMPLATE_CATEGORY];
}
/** 6.8/3: resposta da IA fora da janela (mesmo valor de ai/whatsappReply.ts SOURCE_IA; import direto faria ciclo). */
const AI_REPLY_SOURCE_TYPE = "AI_REPLY";
/** 6.8/3: começo do motivo da resposta da IA que pode ter saído sem confirmação (ai/whatsappReply.ts PREFIXO_INCERTO). */
const AI_INCERTO = "envio incerto:";
/** V3.16b: origem do aviso de lead (mesmo valor de notifications/leadNotify.outbox.ts LEAD_NOTIFY_SOURCE). */
const LEAD_NOTIFY_SOURCE_TYPE = "LEAD_NOTIFY";
export const AMBIGUOUS_SEND_REASON = "envio ambíguo na Meta: não reenviado automaticamente para evitar duplicata";

const SWITCH_RECHECK_MS = 5 * 60_000;
const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANGUAGE_CODE_RE = /^[a-z]{2,3}(?:_[A-Z]{2})?$/;

/** "1" liga o enfileiramento e o envio por modelo de utilidade pela fila (V3.15b). Desligada por padrão. */
export function utilityTemplateSendEnabled(): boolean {
  return process.env.WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED === "1";
}

export function isUtilityTemplateRow(row: Pick<OutboxRow, "mediaType">): boolean {
  return row.mediaType === UTILITY_TEMPLATE_MEDIA_TYPE;
}

export interface UtilityTemplatePayload {
  v: 1;
  templateName: string;
  languageCode: string;
  components?: readonly TemplateComponent[];
  channelContactId?: string;
}

/** Remove quebras de linha, tabulações e excesso de espaços seguidos (regra da Meta nos modelos V3.15a). */
export function sanitizeTemplateVar(raw: string | null | undefined, fallback = ""): string {
  const cleaned = String(raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  return cleaned || fallback;
}

/** Modelo aprovado V3.15a: aviso_lead_novo (7 variáveis no corpo). */
export function buildAvisoLeadNovoTemplate(input: {
  formOrClient: string;
  receivedAtAndOrigin: string;
  leadName?: string | null;
  leadPhone?: string | null;
  leadEmail?: string | null;
  answers?: string | null;
  whatsappLink?: string | null;
}): Omit<UtilityTemplatePayload, "v" | "channelContactId"> {
  const params = [
    sanitizeTemplateVar(input.formOrClient, "Lead"),
    sanitizeTemplateVar(input.receivedAtAndOrigin, "agora"),
    sanitizeTemplateVar(input.leadName, "Sem nome"),
    sanitizeTemplateVar(input.leadPhone, "sem telefone"),
    sanitizeTemplateVar(input.leadEmail, "sem e-mail"),
    sanitizeTemplateVar(input.answers, "sem respostas"),
    sanitizeTemplateVar(input.whatsappLink, "sem telefone"),
  ];
  return {
    templateName: "aviso_lead_novo",
    languageCode: "pt_BR",
    components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }],
  };
}

/** Modelo aprovado V3.15a: relatorio_mensal_pronto (3 variáveis no corpo). */
export function buildRelatorioMensalProntoTemplate(input: {
  clientName: string;
  monthYear: string;
  reportUrl: string;
}): Omit<UtilityTemplatePayload, "v" | "channelContactId"> {
  const params = [
    sanitizeTemplateVar(input.clientName, "Cliente"),
    sanitizeTemplateVar(input.monthYear, "mês atual"),
    sanitizeTemplateVar(input.reportUrl, "indisponível"),
  ];
  return {
    templateName: "relatorio_mensal_pronto",
    languageCode: "pt_BR",
    components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }],
  };
}

/** Modelo aprovado V3.15a: aviso_teste (sem variáveis). */
export function buildAvisoTesteTemplate(): Omit<UtilityTemplatePayload, "v" | "channelContactId"> {
  return {
    templateName: "aviso_teste",
    languageCode: "pt_BR",
  };
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function serializeUtilityTemplatePayload(input: {
  templateName: string;
  languageCode: string;
  components?: readonly TemplateComponent[];
  channelContactId?: string;
}): string {
  const templateName = String(input.templateName ?? "").trim();
  const languageCode = String(input.languageCode ?? "").trim();
  if (!TEMPLATE_NAME_RE.test(templateName)) throw new Error("nome do modelo inválido");
  if (!LANGUAGE_CODE_RE.test(languageCode)) throw new Error("código de idioma do modelo inválido");
  const payload: UtilityTemplatePayload = {
    v: 1,
    templateName,
    languageCode,
    ...(input.components && input.components.length > 0 ? { components: input.components } : {}),
    ...(input.channelContactId?.trim() ? { channelContactId: input.channelContactId.trim() } : {}),
  };
  return JSON.stringify(payload);
}

export function parseUtilityTemplatePayload(raw: string): UtilityTemplatePayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const o = asObj(parsed);
  if (!o || o.v !== 1) return null;
  const templateName = typeof o.templateName === "string" ? o.templateName.trim() : "";
  const languageCode = typeof o.languageCode === "string" ? o.languageCode.trim() : "";
  if (!TEMPLATE_NAME_RE.test(templateName) || !LANGUAGE_CODE_RE.test(languageCode)) return null;
  if (o.components !== undefined && !Array.isArray(o.components)) return null;
  if (o.channelContactId !== undefined && (typeof o.channelContactId !== "string" || !o.channelContactId.trim())) return null;
  const components = Array.isArray(o.components) && o.components.length > 0 ? (o.components as TemplateComponent[]) : undefined;
  return {
    v: 1,
    templateName,
    languageCode,
    ...(components ? { components } : {}),
    ...(typeof o.channelContactId === "string" ? { channelContactId: o.channelContactId.trim() } : {}),
  };
}

export interface UtilityCloudAccountRow {
  id: string;
  channelAccountId: string;
  wabaId: string | null;
  accessToken: string | null;
  status: string | null;
  channelAccount: {
    id: string;
    externalId: string;
    channel: string;
    status: string;
    scope: string;
    clientId: string | null;
    organizationId: string;
  } | null;
}

export interface UtilityTemplateRow {
  organizationId: string;
  clientId: string | null;
  category: string;
  status: string;
  missingSince: Date | null;
  parameterSpec: unknown;
}

export interface UtilityContactRow {
  id: string;
  clientId: string;
  organizationId: string;
  channel: string;
  channelAccountId: string;
}

type Fn = (args: any) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface UtilityTemplateDb {
  client?: { findUnique: Fn };
  whatsAppOutbox: { updateMany: Fn; createMany?: Fn; findUnique?: Fn; count: Fn };
  whatsAppCloudAccount: { findUnique: Fn };
  whatsAppTemplate: { findUnique: Fn };
  channelContact?: { findUnique: Fn };
}

export interface UtilityTemplateLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
}

export interface UtilityTemplateOutboxDeps {
  db?: UtilityTemplateDb;
  enabled?: () => boolean;
  sendTemplate?: (account: CloudApiAccount, input: SendTemplateInput) => Promise<SendTemplateResult>;
  log?: UtilityTemplateLogger;
}

type SettleFn = (
  data: {
    status: OutboxStatus;
    statusReason: string | null;
    nextAttemptAt?: Date;
    sentAt?: Date;
    providerMessageId?: string | null;
    attempts?: number;
  },
  where?: Record<string, unknown>,
) => Promise<boolean>;

interface LoadedAccount {
  account: CloudApiAccount;
  scope: "CLIENT" | "MASTER";
  organizationId: string;
  clientId: string | null;
}

function validateAccountForClient(
  row: UtilityCloudAccountRow | null,
  client: { id: string; organizationId: string },
): { ok: true; loaded: LoadedAccount } | { ok: false; motivo: string } {
  if (!row || !row.channelAccount || row.channelAccount.channel !== "whatsapp" || row.channelAccount.status !== "active") {
    return { ok: false, motivo: "conta oficial não encontrada ou inativa" };
  }
  const ca = row.channelAccount;
  if (ca.organizationId !== client.organizationId) {
    return { ok: false, motivo: "conta oficial pertence a outra organização" };
  }
  if (ca.scope === "CLIENT") {
    if (ca.clientId !== client.id) return { ok: false, motivo: "conta oficial pertence a outro cliente" };
  } else if (ca.scope === "MASTER") {
    if (ca.clientId !== null) return { ok: false, motivo: "conta oficial mestre com cliente inválido" };
  } else {
    return { ok: false, motivo: "escopo de conta oficial não permitido para modelo" };
  }
  if (row.status !== "CONNECTED") {
    return { ok: false, motivo: "conta oficial do WhatsApp não está conectada" };
  }
  const token = typeof row.accessToken === "string" ? row.accessToken.trim() : "";
  if (!token || token.startsWith("enc:")) {
    return { ok: false, motivo: "conta oficial sem token de acesso válido" };
  }
  return {
    ok: true,
    loaded: {
      scope: ca.scope,
      organizationId: ca.organizationId,
      clientId: ca.clientId,
      account: {
        id: row.id,
        channelAccountId: row.channelAccountId,
        phoneNumberId: ca.externalId,
        wabaId: row.wabaId,
        accessToken: token,
        status: row.status,
      },
    },
  };
}

/** Carrega a conta oficial sempre selecionando id junto com accessToken (decifragem enc:v3). */
async function loadCloudAccountRow(db: UtilityTemplateDb, channelAccountId: string): Promise<UtilityCloudAccountRow | null> {
  return db.whatsAppCloudAccount.findUnique({
    where: { channelAccountId },
    select: {
      id: true,
      channelAccountId: true,
      wabaId: true,
      accessToken: true,
      status: true,
      channelAccount: {
        select: {
          id: true,
          externalId: true,
          channel: true,
          status: true,
          scope: true,
          clientId: true,
          organizationId: true,
        },
      },
    },
  });
}

/** Confere modelo sincronizado, presente, aprovado, categoria (UTILITY; 4.10: as de `categorias`), isolamento e parâmetros. */
export async function checkUtilityTemplateForSend(
  db: Pick<UtilityTemplateDb, "whatsAppTemplate">,
  expected: { cloudAccountId: string; organizationId: string; clientId: string | null },
  input: { templateName: string; languageCode: string; components?: readonly TemplateComponent[] },
  categorias: readonly string[] = [UTILITY_TEMPLATE_CATEGORY],
): Promise<{ ok: true; categoria: string } | { ok: false; motivo: string }> {
  const tpl: UtilityTemplateRow | null = await db.whatsAppTemplate.findUnique({
    where: {
      whatsappCloudAccountId_name_language: {
        whatsappCloudAccountId: expected.cloudAccountId,
        name: input.templateName.trim(),
        language: input.languageCode.trim(),
      },
    },
    select: {
      organizationId: true,
      clientId: true,
      category: true,
      status: true,
      missingSince: true,
      parameterSpec: true,
    },
  });
  if (!tpl) return { ok: false, motivo: "modelo não sincronizado para esta conta e idioma" };
  if (tpl.organizationId !== expected.organizationId || tpl.clientId !== expected.clientId) {
    return { ok: false, motivo: "modelo não pertence ao cliente ou organização do envio" };
  }
  if (tpl.missingSince) return { ok: false, motivo: "modelo sumiu da Meta na última sincronização" };
  if (tpl.status !== "APPROVED") return { ok: false, motivo: `modelo não aprovado na Meta (${tpl.status})` };
  if (!categorias.includes(tpl.category)) {
    return { ok: false, motivo: `modelo fora da categoria de utilidade (${tpl.category})` };
  }
  const spec = Array.isArray(tpl.parameterSpec) ? (tpl.parameterSpec as ParamSlot[]) : [];
  const check = validateTemplateParams(spec, input.components);
  if (!check.ok) {
    return { ok: false, motivo: `parâmetros do modelo inválidos: ${check.erros.join("; ")}` };
  }
  return { ok: true, categoria: tpl.category };
}

async function checkContactIsolation(
  db: Pick<UtilityTemplateDb, "channelContact">,
  expected: {
    channelContactId: string;
    clientId: string;
    organizationId: string;
    channelAccountId: string;
    accountScope: "CLIENT" | "MASTER";
  },
): Promise<{ ok: true } | { ok: false; motivo: string }> {
  const repo = db.channelContact ?? prisma.channelContact;
  const contact: UtilityContactRow | null = await repo.findUnique({
    where: { id: expected.channelContactId },
    select: { id: true, clientId: true, organizationId: true, channel: true, channelAccountId: true },
  });
  if (
    !contact ||
    contact.channel !== "whatsapp" ||
    contact.organizationId !== expected.organizationId ||
    contact.clientId !== expected.clientId ||
    (expected.accountScope === "CLIENT" && contact.channelAccountId !== expected.channelAccountId)
  ) {
    return { ok: false, motivo: "contato não pertence ao cliente ou conta do envio" };
  }
  return { ok: true };
}

export interface EnqueueUtilityTemplateInput {
  clientId: string;
  channelAccountId: string;
  sourceType?: string;
  sourceId: string;
  recipient: string;
  recipientKind?: "CONTACT" | "TEAM";
  channelContactId?: string;
  templateName: string;
  languageCode: string;
  components?: readonly TemplateComponent[];
  createdByUserId?: string | null;
  expiresAt?: Date;
  now?: Date;
  /** 4.10: categorias aceitas (padrão: só UTILITY). */
  categorias?: readonly string[];
}

export type EnqueueUtilityTemplateResult =
  | { ok: true; outboxId: string; duplicada: boolean }
  | { ok: false; motivo: string };

export type PrepareUtilityTemplateResult =
  | { ok: true; clientId: string; organizationId: string; channelAccountId: string; scope: "CLIENT" | "MASTER"; text: string }
  | { ok: false; motivo: string };

/**
 * Confere tudo o que o enfileiramento confere (chave, cliente, conta, contato, modelo UTILITY aprovado e
 * parâmetros) sem gravar nada. Devolve o texto da linha (payload versionado). V3.16b usa para gravar a linha
 * do aviso de lead na mesma transação do lead.
 */
export async function prepareUtilityTemplate(
  input: Pick<EnqueueUtilityTemplateInput, "clientId" | "channelAccountId" | "channelContactId" | "templateName" | "languageCode" | "components" | "categorias">,
  deps: { db?: UtilityTemplateDb; enabled?: () => boolean } = {},
): Promise<PrepareUtilityTemplateResult> {
  if (!(deps.enabled ?? utilityTemplateSendEnabled)()) {
    return { ok: false, motivo: "envio por modelo de utilidade desligado (WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED)" };
  }
  if (!input.channelAccountId?.trim()) return { ok: false, motivo: "nenhuma conta oficial escolhida" };

  let serialized: string;
  try {
    serialized = serializeUtilityTemplatePayload({
      templateName: input.templateName,
      languageCode: input.languageCode,
      components: input.components,
      channelContactId: input.channelContactId,
    });
  } catch (err) {
    return { ok: false, motivo: err instanceof Error ? err.message : "dados do modelo inválidos" };
  }

  const db = deps.db ?? (prisma as unknown as UtilityTemplateDb);
  const clientRepo = db.client ?? prisma.client;
  const client: { id: string; organizationId: string } | null = await clientRepo.findUnique({
    where: { id: input.clientId },
    select: { id: true, organizationId: true },
  });
  if (!client) return { ok: false, motivo: "cliente não encontrado" };

  const accRow = await loadCloudAccountRow(db, input.channelAccountId.trim());
  const accCheck = validateAccountForClient(accRow, client);
  if (!accCheck.ok) return accCheck;

  if (input.channelContactId?.trim()) {
    const ctCheck = await checkContactIsolation(db, {
      channelContactId: input.channelContactId.trim(),
      clientId: client.id,
      organizationId: client.organizationId,
      channelAccountId: accCheck.loaded.account.channelAccountId!,
      accountScope: accCheck.loaded.scope,
    });
    if (!ctCheck.ok) return ctCheck;
  }

  const tplCheck = await checkUtilityTemplateForSend(
    db,
    {
      cloudAccountId: accCheck.loaded.account.id,
      organizationId: client.organizationId,
      clientId: accCheck.loaded.scope === "MASTER" ? null : client.id,
    },
    { templateName: input.templateName, languageCode: input.languageCode, components: input.components },
    input.categorias,
  );
  if (!tplCheck.ok) return tplCheck;

  return {
    ok: true,
    clientId: client.id,
    organizationId: client.organizationId,
    channelAccountId: accCheck.loaded.account.channelAccountId!,
    scope: accCheck.loaded.scope,
    text: serialized,
  };
}

/**
 * Coloca um envio de modelo de utilidade na fila whatsapp_outbox.
 * Desligada (WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED != "1"): não grava nada.
 * Confere isolamento (cliente/organização, conta, modelo, contato), categoria UTILITY, aprovação e parâmetros antes de gravar.
 */
export async function enqueueUtilityTemplate(
  input: EnqueueUtilityTemplateInput,
  deps: { db?: UtilityTemplateDb; enabled?: () => boolean; log?: UtilityTemplateLogger } = {},
): Promise<EnqueueUtilityTemplateResult> {
  const log = deps.log ?? logger;
  if (!(deps.enabled ?? utilityTemplateSendEnabled)()) {
    return { ok: false, motivo: "envio por modelo de utilidade desligado (WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED)" };
  }

  const phone = normalizePhoneDigits(input.recipient);
  if (!phone) return { ok: false, motivo: "número de destino inválido" };

  const sourceType = (input.sourceType ?? UTILITY_TEMPLATE_SOURCE).trim();
  const sourceId = input.sourceId.trim();
  if (!sourceType || !sourceId) return { ok: false, motivo: "origem da fila inválida" };
  if (!input.channelAccountId?.trim()) return { ok: false, motivo: "nenhuma conta oficial escolhida" };

  const db = deps.db ?? (prisma as unknown as UtilityTemplateDb);
  const prep = await prepareUtilityTemplate(input, { db, enabled: () => true });
  if (!prep.ok) return prep;
  const serialized = prep.text;
  const client = { id: prep.clientId };
  const accCheck = { loaded: { account: { channelAccountId: prep.channelAccountId } } };

  const now = input.now ?? new Date();
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + MAX_HOLD_MS);
  const outboxId = genId("wob");
  const writer = (db.whatsAppOutbox.createMany ? db : prisma) as { whatsAppOutbox: { createMany: Fn } };
  const created = await writer.whatsAppOutbox.createMany({
    data: [
      {
        id: outboxId,
        clientId: client.id,
        instanceKey: null,
        channelAccountId: accCheck.loaded.account.channelAccountId!,
        sourceType,
        ...outboxPriorityData(sourceType),
        sourceId,
        recipient: phone,
        recipientKind: input.recipientKind ?? "CONTACT",
        recipientName: null,
        text: serialized,
        mediaUrl: null,
        mediaType: UTILITY_TEMPLATE_MEDIA_TYPE,
        status: "PENDING",
        nextAttemptAt: now,
        expiresAt,
        createdByUserId: input.createdByUserId ?? null,
      },
    ],
    skipDuplicates: true,
  });

  const duplicada = created.count === 0;
  let finalOutboxId = outboxId;
  if (duplicada) {
    const reader = (db.whatsAppOutbox.findUnique ? db : prisma) as { whatsAppOutbox: { findUnique: Fn } };
    const existing: { id: string } | null = await reader.whatsAppOutbox.findUnique({
      where: { sourceType_sourceId_recipient: { sourceType, sourceId, recipient: phone } },
      select: { id: true },
    });
    if (existing?.id) finalOutboxId = existing.id;
  }

  log.info(
    {
      tipo: "whatsapp_utility_template_enfileirado",
      outboxId: finalOutboxId,
      clientId: client.id,
      channelAccountId: accCheck.loaded.account.channelAccountId,
      sourceType,
      templateName: input.templateName.trim(),
      languageCode: input.languageCode.trim(),
      duplicada,
    },
    "WhatsApp: modelo de utilidade enfileirado",
  );
  return { ok: true, outboxId: finalOutboxId, duplicada };
}

/** Processa uma linha mediaType = "TEMPLATE" da fila whatsapp_outbox. */
export async function processUtilityTemplateOutboxRow(
  row: OutboxRow,
  ctx: TickContext,
  now: Date,
  deps: OutboxDeps,
  settle: SettleFn,
  /** 6.8/3: leva o cancelamento da fronteira do despacho à mensagem da conversa (o executor passa o syncSource). */
  syncCancelada?: (motivo: string) => Promise<void>,
): Promise<string> {
  const { db, gate } = deps;
  const uDeps = deps.utilityTemplate ?? {};
  const uDb = uDeps.db ?? (prisma as unknown as UtilityTemplateDb);
  const log = uDeps.log ?? logger;
  const open = { status: row.status, attempts: row.attempts };

  // Aluguel venceu em SENDING (reinício no meio da chamada ou SENT_NAO_GRAVADO): não reenviar à Meta (evita duplicata paga)
  if (row.status === "SENDING") {
    await settle({ status: "FAILED", statusReason: AMBIGUOUS_SEND_REASON }, open);
    return "FAILED";
  }

  const holdOrExpire = async (why: string, until: Date): Promise<string> => {
    if (until.getTime() > row.expiresAt.getTime()) {
      await settle({ status: "NOT_SENT", statusReason: notSentText(`${why} até expirar`) }, open);
      return "NOT_SENT";
    }
    await db.whatsAppOutbox.updateMany({
      where: { id: row.id, ...open },
      data: {
        statusReason: why,
        nextAttemptAt: until,
      },
    });
    return "HOLD";
  };

  const failNotSent = async (why: string): Promise<string> => {
    await settle({ status: "NOT_SENT", statusReason: notSentText(why) }, open);
    return "NOT_SENT";
  };
  // V3.16b: aviso de lead pelo número mestre tem reserva (caminho de hoje); o que só segura o mestre fecha na hora
  const failFastMaster = row.sourceType === LEAD_NOTIFY_SOURCE_TYPE;

  if (!(uDeps.enabled ?? utilityTemplateSendEnabled)()) {
    if (failFastMaster) return failNotSent("envio por modelo de utilidade desligado (WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED)");
    if (now.getTime() > row.expiresAt.getTime()) {
      return failNotSent("envio por modelo de utilidade desligado até expirar");
    }
    return holdOrExpire(
      "envio por modelo de utilidade desligado (WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED)",
      new Date(now.getTime() + SWITCH_RECHECK_MS),
    );
  }

  if (now.getTime() > row.expiresAt.getTime()) {
    return failNotSent("ficou segurado até expirar");
  }

  if (sendsGloballyDisabled()) {
    return holdOrExpire("envios de WhatsApp desligados (WHATSAPP_SENDS_DISABLED)", new Date(now.getTime() + SWITCH_RECHECK_MS));
  }

  const client = await ctx.client(row.clientId);
  if (!client || client.paused) {
    return holdOrExpire("envios do cliente pausados (freio de emergência)", new Date(now.getTime() + SWITCH_RECHECK_MS));
  }

  const payload = parseUtilityTemplatePayload(row.text);
  if (!payload) return failNotSent("dados do modelo na fila inválidos");

  const channelAccountId = row.channelAccountId?.trim() ?? "";
  if (!channelAccountId) return failNotSent("nenhuma conta oficial escolhida");

  let accRow: UtilityCloudAccountRow | null;
  try {
    accRow = await loadCloudAccountRow(uDb, channelAccountId);
  } catch {
    return holdOrExpire(GATEWAY_LOAD_HOLD, new Date(now.getTime() + 60_000));
  }
  const accCheck = validateAccountForClient(accRow, { id: row.clientId, organizationId: client.organizationId });
  if (!accCheck.ok) return failNotSent(accCheck.motivo);
  const { account, scope } = accCheck.loaded;

  if (sendSwitchesEnabled()) {
    const sw = await deps.sendAllowed({
      channel: scope === "MASTER" ? "master" : "whatsapp",
      clientId: row.clientId,
      channelAccountId,
    });
    if (!sw.ok) {
      if (failFastMaster && scope === "MASTER") return failNotSent(switchHoldText(sw.motivo));
      return holdOrExpire(switchHoldText(sw.motivo), new Date(now.getTime() + SWITCH_RECHECK_MS));
    }
  }

  if (payload.channelContactId) {
    const ctCheck = await checkContactIsolation(uDb, {
      channelContactId: payload.channelContactId,
      clientId: row.clientId,
      organizationId: client.organizationId,
      channelAccountId,
      accountScope: scope,
    });
    if (!ctCheck.ok) return failNotSent(ctCheck.motivo);
  }

  const phone = normalizePhoneDigits(row.recipient);
  if (!phone) return failNotSent("número de destino inválido");

  if (row.recipientKind === "CONTACT") {
    const optedOut = await gate.isOptedOut(row.clientId, row.recipient);
    if (optedOut) {
      await settle({ status: "SKIPPED", statusReason: notSentText(NOT_SENT_WHY.OPT_OUT) }, open);
      return "SKIP";
    }
  }

  if (respectsSendingHours(row.sourceType) && !isWithinSendingHours(now)) {
    return holdOrExpire("fora da janela de envio (08h–21h)", nextSendingWindow(now));
  }

  const tplCheck = await checkUtilityTemplateForSend(
    uDb,
    {
      cloudAccountId: account.id,
      organizationId: client.organizationId,
      clientId: scope === "MASTER" ? null : row.clientId,
    },
    { templateName: payload.templateName, languageCode: payload.languageCode, components: payload.components },
    categoriasDoEnvio(row.sourceType),
  );
  if (!tplCheck.ok) return failNotSent(tplCheck.motivo);

  // 4.10 + 1.21: modelo de marketing (só passo do motor) sai só para contato com prova de permissão de marketing.
  if (tplCheck.categoria === MARKETING_TEMPLATE_CATEGORY && row.recipientKind === "CONTACT" && provaMarketingExigida()) {
    const temProva = await (gate.temProvaDeMarketing ?? ((c: string, p: string) => temProvaDeMarketing(prisma, c, p)))(row.clientId, row.recipient);
    if (!temProva) {
      await settle({ status: "SKIPPED", statusReason: notSentText(NOT_SENT_WHY.NO_MARKETING_PERMISSION) }, open);
      return "SKIP";
    }
  }

  // 6.8/3: resposta da IA por modelo. Antes do claim, o portão inteiro de novo (supressão sem depender da chave,
  // SAIR pendente, número protegido, freio, chave, conta da conversa e modelo ainda aprovado); recusada, não sai.
  const ehIa = row.sourceType === AI_REPLY_SOURCE_TYPE;
  if (ehIa) {
    const reconferir = deps.reconferirIa ?? (async (r: OutboxRow, n: Date) => (await import("../ai/whatsappReply.store.js")).reconferirRespostaIaAntesDoClaim(r, n, prisma));
    const motivo = await reconferir(row, now);
    if (motivo) {
      await settle({ status: "SKIPPED", statusReason: `não enviado: ${motivo}` }, open);
      return "SKIPPED";
    }
  }

  const sentToday = await uDb.whatsAppOutbox.count({
    where: { clientId: row.clientId, status: "SENT", sentAt: { gte: brtDayStart(now) } },
  });
  if (sentToday >= CLIENT_DAILY_CAP) {
    return holdOrExpire(`limite diário do cliente atingido (${CLIENT_DAILY_CAP} envios)`, nextBrtMidnight(now));
  }

  if (outboxParallelEnabled() && stopClaiming()) return "PARADO_DESLIGANDO";

  let lease = new Date(now.getTime() + LEASE_MS);
  const attempt = row.attempts + 1;
  const claimed = await db.whatsAppOutbox.updateMany({
    where: { id: row.id, ...open },
    data: { status: "SENDING", attempts: { increment: 1 }, nextAttemptAt: lease, statusReason: null },
  });
  if (!claimed.count) return "SKIP_CLAIM";

  // 4.10 + 4.7 (AUTOMATION_STOPS_ENABLED=1): o modelo do motor passa pela mesma conferência do texto, com a linha
  // em SENDING, logo antes da Meta. Execução parada cancela a linha; aluguel vencido não envia.
  if (paradasOn() && row.sourceType === AUTOMATION_SOURCE_TYPE) {
    const pdb = ("$transaction" in db ? db : prisma) as unknown as DbTransacao;
    const lib = await liberarEnvioAutomacao(pdb, { id: row.id, clientId: row.clientId, sourceId: row.sourceId, attempts: attempt }, now);
    if (!lib.ok) return lib.motivo === "parada" ? "CANCELED" : "SKIP_ALUGUEL";
    lease = lib.aluguel;
  }

  // FIX-lead-cliente: fronteira da Meta: aviso de lead/automação de lead sem prova de dono não sai
  const stop = await routingAtGateway(db, row, deps, { lease, attempts: row.attempts, now });
  if (stop) return stop;
  // V5-2: e de novo dentro do adaptador, depois das consultas dele (chaves, teto) e logo antes do POST
  const late: { v: RoutingVerdict } = { v: null };
  const beforePost = async () => {
    late.v = await routingVerdict(row, deps);
    return late.v ? late.v.motivo : null;
  };

  // 6.8/3 (a fronteira N1 da 6.8/2): com a linha em SENDING, logo antes da Meta, sob as travas do descadastro (cliente,
  // contato e organização), relê o consentimento, a janela e o modelo e grava a marca de despacho. Recusada ou cancelada
  // no meio, nada sai. Erro aqui: a linha fica em SENDING e o próximo ciclo a encerra como incerta, sem reenvio.
  if (ehIa) {
    const despachar = deps.despacharIa ?? (async (r: OutboxRow, a: number, n: Date) => (await import("../ai/whatsappReply.store.js")).marcarDespachoIa(r, a, n, prisma));
    const d = await despachar(row, attempt, now);
    if (d.acao !== "enviar") {
      if (d.acao === "cancelada" && syncCancelada) await syncCancelada(d.motivo);
      return "CANCELED";
    }
  }

  const sendFn =
    uDeps.sendTemplate ??
    ((acc: CloudApiAccount, inp: SendTemplateInput) =>
      cloudSendTemplate(acc, inp, {
        log,
        sendAllowed: () =>
          deps.sendAllowed({
            channel: scope === "MASTER" ? "master" : "whatsapp",
            clientId: row.clientId,
            channelAccountId,
          }),
        templatesEnabled: () => false,
        beforePost,
      }));

  let result: SendTemplateResult;
  try {
    result = await sendFn(account, {
      to: phone,
      templateName: payload.templateName,
      languageCode: payload.languageCode,
      components: payload.components,
    });
  } catch (err) {
    const safeMsg = redactCloudApiText(String((err as Error)?.message ?? err), [account.accessToken ?? ""]).slice(0, 300);
    result = {
      ok: false,
      httpStatus: null,
      code: null,
      subcode: null,
      type: null,
      fbtraceId: null,
      message: safeMsg,
      isTimeout: false,
      isNetworkError: true,
      ambiguo: true,
    };
  }

  if (!result.ok && late.v) return applyRoutingVerdict(db, row, late.v, { lease, attempts: row.attempts, now });

  if (result.ok) {
    try {
      await settle(
        { status: "SENT", statusReason: null, sentAt: new Date(), providerMessageId: result.providerMessageId },
        { nextAttemptAt: lease },
      );
    } catch (err) {
      log.error(
        {
          code: "SENT_NAO_GRAVADO",
          outboxId: row.id,
          providerMessageId: result.providerMessageId,
          clientId: row.clientId,
          templateName: payload.templateName,
          tentativa: attempt,
          err: redactCloudApiText(String((err as Error)?.message ?? err), [account.accessToken ?? ""]).slice(0, 400),
        },
        "WhatsApp: SENT_NAO_GRAVADO (modelo enviado, mas o resultado não foi gravado)",
      );
      return "SENT_UNSAVED";
    }
    log.info(
      {
        outboxId: row.id,
        clientId: row.clientId,
        channelAccountId,
        source: row.sourceType,
        templateName: payload.templateName,
        languageCode: payload.languageCode,
        tentativa: attempt,
      },
      "WhatsApp: modelo de utilidade enviado",
    );
    return "SENT";
  }

  if (result.type === "SEND_BLOCKED") {
    const until = new Date(now.getTime() + SWITCH_RECHECK_MS);
    if ((failFastMaster && scope === "MASTER") || until.getTime() > row.expiresAt.getTime()) {
      const why = failFastMaster && scope === "MASTER" ? result.message : `${result.message} até expirar`;
      await settle({ status: "NOT_SENT", statusReason: notSentText(why) }, { nextAttemptAt: lease });
      return "NOT_SENT";
    }
    await db.whatsAppOutbox.updateMany({
      where: { id: row.id, nextAttemptAt: lease },
      data: { status: "RETRY", statusReason: result.message, nextAttemptAt: until, attempts: row.attempts },
    });
    return "HOLD";
  }

  let status: OutboxStatus;
  let finalMsg: string;
  let retryInMs: number | null = null;
  let openTask = false;

  if (result.type === "TEMPLATE_INVALID") {
    status = "NOT_SENT";
    finalMsg = notSentText(redactCloudApiText(result.message, [account.accessToken ?? ""]).slice(0, 380));
  } else if (result.ambiguo) {
    status = "FAILED";
    finalMsg = AMBIGUOUS_SEND_REASON;
  } else if (result.code !== null) {
    const meta = classifyMetaError(result.code);
    openTask = meta.abrirTarefa;
    if (meta.reenviar && attempt < MAX_ATTEMPTS) {
      status = "RETRY";
      finalMsg = `falhou (tentativa ${attempt}): ${meta.motivo}`;
      retryInMs = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length) - 1];
    } else if (meta.reenviar) {
      status = "FAILED";
      finalMsg = `falhou ${attempt} vezes: ${meta.motivo}`;
    } else {
      status = "NOT_SENT";
      finalMsg = notSentText(meta.motivo);
    }
  } else if (result.httpStatus !== null && result.httpStatus >= 500 && attempt < MAX_ATTEMPTS) {
    const safe = redactCloudApiText(result.message, [account.accessToken ?? ""]).slice(0, 320);
    status = "RETRY";
    finalMsg = `falhou (tentativa ${attempt}): ${safe}`;
    retryInMs = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length) - 1];
  } else if (result.httpStatus !== null && result.httpStatus >= 400 && result.httpStatus < 500) {
    const safe = redactCloudApiText(result.message, [account.accessToken ?? ""]).slice(0, 360);
    status = "NOT_SENT";
    finalMsg = notSentText(safe);
  } else {
    const safe = redactCloudApiText(result.message, [account.accessToken ?? ""]).slice(0, 360);
    status = "FAILED";
    finalMsg = `falhou ${attempt} vezes: ${safe}`;
  }

  // 6.8/3: a resposta da IA nunca é reenviada. Recusa clara da Meta que daria nova tentativa vira falha; erro sem
  // resposta clara vira "envio incerto" (pode ter saído).
  if (ehIa && status === "RETRY") {
    status = "FAILED";
    finalMsg = finalMsg.replace(/^falhou \(tentativa \d+\)/, "falhou");
    retryInMs = null;
  }
  if (ehIa && status === "FAILED" && finalMsg === AMBIGUOUS_SEND_REASON) {
    finalMsg = `${AI_INCERTO} o WhatsApp não confirmou o envio do modelo. Nada foi reenviado.`;
  }

  if (openTask) {
    await deps
      .ensureSystemTask({
        clientId: scope === "CLIENT" ? row.clientId : null,
        sourceRef: `whatsapp-cloud-template:${channelAccountId}:${result.code ?? "erro"}`,
        title: `Falha no envio do modelo ${payload.templateName} na conta oficial (código ${result.code ?? "desconhecido"})`,
        area: "WHATSAPP",
        priority: "HIGH",
        link: "whatsapp:templates",
      })
      .catch(() => undefined);
  }

  await settle(
    {
      status,
      statusReason: finalMsg,
      ...(retryInMs != null ? { nextAttemptAt: new Date(now.getTime() + retryInMs) } : {}),
    },
    { nextAttemptAt: lease },
  );
  log.error(
    {
      outboxId: row.id,
      clientId: row.clientId,
      channelAccountId,
      templateName: payload.templateName,
      tentativa: attempt,
      status,
      code: result.code,
    },
    "WhatsApp: falha no envio de modelo de utilidade",
  );
  return status;
}
