import pino from "pino";
import { env } from "../config/env.js";

/**
 * Campos removidos dos logs: segredos (senhas, tokens, chaves) e dados pessoais
 * (e-mail, telefone, documento). Cada chave vale no topo e um nível abaixo
 * (ex.: `email` e `customer.email`). Para correlacionar sem PII, logue ids.
 */
const SENSITIVE_KEYS = [
  // segredos
  "password",
  "passwordHash",
  "currentPassword",
  "newPassword",
  "token",
  "accessToken",
  "access_token",
  "refreshToken",
  "refresh_token",
  "capiToken",
  "metaToken",
  "accessTokenEnc",
  "secret",
  "apiKey",
  "apikey",
  "smtpPass",
  "authorization",
  "cookie",
  // dados pessoais
  "email",
  "phone",
  "number",
  // `whatsapp` e o objeto de status do aviso de lead ({sent, failed, skipped, error}) NAO sao PII:
  // mascara so os valores de numero dentro dele (e `whatsapp` como texto, ver REDACT_PATHS)
  "recipientPhone",
  "cpf",
  "document",
  // conteúdo e ids de pessoas nos webhooks da Meta (Instagram, WhatsApp)
  "text",
  "message",
  "comment",
  "recipient",
  "recipientName",
  "username",
  "igsid",
  "payload",
];

export const REDACT_PATHS = [
  ...SENSITIVE_KEYS,
  ...SENSITIVE_KEYS.map((k) => `*.${k}`),
  "whatsapp.number",
  "whatsapp.phone",
  "whatsapp.to",
  "*.whatsapp.number",
  "*.whatsapp.phone",
  "*.whatsapp.to",
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
];

export const logger = pino({
  level: env.NODE_ENV === "production" ? "info" : "debug",
  redact: {
    paths: REDACT_PATHS,
    remove: true,
  },
  transport:
    env.NODE_ENV !== "production"
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "SYS:standard",
            ignore: "pid,hostname",
          },
        }
      : undefined,
});
