/**
 * Adaptador de envio de modelos (templates) pela WhatsApp Cloud API da Meta (V3.11b).
 * - Usa sempre a versão única da Graph API do projeto (`env.META_GRAPH_API_VERSION`).
 * - Lê o token já decifrado pelo Prisma em `WhatsAppCloudAccount` (sempre selecionando `id` junto).
 * - Timeout curto por padrão (`CLOUD_API_TIMEOUT_MS = 10_000`) via `AbortSignal.timeout`.
 * - Nunca registra o token nem o telefone completo em logs ou mensagens de erro.
 * - Ainda desacoplado do executor e das rotas (ligação fica para a V3.15b).
 */
import { env } from "../../config/env.js";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { sendAllowed, switchHoldText } from "./sendAllowed.js";
import { normalizePhoneDigits } from "../../utils/phone.js";
import { checkTemplateForSend, templatesEnabled, type CheckTemplateOptions, type TemplateCheck } from "./templateParams.js";
import {
  masterCapEnabled,
  releaseMasterDailySlot,
  reserveMasterDailySlot,
  shouldRefundMasterCapSlot,
  warnMasterCapMissingTemplatesOnce,
  type MasterCapReservation,
} from "./masterCap.js";

export const CLOUD_API_GRAPH_ORIGIN = "https://graph.facebook.com";
/** Versão única da Graph API configurada no projeto (`META_GRAPH_API_VERSION`). */
export const CLOUD_API_GRAPH_VERSION: string = env.META_GRAPH_API_VERSION;
/** Timeout curto padrão para chamadas de envio à Meta (10 s). */
export const CLOUD_API_TIMEOUT_MS = 10_000;

const PHONE_NUMBER_ID_RE = /^\d{5,30}$/;
const GRAPH_VERSION_RE = /^v\d+\.\d+$/;
const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANGUAGE_CODE_RE = /^[a-z]{2,3}(?:_[A-Z]{2})?$/;

export interface CloudApiAccount {
  id: string;
  channelAccountId?: string;
  organizationId?: string;
  scope?: string;
  phoneNumberId: string;
  wabaId?: string | null;
  /** Token em texto plano já decifrado pela extensão Prisma (`prisma.secrets.ts`). */
  accessToken: string | null;
  status?: string | null;
}

export type TemplateParameter =
  | { type: "text"; text: string; parameter_name?: string }
  | { type: "currency"; currency: { fallback_value: string; code: string; amount_1000: number }; parameter_name?: string }
  | { type: "date_time"; date_time: { fallback_value: string }; parameter_name?: string }
  | { type: "image"; image: { link?: string; id?: string } }
  | { type: "document"; document: { link?: string; id?: string; filename?: string } }
  | { type: "video"; video: { link?: string; id?: string } }
  | { type: "location"; location: { latitude: number | string; longitude: number | string; name?: string; address?: string } }
  | { type: "coupon_code"; coupon_code: string }
  | { type: "payload"; payload: string };

export interface TemplateComponent {
  type: "header" | "body" | "button";
  sub_type?: "quick_reply" | "url" | "copy_code";
  index?: string;
  parameters?: readonly TemplateParameter[];
}

export interface SendTemplateInput {
  to: string;
  templateName: string;
  languageCode: string;
  components?: readonly TemplateComponent[];
}

export interface SendTemplatePayload {
  messaging_product: "whatsapp";
  to: string;
  type: "template";
  template: {
    name: string;
    language: { code: string };
    components?: readonly TemplateComponent[];
  };
}

export interface CloudApiSuccess {
  ok: true;
  httpStatus: number;
  providerMessageId: string;
  waId: string | null;
  messageStatus: string | null;
}

