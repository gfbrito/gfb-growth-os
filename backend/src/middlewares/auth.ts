import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { prisma } from "../services/prisma.js";
import { UserRole } from "@prisma/client";

export type GrowthOsRole = "MASTER_AGENCY" | "AGENCY_OPERATOR" | "CLIENT_OWNER" | "CLIENT_ATTENDANT";

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  growthRole?: GrowthOsRole;
  organizationId?: string;
  clientId?: string;
  clientName?: string;
  clientSlug?: string;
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
export async function loadAuthenticatedUser(userId: string): Promise<AuthenticatedUser | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      memberships: { take: 1, orderBy: { createdAt: "asc" } },
      clientAccesses: {
        take: 1,
        orderBy: { createdAt: "asc" },
        include: { client: { select: { id: true, name: true, slug: true } } },
      },
    },
  });

  if (!user || !user.isActive) return null;

  const membership = user.memberships[0];
  const role = membership?.role ?? UserRole.CLIENT;
  const growthRole = toGrowthRole(role);
  const access = user.clientAccesses[0];

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role,
    growthRole,
    organizationId: membership?.organizationId,
    clientId: isClientRole(growthRole) ? access?.client.id : undefined,
    clientName: isClientRole(growthRole) ? access?.client.name : undefined,
    clientSlug: isClientRole(growthRole) ? access?.client.slug : undefined,
  };
}

/**
 * Middleware global: se houver um token válido, popula req.user. Não bloqueia —
 * quem bloqueia é requireAuth / requireApiAuth.
 *
 * Usuários da agência podem "entrar" na visão de um cliente com o header
 * X-Client-Id; usuários de cliente ficam SEMPRE presos ao próprio cliente
 * (o header é ignorado para eles).
 */
export async function authUserMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);
  if (!token) return next();

  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as { sub: string };
    const user = await loadAuthenticatedUser(decoded.sub);
    if (user) {
      if (!isClientRole(user.growthRole)) {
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

/**
 * Isolamento de usuários de cliente: se a requisição informa um clientId
 * (query, body ou params) diferente do cliente do usuário, responde 403.
 * Quando não informa, a query recebe o clientId do próprio usuário.
 * Usuários da agência não são afetados.
 */
export function enforceClientScope(req: Request, res: Response, next: NextFunction): void {
  const user = req.user;
  if (!user || !isClientRole(user.growthRole)) return next();
  if (!user.clientId) {
    res.status(403).json({ error: "Usuário sem cliente vinculado", code: "NO_CLIENT" });
    return;
  }
  const candidates = [req.query?.clientId, req.body?.clientId, (req.params as any)?.clientId].filter(
    (v) => typeof v === "string" && v !== ""
  );
  if (candidates.some((v) => v !== user.clientId)) {
    res.status(403).json({ error: "Acesso negado a este cliente", code: "CLIENT_ACCESS_DENIED" });
    return;
  }
  if (req.query && !req.query.clientId) (req.query as any).clientId = user.clientId;
  next();
}
