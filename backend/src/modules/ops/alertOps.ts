/**
 * Alerta ao operador da agência (P1-01): alertOps(chave, mensagem).
 *
 * - Deduplicação: no máximo 1 envio por chave a cada 6 h (em memória; um reinício zera).
 * - E-mail pelo SMTP da organização em app_settings (o mesmo do aviso de lead, getMailer/mailFrom)
 *   para OPS_ALERT_EMAIL; WhatsApp pela EvoGo da organização para OPS_ALERT_WHATSAPP (número
 *   da agência), passando pelo mesmo portão de ritmo (waPace) dos avisos de lead.
 * - Telegram (TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID do ambiente) sai antes, sem banco e sem EvoGo.
 * - Organização: OPS_ALERT_ORG_ID ou a primeira criada.
 * - Nunca lança. Em NODE_ENV=test não envia nada.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { sendTelegram, telegramFromEnv } from "./alertTelegram.js";
import { pushTokenInvalid } from "../push/push.events.js";
import { HeldError, getMailer, loadOrgChannels, mailFrom, normalizePhone, sendEvoGoText, smtpReady, splitList, waPace, whatsappReady } from "../notifications/leadNotify.js";

export const ALERT_DEDUP_MS = 6 * 3600_000;

/** Deduplicador por chave (puro, relógio injetável). */
export function createDeduper(windowMs: number) {
  const last = new Map<string, number>();
  return {
    /** true = pode enviar agora (e já registra o envio). */
    take(key: string, now = Date.now()): boolean {
      const t = last.get(key);
      if (t != null && now - t < windowMs) return false;
      last.set(key, now);
      if (last.size > 1000) for (const [k, v] of last) if (now - v >= windowMs) last.delete(k);
      return true;
    },
    forget(key: string): void {
      last.delete(key);
    },
  };
}

const dedup = createDeduper(ALERT_DEDUP_MS);

export interface OpsTargets {
  emails: string[];
  phones: string[];
}

export function opsTargetsFromEnv(env: Record<string, string | undefined> = process.env): OpsTargets {
  return {
    emails: splitList(env.OPS_ALERT_EMAIL || env.ALERT_EMAIL_TO).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)),
    phones: splitList(env.OPS_ALERT_WHATSAPP).map(normalizePhone).filter((p): p is string => !!p),
  };
}

async function opsOrgId(): Promise<string | null> {
  if (process.env.OPS_ALERT_ORG_ID) return process.env.OPS_ALERT_ORG_ID;
  const org = await prisma.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  return org?.id ?? null;
}

/** Envia sem deduplicar (usado pelo alertOps e pelo resumo diário). Devolve quantos destinos receberam. */
export async function sendOpsMessage(subject: string, text: string, html?: string): Promise<{ sent: number; errors: string[] }> {
  const errors: string[] = [];
  let sent = 0;
  if (process.env.NODE_ENV === "test") return { sent, errors };
  const t = opsTargetsFromEnv();
  if (!t.emails.length && !t.phones.length) {
    errors.push("sem destino (defina OPS_ALERT_EMAIL e/ou OPS_ALERT_WHATSAPP)");
    return { sent, errors };
  }
  try {
    const orgId = await opsOrgId();
    if (!orgId) return { sent, errors: ["organização não encontrada"] };
    const ch = await loadOrgChannels(orgId);
    if (t.emails.length) {
      if (!smtpReady(ch.smtp)) errors.push("SMTP não configurado em Avisos de leads");
      else {
        try {
          await getMailer(ch.smtp).sendMail({ from: mailFrom(ch.smtp), to: t.emails.join(", "), subject, text, ...(html ? { html } : {}) });
          sent += t.emails.length;
        } catch (err) {
          errors.push(`e-mail: ${(err as Error)?.message}`);
        }
      }
    }
    if (t.phones.length) {
      if (!whatsappReady(ch.whatsapp)) errors.push("EvoGo não configurada em Avisos de leads");
      else {
        for (const p of t.phones) {
          try {
            await waPace();
            await sendEvoGoText("ops", ch.whatsapp, p, `${subject}\n\n${text}`.slice(0, 3500));
            sent++;
          } catch (err) {
            // Segurado pelo freio: só log, sem nova tentativa.
            if (err instanceof HeldError) logger.warn({ why: err.why }, "Alerta ao operador: WhatsApp segurado pelo freio");
            else errors.push(`WhatsApp: ${(err as Error)?.message}`);
          }
        }
      }
    }
  } catch (err) {
    errors.push((err as Error)?.message ?? String(err));
  }
  return { sent, errors };
}

/**
 * Alerta ao operador, no máximo 1 vez por chave a cada 6 h. Não espera nem lança:
 * use `void alertOps(...)` em qualquer lugar.
 */
export async function alertOps(key: string, message: string): Promise<void> {
  try {
    if (process.env.NODE_ENV === "test") return;
    if (!dedup.take(key)) return;
    logger.warn({ alertKey: key, alert: message }, "Alerta ao operador");
    const subject = `[Growth OS] ${message.slice(0, 120)}`;
    const text = `${message}\n\nChave: ${key}\nQuando: ${new Date().toISOString()}\n(Próximo alerta desta chave só depois de 6 h.)`;
    const tg = telegramFromEnv();
    let tgOk = 0;
    if (tg) {
      const t = await sendTelegram(tg, `${subject}\n\n${text}`);
      if (t.ok) tgOk = 1;
      else logger.warn({ alertKey: key, erro: t.erro }, "Alerta ao operador: Telegram falhou");
    }
    const r = await sendOpsMessage(subject, text);
    r.sent += tgOk;
    if (!r.sent) logger.error({ alertKey: key, errors: r.errors }, "Alerta ao operador: nenhum destino recebeu");
    else if (r.errors.length) logger.warn({ alertKey: key, errors: r.errors }, "Alerta ao operador: entrega parcial");
  } catch (err) {
    logger.error({ alertKey: key, err: (err as Error)?.message }, "Alerta ao operador: falha");
  }
}

/** Token da Meta marcado inválido (tráfego ou orgânico): uma chave por cliente, nos dois módulos. Também vira push (alerta_conta). */
export async function alertMetaTokenInvalid(clientId: string, origem: "tráfego" | "orgânico"): Promise<void> {
  try {
    // Push para a equipe que acessa o cliente (preferência alerta_conta; 1x a cada 24 h por cliente)
    pushTokenInvalid(clientId, origem);
    if (process.env.NODE_ENV === "test") return;
    const c = await prisma.client.findUnique({ where: { id: clientId }, select: { name: true, tradeName: true } }).catch(() => null);
    const nome = c?.tradeName || c?.name || clientId;
    await alertOps(`meta-token:${clientId}`, `Token da Meta inválido do cliente ${nome} (detectado no sync de ${origem}). O sync desse cliente parou até reconectar o token no cadastro.`);
  } catch {
    /* nunca lança */
  }
}
