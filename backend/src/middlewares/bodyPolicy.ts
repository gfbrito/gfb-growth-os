import type { Request, Response, NextFunction } from "express";

/** Rotas de importação que aceitam JSON de até 10 MB. */
export const LARGE_JSON_PATHS = ["/api/crm/import-csv", "/api/crm/leads/import-csv", "/api/whatsapp/leadradar/import"];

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
];

/** Webhooks de venda que podem chegar como formulário (application/x-www-form-urlencoded). */
export const FORM_WEBHOOK_PATHS = ["/api/webhooks/kiwify", "/api/webhooks/hotmart", "/api/webhooks/eduzz"];

const FORM_TYPES = ["application/x-www-form-urlencoded", "multipart/form-data"];

function isFormWebhook(path: string): boolean {
  return FORM_WEBHOOK_PATHS.some((p) => path === p);
}

/**
 * Recusa (415) corpo de formulário em /api/*, exceto nos webhooks de venda.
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
