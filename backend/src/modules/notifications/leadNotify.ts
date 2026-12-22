/**
 * Aviso de novo lead do Meta Lead Ads.
 *
 * - A sincronização (traffic.sync.ts → jobLeads) grava os leads em ads_leads com notified_at = null.
 * - Este despachante roda a cada minuto, pega até BATCH pendentes e, para cada um, "aluga" a linha com um UPDATE
 *   atômico (notify_status = SENDING, notify_next_at = agora + LEASE_MS, notify_attempts + 1). Outra réplica que já
 *   pegou → count 0 → pula. Só depois do envio grava o resultado:
 *     - algum canal externo (WhatsApp/e-mail) saiu, ou nenhum falhou → notified_at + SENT (ou PARTIAL, com o erro);
 *     - todos os canais externos pedidos falharam → RETRY em 1, 5 e 15 min; na 4ª falha, FAILED (sai da fila, fica
 *       na tela de Leads com "WhatsApp falhou: <erro>"; o reenvio manual continua disponível).
 *   Reinício no meio do envio: o aluguel vence e o lead volta (pode repetir o aviso; é melhor que perder).
 * - Com DIRECT_SEND_BRAKE_ENABLED=1 e o freio ligado (WHATSAPP_SENDS_DISABLED, sends.all ou cliente pausado), o lead
 *   inteiro fica segurado: nenhum canal sai, volta a RETRY em 1 min sem gastar tentativa (vale o limite de 6 h).
 *   O alerta de operação (ops) fica fora do freio (Q1, 13/12).
 * - Com LEAD_NOTIFY_HOURS_ENABLED=1, fora de 08h-21h (BRT) o lead fica segurado do mesmo jeito até as 08:05;
 *   o push no app sai na hora. A noite não conta no limite de 6 h.
 * - Lead pulado por regra (notified_at + SKIPPED, sem envio):
 *     - cliente com aviso desligado ou formulário desativado (ligar depois não dispara o histórico);
 *     - lead que chegou ao sistema mais de MAX_LAG_MS depois de criado (1ª carga de 90 dias de um cliente novo);
 *     - lead que está há mais de MAX_AGE_MS na fila desde o sync (synced_at). Os dois últimos ficam registrados
 *       em notify_error e no log (warn).
 * - Envios pelo WhatsApp (despachante e reenvio) passam por um único portão com WA_GAP_MS entre um e outro.
 * - Configuração no painel admin (leadNotify.admin.routes.ts, só OWNER):
 *     app_settings "leadNotify.whatsapp" { url, token }  — EvoGo (POST {url}/send/text, cabeçalho apikey = token da instância)
 *     app_settings "leadNotify.smtp"     { host, port, secure, user, pass, from }
 *     clients.lead_notify_*              — liga/desliga e destinos do cliente
 *     lead_notify_forms                  — por formulário: ativo, canais e perguntas (emoji/rótulo/ordem)
 * - Canal sem configuração é pulado; falha num canal não impede os outros.
 */
import nodemailer, { type Transporter } from "nodemailer";
import { prisma, nowIso } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { normalizePhoneDigits as normalizePhone } from "../../utils/phone.js";
import { isShuttingDown, stopClaiming, trackTimer } from "../../utils/shutdown.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "../ops/heartbeat.js";
import { alertOps } from "../ops/alertOps.js";
import { pushNewLead, type LeadPushInput } from "../push/push.events.js";
import { sendAllowed, switchHoldText, type SwitchDb } from "../channels/sendAllowed.js";
import { flag } from "../../config/flags.js";
import { isWithinSendingHours, nextSendingWindow } from "../whatsapp/sendGate.js";
import { isReleased, leadOwnerGuardOn, ownedWhere } from "../traffic/leadRouting.js";
import { NOT_OWNER_TEXT, QUARANTINE_TEXT, ROUTING_MARK } from "../traffic/leadRouting.estado.js";

export { NOT_OWNER_TEXT, QUARANTINE_TEXT, ROUTING_MARK };
import { avisoLeadNovoInput, inFallback, leadNotifyMasterOn, previousEmail, MASTER_FALLBACK_TAG, type AvisoLeadNovoInput } from "./leadNotifyMaster.js";

const TICK_MS = 60_000;
const FIRST_TICK_MS = 30_000;
/** Idade máxima na fila, contada desde o sync (synced_at). */
export const MAX_AGE_MS = 6 * 3600_000;
/**
 * V3.16b, DECISAO PROVISÓRIA: teto de idade do lead na reserva do mestre (24 h). A reserva não usa o limite de 6 h,
 * mas também não manda aviso velho quando o freio do cliente sai depois de dias.
 */
export const RESERVA_MAX_AGE_MS = 24 * 3600_000;
/** Lead que chega ao sistema mais tarde que isto depois de criado no Meta é histórico (1ª carga), não aviso. */
export const MAX_LAG_MS = 48 * 3600_000;
/** Leads por ciclo (o resto fica para o minuto seguinte). */
export const BATCH = 20;
/** Intervalo mínimo entre dois envios pela EvoGo, em todo o processo. */
export const WA_GAP_MS = 3_000;
/** Aluguel do lead durante o envio. Maior que o pior envio (vários números × 30 s + e-mail). */
export const LEASE_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 4;
/** V3.16b: a reserva (depois da recusa do mestre) ganha uma tentativa além de MAX_ATTEMPTS. */
export const RESERVA_EXTRA_ATTEMPTS = 1;
/** Espera depois da 1ª, 2ª e 3ª falha. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
/** Nome de exibição do remetente do e-mail. */
export const MAIL_FROM_NAME = "GFB Growth OS";

export interface LeadForNotify {
  name: string | null;
  email: string | null;
  phone: string | null;
  createdTime: Date;
  campaignName: string | null;
  adsetName: string | null;
  adName: string | null;
  formName: string | null;
  platform: string | null;
  isOrganic: boolean;
  fieldData: unknown;
  /** Perguntas já vistas neste formulário: as que o lead não respondeu viram "Não informado". */
  formQuestions?: string[];
}

/** Configuração por cliente de cada pergunta do formulário (Client.leadNotifyFields). */
export interface LeadFieldCfg {
  key: string;
  emoji?: string;
  label?: string;
  hidden?: boolean;
}

// ---------------------------------------------------------------------------
// Funções puras (leadNotify.test.ts)
// ---------------------------------------------------------------------------

const CONTACT_KEYS = /^(full_?name|first_?name|last_?name|nome|nome_completo|name|e-?mail|email|phone(_number)?|telefone|whatsapp|celular)$/i;
export const isContactKey = (k: string) => CONTACT_KEYS.test(k.trim());
export const NOT_INFORMED = "Não informado";

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** "qual_é_a_sua_renda_familiar?" → "Qual é a sua renda familiar" */
export function humanizeKey(key: string): string {
  return cap(key.replace(/[?:]+$/, "").replace(/_/g, " ").replace(/\s+/g, " ").trim());
}

/** "de_6_a_11_mil_reais_mensais" → "De 6 a 11 mil reais mensais"; texto livre fica como está. */
export function humanizeAnswer(v: string): string {
  const t = v.trim();
  if (!t || /@|:\/\//.test(t)) return t;
  return cap(/\s/.test(t) || !t.includes("_") ? t : t.replace(/_/g, " "));
}

const EMOJI_RULES: Array<[RegExp, string]> = [
  [/renda|sal[aá]rio|faturamento|or[cç]amento|investir|valor/i, "💰"],
  [/origem|vem|profiss|trabalh|ocupa/i, "💼"],
  [/carteira|cnpj|document/i, "📄"],
  [/im[oó]vel|casa|apartamento|moradia/i, "🏠"],
  [/civil|casad/i, "💍"],
  [/dependente|filho/i, "👨‍👩‍👧"],
  [/cidade|bairro|estado|regi[aã]o|endere/i, "📍"],
  [/idade|nascimento/i, "🎂"],
  [/quando|prazo|data|hor[aá]rio/i, "📅"],
  [/interesse|objetivo|procura/i, "🎯"],
];
export function defaultEmoji(key: string): string {
  for (const [re, e] of EMOJI_RULES) if (re.test(key)) return e;
  return "▪️";
}

/** Linhas das perguntas: primeiro as configuradas (na ordem), depois as demais respondidas. */
export function questionLines(fieldData: unknown, cfg: LeadFieldCfg[] = [], formQuestions: string[] = [], withEmoji = true): string[] {
  const answers = new Map<string, string>();
  if (Array.isArray(fieldData)) {
    for (const f of fieldData) {
      const key = String((f as { name?: unknown })?.name ?? "").trim();
      const values = (f as { values?: unknown })?.values;
      const value = Array.isArray(values) ? values.map((x) => humanizeAnswer(String(x))).filter(Boolean).join(", ") : "";
      if (key && !isContactKey(key)) answers.set(key, value.slice(0, 300));
    }
  }
  const inForm = new Set([...formQuestions, ...answers.keys()]);
  const byKey = new Map(cfg.map((c) => [c.key, c]));
  const keys = [...cfg.map((c) => c.key).filter((k) => inForm.has(k)), ...[...answers.keys()].filter((k) => !byKey.has(k))];
  const out: string[] = [];
  for (const k of keys) {
    const c = byKey.get(k);
    if (c?.hidden || isContactKey(k)) continue;
    const emoji = c?.emoji?.trim() || defaultEmoji(k);
    const label = c?.label?.trim() || humanizeKey(k);
    out.push(`${withEmoji ? `${emoji} ` : ""}${label}: ${answers.get(k) || NOT_INFORMED}`);
    if (out.length >= 20) break;
  }
  return out;
}

/** Normalizador único está em utils/phone.ts; o nome antigo segue exportado para os importadores. */
export { normalizePhone };

/** "+5564996246234" → "+55 (64) 99624-6234"; fora do padrão BR, devolve o original. */
export function formatPhone(raw: string | null | undefined): string | null {
  const d = normalizePhone(raw);
  if (!d) return raw?.trim() || null;
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d);
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : `+${d}`;
}

