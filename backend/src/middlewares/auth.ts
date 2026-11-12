import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { prisma } from "../services/prisma.js";
import { UserRole } from "@prisma/client";
import { ACTIVE_CLIENT_COOKIE, type AccessMap, isUnrestrictedRole, sanitizeModules } from "./access.js";

export type GrowthOsRole = "MASTER_AGENCY" | "AGENCY_OPERATOR" | "CLIENT_OWNER" | "CLIENT_ATTENDANT";

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  growthRole?: GrowthOsRole;
  organizationId?: string;
  /** Cliente ativo. Para usuário restrito, sempre um dos clientes de `access`. */
  clientId?: string;
  clientName?: string;
  clientSlug?: string;
  /** clientId → módulos liberados. null = irrestrito (OWNER/ADMIN/SUPER_ADMIN). */
  access: AccessMap | null;
  /** Clientes do usuário restrito, na ordem de vínculo (para trocar o cliente ativo). */
  scopedClients?: Array<{ id: string; name: string; slug: string }>;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export const ACCESS_COOKIE = "access_token";
export const REFRESH_COOKIE = "refresh_token";

/** Mapeia o papel do banco (UserRole) para o perfil RBAC do Growth OS. */
export function toGrowthRole(role: UserRole): GrowthOsRole {
  switch (role) {
    case UserRole.SUPER_ADMIN:
    case UserRole.OWNER:
      return "MASTER_AGENCY";
    case UserRole.ADMIN:
    case UserRole.GESTOR:
      return "AGENCY_OPERATOR";
    case UserRole.COLLABORATOR:
      return "CLIENT_ATTENDANT";
    case UserRole.CLIENT:
    default:
      return "CLIENT_OWNER";
  }
}

export function isClientRole(growthRole?: GrowthOsRole): boolean {
  return growthRole === "CLIENT_OWNER" || growthRole === "CLIENT_ATTENDANT";
}

/** Extrai o access token do cookie httpOnly ou do header Authorization: Bearer. */
export function extractToken(req: Request): string | undefined {
  const fromCookie = req.cookies?.[ACCESS_COOKIE];
  if (fromCookie) return fromCookie;
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7);
  return undefined;
}

/**
 * Carrega o usuário a partir do id do token, já resolvendo organização, papel
 * e — para usuários de cliente — o cliente vinculado.
 * Retorna null se o usuário não existe ou está inativo.
 */
export async function loadAuthenticatedUser(
  userId: string,
  preferredClientId?: string | null,
): Promise<AuthenticatedUser | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      memberships: { take: 1, orderBy: { createdAt: "asc" } },
      clientAccesses: {
        orderBy: { createdAt: "asc" },
        include: { client: { select: { id: true, name: true, tradeName: true, slug: true, organizationId: true } } },
      },
    },
  });

  if (!user || !user.isActive) return null;

  const membership = user.memberships[0];
  const role = membership?.role ?? UserRole.CLIENT;
  const growthRole = toGrowthRole(role);
  const base = {
    id: user.id,
    email: user.email,
    name: user.name,
    role,
    growthRole,
    organizationId: membership?.organizationId,
  };

  if (isUnrestrictedRole(role)) return { ...base, access: null };

  // Restrito: só clientes da própria organização, com pelo menos um módulo
  const accesses = user.clientAccesses.filter(
    (ca) => ca.client.organizationId === membership?.organizationId && sanitizeModules(ca.modules).length > 0,
  );
  const access: AccessMap = {};
  for (const ca of accesses) access[ca.client.id] = sanitizeModules(ca.modules);
  const active =
    (preferredClientId && accesses.find((ca) => ca.client.id === preferredClientId)) || accesses[0] || null;

  return {
    ...base,
    access,
    scopedClients: accesses.map((ca) => ({
      id: ca.client.id,
      name: ca.client.tradeName || ca.client.name,
      slug: ca.client.slug,
    })),
    clientId: active?.client.id,
    clientName: active ? active.client.tradeName || active.client.name : undefined,
    clientSlug: active?.client.slug,
  };
}

