/**
 * Casamento de contatos para os scripts de manutenção (pura, sem banco):
 * - scripts/backfill-ads-crm-lead.mjs: liga ads_leads antigos ao contato do CRM (SA-4 passo 4);
 * - scripts/report-duplicate-leads.mjs: lista leads do mesmo cliente com o mesmo telefone (SA-3 passo 5).
 *
 * Telefone pela regra única (utils/phone.ts). Chave canônica: os dígitos com DDI; um número que
 * ficou com 10 ou 11 dígitos depois de normalizado (gravado com "+" mas sem DDI pelo antigo
 * createLead do CRM) é tratado como brasileiro e ganha 55, a mesma suposição de `phoneVariants`.
 * E-mail: aparado e em minúsculas.
 */
import { normalizePhoneDigits } from "../../utils/phone.js";

export function phoneKey(raw: string | null | undefined): string | null {
  const d = normalizePhoneDigits(raw);
  if (!d) return null;
  return d.length === 10 || d.length === 11 ? `55${d}` : d;
}

export function emailKey(raw: string | null | undefined): string | null {
  const e = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return e.includes("@") ? e : null;
}

export interface CrmLeadRow {
  id: string;
  email: string | null;
  secondaryEmails?: string[] | null;
  phone: string | null;
}

export interface LeadIndex {
  byPhone: Map<string, Set<string>>;
  byEmail: Map<string, Set<string>>;
}

function add(map: Map<string, Set<string>>, key: string | null, id: string): void {
  if (!key) return;
  let s = map.get(key);
  if (!s) map.set(key, (s = new Set()));
  s.add(id);
}

/** Índice dos contatos de UM cliente por telefone canônico e e-mail (principal e secundários). */
export function buildLeadIndex(leads: CrmLeadRow[]): LeadIndex {
  const idx: LeadIndex = { byPhone: new Map(), byEmail: new Map() };
  for (const l of leads) {
    add(idx.byPhone, phoneKey(l.phone), l.id);
    add(idx.byEmail, emailKey(l.email), l.id);
    for (const e of l.secondaryEmails ?? []) add(idx.byEmail, emailKey(e), l.id);
  }
  return idx;
}

export type MatchResult =
  | { kind: "match"; leadId: string; by: "phone" | "email" | "phone+email" }
  | { kind: "ambiguous"; reason: string }
  | { kind: "none" };

/**
 * Contato do CRM para um lead de anúncio. Só liga quando o resultado é único:
 * telefone e e-mail apontando para contatos diferentes, ou mais de um contato com a mesma
 * chave, viram "ambiguous" (o script não grava; fica para decisão manual).
 */
export function matchCrmLead(idx: LeadIndex, contact: { email?: string | null; phone?: string | null }): MatchResult {
  const pk = phoneKey(contact.phone);
  const ek = emailKey(contact.email);
  const byPhone = pk ? [...(idx.byPhone.get(pk) ?? [])] : [];
  const byEmail = ek ? [...(idx.byEmail.get(ek) ?? [])] : [];
  if (byPhone.length > 1) return { kind: "ambiguous", reason: `${byPhone.length} contatos com o mesmo telefone` };
  if (byEmail.length > 1) return { kind: "ambiguous", reason: `${byEmail.length} contatos com o mesmo e-mail` };
  const p = byPhone[0];
  const e = byEmail[0];
  if (p && e) return p === e ? { kind: "match", leadId: p, by: "phone+email" } : { kind: "ambiguous", reason: "telefone e e-mail apontam para contatos diferentes" };
  if (p) return { kind: "match", leadId: p, by: "phone" };
  if (e) return { kind: "match", leadId: e, by: "email" };
  return { kind: "none" };
}

/** Grupos de contatos (de UM cliente) com o mesmo telefone canônico. Só lista; não funde nada. */
export function duplicatePhoneGroups<T extends { id: string; phone: string | null }>(leads: T[]): Array<{ phone: string; leads: T[] }> {
  const groups = new Map<string, T[]>();
  for (const l of leads) {
    const k = phoneKey(l.phone);
    if (!k) continue;
    const g = groups.get(k);
    if (g) g.push(l);
    else groups.set(k, [l]);
  }
  return [...groups.entries()]
    .filter(([, g]) => g.length > 1)
    .map(([phone, g]) => ({ phone: `+${phone}`, leads: g }))
    .sort((a, b) => b.leads.length - a.leads.length || a.phone.localeCompare(b.phone));
}