/** "23/08/2026 às 07:38" no horário de Brasília. */
export function formatBrt(d: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d).map((x) => [x.type, x.value])
  );
  return `${p.day}/${p.month}/${p.year} às ${p.hour}:${p.minute}`;
}

function platformLabel(l: LeadForNotify): string | null {
  const p = String(l.platform ?? "").toLowerCase();
  const name = p === "ig" || p === "instagram" ? "Instagram" : p === "fb" || p === "facebook" ? "Facebook" : null;
  if (l.isOrganic) return name ? `${name} (orgânico)` : "Orgânico";
  return name;
}

/** Monta o aviso. `plain` = texto sem emoji e com rótulos diretos; senão, o formato antigo com emoji. */
function buildLeadText(clientName: string, l: LeadForNotify, cfg: LeadFieldCfg[], plain: boolean): string {
  const title = (l.formName || clientName).toUpperCase();
  const plat = platformLabel(l);
  const when = `${formatBrt(l.createdTime)}${plat ? ` • ${plat}` : ""}`;
  const lines = plain ? [`*Novo lead: ${title}*`, `Recebido em ${when}`, ""] : [`🔔 *NOVO LEAD — ${title}*`, `🕒 ${when}`, ""];
  lines.push(plain ? `Nome: *${l.name || "Sem nome"}*` : `👤 *${l.name || "Sem nome"}*`);
  const phone = formatPhone(l.phone);
  if (phone) lines.push(plain ? `Telefone: ${phone}` : `📱 ${phone}`);
  if (l.email) lines.push(plain ? `E-mail: ${l.email}` : `📧 ${l.email}`);
  const q = questionLines(l.fieldData, cfg, l.formQuestions, !plain);
  if (q.length) lines.push("", ...q);
  const wa = normalizePhone(l.phone);
  if (wa) lines.push("", plain ? `Chamar no WhatsApp: https://wa.me/${wa}` : `💬 Falar agora: https://wa.me/${wa}`);
  const origin = (plain
    ? [l.campaignName && `Campanha: ${l.campaignName}`, l.adsetName && `Conjunto: ${l.adsetName}`, l.adName && `Anúncio: ${l.adName}`]
    : [l.campaignName && `🎯 ${l.campaignName}`, l.adsetName && `👥 ${l.adsetName}`, l.adName && `📣 ${l.adName}`]
  ).filter(Boolean) as string[];
  if (origin.length) lines.push(...(plain ? [""] : ["━━━━━━━━━━━━━━━"]), ...origin);
  return lines.join("\n");
}

/** V3.16b: os 7 parâmetros do modelo aviso_lead_novo, com as mesmas peças do texto sem emoji. */
export function buildMasterParams(clientName: string, l: LeadForNotify, cfg: LeadFieldCfg[] = []): AvisoLeadNovoInput {
  const plat = platformLabel(l);
  return avisoLeadNovoInput({
    title: (l.formName || clientName).toUpperCase(),
    when: `${formatBrt(l.createdTime)}${plat ? ` • ${plat}` : ""}`,
    name: l.name,
    phoneFormatted: formatPhone(l.phone),
    email: l.email,
    answerLines: questionLines(l.fieldData, cfg, l.formQuestions, false),
    waDigits: normalizePhone(l.phone),
  });
}

/**
 * Mensagem do WhatsApp (negrito com *). Texto sem emoji aprovado pelo dono em 13/12/2026 e ligado por padrão;
 * LEAD_NOTIFY_TEXT_SEM_EMOJI=0 volta ao texto antigo. O 4º parâmetro força o formato nos testes.
 */
export function buildWhatsappText(
  clientName: string, l: LeadForNotify, cfg: LeadFieldCfg[] = [], plain: boolean = process.env.LEAD_NOTIFY_TEXT_SEM_EMOJI !== "0"
): string {
  return buildLeadText(clientName, l, cfg, plain);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** E-mail no formato antigo com emoji (não muda com a chave do WhatsApp); negrito vira <strong> no HTML. */
export function buildEmail(clientName: string, l: LeadForNotify, cfg: LeadFieldCfg[] = []): { subject: string; text: string; html: string } {
  // Nome do lead logo no começo: é o que aparece na prévia do celular
  const subject = l.name ? `Novo lead: ${l.name} (${l.formName || clientName})` : `Novo lead (${l.formName || clientName})`;
  const wa = buildLeadText(clientName, l, cfg, false);
  const text = wa.replace(/\*([^*\n]+)\*/g, "$1");
  const html =
    `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#222">` +
    wa.split("\n").map((line) => {
      const h = esc(line).replace(/\*([^*]+)\*/g, "<strong>$1</strong>").replace(/(https:\/\/wa\.me\/\d+)/g, '<a href="$1">$1</a>');
      return line ? `<div>${h}</div>` : "<div>&nbsp;</div>";
    }).join("") +
    `</div>`;
  return { subject, text, html };
}

/** Lê Client.leadNotifyFields (JSON) com segurança. */
export function parseFieldCfg(v: unknown): LeadFieldCfg[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x) => x && typeof x === "object" && typeof (x as LeadFieldCfg).key === "string" && (x as LeadFieldCfg).key.trim())
    .slice(0, 50)
    .map((x) => {
      const c = x as LeadFieldCfg;
      return { key: c.key.trim().slice(0, 200), emoji: String(c.emoji ?? "").trim().slice(0, 16), label: String(c.label ?? "").trim().slice(0, 80), hidden: !!c.hidden };
    });
}

/** Separa vários destinos digitados com vírgula, ponto e vírgula ou quebra de linha. */
export function splitList(v: string | null | undefined): string[] {
  return [...new Set(String(v ?? "").split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean))];
}

// ---------------------------------------------------------------------------
// Configuração (app_settings)
// ---------------------------------------------------------------------------

export const WA_KEY = "leadNotify.whatsapp";
export const SMTP_KEY = "leadNotify.smtp";

export interface WhatsappSettings {
  url: string;
  token: string;
}
export interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}
export interface Channels {
  app: boolean;
  whatsapp: boolean;
  email: boolean;
}
export const DEFAULT_CHANNELS: Channels = { app: true, whatsapp: true, email: true };

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function parseWhatsappSettings(v: unknown): WhatsappSettings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { url: str(o.url).replace(/\/+$/, ""), token: str(o.token) };
}
export function parseSmtpSettings(v: unknown): SmtpSettings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const port = Number(o.port);
  return {
    host: str(o.host, 255),
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 587,
    secure: o.secure === true,
    user: str(o.user, 255),
    pass: typeof o.pass === "string" ? o.pass.slice(0, 500) : "",
    from: str(o.from, 255),
  };
}
export function parseChannels(v: unknown): Channels {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return {
    app: o.app === undefined ? true : o.app === true,
    whatsapp: o.whatsapp === undefined ? true : o.whatsapp === true,
    email: o.email === undefined ? true : o.email === true,
  };
}

export async function loadOrgChannels(organizationId: string): Promise<{ whatsapp: WhatsappSettings; smtp: SmtpSettings }> {
  const rows = await prisma.appSetting.findMany({ where: { organizationId, key: { in: [WA_KEY, SMTP_KEY] } } });
  const get = (k: string) => rows.find((r) => r.key === k)?.value;
  return { whatsapp: parseWhatsappSettings(get(WA_KEY)), smtp: parseSmtpSettings(get(SMTP_KEY)) };
}

export const whatsappReady = (w: WhatsappSettings) => !!(w.url && w.token);
/** Com usuário, a senha é obrigatória (sem ela todo envio falha na autenticação). */
export const smtpReady = (s: SmtpSettings) => !!(s.host && (s.from || s.user) && (!s.user || s.pass));

/** Remetente com nome de exibição; se o "De" já vier como "Nome <endereço>", fica como está. */
export function mailFrom(s: SmtpSettings): string | { name: string; address: string } {
  const raw = s.from || s.user;
  return /<[^>]+>\s*$/.test(raw) ? raw : { name: MAIL_FROM_NAME, address: raw };
}

/**
 * Portão de ritmo: cada chamada espera até WA_GAP_MS depois da anterior (chamadas simultâneas saem em fila).
 * Exportado com relógio injetável para o teste.
 */
export function createPacer(gapMs: number, clock: { now: () => number; sleep: (ms: number) => Promise<void> } = {
  now: Date.now,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
}): () => Promise<void> {
  let next = 0;
  let chain: Promise<void> = Promise.resolve();
  return () => {
    const p = chain.then(async () => {
      const w = next - clock.now();
      if (w > 0) await clock.sleep(w);
      next = clock.now() + gapMs;
    });
    chain = p.catch(() => undefined);
    return p;
  };
}
/** Único portão do processo para a EvoGo (despachante automático e reenvio manual). */
export const waPace = createPacer(WA_GAP_MS);

// ---------------------------------------------------------------------------
// Canais
// ---------------------------------------------------------------------------

