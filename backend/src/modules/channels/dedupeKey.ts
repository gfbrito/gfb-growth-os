/**
 * Chave de deduplicação do inbound (IG.0 (g)). Única para webhook e consulta.
 * `<kind>:<id do provedor>`, com `:<status>` no fim em evento de status.
 * Sem id: `hash:` + sha256 de conta, tipo e hora do provedor. Sem id e sem hora: null.
 */
import { createHash } from "node:crypto";

export interface DedupeInput {
  kind: string;
  providerId?: string | null;
  status?: string | null;
  /** Conta externa (entry.id). */
  account: string;
  providerAt?: Date | null;
}

export function dedupeKey({ kind, providerId, status, account, providerAt }: DedupeInput): string | null {
  if (!kind) return null;
  if (providerId) return status ? `${kind}:${providerId}:${status}` : `${kind}:${providerId}`;
  if (!providerAt || Number.isNaN(providerAt.getTime())) return null;
  const h = createHash("sha256").update(JSON.stringify([account, kind, providerAt.toISOString()])).digest("hex");
  return `hash:${h}`;
}
