/**
 * HUB.10: valor canônico de uma identidade ou afirmação antes de gravar. Puro.
 * Telefone e WhatsApp viram contactKey (HUB.11a); CNPJ e domínio usam a HUB.11b.
 */
import { createHash } from "node:crypto";
import { canonicalCnpj } from "../../../utils/cnpjBr.js";
import { dominioKey } from "../../../utils/dominioUrl.js";
import { contactKey } from "../../../utils/phoneBr.js";

export const IDENTITY_KINDS = [
  "WHATSAPP", "PHONE", "PAGE", "IG", "DOMAIN", "URL_PREFIX", "PIXEL", "DATASET", "WABA", "AD_ACCOUNT",
  "FORM", "LOCATION_PAGE", "GADS_CUSTOMER", "PLACE_ID", "GBP_LISTING", "MERCHANT_ID", "LEAD_WEBHOOK_HOST", "BUSINESS_NAME",
] as const;
export type IdentityKind = (typeof IDENTITY_KINDS)[number];

export interface ValorNormalizado {
  valueNorm: string;
  /** E.164 para telefone; null nos outros tipos (e em número sem DDD). */
  displayValue: string | null;
}

/** A mensagem de erro nunca repete o valor recebido (pode ser telefone). */
export function normalizarIdentidade(kind: IdentityKind, raw: string): ValorNormalizado {
  if (!IDENTITY_KINDS.includes(kind)) throw new Error("hub: tipo de identidade inválido");
  if (kind === "WHATSAPP" || kind === "PHONE") {
    const c = contactKey(raw);
    if (!c.ok || !c.key) throw new Error(`hub: telefone inválido (${c.reason})`);
    return { valueNorm: c.key, displayValue: c.e164 };
  }
  const valueNorm = kind === "DOMAIN" ? dominioKey(raw) : raw.trim();
  if (!valueNorm) throw new Error(`hub: valor inválido para ${kind}`);
  return { valueNorm, displayValue: null };
}

/** Valor canônico de um campo ("identity.<TIPO>", "unit.cnpj" ou texto livre). */
export function normalizarCampo(field: string, raw: string): string {
  if (field.startsWith("identity.")) return normalizarIdentidade(field.slice("identity.".length) as IdentityKind, raw).valueNorm;
  if (field === "unit.cnpj") {
    const cnpj = canonicalCnpj(raw);
    if (!cnpj) throw new Error("hub: CNPJ inválido");
    return cnpj;
  }
  const v = raw.trim();
  if (!field || !v) throw new Error("hub: campo ou valor vazio");
  return v;
}

export function valueHash(field: string, valueNorm: string): string {
  return createHash("sha256").update(`${field}|${valueNorm}`).digest("hex");
}