/**
 * V3.16a: "1" faz o WhatsApp do aviso (despachante e reenvio) virar linhas LEAD_NOTIFY na fila do WhatsApp
 * (leadNotify.outbox.ts) quando a organização tem chip do aviso apontado; sem chip, segue o envio direto de hoje.
 */
export function leadNotifyOutboxEnabled(): boolean {
  return process.env.LEAD_NOTIFY_OUTBOX_ENABLED === "1";
}

/** "1" segura o aviso de lead (WhatsApp e e-mail) fora de 08h-21h (BRT). */
export function leadNotifyHoursEnabled(): boolean {
  return process.env.LEAD_NOTIFY_HOURS_ENABLED === "1";
}

/** notify_error do lead segurado pelo horário. */
export const HOURS_TEXT = "Aguardando o horário de envio (08h às 21h)";

/** Quem manda o envio direto; obrigatório em toda chamada (sendInventory.test.ts confere). */
export type DirectSendKind = "lead" | "report" | "test" | "ops";

/** notify_error do lead segurado inteiro pelo freio. */
export const HELD_TEXT = "segurado pelo freio";

/** Envio segurado pelo freio: nada saiu. Não é sucesso nem falha. */
export class HeldError extends Error {
  constructor(readonly kind: DirectSendKind, readonly why: string) {
    super(`segurado pelo freio: ${why}`);
    this.name = "HeldError";
  }
}

/** "1" liga o freio nos envios diretos à EvoGo (WHATSAPP_SENDS_DISABLED e sendAllowed). */
export function directSendBrakeEnabled(): boolean {
  return process.env.DIRECT_SEND_BRAKE_ENABLED === "1";
}

export interface DirectSendOpts {
  clientId?: string;
  fetch?: typeof fetch;
  allowed?: typeof sendAllowed;
  /** FIX-lead-cliente: conferência final do chamador (dono do lead), logo antes do POST; false = RevokedSendError. */
  authorize?: () => Promise<boolean>;
}

/** O chamador retirou a autorização antes do POST (prova do dono perdida): nada saiu. */
export class RevokedSendError extends Error {
  constructor() {
    super("não enviado: prova do dono perdida antes do envio");
    this.name = "RevokedSendError";
  }
}

/** Motivo para segurar, ou null para enviar. Erro ao ler as chaves segura (falha fechada). */
async function directSendHold(opts: DirectSendOpts): Promise<string | null> {
  if (flag("WHATSAPP_SENDS_DISABLED")) return "envios de WhatsApp desligados (WHATSAPP_SENDS_DISABLED)";
  // Sem cliente (ops, test) vale só sends.all.
  const db: SwitchDb = opts.clientId ? prisma : { appSetting: prisma.appSetting, client: { findUnique: async () => null } };
  try {
    const v = await (opts.allowed ?? sendAllowed)({ channel: "whatsapp", clientId: opts.clientId ?? "" }, db);
    return v.ok ? null : switchHoldText(v.motivo);
  } catch (err) {
    logger.error({ clientId: opts.clientId, err: (err as Error)?.message }, "Freio do envio direto: falha ao ler as chaves");
    return "não deu para ler as chaves de envio";
  }
}

/** Motivo para segurar o aviso de lead do cliente, ou null. Chave desligada: null, sem consulta. */
export async function leadNotifyHold(clientId: string): Promise<string | null> {
  return directSendBrakeEnabled() ? directSendHold({ clientId }) : null;
}

/** POST {url}/send/text na EvoGo (o tipo ops não passa pelo freio); lança com a resposta resumida se falhar, ou HeldError se o freio segurar. */
export async function sendEvoGoText(kind: DirectSendKind, w: WhatsappSettings, number: string, text: string, opts: DirectSendOpts = {}): Promise<void> {
  // Q1 (13/12): o alerta de operação (ops) fica fora do freio.
  if (kind !== "ops" && directSendBrakeEnabled()) {
    const why = await directSendHold(opts);
    if (why) throw new HeldError(kind, why);
  }
  // FIX-lead-cliente (V5-2): última conferência do chamador, depois do freio (consultas nossas) e logo antes do POST
  if (opts.authorize && !(await opts.authorize())) throw new RevokedSendError();
  const r = await (opts.fetch ?? fetch)(`${w.url}/send/text`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: w.token },
    body: JSON.stringify({ number, text }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`EvoGo ${r.status}: ${(await r.text().catch(() => "")).slice(0, 200)}`);
}

/** Estado da instância na EvoGo (GET {url}/instance/status). */
export async function evoGoStatus(w: WhatsappSettings): Promise<{ ok: boolean; detail: string }> {
  try {
    const r = await fetch(`${w.url}/instance/status`, { headers: { apikey: w.token }, signal: AbortSignal.timeout(15_000) });
    const body = (await r.text().catch(() => "")).slice(0, 300);
    if (r.status === 401) return { ok: false, detail: "Token recusado pela EvoGo" };
    if (!r.ok) return { ok: false, detail: `EvoGo respondeu ${r.status}: ${body}` };
    return { ok: true, detail: body };
  } catch (err) {
    return { ok: false, detail: `Sem conexão com a EvoGo: ${(err as Error)?.message}` };
  }
}

