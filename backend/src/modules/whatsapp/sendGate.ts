/**
 * SendGate: o único portão de envio de WhatsApp (substitui services/sendGateService.ts e o antigo sendGate sem uso).
 *
 * Toda linha do outbox passa por aqui antes de ir ao gateway:
 *   1. WHATSAPP_SENDS_DISABLED=1 (freio global) ou cliente pausado (clients.whatsapp_sends_paused_at) → segura;
 *   2. sem gateway configurado → NOT_SENT "não enviado: WhatsApp não configurado";
 *   3. chip ausente → NOT_SENT; chip desconectado ou em quarentena → segura;
 *   4. contato com opt-out (leads.whatsapp_opt_out do mesmo cliente; com WHATSAPP_SUPPRESSIONS_ENABLED=1,
 *      também contact_suppressions do cliente ou da organização) → SKIPPED;
 *   4b. com WHATSAPP_MARKETING_PROOF_ENABLED=1, marketing (crm/permissaoWhatsapp.ts FONTES_MARKETING) para
 *      contato sem prova de permissão de marketing (1.21) → SKIPPED;
 *   5. mensagem de lançamento fora da janela 08h–21h (BRT) → segura até 08:05;
 *   6. reserva atômica no chip: teto diário (daily_send_cap, zera na virada do dia BRT) e intervalo mínimo
 *      (next_send_at, ≥ 15 s com jitter); teto diário por cliente (WHATSAPP_CLIENT_DAILY_CAP).
 * "Segurar" não gasta tentativa; quem fica segurado além de expires_at vira NOT_SENT (pausa longa não solta envio velho).
 * Falhas seguidas do gateway no mesmo chip (QUARANTINE_AFTER) põem o chip em QUARANTINED.
 */
import { prisma, todayDate } from "../../services/db.js";
import { contactKey, phoneVariants } from "../../utils/phone.js";
import { chavesSuprimidasWhatsapp } from "./optout.js";

const intEnv = (name: string, def: number, min: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : def;
};

/** Intervalo mínimo entre dois envios no mesmo chip (nunca abaixo de 15 s). */
export const MIN_INTERVAL_S = Math.max(15, intEnv("WHATSAPP_MIN_INTERVAL_SECONDS", 15, 15));
/** Teto do intervalo sorteado (jitter). */
export const MAX_INTERVAL_S = Math.max(MIN_INTERVAL_S, intEnv("WHATSAPP_MAX_INTERVAL_SECONDS", 45, 15));
/** Teto de destinatários (contatos ou grupos) por mensagem/ação. */
export const MAX_RECIPIENTS = intEnv("WHATSAPP_MAX_RECIPIENTS_PER_ACTION", 200, 1);
/** Teto de envios por dia (BRT) por cliente, somando todos os chips. */
export const CLIENT_DAILY_CAP = intEnv("WHATSAPP_CLIENT_DAILY_CAP", 500, 1);
/** Quanto um envio pode ficar segurado (pausa, limite, chip fora) antes de virar NOT_SENT. */
export const MAX_HOLD_MS = intEnv("WHATSAPP_MAX_HOLD_HOURS", 6, 1) * 3600_000;
/** Falhas seguidas do gateway que põem o chip em quarentena. */
export const QUARANTINE_AFTER = 5;

/** Motivos de não envio por código. Quem precisa do motivo solto lê daqui; o texto da tela sai de notSentText. */
export const NOT_SENT_WHY = {
  NOT_CONFIGURED: "WhatsApp não configurado",
  NO_CHIP: "nenhum chip escolhido",
  CHIP_NOT_FOUND: "chip não cadastrado",
  OPT_OUT: "contato pediu para não receber (opt-out)",
  WINDOW_CLOSED: "janela de atendimento de 24 horas fechada",
  // 1.21 (texto de tela; D70 aprova os textos de permissão)
  NO_MARKETING_PERMISSION: "contato sem permissão registrada para receber promoções",
} as const;

/** Texto de exibição de um motivo de não envio. */
export function notSentText(why: string): string {
  return `não enviado: ${why}`;
}

export const NOT_CONFIGURED = notSentText(NOT_SENT_WHY.NOT_CONFIGURED);

export function sendsGloballyDisabled(): boolean {
  return process.env.WHATSAPP_SENDS_DISABLED === "1";
}

// ---------------------------------------------------------------------------
// Funções puras (sendGate.test.ts)
// ---------------------------------------------------------------------------