export interface CloudApiFailure {
  ok: false;
  httpStatus: number | null;
  code: number | null;
  subcode: number | null;
  type: string | null;
  fbtraceId: string | null;
  message: string;
  isTimeout: boolean;
  isNetworkError: boolean;
  /**
   * `true` quando a mensagem pode ter sido entregue/aceita pela Meta sem confirmação segura
   * (timeout, erro de rede após envio, falha ao ler corpo 2xx ou 2xx sem `messages[0].id`).
   * O chamador não deve reenviar às cegas nesse estado.
   */
  ambiguo: boolean;
}

export type SendTemplateResult = CloudApiSuccess | CloudApiFailure;

export interface CloudApiLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
}

export interface CloudApiDeps {
  fetch?: typeof fetch;
  timeoutMs?: number;
  graphVersion?: string;
  log?: CloudApiLogger;
  sendAllowed?: typeof sendAllowed;
  /** FIX-lead-cliente: conferência final do chamador logo antes do POST; texto = não envia (type ROUTING_BLOCKED). */
  beforePost?: () => Promise<string | null>;
  /** V3.14a: chave da conferência do modelo; padrão WHATSAPP_TEMPLATES_ENABLED=1. */
  templatesEnabled?: () => boolean;
  /** V3.14a/b: conferência do modelo sincronizado (situação, categoria no mestre e parâmetros) antes de chamar a Meta. */
  checkTemplate?: (cloudAccountId: string, input: SendTemplateInput, opts?: CheckTemplateOptions) => Promise<TemplateCheck>;
  /** V3.14b: chave do teto diário do número mestre e recusa de MARKETING; padrão WHATSAPP_MASTER_CAP_ENABLED=1 (só vale junto de WHATSAPP_TEMPLATES_ENABLED=1). */
  masterCapEnabled?: () => boolean;
  /** V3.14b: reserva atômica de vaga no teto diário do número mestre antes de chamar a Meta. */
  reserveMasterCap?: (account: CloudApiAccount, now?: Date) => Promise<MasterCapReservation>;
  /** V3.14b: devolução de vaga após recusa definitiva 4xx da Meta que não seja limite. */
  releaseMasterCap?: (account: CloudApiAccount, now?: Date) => Promise<boolean | void>;
  /** Alerta ao operador (80% do teto); injetável em teste. */
  alertOps?: (key: string, message: string) => Promise<void> | void;
  /** Relógio injetável para testes determinísticos do teto diário. */
  now?: () => Date;
}

export interface CloudAccountRow {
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
    organizationId?: string;
    scope?: string;
  } | null;
}

export interface CloudAccountDb {
  whatsAppCloudAccount: {
    findUnique: (args: {
      where: { channelAccountId: string };
      select: {
        id: true;
        channelAccountId: true;
        wabaId: true;
        accessToken: true;
        status: true;
        channelAccount: {
          select: {
            id: true;
            externalId: true;
            channel: true;
            status: true;
            organizationId: true;
            scope: true;
          };
        };
      };
    }) => Promise<CloudAccountRow | null>;
  };
}

/** Mascara telefone para log: mantém só os 4 últimos dígitos (nunca o número completo). */
export function maskPhone(raw: string | null | undefined): string {
  const digits = String(raw ?? "").replace(/\D+/g, "");
  if (digits.length < 4) return "[invalido]";
  return `***${digits.slice(-4)}`;
}

