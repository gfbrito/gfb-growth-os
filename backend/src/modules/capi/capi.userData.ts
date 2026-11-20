/**
 * user_data da API de Conversões (site, venda, WhatsApp). Hash SHA-256 do dado normalizado;
 * campo ausente fica ausente (nada de IP/UA inventado, LGPD-9).
 */
import { createHash } from "node:crypto";
import { normalizePhoneDigits } from "../../utils/phone.js";

export function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

const isSha256 = (s: string) => /^[0-9a-f]{64}$/.test(s);

/** Minúsculas, sem acento, sem pontuação (regra da Meta para fn/ln/ct). */
function normName(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");
}

export interface UserDataInput {
  email?: string | null;
  phone?: string | null;
  name?: string | null;
  fbp?: string | null;
  fbc?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  externalId?: string | null;
  /** País (ISO-2). Contatos daqui são do Brasil: "br" por padrão quando há telefone/e-mail. */
  country?: string | null;
}

export function buildUserData(p: UserDataInput): Record<string, unknown> {
  const u: Record<string, unknown> = {};
  const email = typeof p.email === "string" ? p.email.trim().toLowerCase() : "";
  if (email) u.em = [isSha256(email) ? email : sha256Hex(email)];
  const ph = normalizePhoneDigits(p.phone ?? null);
  if (ph) u.ph = [sha256Hex(ph)];
  if (p.name) {
    const parts = p.name.trim().split(/\s+/);
    const fn = normName(parts[0] || "");
    const ln = parts.length > 1 ? normName(parts[parts.length - 1]) : "";
    if (fn) u.fn = [sha256Hex(fn)];
    if (ln) u.ln = [sha256Hex(ln)];
  }
  if (p.fbp) u.fbp = p.fbp;
  if (p.fbc) u.fbc = p.fbc;
  if (p.ip) u.client_ip_address = p.ip;
  if (p.userAgent) u.client_user_agent = p.userAgent;
  if (p.externalId) u.external_id = [sha256Hex(p.externalId.trim())];
  const country = (p.country ?? (email || ph ? "br" : "")).trim().toLowerCase();
  if (country) u.country = [sha256Hex(country)];
  return u;
}