const BRT_OFFSET_MS = 3 * 3600_000; // America/Sao_Paulo sem horário de verão desde 2019

export function brtHour(now: Date): number {
  return new Date(now.getTime() - BRT_OFFSET_MS).getUTCHours();
}

/** Janela de envio automático: 08:00 às 20:59 (BRT). */
export function isWithinSendingHours(now: Date): boolean {
  const h = brtHour(now);
  return h >= 8 && h < 21;
}

/** Próximo 08:05 BRT (hoje se ainda não passou, senão amanhã). */
export function nextSendingWindow(now: Date): Date {
  const brt = new Date(now.getTime() - BRT_OFFSET_MS);
  const target = Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate(), 8, 5) + BRT_OFFSET_MS;
  return new Date(target > now.getTime() ? target : target + 24 * 3600_000);
}

/** Próxima meia-noite BRT (quando o teto diário zera). */
export function nextBrtMidnight(now: Date): Date {
  const brt = new Date(now.getTime() - BRT_OFFSET_MS);
  return new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + 1) + BRT_OFFSET_MS);
}

/** Início do dia BRT de `now`. */
export function brtDayStart(now: Date): Date {
  return new Date(nextBrtMidnight(now).getTime() - 24 * 3600_000);
}

/** Intervalo sorteado (gaussiana truncada) entre MIN e MAX, em segundos. */
export function jitterSeconds(min = MIN_INTERVAL_S, max = MAX_INTERVAL_S, rnd: () => number = Math.random): number {
  if (max <= min) return min;
  const u1 = Math.max(1e-6, rnd());
  const u2 = rnd();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  const v = Math.round((min + max) / 2 + z * ((max - min) / 6));
  return Math.max(min, Math.min(max, v));
}

/** Spintax {a|b|c} e {nome} (primeiro nome do destinatário). */
export function renderText(template: string, name?: string | null, rnd: () => number = Math.random): string {
  let out = String(template ?? "");
  const first = (name || "").trim().split(/\s+/)[0] || "";
  out = out.replace(/\{nome\}/gi, first);
  const re = /\{([^{}]*\|[^{}]*)\}/g;
  for (let i = 0; i < 10 && re.test(out); i++) {
    out = out.replace(re, (_, choices: string) => {
      const parts = choices.split("|");
      return parts[Math.floor(rnd() * parts.length)] ?? "";
    });
  }
  return out;
}

export type GateVerdict =
  | { action: "SEND" }
  | { action: "HOLD"; reason: string; until: Date }
  | { action: "NOT_SENT"; reason: string }
  | { action: "SKIP"; reason: string };

export interface GateContext {
  now: Date;
  expiresAt: Date;
  globalDisabled: boolean;
  clientPaused: boolean;
  gatewayReady: boolean;
  instance: { status: string } | null;
  instanceKey: string | null;
  optedOut: boolean;
  /** 1.21: marketing para contato sem prova de permissão (só calculado com WHATSAPP_MARKETING_PROOF_ENABLED=1). */
  semPermissaoMarketing?: boolean;
  /** Respeita a janela 08h–21h (ver SENDING_HOURS_BY_SOURCE). */
  automatic: boolean;
  officialWindow?: { lastInboundAt: Date | null };
}

/** Tabela única: quem tem janela de envio. Tipo fora da tabela respeita a janela. */
export const SENDING_HOURS_BY_SOURCE: Record<string, "janela" | "sem_janela"> = {
  CHAT: "sem_janela",
  LAUNCH_INBOX: "sem_janela",
  // Aviso de lead nunca é segurado por janela (plano, Q1 b); o horário fica no despachante (LEAD_NOTIFY_HOURS_ENABLED)
  LEAD_NOTIFY: "sem_janela",
  UTILITY_TEMPLATE: "janela",
  // 1.10b-1: resposta ao SAIR/SIM do contato, dentro da janela de 24 h (descadastroConfirmacao.ts)
  OPTOUT_ASK: "sem_janela",
  OPTOUT_DONE: "sem_janela",
  // 6.8/2: resposta da IA aprovada, dentro da janela de 24 h do contato (conferida no despacho)
  AI_REPLY: "sem_janela",
  LAUNCH_MESSAGE: "janela",
  CRM_BROADCAST: "janela",
};

export function respectsSendingHours(sourceType: string): boolean {
  return SENDING_HOURS_BY_SOURCE[sourceType] !== "sem_janela";
}