/** Cliente pedido pelo navegador: header X-Client-Id ou cookie do cliente ativo. */
export function requestedClientId(req: Request): string | undefined {
  const header = req.headers["x-client-id"];
  if (typeof header === "string" && header) return header;
  const cookie = req.cookies?.[ACTIVE_CLIENT_COOKIE];
  return typeof cookie === "string" && cookie ? cookie : undefined;
}

/**
 * Middleware global: se houver um token válido, popula req.user. Não bloqueia —
 * quem bloqueia é requireAuth / requireApiAuth.
 *
 * Usuários irrestritos podem "entrar" na visão de um cliente com o header
 * X-Client-Id. Usuários restritos (GESTOR/CLIENT/COLLABORATOR) só trocam entre
 * os próprios clientes (header ou cookie gfb_active_client); fora disso, ficam
 * no primeiro cliente vinculado.
 */
export async function authUserMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);
  if (!token) return next();

  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as { sub: string };
    const wanted = requestedClientId(req);
    const user = await loadAuthenticatedUser(decoded.sub, wanted);
    if (user) {
      // Irrestrito: o header escolhe o cliente da visão (o cookie só vale para restritos)
      if (user.access === null) {
        const headerClientId = req.headers["x-client-id"];
        if (typeof headerClientId === "string" && headerClientId) user.clientId = headerClientId;
      }
      req.user = user;
    }
  } catch {
    // Token inválido/expirado: segue como anônimo; rotas privadas respondem 401.
  }
  next();
}

/** Bloqueia a rota se não houver usuário autenticado. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required", code: "UNAUTHORIZED" });
    return;
  }
  next();
}

/**
 * Rotas que continuam públicas (chamadas por sites de clientes, plataformas de
 * pagamento, Evolution API ou pelo lead clicando num link).
 * Flag `i`: a comparação não depende de maiúsculas (o roteamento é case-sensitive
 * em server.ts, então "/API/..." nunca chega a um handler público por engano).
 */
const PUBLIC_ROUTES: Array<{ method: string; pattern: RegExp }> = [
  { method: "GET", pattern: /^\/health$/i },
  { method: "POST", pattern: /^\/api\/auth\/(login|logout|refresh)$/i },
  // Tracking / CAPI (snippet instalado no site do cliente)
  { method: "GET", pattern: /^\/s\/[^/]+\.js$/i },
  { method: "POST", pattern: /^\/api\/events$/i },
  { method: "POST", pattern: /^\/api\/checkout-intent$/i },
  // Webhooks de plataformas de venda
  { method: "POST", pattern: /^\/api\/webhook\/kiwify\/[^/]+$/i },
  { method: "POST", pattern: /^\/api\/webhooks\/(kiwify|hotmart|eduzz)$/i },
  // Lançamentos: redirect do lead e webhook de participantes (Evolution)
  { method: "GET", pattern: /^\/l\/[^/]+$/i },
  { method: "POST", pattern: /^\/api\/launches\/participant-webhook$/i },
  // WhatsApp: clique rastreado do site e mensagens recebidas (Evolution)
  { method: "POST", pattern: /^\/api\/whatsapp\/click-redirect$/i },
  { method: "POST", pattern: /^\/api\/whatsapp\/inbound-webhook$/i },
];

export function isPublicRoute(method: string, path: string): boolean {
  return PUBLIC_ROUTES.some((r) => r.method === method && r.pattern.test(path));
}

/**
 * Portão global da API: toda rota /api/* exige login, exceto as públicas acima.
 * Rotas fora de /api (arquivos estáticos do SPA, /s/*.js, /l/:slug) passam.
 */
export function requireApiAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "OPTIONS") return next();
  if (isPublicRoute(req.method, req.path)) return next();
  // Prefixo checado sem caixa: "/API/..." também exige login
  if (!req.path.toLowerCase().startsWith("/api")) return next();
  if (!req.user) {
    res.status(401).json({ error: "Authentication required", code: "UNAUTHORIZED" });
    return;
  }
  next();
}
