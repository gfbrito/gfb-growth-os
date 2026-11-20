/**
 * Aviso de novo lead do Meta Lead Ads.
 *
 * - A sincronização (traffic.sync.ts → jobLeads) grava os leads em ads_leads com notified_at = null.
 * - Este despachante roda a cada minuto, pega os pendentes e, para cada um, "reserva" a linha
 *   (UPDATE ... SET notified_at WHERE notified_at IS NULL) antes de enviar: cada lead é avisado no máximo uma vez,
 *   mesmo com duas réplicas.
 * - Leads criados há mais de MAX_AGE_MS (ex.: 1ª carga de 90 dias de um cliente novo) são só marcados, sem aviso.
 * - Cliente com aviso desligado ou formulário desativado: os leads também são só marcados (ligar depois não dispara o histórico).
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
import { trackTimer } from "../../utils/shutdown.js";

const TICK_MS = 60_000;
const FIRST_TICK_MS = 30_000;
export const MAX_AGE_MS = 6 * 3600_000;
const BATCH = 200;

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
export function questionLines(fieldData: unknown, cfg: LeadFieldCfg[] = [], formQuestions: string[] = []): string[] {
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
    out.push(`${emoji} ${label}: ${answers.get(k) || NOT_INFORMED}`);
    if (out.length >= 20) break;
  }
  return out;
}

/** Só dígitos; número BR sem DDI ganha 55. Retorna null se não parecer telefone. */
export function normalizePhone(raw: string | null | undefined): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length < 10) return null;
  if (d.length <= 11 && !d.startsWith("55")) return `55${d}`;
  return d;
}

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