const RECHECK_MS = 5 * 60_000;

/** Decide o que fazer com um envio antes da reserva no chip. */
export function gateDecision(c: GateContext): GateVerdict {
  const expired = (why: string): GateVerdict => ({ action: "NOT_SENT", reason: notSentText(`${why} até expirar`) });
  const hold = (why: string, until: Date): GateVerdict =>
    until.getTime() > c.expiresAt.getTime() ? expired(why) : { action: "HOLD", reason: why, until };

  if (c.now.getTime() > c.expiresAt.getTime()) return expired("ficou segurado");
  if (c.globalDisabled) return hold("envios de WhatsApp desligados (WHATSAPP_SENDS_DISABLED)", new Date(c.now.getTime() + RECHECK_MS));
  if (c.clientPaused) return hold("envios do cliente pausados (freio de emergência)", new Date(c.now.getTime() + RECHECK_MS));
  if (!c.gatewayReady) return { action: "NOT_SENT", reason: NOT_CONFIGURED };
  if (!c.instanceKey) return { action: "NOT_SENT", reason: notSentText(NOT_SENT_WHY.NO_CHIP) };
  if (!c.instance) return { action: "NOT_SENT", reason: notSentText(NOT_SENT_WHY.CHIP_NOT_FOUND) };
  if (c.instance.status === "QUARANTINED") return hold("chip em quarentena", new Date(c.now.getTime() + RECHECK_MS));
  if (c.instance.status !== "CONNECTED") return hold("chip desconectado", new Date(c.now.getTime() + RECHECK_MS));
  if (c.optedOut) return { action: "SKIP", reason: notSentText(NOT_SENT_WHY.OPT_OUT) };
  if (c.semPermissaoMarketing) return { action: "SKIP", reason: notSentText(NOT_SENT_WHY.NO_MARKETING_PERMISSION) };
  if (c.officialWindow && (!c.officialWindow.lastInboundAt || c.now.getTime() >= c.officialWindow.lastInboundAt.getTime() + 24 * 3600_000 - 10 * 60_000)) return { action: "NOT_SENT", reason: notSentText(NOT_SENT_WHY.WINDOW_CLOSED) };
  if (c.automatic && !isWithinSendingHours(c.now)) return hold("fora da janela de envio (08h–21h)", nextSendingWindow(c.now));
  return { action: "SEND" };
}

// ---------------------------------------------------------------------------
// Banco
// ---------------------------------------------------------------------------

/** O contato pediu para não receber WhatsApp deste cliente? (lead e, com a chave, contact_suppressions) */
export async function isOptedOut(clientId: string, phone: string): Promise<boolean> {
  const variants = phoneVariants(phone);
  if (!variants.length) return false;
  const hit = await prisma.lead.findFirst({
    where: { clientId, phone: { in: variants }, whatsappOptOut: true },
    select: { id: true },
  });
  if (hit) return true;
  // Sem APP_ENCRYPTION_KEY o hash lança e o erro sobe: falha fechada.
  const key = contactKey(phone);
  return !!key && (await chavesSuprimidasWhatsapp(prisma, clientId, [key])).has(key);
}

/** Telefones (só dígitos) com opt-out entre os informados, numa consulta. */
export async function optedOutSet(clientId: string, phones: string[]): Promise<Set<string>> {
  const byVariant = new Map<string, string>();
  for (const p of phones) for (const v of phoneVariants(p)) byVariant.set(v, p.replace(/\D/g, ""));
  if (!byVariant.size) return new Set();
  const rows = await prisma.lead.findMany({
    where: { clientId, phone: { in: [...byVariant.keys()] }, whatsappOptOut: true },
    select: { phone: true },
  });
  const out = new Set(rows.map((r) => byVariant.get(r.phone)!).filter(Boolean));
  const porChave = new Map<string, string[]>();
  for (const p of phones) {
    const k = contactKey(p);
    if (k) porChave.set(k, [...(porChave.get(k) ?? []), p.replace(/\D/g, "")]);
  }
  for (const k of await chavesSuprimidasWhatsapp(prisma, clientId, [...porChave.keys()])) {
    for (const d of porChave.get(k) ?? []) out.add(d);
  }
  return out;
}

/** `nextSendAt`: o intervalo que esta reserva gravou no chip (4.7: a devolução só desfaz o próprio). */
export type Reservation = { ok: true; nextSendAt?: Date } | { ok: false; reason: string; until: Date };

