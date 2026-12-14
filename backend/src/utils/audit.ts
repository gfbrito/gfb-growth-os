import { createHash } from "node:crypto";
import { logger } from "./logger.js";

/**
 * Trilha de auditoria de identidade no log (pino, nível info). Cada evento sai com
 * `audit: "<evento>"` para filtrar no Easypanel. Sem PII: ids de usuário e, quando
 * só há o e-mail digitado (login que falhou), um hash curto dele.
 */
export type AuditEvent =
  | "auth.login.ok"
  | "auth.login.fail"
  | "auth.login.blocked"
  | "auth.login.busy"
  | "auth.logout"
  | "auth.password.changed"
  | "auth.password.fail"
  | "auth.link.created"
  | "auth.link.used"
  | "auth.link.refused"
  | "user.created"
  | "user.updated"
  | "webhook.secret.read"
  | "webhook.secret.regenerated"
  | "webhook.tokens.updated"
  | "traffic.status.changed";

export function emailRef(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 12);
}

export function audit(event: AuditEvent, fields: Record<string, unknown>): void {
  logger.info({ audit: event, ...fields }, `audit ${event}`);
}