/** Mensagem no formato do WhatsApp (negrito com *). */
export function buildWhatsappText(clientName: string, l: LeadForNotify, cfg: LeadFieldCfg[] = []): string {
  const title = (l.formName || clientName).toUpperCase();
  const plat = platformLabel(l);
  const lines = [`🔔 *NOVO LEAD — ${title}*`, `🕒 ${formatBrt(l.createdTime)}${plat ? ` • ${plat}` : ""}`, ""];
  lines.push(`👤 *${l.name || "Sem nome"}*`);
  const phone = formatPhone(l.phone);
  if (phone) lines.push(`📱 ${phone}`);
  if (l.email) lines.push(`📧 ${l.email}`);
  const q = questionLines(l.fieldData, cfg, l.formQuestions);
  if (q.length) lines.push("", ...q);
  const wa = normalizePhone(l.phone);
  if (wa) lines.push("", `💬 Falar agora: https://wa.me/${wa}`);
  const origin = [
    l.campaignName && `🎯 ${l.campaignName}`,
    l.adsetName && `👥 ${l.adsetName}`,
    l.adName && `📣 ${l.adName}`,
  ].filter(Boolean) as string[];
  if (origin.length) lines.push("━━━━━━━━━━━━━━━", ...origin);
  return lines.join("\n");
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Mesmo conteúdo da mensagem do WhatsApp; negrito vira <strong> no HTML. */
export function buildEmail(clientName: string, l: LeadForNotify, cfg: LeadFieldCfg[] = []): { subject: string; text: string; html: string } {
  const subject = `Novo lead — ${l.formName || clientName}${l.name ? `: ${l.name}` : ""}`;
  const wa = buildWhatsappText(clientName, l, cfg);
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
export const smtpReady = (s: SmtpSettings) => !!(s.host && (s.from || s.user));

// ---------------------------------------------------------------------------
// Canais
// ---------------------------------------------------------------------------

/** POST {url}/send/text na EvoGo; lança com a resposta resumida se falhar. */
export async function sendEvoGoText(w: WhatsappSettings, number: string, text: string): Promise<void> {
  const r = await fetch(`${w.url}/send/text`, {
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
  whatsapp: { sent: number; failed: number; skipped: string | null; error?: string };
  email: { sent: number; failed: number; skipped: string | null; error?: string };
}

/** Envia o aviso de UM lead pelos canais pedidos. Não lança. */
export async function sendLeadNotification(
  client: ClientCfg,
  lead: LeadForNotify,
  opts: { channels: Channels; fields: LeadFieldCfg[]; org: { whatsapp: WhatsappSettings; smtp: SmtpSettings } }
): Promise<NotifyResult> {
  const clientName = client.tradeName || client.name;
  const { channels, fields, org } = opts;
  const res: NotifyResult = {
    app: false,
    whatsapp: { sent: 0, failed: 0, skipped: null },
    email: { sent: 0, failed: 0, skipped: null },
  };

  if (channels.app) {
    try {
      const o = [lead.campaignName, lead.adName].filter(Boolean).join(" › ");
      await prisma.operationalNotification.create({
        data: {
          clientId: client.id,
          title: `Novo lead: ${lead.name || lead.phone || lead.email || "sem nome"}`,
          message: [formatPhone(lead.phone), lead.email, lead.formName ? `Formulário: ${lead.formName}` : null, o ? `Origem: ${o}` : null].filter(Boolean).join(" · ") || "Lead do Meta Lead Ads",
          severity: "INFO",
          createdAt: nowIso(),
        },
      });
      res.app = true;
    } catch (err) {
      logger.error({ clientId: client.id, err: (err as Error)?.message }, "Aviso de lead: falha ao criar notificação no app");
    }
  }

  const phones = splitList(client.leadNotifyWhatsapp).map(normalizePhone).filter((p): p is string => !!p);
  if (!channels.whatsapp) res.whatsapp.skipped = "canal desligado no formulário";
  else if (!phones.length) res.whatsapp.skipped = "cliente sem número";
  else if (!whatsappReady(org.whatsapp)) res.whatsapp.skipped = "EvoGo não configurada";
  else {
    const text = buildWhatsappText(clientName, lead, fields);
    for (const p of phones) {
      try {
        await sendEvoGoText(org.whatsapp, p, text);
        res.whatsapp.sent++;
      } catch (err) {
        res.whatsapp.failed++;
        res.whatsapp.error = (err as Error)?.message;
        logger.error({ clientId: client.id, err: res.whatsapp.error }, "Aviso de lead: falha no WhatsApp");
      }
    }
  }

  const emails = splitList(client.leadNotifyEmail).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (!channels.email) res.email.skipped = "canal desligado no formulário";
  else if (!emails.length) res.email.skipped = "cliente sem e-mail";
  else if (!smtpReady(org.smtp)) res.email.skipped = "SMTP não configurado";
  else {
    const { subject, text, html } = buildEmail(clientName, lead, fields);
    try {
      await getMailer(org.smtp).sendMail({ from: org.smtp.from || org.smtp.user, to: emails.join(", "), subject, text, html });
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
    FROM (SELECT field_data FROM ads_leads WHERE client_id = ${clientId} AND form_id = ${formId} ORDER BY created_time DESC LIMIT 200) l,
         jsonb_array_elements(CASE WHEN jsonb_typeof(l.field_data) = 'array' THEN l.field_data ELSE '[]'::jsonb END) x
    WHERE x->>'name' IS NOT NULL`;
  return rows.map((r) => r.k).filter((k) => !isContactKey(k));
}

/** Perguntas do formulário com um exemplo de resposta (tela do admin), na ordem em que aparecem. */
export async function formQuestions(clientId: string, formId: string): Promise<Array<{ key: string; sample: string | null }>> {
  const rows = await prisma.$queryRaw<Array<{ k: string; sample: string | null }>>`
    SELECT x->>'name' AS k,
           (array_agg(x->'values'->>0 ORDER BY l.created_time DESC) FILTER (WHERE x->'values'->>0 NOT LIKE '<test lead%'))[1] AS sample
    FROM (SELECT * FROM ads_leads WHERE client_id = ${clientId} AND form_id = ${formId} ORDER BY created_time DESC LIMIT 500) l,
         jsonb_array_elements(CASE WHEN jsonb_typeof(l.field_data) = 'array' THEN l.field_data ELSE '[]'::jsonb END) WITH ORDINALITY AS x(x, pos)
    WHERE x->>'name' IS NOT NULL
    GROUP BY 1
    ORDER BY min(pos), 1`;
  return rows.filter((r) => !isContactKey(r.k)).map((r) => ({ key: r.k, sample: r.sample ? humanizeAnswer(r.sample) : null }));
}

// ---------------------------------------------------------------------------
// Despachante
// ---------------------------------------------------------------------------

export async function runLeadNotifyOnce(): Promise<void> {
  const pending = await prisma.adsLead.findMany({
    where: { notifiedAt: null },
    orderBy: { createdTime: "asc" },
    take: BATCH,
    select: LEAD_SELECT,
  });
  if (!pending.length) return;

  const clientIds = [...new Set(pending.map((l) => l.clientId))];
  const clients = new Map(
    (await prisma.client.findMany({
      where: { id: { in: clientIds } },
      select: { id: true, organizationId: true, name: true, tradeName: true, leadNotifyEnabled: true, leadNotifyWhatsapp: true, leadNotifyEmail: true },
    })).map((c) => [c.id, c])
  );
  const formKeys = pending.map((l) => ({ clientId: l.clientId, id: l.formId }));
  const forms = new Map(
    (await prisma.adsLeadForm.findMany({ where: { OR: formKeys }, select: { clientId: true, id: true, name: true } }))
      .map((f) => [`${f.clientId}:${f.id}`, f.name])
  );
  const formCfg = new Map(
    (await prisma.leadNotifyForm.findMany({ where: { OR: formKeys.map((f) => ({ clientId: f.clientId, formId: f.id })) } }))
      .map((f) => [`${f.clientId}:${f.formId}`, f])
  );

  const now = Date.now();
  const formQs = new Map<string, string[]>();
  const orgs = new Map<string, Awaited<ReturnType<typeof loadOrgChannels>>>();
  for (const l of pending) {
    const c = clients.get(l.clientId);
    const fk = `${l.clientId}:${l.formId}`;
    const fc = formCfg.get(fk);
    const send = !!c?.leadNotifyEnabled && (fc?.enabled ?? true) && now - l.createdTime.getTime() <= MAX_AGE_MS;
    // reserva a linha; outra réplica que já pegou → count 0 → pula
    const claimed = await prisma.adsLead.updateMany({
      where: { clientId: l.clientId, id: l.id, notifiedAt: null },
      data: { notifiedAt: new Date() },
    });
    if (!claimed.count || !send || !c) continue;
    if (!formQs.has(fk)) formQs.set(fk, await formQuestionKeys(l.clientId, l.formId).catch(() => []));
    if (!orgs.has(c.organizationId)) orgs.set(c.organizationId, await loadOrgChannels(c.organizationId));
    const r = await sendLeadNotification(
      c,
      { ...l, formName: forms.get(fk) ?? null, formQuestions: formQs.get(fk) },
      { channels: parseChannels(fc?.channels), fields: parseFieldCfg(fc?.fields), org: orgs.get(c.organizationId)! }
    );
    logger.info({ clientId: c.id, leadId: l.id, ...r }, "Aviso de novo lead");
  }
}

let started = false;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await runLeadNotifyOnce();
  } catch (err) {
    logger.error({ err: (err as Error)?.message }, "Aviso de lead: falha no ciclo");
  } finally {
    ticking = false;
  }
}

/** Chamado no boot (server.ts). LEAD_NOTIFY_DISABLED=1 desliga. */
export function startLeadNotifier(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.LEAD_NOTIFY_DISABLED === "1") return;
  started = true;
  const first = trackTimer(setTimeout(() => {
    void tick();
    const iv = trackTimer(setInterval(() => void tick(), TICK_MS));
    iv.unref?.();
  }, FIRST_TICK_MS));
  first.unref?.();
}