const mailers = new Map<string, Transporter>();
export function getMailer(s: SmtpSettings): Transporter {
  const k = JSON.stringify([s.host, s.port, s.secure, s.user, s.pass]);
  let m = mailers.get(k);
  if (!m) {
    m = nodemailer.createTransport({
      host: s.host,
      port: s.port,
      secure: s.secure,
      auth: s.user ? { user: s.user, pass: s.pass } : undefined,
      // Porta 587/25: exige STARTTLS (sem isto, servidor que não anuncia TLS recebe a senha em claro)
      requireTLS: !s.secure,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    mailers.clear();
    mailers.set(k, m);
  }
  return m;
}

export interface ClientCfg {
  id: string;
  name: string;
  tradeName: string | null;
  leadNotifyWhatsapp: string | null;
  leadNotifyEmail: string | null;
}

export interface NotifyResult {
  app: boolean;
  /** held: números segurados pelo freio (HeldError); não é envio nem falha. */
  whatsapp: { sent: number; failed: number; held?: number; skipped: string | null; error?: string;
    /** V3.16a: destinos postos na fila (o resultado volta depois, pelo executor). */
    queued?: number };
  email: { sent: number; failed: number; skipped: string | null; error?: string };
  /** FIX-lead-cliente: a prova do dono caiu no meio; os canais seguintes não saíram. */
  revoked?: boolean;
}

/** Texto do canal não enviado porque a prova do dono caiu no meio do envio. */
export const REVOKED_TEXT = "não enviado: prova do dono perdida no meio do envio (retido pelo roteamento)";

/** Canal pulado, por código. O valor é o texto gravado em `skipped`; quem decide algo compara com estas chaves. */
export const SKIP = {
  CHANNEL_OFF: "canal desligado no formulário",
  NO_PHONE: "cliente sem número",
  NO_EMAIL: "cliente sem e-mail",
  WHATSAPP_OFF: "EvoGo não configurada",
  SMTP_OFF: "SMTP não configurado",
} as const;

/** Envia o aviso de UM lead pelos canais pedidos. Não lança. */
export async function sendLeadNotification(
  client: ClientCfg,
  lead: LeadForNotify,
  opts: {
    channels: Channels; fields: LeadFieldCfg[]; org: { whatsapp: WhatsappSettings; smtp: SmtpSettings }; pace?: () => Promise<void>;
    /** V3.16a: recebe os destinos e o texto no lugar do envio direto (quem chama cria as linhas da fila). */
    outbox?: (phones: string[], text: string, master: AvisoLeadNovoInput) => void;
    /** V3.16b: destinos que o mestre já entregou (a reserva não manda de novo). */
    skipPhones?: string[];
    /**
     * FIX-lead-cliente: conferida logo antes de cada saída (painel, cada WhatsApp, fila, e-mail). Falsa: nada mais
     * sai e o resultado volta com `revoked`.
     */
    authorize?: () => Promise<boolean>;
  }
): Promise<NotifyResult> {
  const clientName = client.tradeName || client.name;
  const { channels, fields, org } = opts;
  const res: NotifyResult = {
    app: false,
    whatsapp: { sent: 0, failed: 0, skipped: null },
    email: { sent: 0, failed: 0, skipped: null },
  };
  const allowed = async () => {
    if (res.revoked) return false;
    if (!opts.authorize || (await opts.authorize())) return true;
    res.revoked = true;
    logger.warn({ tipo: "lead_roteamento", origem: "aviso", leadgen_id: (lead as { id?: string }).id ?? null, cliente_job: client.id, acao: "canal_cancelado_prova_perdida" }, "Aviso de lead: prova do dono perdida no meio do envio, canais seguintes não saem");
    return false;
  };

  if (channels.app && (await allowed())) {
    try {
      const o = [lead.campaignName, lead.adName].filter(Boolean).join(" › ");
      await prisma.operationalNotification.create({
        data: {
          clientId: client.id,
          title: `Novo lead: ${lead.name || lead.phone || lead.email || "sem nome"}`,
          message: [formatPhone(lead.phone), lead.email, lead.formName ? `Formulário: ${lead.formName}` : null, o ? `Origem: ${o}` : null].filter(Boolean).join(" · ") || "Lead do Meta Lead Ads",
          severity: "INFO",
          createdAt: new Date(),
        },
      });
      res.app = true;
    } catch (err) {
      logger.error({ clientId: client.id, err: (err as Error)?.message }, "Aviso de lead: falha ao criar notificação no app");
    }
  }

  const skipPhones = new Set(opts.skipPhones ?? []);
  const phones = splitList(client.leadNotifyWhatsapp).map(normalizePhone).filter((p): p is string => !!p && !skipPhones.has(p));
  if (!channels.whatsapp) res.whatsapp.skipped = SKIP.CHANNEL_OFF;
  else if (!phones.length) res.whatsapp.skipped = SKIP.NO_PHONE;
  else if (!(await allowed())) res.whatsapp.skipped = REVOKED_TEXT;
  else if (opts.outbox) {
    // Mesmo texto do envio direto; quem chama grava as linhas
    opts.outbox(phones, buildWhatsappText(clientName, lead, fields), buildMasterParams(clientName, lead, fields));
    res.whatsapp.queued = phones.length;
  } else if (!whatsappReady(org.whatsapp)) res.whatsapp.skipped = SKIP.WHATSAPP_OFF;
  else {
    const text = buildWhatsappText(clientName, lead, fields);
    for (const p of phones) {
      try {
        await (opts.pace ?? waPace)();
        if (!(await allowed())) {
          res.whatsapp.skipped = REVOKED_TEXT;
          break;
        }
        await sendEvoGoText("lead", org.whatsapp, p, text, { clientId: client.id, authorize: opts.authorize });
        res.whatsapp.sent++;
      } catch (err) {
        if (err instanceof RevokedSendError) {
          res.revoked = true;
          res.whatsapp.skipped = REVOKED_TEXT;
          logger.warn({ tipo: "lead_roteamento", origem: "aviso", leadgen_id: (lead as { id?: string }).id ?? null, cliente_job: client.id, acao: "canal_cancelado_prova_perdida" }, "Aviso de lead: prova do dono perdida antes do POST, canais seguintes não saem");
          break;
        }
        if (err instanceof HeldError) {
          res.whatsapp.held = (res.whatsapp.held ?? 0) + 1;
          logger.warn({ clientId: client.id, why: err.why }, "Aviso de lead: WhatsApp segurado pelo freio");
          continue;
        }
        res.whatsapp.failed++;
        res.whatsapp.error = (err as Error)?.message;
        logger.error({ clientId: client.id, err: res.whatsapp.error }, "Aviso de lead: falha no WhatsApp");
      }
    }
  }

  const emails = splitList(client.leadNotifyEmail).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (!channels.email) res.email.skipped = SKIP.CHANNEL_OFF;
  else if (!emails.length) res.email.skipped = SKIP.NO_EMAIL;
  else if (!smtpReady(org.smtp)) res.email.skipped = SKIP.SMTP_OFF;
  else if (!(await allowed())) res.email.skipped = REVOKED_TEXT;
  else {
    const { subject, text, html } = buildEmail(clientName, lead, fields);
    try {
      const replyTo = lead.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(lead.email.trim()) ? lead.email.trim() : undefined;
      await getMailer(org.smtp).sendMail({ from: mailFrom(org.smtp), replyTo, to: emails.join(", "), subject, text, html });
      res.email.sent = emails.length;
    } catch (err) {
      res.email.failed = emails.length;
      res.email.error = (err as Error)?.message;
      logger.error({ clientId: client.id, err: res.email.error }, "Aviso de lead: falha no e-mail");
    }
  }
  return res;
}

// ---------------------------------------------------------------------------
// Leads e perguntas dos formulários
// ---------------------------------------------------------------------------

export const LEAD_SELECT = {
  clientId: true, id: true, formId: true, name: true, email: true, phone: true, createdTime: true,
  campaignName: true, adsetName: true, adName: true, platform: true, isOrganic: true, fieldData: true,
} as const;

/** Perguntas que aparecem nos últimos leads do formulário. */
export async function formQuestionKeys(clientId: string, formId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ k: string }>>`
    SELECT DISTINCT x->>'name' AS k
    FROM (SELECT field_data FROM ads_leads WHERE client_id = ${clientId} AND form_id = ${formId} AND (${!leadOwnerGuardOn()} OR routing_state = 'OWNED') ORDER BY created_time DESC LIMIT 200) l,
         jsonb_array_elements(CASE WHEN jsonb_typeof(l.field_data) = 'array' THEN l.field_data ELSE '[]'::jsonb END) x
    WHERE x->>'name' IS NOT NULL`;
  return rows.map((r) => r.k).filter((k) => !isContactKey(k));
}

/**
 * Perguntas do formulário (tela do admin), na ordem do formulário. FIX-lead-cliente (V2-3a): vêm da definição do
 * formulário na Graph (`{form}?fields=questions`), nunca de linha de lead: nenhuma resposta real aparece na tela.
 * `sample` é sempre nulo (a tela mostra o exemplo fictício). Sem página/token ou erro da Graph: lista vazia.
 */
export async function formQuestions(
  clientId: string,
  formId: string,
  graph: (clientId: string, pageId: string, formId: string) => Promise<unknown> = async (c, p, f) =>
    (await import("../traffic/traffic.graph.js")).pageGet(c, p, f, { fields: "questions{key,label,type}" }, { interactive: true }),
  pageOf: (clientId: string, formId: string) => Promise<string | null> = async (c, f) =>
    (await prisma.adsLeadForm.findUnique({ where: { clientId_id: { clientId: c, id: f } }, select: { pageId: true } }))?.pageId ?? null,
): Promise<Array<{ key: string; sample: string | null }>> {
  const pageId = await pageOf(clientId, formId);
  if (!pageId) return [];
  const def = (await graph(clientId, pageId, formId).catch(() => null)) as { questions?: Array<{ key?: unknown }> } | null;
  const keys = (Array.isArray(def?.questions) ? def!.questions : []).map((q) => (typeof q?.key === "string" ? q.key : "")).filter((k) => !!k && !isContactKey(k));
  return [...new Set(keys)].map((key) => ({ key, sample: null }));
}

// ---------------------------------------------------------------------------
// Despachante
// ---------------------------------------------------------------------------

/** Estados do aviso (ads_leads.notify_status). */
export type NotifyStatus = "PENDING" | "SENDING" | "RETRY" | "SENT" | "PARTIAL" | "FAILED" | "SKIPPED" | "QUEUED";
/** Estados que o despachante ainda pega (com notified_at nulo e notify_next_at vencido). QUEUED (V3.16a) fica fora: a fila decide. */
export const OPEN_STATUSES: NotifyStatus[] = ["PENDING", "SENDING", "RETRY"];

export const pendingWhere = (now: Date) => ({
  notifiedAt: null,
  notifyStatus: { in: OPEN_STATUSES },
  OR: [{ notifyNextAt: null }, { notifyNextAt: { lte: now } }],
});

/** Pulos que são escolha de configuração do cliente/formulário: não viram nota na tela. */
const QUIET_SKIPS = new Set<string>([SKIP.CHANNEL_OFF, SKIP.NO_PHONE, SKIP.NO_EMAIL]);
const hours = (ms: number) => Math.round(ms / 3600_000);

/**
 * Início da contagem do limite de 6 h. Com o horário ligado a noite não conta: fora da janela não há
 * início (null) e dentro dela a contagem começa no maior entre o sync e as 08:00 do dia.
 */
function waitStart(syncedAt: Date, now: number, hoursOn: boolean): number | null {
  if (!hoursOn) return syncedAt.getTime();
  if (!isWithinSendingHours(new Date(now))) return null;
  let open = nextSendingWindow(new Date(now)).getTime() - 5 * 60_000;
  if (open > now) open -= 24 * 3600_000;
  return Math.max(syncedAt.getTime(), open);
}

/**
 * Motivo para NÃO avisar o lead (marca como SKIPPED). null = avisar.
 * `error` vai para notify_error e para o log; null nos casos de aviso desligado (silencioso, como antes).
 * `hoursOn`: LEAD_NOTIFY_HOURS_ENABLED (a espera da noite não descarta o lead).
 */
export function notifySkip(
  p: { clientEnabled: boolean; formEnabled: boolean; createdTime: Date; syncedAt: Date; releasedAt?: Date | null },
  now: number,
  hoursOn = false,
  /** V3.16b: teto de idade (padrão MAX_AGE_MS; a reserva do mestre usa RESERVA_MAX_AGE_MS). */
  maxAgeMs = MAX_AGE_MS
): { error: string | null; expired?: true } | null {
  if (!p.clientEnabled || !p.formEnabled) return { error: null };
  // FIX-lead-cliente: lead retido pelo roteamento e liberado depois (routing_released_at) não é "antigo" pela demora
  // da prova; a espera conta a partir da liberação.
  const released = p.releasedAt && p.releasedAt.getTime() > p.syncedAt.getTime() ? p.releasedAt : null;
  const lag = p.syncedAt.getTime() - p.createdTime.getTime();
  if (!p.releasedAt && lag > MAX_LAG_MS) return { error: `Não avisado: lead antigo (chegou ao sistema ${hours(lag)} h depois de criado no Meta)` };
  const start = waitStart(released ?? p.syncedAt, now, hoursOn);
  const wait = start == null ? 0 : now - start;
  if (wait > maxAgeMs) return { error: `Não avisado: ficou ${hours(wait)} h na fila sem envio`, expired: true };
  return null;
}

export interface NotifyOutcome {
  status: NotifyStatus;
  error: string | null;
  /** true = grava notified_at (tratado). */
  done: boolean;
  /** RETRY: espera até a próxima tentativa. */
  retryInMs: number | null;
}

/** Decide o estado depois de uma tentativa. Conta só os canais externos (WhatsApp, e-mail). */
export function notifyOutcome(r: NotifyResult, attempt: number): NotifyOutcome {
  const fails: string[] = [];
  const notes: string[] = [];
  const ch = [["WhatsApp", r.whatsapp], ["E-mail", r.email]] as const;
  for (const [name, c] of ch) {
    if (c.failed) {
      const parcial = c.sent ? ` (${c.failed} de ${c.sent + c.failed} destinos)` : "";
      fails.push(`${name} falhou: ${c.error || "erro desconhecido"}${parcial}`);
    } else if (c.skipped && !QUIET_SKIPS.has(c.skipped)) {
      notes.push(`${name} não enviado: ${c.skipped}`);
    } else if ("held" in c && c.held) {
      notes.push(`${name} não enviado: ${HELD_TEXT}`);
    }
  }
  const error = [...fails, ...notes].join(" · ").slice(0, 500) || null;
  if (!fails.length) return { status: "SENT", error, done: true, retryInMs: null };
  if (r.whatsapp.sent + r.email.sent > 0) return { status: "PARTIAL", error, done: true, retryInMs: null };
  if (attempt < MAX_ATTEMPTS) {
    return { status: "RETRY", error, done: false, retryInMs: RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length) - 1] };
  }
  return { status: "FAILED", error, done: false, retryInMs: null };
}

