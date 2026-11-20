/**
 * Autenticação dos webhooks de venda (PAY-2, LGPD-8, SECR-4).
 *
 * Duas camadas, as duas obrigatórias:
 * 1. Segredo do cliente na URL: /api/webhooks/<plataforma>?client=<clientId>&key=<segredo>.
 *    O segredo (Client.salesWebhookSecret) é gerado e regenerado na tela do CRM.
 * 2. Verificação oficial da plataforma, com o token que o cliente cadastrou:
 *    - Kiwify: `?signature=` = HMAC-SHA1 (hex) do corpo JSON com o token do webhook.
 *    - Hotmart: cabeçalho `X-HOTMART-HOTTOK` (ou campo `hottok` do corpo, versão 1) igual ao hottok.
 *    - Eduzz: campo `api_key` (postback legado) ou `origin_secret` do corpo igual à chave cadastrada.
 *
 * O cliente nunca vem do corpo nem de cabeçalho: só da URL, e só vale com o segredo certo.
 * Funções puras aqui; a busca do cliente fica em `authenticateSalesWebhook`.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import { prisma } from "../../services/db.js";

export type SalesPlatform = "KIWIFY" | "HOTMART" | "EDUZZ";

/** Comparação em tempo constante (strings de tamanhos diferentes → false, sem atalho por prefixo). */
export function safeEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) {
    // Compara mesmo assim para não vazar o tamanho pelo tempo.
    timingSafeEqual(ba, ba);
    return false;
  }
  return timingSafeEqual(ba, bb);
}

/** Novo segredo de URL: 32 bytes aleatórios em base64url (43 caracteres). */
export function generateWebhookSecret(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Kiwify: a assinatura é o HMAC-SHA1 (hex) do corpo com o token do webhook.
 * Confere contra o corpo cru (quando o servidor o guardou) e contra o JSON re-serializado,
 * que é como a Kiwify documenta o cálculo (JSON.stringify do pedido).
 */
export function verifyKiwifySignature(body: unknown, rawBody: string | Buffer | null | undefined, signature: unknown, token: string | null | undefined): boolean {
  if (typeof signature !== "string" || !/^[0-9a-f]{40}$/i.test(signature) || !token) return false;
  const candidates: Array<string | Buffer> = [];
  if (rawBody && rawBody.length) candidates.push(rawBody);
  if (body !== undefined) candidates.push(JSON.stringify(body));
  return candidates.some((c) => safeEqual(createHmac("sha1", token).update(c).digest("hex"), signature.toLowerCase()));
}

/** Hotmart: hottok no cabeçalho (v2) ou no corpo (v1). */
export function verifyHotmartHottok(headerValue: unknown, body: any, hottok: string | null | undefined): boolean {
  if (!hottok) return false;
  const got = typeof headerValue === "string" && headerValue ? headerValue : typeof body?.hottok === "string" ? body.hottok : null;
  return safeEqual(got, hottok);
}

/** Eduzz: chave do postback no corpo (`api_key` no postback legado, `origin_secret` no novo). */
export function verifyEduzzKey(body: any, key: string | null | undefined): boolean {
  if (!key) return false;
  const candidates = [body?.api_key, body?.origin_secret, body?.key];
  return candidates.some((c) => safeEqual(c, key));
}

export interface WebhookClientAuth {
  id: string;
  isActive: boolean;
  salesWebhookSecret: string | null;
  kiwifyWebhookToken: string | null;
  hotmartHottok: string | null;
  eduzzWebhookKey: string | null;
}

export type WebhookAuthResult = { ok: true; clientId: string } | { ok: false; status: number; error: string };

/** Decisão pura (dados do cliente já carregados). Testada em webhookAuth.test.ts. */
export function decideWebhookAuth(
  platform: SalesPlatform,
  client: WebhookClientAuth | null,
  input: { key: unknown; body: any; rawBody?: string | Buffer | null; signature?: unknown; hottokHeader?: unknown }
): WebhookAuthResult {
  // Mesma resposta para cliente inexistente e segredo errado (não revela quais ids existem).
  if (!client || !client.isActive || !client.salesWebhookSecret || !safeEqual(input.key, client.salesWebhookSecret)) {
    return { ok: false, status: 401, error: "Webhook não autorizado: confira a URL copiada da tela do CRM." };
  }
  if (platform === "KIWIFY") {
    if (!client.kiwifyWebhookToken) return { ok: false, status: 401, error: "Token da Kiwify não cadastrado no CRM do cliente." };
    if (!verifyKiwifySignature(input.body, input.rawBody, input.signature, client.kiwifyWebhookToken))
      return { ok: false, status: 401, error: "Assinatura da Kiwify inválida." };
  } else if (platform === "HOTMART") {
    if (!client.hotmartHottok) return { ok: false, status: 401, error: "Hottok da Hotmart não cadastrado no CRM do cliente." };
    if (!verifyHotmartHottok(input.hottokHeader, input.body, client.hotmartHottok)) return { ok: false, status: 401, error: "Hottok da Hotmart inválido." };
  } else {
    if (!client.eduzzWebhookKey) return { ok: false, status: 401, error: "Chave da Eduzz não cadastrada no CRM do cliente." };
    if (!verifyEduzzKey(input.body, client.eduzzWebhookKey)) return { ok: false, status: 401, error: "Chave da Eduzz inválida." };
  }
  return { ok: true, clientId: client.id };
}

/** Lê ?client= e ?key= da URL, carrega o cliente e aplica `decideWebhookAuth`. */
export async function authenticateSalesWebhook(req: Request, platform: SalesPlatform): Promise<WebhookAuthResult> {
  const clientId = typeof req.query.client === "string" ? req.query.client.slice(0, 100) : "";
  const client = clientId
    ? await prisma.client.findUnique({
        where: { id: clientId },
        select: { id: true, isActive: true, salesWebhookSecret: true, kiwifyWebhookToken: true, hotmartHottok: true, eduzzWebhookKey: true },
      })
    : null;
  return decideWebhookAuth(platform, client, {
    key: req.query.key,
    body: req.body,
    rawBody: (req as Request & { rawBody?: Buffer }).rawBody ?? null,
    signature: req.query.signature,
    hottokHeader: req.headers["x-hotmart-hottok"],
  });
}