/**
 * Reserva um envio no chip: um UPDATE atômico que só passa se o intervalo mínimo já venceu e o teto diário
 * do chip não foi atingido (o contador zera quando o dia BRT muda). Antes, confere o teto diário do cliente.
 */
export async function reserveSlot(instanceKey: string, clientId: string, now = new Date()): Promise<Reservation> {
  const day = todayDate(now);
  const sentToday = await prisma.whatsAppOutbox.count({
    where: { clientId, status: "SENT", sentAt: { gte: brtDayStart(now) } },
  });
  if (sentToday >= CLIENT_DAILY_CAP) {
    return { ok: false, reason: `limite diário do cliente atingido (${CLIENT_DAILY_CAP} envios)`, until: nextBrtMidnight(now) };
  }
  const gapMs = jitterSeconds() * 1000;
  const nextSendAt = new Date(now.getTime() + gapMs);
  const n = await prisma.$executeRaw`
    UPDATE whatsapp_instances
       SET sent_today_count = CASE WHEN sent_count_day = ${day} THEN sent_today_count + 1 ELSE 1 END,
           sent_count_day   = ${day},
           next_send_at     = ${nextSendAt}
     WHERE instance_key = ${instanceKey}
       AND (next_send_at IS NULL OR next_send_at <= ${now})
       AND (sent_count_day IS DISTINCT FROM ${day} OR sent_today_count < daily_send_cap)`;
  if (n > 0) return { ok: true, nextSendAt };

  const inst = await prisma.whatsAppInstance.findUnique({
    where: { instanceKey },
    select: { nextSendAt: true, sentCountDay: true, sentTodayCount: true, dailySendCap: true },
  });
  if (inst && inst.sentCountDay === day && inst.sentTodayCount >= inst.dailySendCap) {
    return { ok: false, reason: `limite diário do chip atingido (${inst.dailySendCap} envios)`, until: nextBrtMidnight(now) };
  }
  const until = inst?.nextSendAt && inst.nextSendAt > now ? inst.nextSendAt : new Date(now.getTime() + MIN_INTERVAL_S * 1000);
  return { ok: false, reason: "aguardando o intervalo mínimo entre envios do chip", until };
}

/**
 * 4.7: devolve a vaga reservada por `reserveSlot(instanceKey, _, now)` quando o envio não sai (conferência
 * da parada). Tira 1 do contador do dia; o intervalo só volta para `now` se ainda for o desta reserva
 * (`reservaAte` = `nextSendAt` da reserva): reserva posterior no mesmo chip mantém o seu.
 */
export async function releaseSlot(instanceKey: string, now = new Date(), reservaAte?: Date): Promise<void> {
  const day = todayDate(now);
  await prisma.$executeRaw`
    UPDATE whatsapp_instances
       SET sent_today_count = sent_today_count - 1,
           next_send_at     = CASE WHEN ${reservaAte ?? null}::timestamptz IS NOT NULL AND next_send_at = ${reservaAte ?? null}::timestamptz
                                   THEN ${now} ELSE next_send_at END
     WHERE instance_key = ${instanceKey} AND sent_count_day = ${day} AND sent_today_count > 0`;
}

/** Resultado do gateway no chip: sucesso zera as falhas seguidas; falha soma e, no limite, põe em quarentena. */
export async function recordInstanceResult(instanceKey: string, ok: boolean): Promise<{ quarantined: boolean }> {
  if (ok) {
    await prisma.whatsAppInstance.updateMany({
      where: { instanceKey },
      data: { consecutiveFailures: 0, lastActive: new Date() },
    });
    return { quarantined: false };
  }
  const rows = await prisma.$queryRaw<Array<{ status: string }>>`
    UPDATE whatsapp_instances
       SET consecutive_failures = consecutive_failures + 1,
           status = CASE WHEN consecutive_failures + 1 >= ${QUARANTINE_AFTER} THEN 'QUARANTINED' ELSE status END
     WHERE instance_key = ${instanceKey}
     RETURNING status`;
  return { quarantined: rows[0]?.status === "QUARANTINED" };
}

/** Pré-visualização do texto (spintax + {nome}) e do intervalo, sem enviar nada. */
export function previewText(template: string, name?: string | null) {
  return { text: renderText(template, name), delaySeconds: jitterSeconds() };
}