/** Colunas gravadas depois de uma tentativa. */
export function outcomeData(o: NotifyOutcome, now: number) {
  return {
    notifyStatus: o.status,
    notifyError: o.error,
    notifyNextAt: o.retryInMs != null ? new Date(now + o.retryInMs) : null,
    ...(o.done ? { notifiedAt: new Date(now) } : {}),
  };
}

/** Estado do roteamento (FIX-lead-cliente): só OWNED é avisado. */
export const ROUTE_SELECT = { routingState: true, routingReleasedAt: true, routingVersion: true } as const;

/**
 * FIX-lead-cliente r4: condição de "a prova lida ainda vale" (estado OWNED e a mesma versão). Qualquer retirada ou
 * reavaliação sobe a versão; a reserva/envio com esta condição não pega a linha que perdeu a prova depois da leitura.
 */
export function ownedAsRead(l: { routingVersion?: bigint | number | null }): Record<string, unknown> {
  if (!leadOwnerGuardOn()) return {};
  return { routingState: "OWNED", ...(l.routingVersion != null ? { routingVersion: l.routingVersion } : {}) };
}

/** Confere, na linha reservada, que a prova lida ainda vale (logo antes do envio). */
export async function stillOwned(db: { adsLead: { findMany: Fn } }, l: { clientId: string; id: string; routingVersion?: bigint | number | null }, extra: Record<string, unknown> = {}): Promise<boolean> {
  if (!leadOwnerGuardOn()) return true;
  const r = (await db.adsLead.findMany({ where: { clientId: l.clientId, id: l.id, ...ownedAsRead(l), ...extra }, select: { id: true }, take: 1 })) as unknown[];
  return r.length > 0;
}

/** Marca do reenvio depois da retenção pelo roteamento (notify_channels.roteamento.tag): sourceId novo na fila. */
export function routingRetryTag(channels: unknown): string | null {
  const t = (channels as { roteamento?: { tag?: unknown } } | null)?.roteamento?.tag;
  return typeof t === "string" && /^rot[a-z0-9]{1,16}$/.test(t) ? t : null;
}

/**
 * FIX-lead-cliente (R3 + rodada 3): conferência na hora do envio da fila (whatsapp_outbox, sourceType LEAD_NOTIFY,
 * texto e número mestre). Lê só o estado persistido do lead (uma leitura por linha, sem roteador): OWNED segue;
 * qualquer outro (nulo, outro dono, quarentena) cancela a linha com a marca do roteamento e devolve o lead à fila
 * do aviso (PENDING, com marca nova de reenvio), onde fica retido até virar OWNED. Nada fica FAILED por retenção.
 * sourceId = id do lead, ou "<lead>#r<marca>". Devolve o motivo para cancelar a linha, ou null.
 */
/**
 * V7-3: condição de escrita na geração lida (notify_channels.whatsapp.sourceId). Gravação antiga sem sourceId: sem
 * condição (como antes).
 */
export function generationWhere(corrente: unknown): Record<string, unknown> {
  return typeof corrente === "string" ? { notifyChannels: { path: ["whatsapp", "sourceId"], equals: corrente } } : {};
}
const currentSourceId = (channels: unknown): string | null => {
  const w = (channels as { whatsapp?: { sourceId?: unknown } } | null)?.whatsapp;
  return typeof w?.sourceId === "string" ? w.sourceId : null;
};

/**
 * V7-2: sourceId da reserva do mestre, um por geração do mestre: "<lead>#rmestre" para o mestre do 1º aviso e
 * "<lead>#rmestre-<marca>" para o mestre de uma geração reaberta ("<lead>#r<marca>"). A chave única segue impedindo
 * duas reservas da mesma geração para o mesmo destino; a reserva de uma geração nova não esbarra na linha (cancelada)
 * da reserva anterior.
 */
export function reserveSourceId(leadId: string, channels: unknown): string {
  const gen = currentSourceId(channels);
  const tag = gen && gen.startsWith(`${leadId}#r`) ? gen.slice(leadId.length + 2).replace(/[^a-z0-9]/gi, "").slice(0, 32) : "";
  return tag ? `${leadId}#r${MASTER_FALLBACK_TAG}-${tag}` : `${leadId}#r${MASTER_FALLBACK_TAG}`;
}

export const GENERATION_TEXT = "aviso substituído por um envio mais novo deste lead";

/**
 * V6-3: a linha da fila é de uma geração antiga do aviso? Corrente = notify_channels.whatsapp.sourceId gravado junto
 * com as linhas (queueLeadNotify). Lead reaberto pelo roteamento (marca roteamento, sem envio na fila) não tem
 * geração corrente: toda linha aberta dele é antiga.
 */
export function staleGeneration(channels: unknown, sourceId: string): boolean {
  const cur = (channels as { whatsapp?: { sourceId?: unknown } } | null)?.whatsapp?.sourceId;
  if (typeof cur === "string") return cur !== sourceId;
  return routingRetryTag(channels) !== null;
}

export async function queuedLeadOwnerHold(
  clientId: string,
  sourceId: string,
  db: { adsLead: { findUnique: Fn; updateMany: Fn } } = prisma as never,
  now = Date.now(),
): Promise<string | null> {
  if (!leadOwnerGuardOn()) return null;
  const i = sourceId.indexOf("#");
  const leadId = i < 0 ? sourceId : sourceId.slice(0, i);
  const l = await db.adsLead.findUnique({ where: { clientId_id: { clientId, id: leadId } }, select: { id: true, routingState: true, notifyStatus: true, notifyChannels: true } });
  if (!l) return "não enviado: lead do aviso não encontrado";
  // V6-3: só a geração corrente do aviso sai. Linha de envio substituído (o lead foi reaberto pelo roteamento ou já
  // tem outro sourceId na fila) é cancelada sem mexer no lead: o destino segue só na geração nova.
  if (staleGeneration(l.notifyChannels, sourceId)) {
    logger.warn({ tipo: "lead_roteamento", origem: "fila", leadgen_id: leadId, cliente_job: clientId, sourceId, acao: "fila_cancelada_geracao_antiga" }, "Aviso na fila de geração antiga: cancelado");
    return `não enviado: ${GENERATION_TEXT}`;
  }
  if (isReleased(l.routingState)) return null;
  // O aviso em andamento volta para o despachante (retido lá até a prova); as outras linhas do mesmo envio também
  // caem aqui e são canceladas. Só o envio em QUEUED volta: o lead já fechado não é reaberto.
  // V7-3: só reabre a geração desta linha (um reenvio que confirmou depois da leitura não é apagado)
  await db.adsLead.updateMany({
    where: { clientId, id: leadId, notifyStatus: "QUEUED", ...generationWhere(currentSourceId(l.notifyChannels)) },
    data: { notifyStatus: "PENDING", notifiedAt: null, notifyNextAt: null, notifyAttempts: 0, notifyError: null, notifyChannels: { roteamento: { tag: `rot${now.toString(36)}` } } },
  });
  logger.warn({ tipo: "lead_roteamento", origem: "fila", leadgen_id: leadId, cliente_job: clientId, estado: l.routingState ?? null, acao: "fila_cancelada_lead_retido" }, "Aviso na fila de lead sem prova de dono: cancelado, lead retido");
  return `não enviado: ${ROUTING_MARK} (${l.routingState === "BLOCKED_OTHER_OWNER" ? "o anúncio do lead pertence a outro cliente" : l.routingState === "QUARANTINED" ? "lead em quarentena" : "dono ainda não provado"})`;
}

const DISPATCH_SELECT = { ...LEAD_SELECT, ...ROUTE_SELECT, syncedAt: true, notifyAttempts: true, notifyChannels: true } as const;

