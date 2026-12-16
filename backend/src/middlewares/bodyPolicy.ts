import type { Request, Response, NextFunction } from "express";

/** Rotas de importação que aceitam JSON de até 10 MB. */
export const LARGE_JSON_PATHS = ["/api/crm/import-csv", "/api/crm/leads/import-csv"];

/** Rotas públicas de ingestão (webhooks e coleta): corpo pequeno, até 100 KB. */
export const PUBLIC_INGEST_BODY_PATHS = [
  "/api/webhook/kiwify",
  "/api/webhooks/kiwify",
  "/api/webhooks/hotmart",
  "/api/webhooks/eduzz",
  "/api/events",
  "/api/checkout-intent",
  "/api/launches/participant-webhook",
  "/api/whatsapp/click-redirect",
  "/api/whatsapp/inbound-webhook",
  "/api/webhooks/whatsapp/evogo",
  "/api/webhooks/whatsapp/evolution",
  "/api/webhooks/meta/deauthorize",
];

/** Teto do corpo nos webhooks da Meta. Decisão do plano, sem fonte oficial da Meta (N26). */
export const META_WEBHOOK_BODY_LIMIT = "2mb";

/**
 * Webhooks da Meta (Instagram, leadgen e WhatsApp Cloud). Parser próprio com corpo cru
 * (HMAC do X-Hub-Signature-256), registrado antes do de 100 KB e do genérico.
 * Não entram em PUBLIC_INGEST_BODY_PATHS.
 */
export const META_WEBHOOK_PATHS = ["/api/webhooks/meta/instagram", "/api/webhooks/meta/whatsapp", "/api/webhooks/meta/leadgen"];

/** Webhooks que podem chegar como formulário: os de venda e o deauthorize da Meta (signed_request). */
export const FORM_WEBHOOK_PATHS = ["/api/webhooks/kiwify", "/api/webhooks/hotmart", "/api/webhooks/eduzz", "/api/webhooks/meta/deauthorize"];

const FORM_TYPES = ["application/x-www-form-urlencoded", "multipart/form-data"];

function isFormWebhook(path: string): boolean {
  return FORM_WEBHOOK_PATHS.some((p) => path === p);
}

/**
 * Recusa (415) corpo de formulário em /api/*, exceto em FORM_WEBHOOK_PATHS.
 * Um <form> de outro subdomínio (mesmo "site" para o SameSite=Lax) não consegue
 * mandar JSON sem preflight de CORS; com isso, deixa de conseguir escrever na API.
 */
export function rejectFormBodies(req: Request, res: Response, next: NextFunction): void {
  if (!req.path.toLowerCase().startsWith("/api/")) return next();
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (FORM_TYPES.includes(type) && !isFormWebhook(req.path)) {
    res.status(415).json({ error: "Envie os dados como JSON", code: "UNSUPPORTED_MEDIA_TYPE" });
    return;
  }
  next();
}

/** Prefixo dos webhooks cuja assinatura é calculada sobre o corpo cru (Kiwify e Meta). */
export const RAW_BODY_PREFIX = "/api/webhooks/";

/**
 * `verify` do express.json/urlencoded: guarda o corpo cru em `req.rawBody` só nas rotas
 * /api/webhooks/* (o HMAC da Kiwify e da Meta é conferido sobre os bytes recebidos, não sobre o JSON
 * re-serializado). Nas outras rotas não guarda nada (memória). Usa originalUrl porque o
 * app.use(caminho, ...) corta o prefixo de req.url.
 */
export function keepRawBodyForWebhooks(req: { originalUrl?: string; url?: string; rawBody?: Buffer }, _res: unknown, buf: Buffer): void {
  const url = req.originalUrl ?? req.url ?? "";
  if (url.startsWith(RAW_BODY_PREFIX) && buf?.length) req.rawBody = Buffer.from(buf);
}

/** Coleta do snippet: aceita JSON e também text/plain (sendBeacon sem preflight de CORS). */
export const TRACKING_INGEST_PATHS = ["/api/events", "/api/checkout-intent"];

/** Corpo de text/plain com JSON → objeto; qualquer outra coisa → objeto vazio. */
export function parseBeaconBody(body: unknown): Record<string, any> {
  if (typeof body === "string") {
    try {
      const v = JSON.parse(body);
      return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, any>) : {};
}
