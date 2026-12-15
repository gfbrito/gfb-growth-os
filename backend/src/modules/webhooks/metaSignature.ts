/**
 * Guarda das rotas públicas de webhook da Meta (0.4).
 *
 * 1. Confere o X-Hub-Signature-256 (HMAC-SHA256 do corpo cru com o segredo do app) antes de
 *    qualquer acesso ao banco. Errada ou ausente: 401.
 * 2. Limite por IP só contra abuso: conta apenas as recusas. Assinatura válida nunca recebe 429,
 *    porque 429 faz a Meta repetir a entrega. Contador em memória, por processo.
 * 3. Parse do corpo dentro de try/catch: corpo malformado vira 400, não derruba o processo.
 *
 * Log: só `tipo` e `tamanho`. Nunca o corpo, o corpo cru nem texto de mensagem.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { fixedWindowCounter } from "../../middlewares/rateLimit.js";
import { logger } from "../../utils/logger.js";

const SIGNATURE_RE = /^sha256=([0-9a-f]{64})$/i;

export function verifyMetaSignature(rawBody: Buffer | null | undefined, header: unknown, secret: string | null | undefined): boolean {
  if (!rawBody || !rawBody.length || !secret || typeof header !== "string") return false;
  const m = SIGNATURE_RE.exec(header.trim());
  if (!m) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(m[1], "hex"));
}

interface GuardLimits {
  abuseWindowMs?: number;
  /** Recusas por IP na janela antes do 429. */
  abuseMax?: number;
}

/** Um segredo (`getSecret`) ou vários (`getSecrets`, atual e `_PREV` na troca). Nenhum preenchido: tudo recusado. */
export type MetaSignatureGuardOptions = GuardLimits &
  (
    | { getSecret: () => string | null | undefined; getSecrets?: never }
    | { getSecrets: () => Array<string | null | undefined>; getSecret?: never }
  );

function secretsOf(opts: MetaSignatureGuardOptions): string[] {
  const list = opts.getSecrets ? opts.getSecrets() : [opts.getSecret()];
  if (typeof list[0] !== "string" || !list[0].trim()) return [];
  return list.filter((s): s is string => typeof s === "string" && s.trim().length > 0);
}

function rawBodyOf(req: Request): Buffer | undefined {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (Buffer.isBuffer(raw)) return raw;
  return Buffer.isBuffer(req.body) ? req.body : undefined;
}

export function metaSignatureGuard(opts: MetaSignatureGuardOptions): RequestHandler {
  const abuse = fixedWindowCounter({ windowMs: opts.abuseWindowMs ?? 60_000, max: opts.abuseMax ?? 60 });

  return (req, res, next) => {
    const raw = rawBodyOf(req);
    const tamanho = raw?.length ?? 0;
    const header = req.headers["x-hub-signature-256"];

    const secrets = secretsOf(opts);
    if (!secrets.some((s) => verifyMetaSignature(raw, header, s))) {
      const { limited, retryAfterS } = abuse.hit(`ip:${req.ip ?? "unknown"}`);
      if (limited) {
        logger.debug({ tipo: "meta_webhook_limite", tamanho }, "Webhook da Meta: limite de recusas");
        res.setHeader("Retry-After", String(retryAfterS));
        res.status(429).json({ error: "Muitas requisições. Tente novamente em instantes.", code: "RATE_LIMIT", retryAfterS });
        return;
      }
      const tipo = !secrets.length ? "meta_webhook_sem_segredo" : header ? "meta_webhook_assinatura_invalida" : "meta_webhook_sem_assinatura";
      logger.warn({ tipo, tamanho }, "Webhook da Meta recusado");
      res.status(401).json({ error: "Assinatura inválida.", code: "INVALID_SIGNATURE" });
      return;
    }

    // express.raw deixa o corpo como Buffer; express.json já entrega objeto.
    if (Buffer.isBuffer(req.body) || req.body === undefined) {
      try {
        req.body = JSON.parse(raw!.toString("utf8"));
      } catch {
        logger.warn({ tipo: "meta_webhook_corpo_invalido", tamanho }, "Webhook da Meta com corpo inválido");
        res.status(400).json({ error: "Corpo inválido.", code: "INVALID_BODY" });
        return;
      }
    }
    next();
  };
}