type Fn = (args: any) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** O pedaço do Prisma que o despachante usa (os testes passam um falso, sem banco). */
export interface DispatchDb {
  adsLead: { findMany: Fn; updateMany: Fn };
  client: { findMany: Fn };
  adsLeadForm: { findMany: Fn };
  leadNotifyForm: { findMany: Fn };
}
export interface DispatchDeps {
  db: DispatchDb;
  send: typeof sendLeadNotification;
  loadOrg: typeof loadOrgChannels;
  questionKeys: typeof formQuestionKeys;
  now: () => number;
  /**
   * Web Push do lead (preferência de cada usuário, independente do aviso WhatsApp/e-mail do cliente).
   * Disparado 1x por lead: na 1ª tentativa de envio ou quando o lead é pulado só por aviso do cliente
   * desligado. Lead antigo (regra de 6 h / 48 h) ou formulário desativado não gera push. Opcional nos testes.
   */
  push?: (p: LeadPushInput) => Promise<void>;
  /** Freio do cliente (padrão: leadNotifyHold). */
  hold?: (clientId: string) => Promise<string | null>;
  /** Horário 08h-21h ligado (padrão: leadNotifyHoursEnabled). */
  hours?: () => boolean;
  /** V3.16a: aviso pela fila ligado (padrão: leadNotifyOutboxEnabled). */
  outboxOn?: () => boolean;
  /** V3.16a: chip do aviso do cliente, ou null (padrão: resolveOutboxChip). */
  outboxChip?: (organizationId: string, clientId: string) => Promise<string | null>;
  /** V3.16a: lead QUEUED e linhas na mesma transação (padrão: queueLeadNotify). */
  queueLead?: (i: import("./leadNotify.outbox.js").QueueLeadInput) => Promise<boolean>;
  /** V3.16b: aviso pelo número mestre ligado (padrão: leadNotifyMasterOn, com as dependentes). */
  masterOn?: () => boolean;
  /** V3.16b: põe o aviso na fila pelo mestre (padrão: queueLeadNotifyMaster). */
  queueMaster?: (i: import("./leadNotify.outbox.js").QueueMasterInput) => Promise<{ ok: true } | { ok: false; motivo: string; lost?: boolean }>;
  /** V3.16b: destinos que o mestre já entregou (padrão: masterSentPhones). */
  masterSent?: (clientId: string, leadId: string) => Promise<string[]>;
  /** FIX-lead-cliente (V5-6): destinos que já receberam o aviso do lead (aviso reaberto pelo roteamento). */
  leadSent?: (clientId: string, leadId: string) => Promise<string[]>;
}
/** Importação tardia: leadNotify.outbox.ts importa este arquivo. */
const outboxMod = () => import("./leadNotify.outbox.js");
const defaultDeps = (): DispatchDeps => ({ db: prisma, send: sendLeadNotification, loadOrg: loadOrgChannels, questionKeys: formQuestionKeys, now: Date.now, push: pushNewLead, hold: leadNotifyHold, hours: leadNotifyHoursEnabled });

/** Espera do lead segurado pelo freio até o próximo ciclo. */
export const HELD_RETRY_MS = 60_000;

/**
 * Leads que já tiveram push e aviso no painel. O lead segurado não soma tentativa, então "1ª tentativa"
 * se repetiria a cada ciclo. Em memória até a 0.12c: um reinício pode repetir uma vez.
 */
const pushed = new Set<string>();
const paneled = new Set<string>();
const ONCE_MAX = 5_000;
function firstTime(set: Set<string>, key: string): boolean {
  if (set.has(key)) return false;
  if (set.size >= ONCE_MAX) set.delete(set.values().next().value!);
  set.add(key);
  return true;
}
function forget(key: string): void {
  pushed.delete(key);
  paneled.delete(key);
}

/** Dispara o push sem esperar nem lançar (o despachante segue para os canais externos). */
function firePush(deps: DispatchDeps, c: ClientRow, l: PendingLead, formName: string | null): void {
  if (!deps.push) return;
  try {
    // V6-6: a conferência do dono vai junto e roda logo antes de cada entrega ao transporte (depois de todas as
    // consultas do push); recusou = nenhuma cópia com o nome do lead sai
    const authorize = () => stillOwned(deps.db, l);
    void deps.push({ clientId: c.id, organizationId: c.organizationId, clientName: c.tradeName || c.name, leadId: l.id, leadName: l.name, formName, authorize }).catch((err) =>
      logger.error({ clientId: c.id, leadId: l.id, err: (err as Error)?.message }, "Aviso de lead: falha no push"));
  } catch (err) {
    logger.error({ clientId: c.id, leadId: l.id, err: (err as Error)?.message }, "Aviso de lead: falha no push");
  }
}

interface PendingLead {
  clientId: string; id: string; formId: string; name: string | null; email: string | null; phone: string | null; createdTime: Date;
  campaignName: string | null; adsetName: string | null; adName: string | null; platform: string | null; isOrganic: boolean; fieldData: unknown;
  syncedAt: Date; notifyAttempts: number; notifyChannels?: unknown;
  routingState?: string | null; routingReleasedAt?: Date | null; routingVersion?: bigint | number | null;
}
interface ClientRow extends ClientCfg { organizationId: string; leadNotifyEnabled: boolean }

/**
 * Campos do log do aviso. O redact do logger remove qualquer chave `email` (PII); aqui `email` é o
 * objeto de status do canal ({sent, failed, skipped, error}), sem PII. Vai como `mail` para não sumir.
 * O `whatsapp` (também status) passa: o redact só mascara `whatsapp.number|phone|to`.
 */
export function avisoLogFields<T extends Record<string, unknown>>(base: T, r: NotifyResult): T & { app: boolean; whatsapp: NotifyResult["whatsapp"]; mail: NotifyResult["email"] } {
  const { email, ...rest } = r;
  return { ...base, ...rest, mail: email };
}

/**
 * Com a chave do freio, o lead segurado volta com notify_next_at e vai para o fim da fila: lead novo (nulo)
 * e lead que venceu antes entram primeiro, senão um cliente pausado com mais de BATCH leads trava os outros.
 */
const pendingOrder = () =>
  directSendBrakeEnabled() ? [{ notifyNextAt: { sort: "asc", nulls: "first" } }, { createdTime: "asc" }] as const : { createdTime: "asc" } as const;

export interface DispatchStats { sent: number; partial: number; retry: number; failed: number; skipped: number; held: number;
  /** Leads marcados SKIPPED pelo limite de 6 h na fila neste ciclo (já entram em `skipped`). */
  expired: number;
  /** V3.16a: leads postos na fila do WhatsApp neste ciclo (só aparece com a chave ligada). */
  queued?: number }