/** Remove tokens e telefones completos de qualquer texto de erro ou diagnóstico. */
export function redactCloudApiText(raw: string, secrets: readonly string[] = []): string {
  let out = typeof raw === "string" ? raw : String(raw ?? "");
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  }
  return out
    .replace(/Bearer\s+[^\s"'<>]+/gi, "Bearer [redacted]")
    .replace(/(access_token|input_token|appsecret_proof|client_secret)=[^&\s"'<>]+/gi, "$1=[redacted]")
    .replace(/("?(?:access_token|input_token)"?\s*:\s*")[^"]+"/gi, '$1[redacted]"')
    .replace(/EAA[A-Za-z0-9_-]{12,}/g, "EAA[redacted]")
    .replace(/\+?\d{8,15}/g, (m) => maskPhone(m));
}

/** Monta a URL fixa na Graph API (`https://graph.facebook.com/<versão>/<phoneNumberId>/messages`). */
export function buildMessagesUrl(phoneNumberId: string, graphVersion: string = CLOUD_API_GRAPH_VERSION): string {
  if (!PHONE_NUMBER_ID_RE.test(phoneNumberId)) {
    throw new Error("phoneNumberId inválido para a WhatsApp Cloud API");
  }
  if (!GRAPH_VERSION_RE.test(graphVersion)) {
    throw new Error("versão da Graph API inválida");
  }
  return `${CLOUD_API_GRAPH_ORIGIN}/${graphVersion}/${phoneNumberId}/messages`;
}

/** Monta e valida o corpo JSON de envio de template da WhatsApp Cloud API. */
export function buildTemplatePayload(input: SendTemplateInput): SendTemplatePayload {
  const to = normalizePhoneDigits(input.to);
  if (!to) throw new Error("número de destino inválido");

  const name = input.templateName.trim();
  if (!TEMPLATE_NAME_RE.test(name)) throw new Error("nome do modelo inválido");

  const code = input.languageCode.trim();
  if (!LANGUAGE_CODE_RE.test(code)) throw new Error("código de idioma do modelo inválido");

  const template: SendTemplatePayload["template"] = {
    name,
    language: { code },
  };
  if (input.components && input.components.length > 0) {
    template.components = input.components;
  }

  return {
    messaging_product: "whatsapp",
    to,
    type: "template",
    template,
  };
}

/**
 * Carrega a `WhatsAppCloudAccount` pelo `channelAccountId`, sempre selecionando `id`
 * junto com `accessToken` para a extensão Prisma (`prisma.secrets.ts`) decifrar `enc:v3`.
 */
export async function loadCloudAccountForSend(
  channelAccountId: string,
  db: CloudAccountDb = prisma as unknown as CloudAccountDb,
): Promise<CloudApiAccount | null> {
  const row = await db.whatsAppCloudAccount.findUnique({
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
          organizationId: true,
          scope: true,
        },
      },
    },
  });
  if (!row || !row.channelAccount || row.channelAccount.channel !== "whatsapp") return null;
  if (row.channelAccount.status !== "active") return null;
  if (row.status !== "CONNECTED") return null;
  return {
    id: row.id,
    channelAccountId: row.channelAccountId,
    organizationId: row.channelAccount.organizationId,
    scope: row.channelAccount.scope,
    phoneNumberId: row.channelAccount.externalId,
    wabaId: row.wabaId,
    accessToken: row.accessToken,
    status: row.status,
  };
}

function failure(partial: Partial<CloudApiFailure> & { message: string }): CloudApiFailure {
  return {
    ok: false,
    httpStatus: null,
    code: null,
    subcode: null,
    type: null,
    fbtraceId: null,
    isTimeout: false,
    isNetworkError: false,
    ambiguo: false,
    ...partial,
  };
}

function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Envia um modelo (template) pela WhatsApp Cloud API usando o token já decifrado da conta.
 * Não lança erro em falhas HTTP/rede/timeout: devolve `CloudApiFailure` com dados redigidos.
 */
export async function sendTemplate(
  account: CloudApiAccount,
  input: SendTemplateInput,
  deps: CloudApiDeps = {},
): Promise<SendTemplateResult> {
  const log = deps.log ?? logger;
  const timeoutMs = deps.timeoutMs ?? CLOUD_API_TIMEOUT_MS;
  const graphVersion = deps.graphVersion ?? CLOUD_API_GRAPH_VERSION;
  const httpFetch = deps.fetch ?? globalThis.fetch;

  // Canal "master" fixo porque este adaptador hoje só serve a conta mestre (rever se conta Cloud de cliente passar a usar o adaptador).
  const verdict = await (deps.sendAllowed ?? sendAllowed)({ channel: "master", clientId: null, channelAccountId: account.channelAccountId });
  if (!verdict.ok) return failure({ message: switchHoldText(verdict.motivo), type: "SEND_BLOCKED" });

  const token = typeof account.accessToken === "string" ? account.accessToken.trim() : "";
  const toMasked = maskPhone(input.to);
  const secrets = token ? [token] : [];

  if (account.status !== "CONNECTED") {
    log.warn(
      {
        tipo: "whatsapp_cloud_send_template_conta_indisponivel",
        accountId: account.id,
        status: account.status ?? null,
        toMasked,
        templateName: input.templateName,
      },
      "WhatsApp Cloud: conta oficial não está conectada para envio de modelo",
    );
    return failure({ message: "conta oficial do WhatsApp não está conectada", ambiguo: false });
  }

  if (!token || token.startsWith("enc:")) {
    log.warn(
      { tipo: "whatsapp_cloud_send_template_sem_token", accountId: account.id, toMasked, templateName: input.templateName },
      "WhatsApp Cloud: conta sem token válido para envio de modelo",
    );
    return failure({ message: "conta sem token de acesso válido", ambiguo: false });
  }

  const templatesOn = (deps.templatesEnabled ?? templatesEnabled)();
  const capFlagOn = (deps.masterCapEnabled ?? masterCapEnabled)();
  if (capFlagOn && !templatesOn) {
    warnMasterCapMissingTemplatesOnce(log);
  }
  // Teto e recusa de MARKETING só valem com as duas chaves ligadas (não derruba o mestre sem modelos sincronizados).
  const masterGuardOn = templatesOn && capFlagOn;
  if (templatesOn) {
    const checkOpts: CheckTemplateOptions = {
      masterGuardEnabled: masterGuardOn,
      validateParams: true,
      accountScope: account.scope,
    };
    const check = deps.checkTemplate
      ? await deps.checkTemplate(account.id, input, checkOpts)
      : await checkTemplateForSend(account.id, input, undefined, checkOpts);
    if (!check.ok) {
      const isMarketing = check.code === "MARKETING_BLOCKED";
      log.warn(
        {
          tipo: isMarketing ? "whatsapp_cloud_send_template_marketing_recusado" : "whatsapp_cloud_send_template_modelo_recusado",
          accountId: account.id,
          toMasked,
          templateName: input.templateName,
          erros: check.erros,
        },
        isMarketing
          ? "WhatsApp Cloud: modelo da categoria MARKETING recusado no número mestre; nada enviado"
          : "WhatsApp Cloud: modelo ou parâmetros não batem com o modelo aprovado; nada enviado",
      );
      return failure({
        message: isMarketing ? check.erros[0] : `modelo recusado antes do envio: ${check.erros.join("; ")}`,
        type: isMarketing ? "TEMPLATE_MARKETING_BLOCKED" : "TEMPLATE_INVALID",
        ambiguo: false,
      });
    }
  }

  let url: string;
  let payload: SendTemplatePayload;
  try {
    url = buildMessagesUrl(account.phoneNumberId, graphVersion);
    payload = buildTemplatePayload(input);
  } catch (err) {
    const msg = redactCloudApiText(err instanceof Error ? err.message : String(err), secrets);
    log.warn(
      { tipo: "whatsapp_cloud_send_template_invalido", accountId: account.id, toMasked, templateName: input.templateName },
      "WhatsApp Cloud: parâmetros inválidos para envio de modelo",
    );
    return failure({ message: msg, ambiguo: false });
  }

  let slotReserved = false;
  let capNow: Date | undefined;
  if (masterGuardOn) {
    capNow = (deps.now ?? (() => new Date()))();
    const reserved = deps.reserveMasterCap
      ? await deps.reserveMasterCap(account, capNow)
      : await reserveMasterDailySlot(account, { log, alertOps: deps.alertOps, now: () => capNow! });
    if (!reserved.ok) {
      log.warn(
        {
          tipo: "whatsapp_cloud_send_template_teto_mestre",
          accountId: account.id,
          toMasked,
          templateName: payload.template.name,
          dailyCap: reserved.dailyCap,
          sentToday: reserved.sentToday,
        },
        "WhatsApp Cloud: teto diário do número mestre atingido; nada enviado",
      );
      return failure({ message: reserved.motivo, type: "MASTER_DAILY_CAP", ambiguo: false });
    }
    slotReserved = !reserved.skipped;
  }

  const refundIfDefinitive = async (resFail: CloudApiFailure): Promise<CloudApiFailure> => {
    if (!slotReserved || !shouldRefundMasterCapSlot(resFail)) return resFail;
    try {
      if (deps.releaseMasterCap) await deps.releaseMasterCap(account, capNow);
      else await releaseMasterDailySlot(account, { log, now: () => capNow! });
    } catch (err) {
      log.warn(
        { tipo: "whatsapp_cloud_teto_devolucao_falhou", accountId: account.id, err: String((err as Error)?.message ?? err).slice(0, 120) },
        "WhatsApp Cloud: falha ao devolver vaga do teto diário",
      );
    }
    return resFail;
  };

  // FIX-lead-cliente (V5-2): última conferência do chamador (dono do lead), depois de todas as consultas nossas e
  // imediatamente antes do POST. Recusa: nada sai, vaga do teto devolvida.
  if (deps.beforePost) {
    const why = await deps.beforePost();
    if (why) {
      const f = failure({ message: why, type: "ROUTING_BLOCKED", ambiguo: false });
      if (slotReserved) {
        try {
          if (deps.releaseMasterCap) await deps.releaseMasterCap(account, capNow);
          else await releaseMasterDailySlot(account, { log, now: () => capNow! });
        } catch {
          /* a vaga volta no dia seguinte */
        }
      }
      return f;
    }
  }

  let res: Response;
  try {
    res = await httpFetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const e = err as { name?: string; message?: string };
    const isTimeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    const message = isTimeout
      ? "tempo esgotado ao chamar a WhatsApp Cloud API"
      : `falha de rede na WhatsApp Cloud API: ${redactCloudApiText(String(e?.message || err), secrets)}`;
    log.warn(
      {
        tipo: "whatsapp_cloud_send_template_erro_rede",
        accountId: account.id,
        phoneNumberId: account.phoneNumberId,
        toMasked,
        templateName: payload.template.name,
        isTimeout,
        ambiguo: true,
      },
      isTimeout ? "WhatsApp Cloud: timeout no envio de modelo" : "WhatsApp Cloud: falha de rede no envio de modelo",
    );
    return failure({ message, isTimeout, isNetworkError: !isTimeout, ambiguo: true });
  }

  let rawText: string;
  try {
    rawText = await res.text();
  } catch (err) {
    const is2xx = res.status >= 200 && res.status < 300;
    const e = err as { name?: string; message?: string };
    const isTimeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    const message = is2xx
      ? `falha ao ler corpo da resposta ${res.status} da Meta: ${redactCloudApiText(String(e?.message || err), secrets)}`
      : `falha ao ler corpo do erro HTTP ${res.status} da Meta: ${redactCloudApiText(String(e?.message || err), secrets)}`;
    log.warn(
      {
        tipo: "whatsapp_cloud_send_template_erro_leitura",
        accountId: account.id,
        phoneNumberId: account.phoneNumberId,
        toMasked,
        templateName: payload.template.name,
        httpStatus: res.status,
        isTimeout,
        ambiguo: is2xx,
      },
      "WhatsApp Cloud: falha ao ler corpo da resposta da Meta",
    );
    return refundIfDefinitive(failure({ httpStatus: res.status, message, isTimeout, isNetworkError: !isTimeout, ambiguo: is2xx }));
  }

  let parsed: unknown = null;
  try {
    parsed = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsed = null;
  }
  const body = asObject(parsed);
  const errObj = asObject(body?.error);

  if (!res.ok || errObj) {
    const code = typeof errObj?.code === "number" ? errObj.code : null;
    const subcode = typeof errObj?.error_subcode === "number" ? errObj.error_subcode : null;
    const type = typeof errObj?.type === "string" ? errObj.type : null;
    const fbtraceId = typeof errObj?.fbtrace_id === "string" ? errObj.fbtrace_id : null;
    const rawMsg =
      typeof errObj?.error_user_msg === "string"
        ? errObj.error_user_msg
        : typeof errObj?.message === "string"
          ? errObj.message
          : `HTTP ${res.status}`;
    const message = redactCloudApiText(rawMsg, secrets);

    log.warn(
      {
        tipo: "whatsapp_cloud_send_template_erro",
        accountId: account.id,
        phoneNumberId: account.phoneNumberId,
        toMasked,
        templateName: payload.template.name,
        httpStatus: res.status,
        code,
        subcode,
        fbtraceId,
        ambiguo: false,
      },
      "WhatsApp Cloud: envio de modelo recusado pela Meta",
    );
    return refundIfDefinitive(failure({ httpStatus: res.status, code, subcode, type, fbtraceId, message, ambiguo: false }));
  }

  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const firstMsg = asObject(messages[0]);
  const providerMessageId = typeof firstMsg?.id === "string" && firstMsg.id.trim() ? firstMsg.id.trim() : null;
  if (!body || !providerMessageId) {
    log.warn(
      {
        tipo: "whatsapp_cloud_send_template_resposta_invalida",
        accountId: account.id,
        phoneNumberId: account.phoneNumberId,
        toMasked,
        templateName: payload.template.name,
        httpStatus: res.status,
        ambiguo: true,
      },
      "WhatsApp Cloud: resposta 2xx sem identificador de mensagem",
    );
    return failure({
      httpStatus: res.status,
      message: !body ? "resposta 2xx da Meta sem JSON válido" : "resposta da Meta sem id da mensagem",
      ambiguo: true,
    });
  }

  const contacts = Array.isArray(body.contacts) ? body.contacts : [];
  const firstContact = asObject(contacts[0]);
  const waId = typeof firstContact?.wa_id === "string" ? firstContact.wa_id : null;
  const messageStatus = typeof firstMsg?.message_status === "string" ? firstMsg.message_status : null;

  log.info(
    {
      tipo: "whatsapp_cloud_send_template_ok",
      accountId: account.id,
      phoneNumberId: account.phoneNumberId,
      toMasked,
      templateName: payload.template.name,
      httpStatus: res.status,
      providerMessageId,
      messageStatus,
    },
    "WhatsApp Cloud: modelo enviado",
  );

  return {
    ok: true,
    httpStatus: res.status,
    providerMessageId,
    waId,
    messageStatus,
  };
}

/** Carrega a `WhatsAppCloudAccount` no banco (token já decifrado pelo Prisma) e chama `sendTemplate`. */
export async function sendTemplateByChannelAccount(
  channelAccountId: string,
  input: SendTemplateInput,
  deps: CloudApiDeps & { db?: CloudAccountDb } = {},
): Promise<SendTemplateResult> {
  const account = await loadCloudAccountForSend(channelAccountId, deps.db);
  if (!account) {
    const log = deps.log ?? logger;
    log.warn(
      { tipo: "whatsapp_cloud_conta_nao_encontrada", channelAccountId, toMasked: maskPhone(input.to), templateName: input.templateName },
      "WhatsApp Cloud: conta oficial não encontrada ou inativa",
    );
    return failure({ message: "conta oficial do WhatsApp não encontrada ou inativa" });
  }
  return sendTemplate(account, input, deps);
}
