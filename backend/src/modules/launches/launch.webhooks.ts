/**
 * Webhooks de saída do lançamento (entrada e saída de participantes).
 *
 * - Segredo gerado com crypto (32 bytes, base64url); só volta inteiro na criação.
 * - Cada entrega é um POST JSON assinado: X-Growth-Timestamp (segundos) e
 *   X-Growth-Signature = "sha256=" + HMAC-SHA256(segredo, `${timestamp}.${corpo}`).
 * - Só https para host público: o DNS é resolvido uma vez, conferido, e a conexão
 *   vai para esse IP (lookup fixo, sem rebinding). Sem redirecionamento, timeout de 10 s.
 * - Toda tentativa grava launch_webhook_deliveries com o status HTTP real (0 = sem
 *   resposta), mas a API mostra ao usuário só entregue/falhou (deliveryView).
 */
import { createHmac, randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupAddress, LookupOptions } from "node:dns";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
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

/**
 * Destinos proibidos. IPv4: privado, loopback, link-local, CGNAT, documentação,
 * benchmark, multicast e reservado. IPv6: só unicast global (2000::/3) é aceito,
 * o que já exclui loopback, ULA (fc00::/7), link-local (fe80::/10), IPv4 mapeado
 * (::ffff:0:0/96) e NAT64 (64:ff9b::/96); dentro de 2000::/3 saem documentação,
 * Teredo e 6to4 (que embutem IPv4 arbitrário).
 */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) BLOCKED.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["2001::", 32], ["2001:db8::", 32], ["2001:10::", 28], ["2001:20::", 28], ["2002::", 16], ["3fff::", 20],
] as const) BLOCKED.addSubnet(net, prefix, "ipv6");
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");

/** Endereço que não pode ser destino de webhook (privado, interno, mapeado ou reservado). */
export function isPrivateAddress(ip: string): boolean {
  const addr = ip.replace(/^\[|\]$/g, "").split("%")[0];
  const family = isIP(addr);
  if (family === 4) return BLOCKED.check(addr, "ipv4");
  if (family !== 6) return true; // não é IP: nunca aceita
  try {
    if (!GLOBAL_V6.check(addr, "ipv6")) return true;
    return BLOCKED.check(addr, "ipv6");
  } catch {
    return true;
  }
}

/** Só https e host público. Devolve a mensagem de erro, ou null se ok. */
export async function webhookUrlProblem(raw: string, resolve: (host: string) => Promise<string[]> = defaultResolve): Promise<string | null> {
  return (await checkWebhookUrl(raw, resolve)).problem;
}

/** Valida a URL e devolve os IPs já conferidos (a conexão usa só eles, sem nova resolução). */
export async function checkWebhookUrl(
  raw: string,
  resolve: (host: string) => Promise<string[]> = defaultResolve,
): Promise<{ problem: string; url?: undefined; ips?: undefined } | { problem: null; url: URL; ips: string[] }> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { problem: "URL inválida" };
  }
  if (u.protocol !== "https:") return { problem: "Use uma URL https://" };
  if (u.username || u.password) return { problem: "A URL não pode ter usuário/senha" };
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) return { problem: "Destino interno não é permitido" };
  const ips = isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (!ips.length) return { problem: "Não foi possível resolver o endereço" };
  if (ips.some(isPrivateAddress)) return { problem: "Destino em rede privada não é permitido" };
  return { problem: null, url: u, ips };
}

async function defaultResolve(host: string): Promise<string[]> {
  return (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);
}

/**
 * lookup para o agent https que devolve SÓ o IP validado (sem segunda consulta
 * DNS, então não há DNS rebinding entre a checagem e a conexão) e ainda recusa
 * endereço proibido no momento da conexão.
 */
export function pinnedLookup(ip: string): LookupFunction {
  return (_hostname, options, callback) => {
    const family = isIP(ip);
    if (!family || isPrivateAddress(ip)) {
      callback(Object.assign(new Error("Destino em rede privada não é permitido"), { code: "EBLOCKED" }), "", 0);
      return;
    }
    if ((options as LookupOptions)?.all) {
      (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, [{ address: ip, family }]);
    } else {
      callback(null, ip, family);
    }
  };
}

/** POST https para o IP fixado; sem seguir redirecionamento. Devolve o status HTTP. */
function postPinned(url: URL, ip: string, headers: Record<string, string>, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: "POST",
        headers: { ...headers, "Content-Length": String(Buffer.byteLength(body)) },
        lookup: pinnedLookup(ip),
        agent: false,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
      (res) => {
        res.resume(); // descarta o corpo
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

/** O que o usuário vê de uma entrega: só entregue/falhou (sem status HTTP nem erro de rede). */
export function deliveryView(d: { id: string; webhookId: string; launchId: string; event: string; status: number; occurredAt: Date; payload: unknown }) {
  const payload = d.payload && typeof d.payload === "object" ? { ...(d.payload as Record<string, unknown>) } : d.payload;
  if (payload && typeof payload === "object") delete (payload as Record<string, unknown>).deliveryError;
  return {
    id: d.id,
    webhookId: d.webhookId,
    launchId: d.launchId,
    event: d.event,
    ok: d.status >= 200 && d.status < 300,
    occurredAt: d.occurredAt.toISOString(),
    payload,
  };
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
  const checked = await checkWebhookUrl(w.targetUrl);
  if (checked.problem !== null) error = checked.problem;
  else {
    try {
      status = await postPinned(
        checked.url,
        checked.ips[0],
        {
          "Content-Type": "application/json",
          "User-Agent": "GrowthOS-Webhook/1.0",
          "X-Growth-Event": event,
          "X-Growth-Timestamp": String(ts),
          "X-Growth-Signature": signPayload(w.secret, ts, body),
        },
        body,
      );
      if (status < 200 || status >= 300) error = `HTTP ${status}`;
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
      occurredAt: new Date(),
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