export async function runLeadNotifyOnce(deps: DispatchDeps = defaultDeps()): Promise<DispatchStats> {
  const { db } = deps;
  const stats: DispatchStats = { sent: 0, partial: 0, retry: 0, failed: 0, skipped: 0, held: 0, expired: 0 };
  // FIX-lead-cliente: só lead com prova de dono (OWNED). O retido fica PENDING (nada é marcado) até a prova.
  const pending: PendingLead[] = await db.adsLead.findMany({
    where: { ...pendingWhere(new Date(deps.now())), ...ownedWhere() },
    orderBy: pendingOrder(),
    take: BATCH,
    select: DISPATCH_SELECT,
  });
  if (!pending.length) return stats;

  // Leituras de configuração antes de qualquer reserva: se falharem, o ciclo inteiro fica para o próximo minuto.
  const clientIds = [...new Set(pending.map((l) => l.clientId))];
  const clients = new Map<string, ClientRow>(
    ((await db.client.findMany({
      where: { id: { in: clientIds } },
      select: { id: true, organizationId: true, name: true, tradeName: true, leadNotifyEnabled: true, leadNotifyWhatsapp: true, leadNotifyEmail: true },
    })) as ClientRow[]).map((c) => [c.id, c])
  );
  const formKeys = pending.map((l) => ({ clientId: l.clientId, id: l.formId }));
  const forms = new Map<string, string>(
    ((await db.adsLeadForm.findMany({ where: { OR: formKeys }, select: { clientId: true, id: true, name: true } })) as Array<{ clientId: string; id: string; name: string }>)
      .map((f) => [`${f.clientId}:${f.id}`, f.name])
  );
  const formCfg = new Map<string, { enabled: boolean; channels: unknown; fields: unknown }>(
    ((await db.leadNotifyForm.findMany({ where: { OR: formKeys.map((f) => ({ clientId: f.clientId, formId: f.id })) } })) as Array<{ clientId: string; formId: string; enabled: boolean; channels: unknown; fields: unknown }>)
      .map((f) => [`${f.clientId}:${f.formId}`, f])
  );

  const formQs = new Map<string, string[]>();
  // Freio lido uma vez por cliente no ciclo. Erro ao ler conta como segurado.
  const holds = new Map<string, Promise<string | null>>();
  const holdOf = (id: string) => {
    if (!holds.has(id)) holds.set(id, (deps.hold ?? leadNotifyHold)(id).catch((err) => `falha ao ler o freio: ${(err as Error)?.message}`));
    return holds.get(id)!;
  };
  const orgs = new Map<string, Awaited<ReturnType<typeof loadOrgChannels>>>();
  const hoursOn = (deps.hours ?? leadNotifyHoursEnabled)();
  const outboxOn = (deps.outboxOn ?? leadNotifyOutboxEnabled)();
  const masterOn = (deps.masterOn ?? leadNotifyMasterOn)();
  const chips = new Map<string, Promise<string | null>>();
  const chipOf = (c: ClientRow) => {
    if (!chips.has(c.id)) chips.set(c.id, deps.outboxChip ? deps.outboxChip(c.organizationId, c.id) : outboxMod().then((m) => m.resolveOutboxChip(c.organizationId, c.id)));
    return chips.get(c.id)!;
  };
  for (const [i, l] of pending.entries()) {
    // Desligando: o lead não reservado segue pendente para o próximo contêiner
    if (stopClaiming()) {
      logger.info({ restantes: pending.length - i }, "Desligando: aviso de lead parou de pegar envio novo");
      break;
    }
    const now = deps.now();
    const c = clients.get(l.clientId);
    const fk = `${l.clientId}:${l.formId}`;
    const lk = `${l.clientId}:${l.id}`;
    const fc = formCfg.get(fk);
    // Mesma condição da busca + tentativas iguais às lidas: outra réplica que já pegou → count 0 → pula
    // FIX-lead-cliente r4: e com a prova lida (OWNED na mesma versão): linha retida depois da leitura não é reservada
    const mine = { clientId: l.clientId, id: l.id, notifyAttempts: l.notifyAttempts, ...pendingWhere(new Date(now)), ...ownedAsRead(l) };

    // FIX-lead-cliente: conferência de novo na linha lida (a consulta já filtra OWNED): sem prova, não sai nem push
    if (!isReleased(l.routingState)) continue;

    // V3.16b: lead na volta da reserva (o mestre não entregou) não é descartado por idade nem por tentativas
    const reserva = inFallback(l.notifyChannels);
    // (com teto próprio de 24 h: passado ele, SKIPPED com o motivo de idade de hoje)
    const skip = notifySkip({ clientEnabled: !!c?.leadNotifyEnabled, formEnabled: fc?.enabled ?? true, createdTime: l.createdTime, syncedAt: l.syncedAt, releasedAt: l.routingReleasedAt }, now, hoursOn, reserva ? RESERVA_MAX_AGE_MS : MAX_AGE_MS);
    if (skip || !c) {
      const r = await db.adsLead.updateMany({
        where: mine,
        data: { notifiedAt: new Date(now), notifyStatus: "SKIPPED", notifyError: skip?.error ?? null, notifyNextAt: null },
      });
      if (r.count) {
        stats.skipped++;
        if (skip?.expired) stats.expired++;
        forget(lk);
        // Só o aviso do cliente desligado: o push (preferência do usuário) sai mesmo assim, se o lead é recente
        if (c && !c.leadNotifyEnabled && (fc?.enabled ?? true) && !notifySkip({ clientEnabled: true, formEnabled: true, createdTime: l.createdTime, syncedAt: l.syncedAt, releasedAt: l.routingReleasedAt }, now)) {
          firePush(deps, c, l, forms.get(fk) ?? null);
        }
        if (skip?.error) logger.warn({ clientId: l.clientId, leadId: l.id, createdTime: l.createdTime, syncedAt: l.syncedAt, motivo: skip.error }, "Aviso de lead descartado");
      }
      continue;
    }

    // Aluguel venceu depois da última tentativa (reinício no meio do envio): encerra sem mandar de novo
    if (l.notifyAttempts >= (reserva ? MAX_ATTEMPTS + RESERVA_EXTRA_ATTEMPTS : MAX_ATTEMPTS)) {
      const r = await db.adsLead.updateMany({
        where: mine,
        data: { notifyStatus: "FAILED", notifyNextAt: null, notifyError: "Envio interrompido (reinício do servidor) na última tentativa" },
      });
      if (r.count) {
        stats.failed++;
        logger.error({ clientId: c.id, leadId: l.id }, "Aviso de lead: tentativas esgotadas");
      }
      continue;
    }

    const lease = new Date(now + LEASE_MS);
    const claimed = await db.adsLead.updateMany({
      where: mine,
      data: { notifyStatus: "SENDING", notifyNextAt: lease, notifyAttempts: { increment: 1 } },
    });
    if (!claimed.count) continue;
    const attempt = l.notifyAttempts + 1;
    // FIX-lead-cliente r4: retida entre a reserva e o envio: devolve a reserva sem gastar tentativa e não envia nada
    // FIX-lead-cliente: autorização vigente (OWNED na versão lida, reserva ainda nossa); conferida antes de cada canal
    const authorize = () => stillOwned(db, l, { notifyNextAt: lease });
    const lostProof = async (checked = false) => {
      if (!checked && (await authorize())) return false;
      await db.adsLead.updateMany({
        where: { clientId: l.clientId, id: l.id, notifyNextAt: lease },
        data: { notifyStatus: "PENDING", notifyAttempts: l.notifyAttempts, notifyNextAt: null, notifyError: `${ROUTING_MARK}: prova perdida antes do envio` },
      });
      stats.held++;
      logger.warn({ tipo: "lead_roteamento", origem: "aviso", leadgen_id: l.id, cliente_job: l.clientId, acao: "envio_cancelado_prova_perdida" }, "Aviso de lead: prova do dono perdida antes do envio, nada enviado");
      return true;
    };
    if (await lostProof()) continue;
    // Push na 1ª tentativa só (as seguintes refazem apenas WhatsApp/e-mail)
    if (attempt === 1 && firstTime(pushed, lk)) firePush(deps, c, l, forms.get(fk) ?? null);

    // Freio: segura o lead inteiro (nenhum canal), sem gastar tentativa
    const why = await holdOf(c.id);
    if (why) {
      await holdLead(db, l, lease, new Date(deps.now() + HELD_RETRY_MS), HELD_TEXT);
      stats.held++;
      logger.warn({ clientId: c.id, leadId: l.id, why }, "Aviso de lead segurado pelo freio");
      continue;
    }
    // Fora de 08h-21h: volta às 08:05, sem gastar tentativa
    if (hoursOn && !isWithinSendingHours(new Date(now))) {
      await holdLead(db, l, lease, nextSendingWindow(new Date(now)), HOURS_TEXT);
      stats.held++;
      logger.info({ clientId: c.id, leadId: l.id }, "Aviso de lead segurado até o horário de envio");
      continue;
    }

    let outcome: NotifyOutcome;
    try {
      if (!formQs.has(fk)) formQs.set(fk, await deps.questionKeys(l.clientId, l.formId).catch(() => []));
      if (!orgs.has(c.organizationId)) orgs.set(c.organizationId, await deps.loadOrg(c.organizationId));
      const channels = parseChannels(fc?.channels);
      // O aviso no painel sai só na 1ª tentativa (nas seguintes, só os canais externos são refeitos)
      const app = channels.app && attempt === 1 && firstTime(paneled, lk);
      // V3.16a: com a chave e chip do aviso, o WhatsApp vira linhas da fila
      const chip = outboxOn ? await chipOf(c) : null;
      // V3.16b: volta da reserva (o mestre não entregou): só WhatsApp, só os destinos que faltam, nunca o mestre de novo
      // (vale mesmo com a chave desligada depois: lead já em reserva não repete e-mail nem painel)
      const fallback = reserva;
      // FIX-lead-cliente: lead devolvido pela fila por retenção do roteamento sai com sourceId novo (as linhas antigas foram canceladas)
      const rtag = routingRetryTag(l.notifyChannels);
      const useMaster = masterOn && !fallback;
      // V5-6/V6-2: aviso reaberto (roteamento ou reserva do mestre) não repete destino que já recebeu em QUALQUER
      // geração do lead (sourceId do lead ou "<lead>#..."), inclusive a reserva depois de uma reabertura
      // (masterSentPhones cobre todas as gerações e qualquer via desde V6-2)
      const skipPhones = fallback
        ? await (deps.masterSent ?? (async (cid: string, lid: string) => (await outboxMod()).masterSentPhones(cid, lid)))(l.clientId, l.id)
        : rtag
          ? await (deps.leadSent ?? (async (cid: string, lid: string) => (await outboxMod()).leadSentPhones(cid, lid)))(l.clientId, l.id)
          : undefined;
      let plan: { phones: string[]; text: string; master: AvisoLeadNovoInput } | null = null;
      const leadIn = { ...l, formName: forms.get(fk) ?? null, formQuestions: formQs.get(fk) };
      const fields = parseFieldCfg(fc?.fields);
      // FIX-lead-cliente r4: ponto final do envio: a prova lida ainda vale (senão devolve a reserva e não envia)
      if (await lostProof()) continue;
      let r = await deps.send(
        c,
        leadIn,
        {
          channels: fallback ? { app: false, whatsapp: channels.whatsapp, email: false } : { ...channels, app }, fields, org: orgs.get(c.organizationId)!,
          ...(chip || useMaster ? { outbox: (phones: string[], text: string, master: AvisoLeadNovoInput) => { plan = { phones, text, master }; } } : {}),
          ...(skipPhones ? { skipPhones } : {}),
          authorize,
        }
      );
      // FIX-lead-cliente: prova caiu antes de qualquer canal sair: devolve a reserva sem gastar tentativa
      if (r.revoked && !r.app && !r.whatsapp.sent && !r.whatsapp.failed && !r.email.sent && !r.email.failed && !plan) {
        await lostProof(true);
        continue;
      }
      // Na reserva, o e-mail é o do 1º envio (não sai de novo)
      if (fallback) r = { ...r, email: { ...previousEmail(l.notifyChannels), skipped: null } };
      const queued = plan as { phones: string[]; text: string; master: AvisoLeadNovoInput } | null;
      const mailOnly = () => notifyOutcome({ ...r, whatsapp: { sent: 0, failed: 0, skipped: null } }, attempt);
      if (useMaster && queued && queued.phones.length) {
        const m = await (deps.queueMaster ?? (async (x: import("./leadNotify.outbox.js").QueueMasterInput) => (await outboxMod()).queueLeadNotifyMaster(x)))({
          clientId: l.clientId, organizationId: c.organizationId, leadId: l.id, sourceId: rtag ? `${l.id}#r${rtag}` : l.id, phones: queued.phones, params: queued.master,
          guard: { notifyNextAt: lease }, email: r.email, note: mailOnly().error, now: new Date(deps.now()),
        });
        if (m.ok) {
          stats.queued = (stats.queued ?? 0) + 1;
          forget(lk);
          logger.info(avisoLogFields({ clientId: c.id, leadId: l.id, tentativa: attempt, status: "QUEUED", via: "mestre" }, r), "Aviso de novo lead: na fila do número mestre");
          continue;
        }
        if (m.lost) continue;
        // Recusa do mestre antes de gravar: segue pelo caminho de hoje neste mesmo ciclo (nada foi gravado no mestre)
        logger.warn({ clientId: c.id, leadId: l.id, motivo: m.motivo }, "Aviso de novo lead: número mestre recusou, segue pelo caminho de hoje");
      }
      if (chip && queued && queued.phones.length) {
        const ok = await (deps.queueLead ?? (async (x: import("./leadNotify.outbox.js").QueueLeadInput) => (await outboxMod()).queueLeadNotify(x)))({
          clientId: l.clientId, leadId: l.id, sourceId: fallback ? reserveSourceId(l.id, l.notifyChannels) : rtag ? `${l.id}#r${rtag}` : l.id, instanceKey: chip, phones: queued.phones, text: queued.text,
          guard: { notifyNextAt: lease }, email: r.email, note: mailOnly().error, now: new Date(deps.now()), ...(fallback ? { fallback: true } : {}),
        });
        if (ok) {
          stats.queued = (stats.queued ?? 0) + 1;
          forget(lk);
          logger.info(avisoLogFields({ clientId: c.id, leadId: l.id, tentativa: attempt, status: "QUEUED" }, r), "Aviso de novo lead: na fila do WhatsApp");
        }
        continue;
      }
      if (queued && queued.phones.length) {
        // Mestre recusou e não há chip do aviso: WhatsApp direto de hoje, só ele (e-mail e painel já resolvidos acima)
        const w = await deps.send(c, leadIn, { channels: { app: false, whatsapp: true, email: false }, fields, org: orgs.get(c.organizationId)!, ...(skipPhones ? { skipPhones } : {}), authorize });
        r = { ...r, whatsapp: w.whatsapp };
      }
      // Freio ligou no meio do envio e nada saiu: segura o lead inteiro (com algo enviado, fecha com a nota)
      if (r.whatsapp.held && !r.whatsapp.sent && !r.whatsapp.failed && !r.email.sent && !r.email.failed) {
        await holdLead(db, l, lease, new Date(deps.now() + HELD_RETRY_MS), HELD_TEXT);
        stats.held++;
        logger.warn({ clientId: c.id, leadId: l.id }, "Aviso de lead segurado pelo freio no envio");
        continue;
      }
      // V3.16b: o que o mestre já entregou conta no resultado (mestre entregou A e a reserva de B falhou = PARCIAL)
      if ((fallback || rtag) && skipPhones?.length) r = { ...r, whatsapp: { ...r.whatsapp, sent: r.whatsapp.sent + skipPhones.length } };
      outcome = notifyOutcome(r, attempt);
      const log = avisoLogFields({ clientId: c.id, leadId: l.id, tentativa: attempt, status: outcome.status }, r);
      if (outcome.status === "RETRY" || outcome.status === "FAILED") logger.error(log, "Aviso de novo lead: falhou");
      else if (outcome.status === "PARTIAL") logger.warn(log, "Aviso de novo lead: parcial");
      else logger.info(log, "Aviso de novo lead");
    } catch (err) {
      const msg = `Erro interno: ${(err as Error)?.message ?? err}`.slice(0, 500);
      outcome = notifyOutcome({ app: false, whatsapp: { sent: 0, failed: 1, skipped: null, error: msg }, email: { sent: 0, failed: 0, skipped: null } }, attempt);
      outcome = { ...outcome, error: msg };
      logger.error({ clientId: c.id, leadId: l.id, tentativa: attempt, err: msg }, "Aviso de novo lead: erro antes do envio");
    }
    stats[outcome.status === "SENT" ? "sent" : outcome.status === "PARTIAL" ? "partial" : outcome.status === "RETRY" ? "retry" : "failed"]++;
    if (outcome.status !== "RETRY") forget(lk);
    // Só grava se o aluguel ainda for deste ciclo
    await db.adsLead.updateMany({ where: { clientId: l.clientId, id: l.id, notifyNextAt: lease }, data: outcomeData(outcome, deps.now()) });
  }
  return stats;
}

