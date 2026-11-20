/**
 * Webhooks de saída do lançamento (entrada e saída de participantes).
 *
 * - Segredo gerado com crypto (32 bytes, base64url); só volta inteiro na criação.
 * - Cada entrega é um POST JSON assinado: X-Growth-Timestamp (segundos) e
 *   X-Growth-Signature = "sha256=" + HMAC-SHA256(segredo, `${timestamp}.${corpo}`).
 * - Só https para host público (DNS resolvido e conferido; sem redirecionamento), timeout de 10 s.
 * - Toda tentativa grava launch_webhook_deliveries com o status HTTP real (0 = sem resposta).
 */
import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { prisma, genId, nowIso, toJson } from "../../services/db.js";
import { logger } from "../../utils/logger.js";

export const WEBHOOK_EVENTS = ["lead.joined", "lead.left"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number] | "test";
const TIMEOUT_MS = 10_000;

export function newWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

export function signPayload(secret: string, timestamp: number, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

/** Endereço privado, loopback, link-local, CGNAT ou reservado (não pode ser destino de webhook). */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("ff");
}

/** Só https e host público. Devolve a mensagem de erro, ou null se ok. */
export async function webhookUrlProblem(raw: string, resolve: (host: string) => Promise<string[]> = defaultResolve): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "URL inválida";
  }
  if (u.protocol !== "https:") return "Use uma URL https://";
  if (u.username || u.password) return "A URL não pode ter usuário/senha";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) return "Destino interno não é permitido";
  const ips = isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (!ips.length) return "Não foi possível resolver o endereço";
  if (ips.some(isPrivateAddress)) return "Destino em rede privada não é permitido";
  return null;
}

async function defaultResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address);
}

interface WebhookRow {
  id: string;
  launchId: string;
  targetUrl: string;
  secret: string;
}

/** Faz uma entrega e grava o resultado. Não lança. */
export async function deliverWebhook(w: WebhookRow, event: WebhookEvent, data: Record<string, unknown>) {
  const payload = { event, launchId: w.launchId, occurredAt: nowIso(), data };
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  let status = 0;
  let error: string | null = null;
  const problem = await webhookUrlProblem(w.targetUrl);
  if (problem) error = problem;
  else {
    try {
      const r = await fetch(w.targetUrl, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "GrowthOS-Webhook/1.0",
          "X-Growth-Event": event,
          "X-Growth-Timestamp": String(ts),
          "X-Growth-Signature": signPayload(w.secret, ts, body),
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = r.status;
      if (!r.ok) error = `HTTP ${r.status}`;
    } catch (err) {
      error = String((err as Error)?.message ?? err).slice(0, 200);
    }
  }
  const delivery = await prisma.launchWebhookDelivery.create({
    data: {
      id: genId("del"),
      webhookId: w.id,
      launchId: w.launchId,
      event,
      status,
      occurredAt: nowIso(),
      payload: toJson({ ...payload, ...(error ? { deliveryError: error } : {}) }),
    },
  });
  if (error) logger.warn({ webhookId: w.id, event, status, err: error }, "Webhook de lançamento: entrega falhou");
  return delivery;
}

/** Dispara o evento para os webhooks ativos do lançamento que o assinam (em segundo plano). */
export function emitLaunchEvent(launchId: string, event: (typeof WEBHOOK_EVENTS)[number], data: Record<string, unknown>): void {
  void (async () => {
    const hooks = await prisma.launchWebhook.findMany({ where: { launchId, enabled: true, events: { has: event } } });
    for (const h of hooks) await deliverWebhook(h, event, data);
  })().catch((err) => logger.error({ launchId, event, err: (err as Error)?.message }, "Webhook de lançamento: falha ao disparar"));
}
