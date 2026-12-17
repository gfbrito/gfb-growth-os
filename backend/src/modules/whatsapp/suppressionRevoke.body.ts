/**
 * 1.10b-1: validação do corpo de POST /api/whatsapp/suppressions/revoke, sem banco (testável sem env).
 */
import { contactKey } from "../../utils/phone.js";
import { MAX_REVOKE_REASON_LEN, type SuppressionScope } from "../channels/suppressions.js";

export type ParsedRevokeBody =
  | { ok: true; mode: "id"; suppressionId: string; motivo: string }
  | {
      ok: true;
      mode: "contact";
      scope: SuppressionScope;
      clientId: string | null;
      contactKey: string;
      motivo: string;
    }
  | { ok: false; error: string; code: string };

const trimStr = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Valida o corpo da revogação sem tocar no banco. */
export function parseRevokeBody(raw: unknown): ParsedRevokeBody {
  const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const motivo = trimStr(b.motivo) || trimStr(b.reason);
  if (!motivo || motivo.length > MAX_REVOKE_REASON_LEN) {
    return {
      ok: false,
      error: `Informe o motivo da revogação (até ${MAX_REVOKE_REASON_LEN} caracteres).`,
      code: "INVALID_REASON",
    };
  }

  const suppressionId = trimStr(b.suppressionId);
  const phone = trimStr(b.phone);
  if (suppressionId && phone) {
    return { ok: false, error: "Informe apenas suppressionId ou telefone, não ambos.", code: "AMBIGUOUS_TARGET" };
  }
  if (!suppressionId && !phone) {
    return { ok: false, error: "Informe suppressionId ou telefone para revogar o descadastro.", code: "INVALID_TARGET" };
  }

  if (suppressionId) {
    if (suppressionId.length > 128) {
      return { ok: false, error: "Identificador do descadastro inválido.", code: "INVALID_TARGET" };
    }
    return { ok: true, mode: "id", suppressionId, motivo };
  }

  const key = contactKey(phone);
  if (!key) {
    return { ok: false, error: "Telefone inválido.", code: "INVALID_PHONE" };
  }

  const rawScope = trimStr(b.scope) || "client";
  if (rawScope !== "client" && rawScope !== "organization") {
    return { ok: false, error: "Escopo inválido. Use client ou organization.", code: "INVALID_SCOPE" };
  }
  const clientId = trimStr(b.clientId) || null;
  if (rawScope === "client" && !clientId) {
    return {
      ok: false,
      error: "Informe o cliente para revogar um descadastro de escopo cliente.",
      code: "MISSING_CLIENT_ID",
    };
  }
  if (rawScope === "organization" && clientId) {
    return {
      ok: false,
      error: "Não informe clientId quando o escopo for organization.",
      code: "CLIENT_ID_NOT_ALLOWED",
    };
  }
  return { ok: true, mode: "contact", scope: rawScope, clientId, contactKey: key, motivo };
}
