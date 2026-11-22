/**
 * Público das mensagens manuais (push_campaigns) e dos destinatários das regras (push_rules).
 *
 * { tipo, clientIds?, userIds? }:
 * - "equipe":   usuários da agência (SUPER_ADMIN/OWNER/ADMIN/GESTOR) ativos da organização;
 * - "clientes": usuários do cliente (CLIENT/COLLABORATOR) vinculados (client_members com algum módulo)
 *               a um dos clientIds (null/ausente = qualquer cliente da organização);
 * - "todos":    equipe + clientes;
 * - "usuarios": exatamente os userIds (ativos e membros da organização).
 * Mensagens manuais ignoram as preferências de evento (são da agência), mas respeitam usuário ativo e organização.
 *
 * Quem pode criar (canManagePush / checkAudienceFor):
 * - OWNER/ADMIN/SUPER_ADMIN: qualquer público da organização;
 * - GESTOR: só "clientes" com clientIds explícitos entre os clientes que acessa, ou "usuarios" cujos usuários
 *   sejam ele mesmo ou usuários do cliente desses clientes;
 * - CLIENT/COLLABORATOR: nunca.
 */
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { isUnrestrictedRole, sanitizeModules, type AccessMap } from "../../middlewares/access.js";
import { isInternalRole, type RecipientMember } from "./push.service.js";
import type { ParseResult } from "./push.validation.js";

export const AUDIENCE_TYPES = ["equipe", "clientes", "todos", "usuarios"] as const;
export type AudienceType = (typeof AUDIENCE_TYPES)[number];
export interface Audience {
  tipo: AudienceType;
  clientIds: string[] | null;
  userIds: string[];
}

export const MAX_AUDIENCE_IDS = 500;

const idList = (v: unknown): string[] | null | "invalid" => {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length > MAX_AUDIENCE_IDS) return "invalid";
  if (!v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 64)) return "invalid";
  return [...new Set(v as string[])];
};

/** Valida o formato (não a permissão). */
export function parseAudience(v: unknown): ParseResult<Audience> {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : null) as Record<string, unknown> | null;
  if (!o || !(AUDIENCE_TYPES as readonly unknown[]).includes(o.tipo)) return { ok: false, error: "Público inválido (tipo: equipe, clientes, todos ou usuarios)" };
  const clientIds = idList(o.clientIds);
  const userIds = idList(o.userIds);
  if (clientIds === "invalid") return { ok: false, error: "Lista de clientes do público inválida" };
  if (userIds === "invalid") return { ok: false, error: "Lista de usuários do público inválida" };
  const tipo = o.tipo as AudienceType;
  if (tipo === "usuarios" && !userIds?.length) return { ok: false, error: "Escolha ao menos um usuário" };
  if (clientIds && !clientIds.length && (tipo === "clientes" || tipo === "todos")) return { ok: false, error: "Escolha ao menos um cliente" };
  return { ok: true, value: { tipo, clientIds: tipo === "usuarios" || tipo === "equipe" ? null : clientIds, userIds: tipo === "usuarios" ? userIds! : [] } };
}

export interface AudienceMember extends RecipientMember {
  /** Clientes vinculados (client_members com algum módulo). */
  clientIds: string[];
}

/** Usuários do público (puro; testado em push.campaigns.test.ts). */
export function resolveAudience(a: Audience, members: AudienceMember[]): string[] {
  const out = new Set<string>();
  const want = a.clientIds ? new Set(a.clientIds) : null;
  const explicit = new Set(a.userIds);
  for (const m of members) {
    if (!m.isActive) continue;
    const team = isInternalRole(m.role);
    if (a.tipo === "usuarios") {
      if (explicit.has(m.userId)) out.add(m.userId);
      continue;
    }
    if (team && (a.tipo === "equipe" || a.tipo === "todos")) out.add(m.userId);
    if (!team && (a.tipo === "clientes" || a.tipo === "todos")) {
      if (m.clientIds.length && (!want || m.clientIds.some((c) => want.has(c)))) out.add(m.userId);
    }
  }
  return [...out];
}

/** Membros da organização com os clientes vinculados de cada um. */
export async function loadAudienceMembers(organizationId: string): Promise<AudienceMember[]> {
  const [rows, links] = await Promise.all([
    prisma.organizationMember.findMany({ where: { organizationId }, select: { userId: true, role: true, user: { select: { isActive: true } } } }),
    prisma.clientMember.findMany({ where: { client: { organizationId } }, select: { userId: true, clientId: true, modules: true } }),
  ]);
  const byUser = new Map<string, string[]>();
  for (const l of links) {
    if (!sanitizeModules(l.modules).length) continue;
    (byUser.get(l.userId) ?? (byUser.set(l.userId, []), byUser.get(l.userId)!)).push(l.clientId);
  }
  return rows.map((r) => ({ userId: r.userId, role: r.role, isActive: r.user.isActive, clientIds: byUser.get(r.userId) ?? [] }));
}

export interface Actor {
  id: string;
  role: UserRole;
  organizationId?: string | null;
  access?: AccessMap | null;
}

/** Pode criar mensagens e regras? (OWNER/ADMIN/SUPER_ADMIN e GESTOR) */
export function canManagePush(u: Actor | undefined | null): boolean {
  return !!u && !!u.organizationId && (isUnrestrictedRole(u.role) || u.role === UserRole.GESTOR);
}

/** Cliente dentro do alcance do autor. */
export function actorHasClient(u: Actor, clientId: string): boolean {
  if (isUnrestrictedRole(u.role)) return true;
  return !!u.access && Object.hasOwn(u.access, clientId);
}

/**
 * Confere se o autor pode mirar este público (null = pode). `members` resolve os vínculos dos
 * usuários explícitos de "usuarios" (GESTOR só alcança a si mesmo e usuários do cliente dos seus clientes).
 */
export function checkAudienceFor(u: Actor, a: Audience, members: AudienceMember[]): string | null {
  if (!canManagePush(u)) return "Sem permissão para enviar notificações";
  if (isUnrestrictedRole(u.role)) {
    if (a.tipo === "usuarios") {
      const ids = new Set(members.map((m) => m.userId));
      if (a.userIds.some((id) => !ids.has(id))) return "Usuário fora da organização";
    }
    return null;
  }
  // GESTOR
  if (a.tipo === "equipe" || a.tipo === "todos") return "Gestor só pode enviar para usuários dos seus clientes";
  if (a.tipo === "clientes") {
    if (!a.clientIds?.length) return "Escolha os clientes do público";
    if (a.clientIds.some((c) => !actorHasClient(u, c))) return "Acesso negado a um dos clientes do público";
    return null;
  }
  const byId = new Map(members.map((m) => [m.userId, m]));
  for (const id of a.userIds) {
    if (id === u.id) continue;
    const m = byId.get(id);
    if (!m || isInternalRole(m.role) || !m.clientIds.some((c) => actorHasClient(u, c))) return "Gestor só pode enviar para usuários dos seus clientes";
  }
  return null;
}
