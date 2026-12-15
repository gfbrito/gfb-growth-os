import type { RequestHandler } from "express";

/** Segredos fornecidos pelo usuário nunca podem ser envelopes de cifra armazenados. */
const routes: Array<{ method: string; path: RegExp; fields: string[] }> = [
  { method: "POST", path: /^\/api\/clients\/?$/i, fields: ["metaToken"] },
  { method: "PUT", path: /^\/api\/clients\/[^/]+\/?$/i, fields: ["metaToken"] },
  { method: "POST", path: /^\/api\/clients\/[^/]+\/pixels\/?$/i, fields: ["capiToken"] },
  { method: "PATCH", path: /^\/api\/clients\/[^/]+\/pixels\/[^/]+\/?$/i, fields: ["capiToken"] },
  { method: "POST", path: /^\/api\/launches\/[^/]+\/webhooks\/?$/i, fields: ["secretToken"] },
  { method: "PATCH", path: /^\/api\/crm\/webhooks\/?$/i, fields: ["kiwify", "hotmart", "eduzz"] },
  { method: "PUT", path: /^\/api\/admin\/lead-notify\/settings\/whatsapp\/?$/i, fields: ["token"] },
  { method: "PUT", path: /^\/api\/admin\/lead-notify\/settings\/smtp\/?$/i, fields: ["pass"] },
  { method: "PUT", path: /^\/api\/admin\/whatsapp\/gateway(?:\/chips\/[^/]+\/token)?\/?$/i, fields: ["token"] },
];

export const rejectEncryptedInput: RequestHandler = (req, res, next) => {
  const route = routes.find(r => r.method === req.method && r.path.test(req.path));
  if (route?.fields.some(field => typeof req.body?.[field] === "string" && req.body[field].trim().startsWith("enc:"))) {
    res.status(400).json({ error: "valor inválido" });
    return;
  }
  next();
};