/** Devolve o lead alugado à fila sem gastar a tentativa do aluguel. Só se o aluguel ainda for deste ciclo. */
async function holdLead(db: DispatchDb, l: PendingLead, lease: Date, nextAt: Date, error: string): Promise<void> {
  await db.adsLead.updateMany({
    where: { clientId: l.clientId, id: l.id, notifyNextAt: lease },
    data: { notifyStatus: "RETRY", notifyAttempts: l.notifyAttempts, notifyNextAt: nextAt, notifyError: error },
  });
}

/** D25 provisória: alerta à agência do lead descartado depois de 6 h na fila. */
const expiredAlertEnabled = () => process.env.LEAD_NOTIFY_EXPIRED_ALERT_ENABLED === "1";

/** Alertas ao operador de um ciclo. Sem dados de lead no texto. */
export function alertasDoCiclo(stats: DispatchStats, o: { expiradoLigado: boolean }): Array<{ chave: string; texto: string }> {
  const out: Array<{ chave: string; texto: string }> = [];
  if (stats.failed) {
    out.push({ chave: "lead-notify-failed", texto: `${stats.failed} aviso(s) de novo lead falharam em todas as tentativas (status FAILED). Veja a tela Leads do Tráfego e os canais em Avisos de leads.` });
  }
  if (o.expiradoLigado && stats.expired > 0) {
    out.push({ chave: "lead-notify-expired", texto: `${stats.expired} lead(s) passaram de 6 h na fila e o cliente não foi avisado. Veja a tela Leads do Tráfego (nota "ficou X h na fila sem envio") e avise o cliente.` });
  }
  return out;
}

let started = false;
let ticking = false;
let kickPending = false;
let runCycle: () => Promise<DispatchStats> = () => runLeadNotifyOnce();
let runReconcile: () => Promise<unknown> = () => outboxMod().then((m) => m.reconcileQueuedLeads());

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  beatStart("lead-notify");
  try {
    const stats = await runCycle();
    // V3.16a: lead QUEUED cuja volta da fila se perdeu. Roda também com a chave desligada (QUEUED que sobrou de
    // quando estava ligada volta ao caminho de hoje). Só consulta o banco (QUEUED vencido); sem QUEUED, nada.
    await runReconcile().catch((err) =>
      logger.error({ err: (err as Error)?.message }, "Aviso de lead: falha na varredura dos avisos na fila"));
    beatOk("lead-notify");
    for (const a of alertasDoCiclo(stats, { expiradoLigado: expiredAlertEnabled() })) {
      // Chave literal em cada chamada: o runbook.test varre as chaves no código
      if (a.chave === "lead-notify-failed") void alertOps("lead-notify-failed", a.texto);
      else void alertOps("lead-notify-expired", a.texto);
    }
  } catch (err) {
    beatFail("lead-notify", err);
    logger.error({ err: (err as Error)?.message }, "Aviso de lead: falha no ciclo");
  } finally {
    ticking = false;
    if (kickPending) {
      kickPending = false;
      if (!isShuttingDown()) void tick();
    }
  }
}

/** Roda o ciclo do aviso agora (ex.: logo depois da busca de leads). Sem notificador ligado, não faz nada. */
export function kickLeadNotify(ctx: { clientId?: string; rows?: number } = {}): void {
  if (!started || isShuttingDown()) return;
  logger.info({ ...ctx, emCiclo: ticking }, "Aviso de lead: kick");
  // Com ciclo em andamento, vários kicks viram um ciclo só, logo depois dele
  if (ticking) kickPending = true;
  else void tick();
}

/** Só para teste: liga o kick sem timers e troca o ciclo. */
export function _leadNotifierForTest(run: () => Promise<DispatchStats>, on = true, reconcile: () => Promise<unknown> = async () => undefined): { idle: () => Promise<void>; reset: () => void } {
  started = on;
  runCycle = run;
  runReconcile = reconcile;
  return {
    idle: async () => {
      while (ticking || kickPending) await new Promise((r) => setImmediate(r));
    },
    reset: () => {
      started = false;
      kickPending = false;
      runCycle = () => runLeadNotifyOnce();
      runReconcile = () => outboxMod().then((m) => m.reconcileQueuedLeads());
    },
  };
}

/** Chamado no boot (server.ts). LEAD_NOTIFY_DISABLED=1 desliga. */
export function startLeadNotifier(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.LEAD_NOTIFY_DISABLED === "1") return;
  started = true;
  registerScheduler("lead-notify", { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: 15 * 60_000 });
  const first = trackTimer(setTimeout(() => {
    void tick();
    const iv = trackTimer(setInterval(() => void tick(), TICK_MS));
    iv.unref?.();
  }, FIRST_TICK_MS));
  first.unref?.();
}
