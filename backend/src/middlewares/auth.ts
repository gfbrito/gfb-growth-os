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
/** Único algoritmo aceito nos JWT de sessão (nada de depender do default da lib). */
export const JWT_ALGORITHMS: jwt.Algorithm[] = ["HS256"];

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
 * Retorna null se o usuário não existe, está inativo ou — quando `sessionVersion`
 * é informado (claim `sv` do JWT) — se a sessão foi revogada.
 */
export async function loadAuthenticatedUser(
  userId: string,
  preferredClientId?: string | null,
  sessionVersion?: number,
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
  if (sessionVersion !== undefined && sessionVersion !== user.sessionVersion) return null;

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
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: JWT_ALGORITHMS }) as { sub: string; sv?: unknown };
    const wanted = requestedClientId(req);
    // Token sem `sv` (anterior às sessões revogáveis) vale como versão 0
    const sv = typeof decoded.sv === "number" ? decoded.sv : 0;
    const user = await loadAuthenticatedUser(decoded.sub, wanted, sv);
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
 * Grupos de rotas públicas de ingestão (webhooks e coleta de dados vindos de fora).
 * Cada grupo só fica aberto se estiver listado em `PUBLIC_INGEST_ENABLED`
 * (ex.: `PUBLIC_INGEST_ENABLED=sales_webhooks,tracking`). Vazio = tudo fechado:
 * as rotas /api caem no portão de login (401) e o snippet /s/*.js responde 404.
 * Assim cada equipe religa o próprio grupo quando o módulo estiver pronto.
 */
export const PUBLIC_INGEST_GROUPS = ["sales_webhooks", "tracking", "launch_webhooks", "whatsapp_click", "meta_webhooks"] as const;
export type PublicIngestGroup = (typeof PUBLIC_INGEST_GROUPS)[number];

/** Nome antigo aceito como apelido. `whatsapp_inbound` libera só o click-redirect. */
const INGEST_ALIASES: Record<string, PublicIngestGroup> = { whatsapp_inbound: "whatsapp_click" };

/** Lê a lista da variável de ambiente. Nomes desconhecidos são ignorados (e devolvidos em `unknown`); apelidos usados vão em `deprecated`. */
export function parsePublicIngest(raw: string | undefined): {
  enabled: Set<PublicIngestGroup>;
  unknown: string[];
  deprecated: string[];
} {
  const enabled = new Set<PublicIngestGroup>();
  const unknown: string[] = [];
  const deprecated: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    let name = part.trim().toLowerCase();
    if (!name) continue;
    if (Object.hasOwn(INGEST_ALIASES, name)) {
      if (!deprecated.includes(name)) deprecated.push(name);
      name = INGEST_ALIASES[name];
    }
    if ((PUBLIC_INGEST_GROUPS as readonly string[]).includes(name)) enabled.add(name as PublicIngestGroup);
    else unknown.push(name);
  }
  return { enabled, unknown, deprecated };
}

let ingestConfig = parsePublicIngest(process.env.PUBLIC_INGEST_ENABLED);

/** Grupos abertos agora (para o log de boot). */
export function publicIngestStatus(): { enabled: PublicIngestGroup[]; unknown: string[]; deprecated: string[] } {
  return { enabled: [...ingestConfig.enabled], unknown: ingestConfig.unknown, deprecated: ingestConfig.deprecated };
}

/** Só para testes: troca a configuração sem reiniciar o processo. */
export function setPublicIngestForTests(raw: string | undefined): void {
  ingestConfig = parsePublicIngest(raw);
}

/**
 * Rotas que continuam públicas (chamadas por sites de clientes, plataformas de
 * pagamento, Evolution API ou pelo lead clicando num link).
 * Flag `i`: a comparação não depende de maiúsculas (o roteamento é case-sensitive
 * em server.ts, então "/API/..." nunca chega a um handler público por engano).
 * Rotas com `group` só valem quando o grupo está em PUBLIC_INGEST_ENABLED.
 */
const PUBLIC_ROUTES: Array<{ method: string; pattern: RegExp; group?: PublicIngestGroup }> = [
  { method: "GET", pattern: /^\/health$/i },
  { method: "POST", pattern: /^\/api\/auth\/(login|logout|refresh)$/i },
  // Link de definir senha (token no corpo; limite por IP na própria rota)
  { method: "POST", pattern: /^\/api\/auth\/access-link\/(check|use)$/i },
  // Lançamentos: redirect do lead (página escapada; ver launch.controller)
  { method: "GET", pattern: /^\/l\/[^/]+$/i },
  // Relatório público por link (token revogável; rate limit na própria rota). A página /r/:token é do SPA.
  { method: "GET", pattern: /^\/api\/public\/reports\/[^/]+$/i },
  { method: "GET", pattern: /^\/api\/public\/reports\/[^/]+\/thumb\/[^/]+$/i },
  // IG.7b/2: link rastreado das automações (/r/:token/:ref, 2 segmentos; a rota responde 404 com a chave desligada).
  { method: "GET", pattern: /^\/r\/[^/]+\/[^/]+$/i },
  // Tracking / CAPI (snippet instalado no site do cliente)
  { method: "GET", pattern: /^\/s\/[^/]+\.js$/i, group: "tracking" },
  { method: "POST", pattern: /^\/api\/events$/i, group: "tracking" },
  { method: "POST", pattern: /^\/api\/checkout-intent$/i, group: "tracking" },
  // Webhooks de plataformas de venda
  { method: "POST", pattern: /^\/api\/webhook\/kiwify\/[^/]+$/i, group: "sales_webhooks" },
  { method: "POST", pattern: /^\/api\/webhooks\/(kiwify|hotmart|eduzz)$/i, group: "sales_webhooks" },
  // Lançamentos: webhook de participantes (Evolution)
  { method: "POST", pattern: /^\/api\/launches\/participant-webhook$/i, group: "launch_webhooks" },
  // WhatsApp: clique rastreado do site. /api/whatsapp/inbound-webhook fica fechada até a Fase 1 (autenticação própria).
  { method: "POST", pattern: /^\/api\/whatsapp\/click-redirect$/i, group: "whatsapp_click" },
  { method: "POST", pattern: /^\/api\/webhooks\/whatsapp\/evogo\/[^/]+\/[^/]+$/i, group: "meta_webhooks" },
  { method: "POST", pattern: /^\/api\/webhooks\/whatsapp\/evolution\/[^/]+\/[^/]+$/i, group: "meta_webhooks" },
  // Webhooks da Meta: GET é a verificação do hub.challenge, POST são os eventos.
  { method: "GET", pattern: /^\/api\/webhooks\/meta\/(instagram|leadgen|whatsapp)$/i, group: "meta_webhooks" },
  { method: "POST", pattern: /^\/api\/webhooks\/meta\/(instagram|leadgen|whatsapp)$/i, group: "meta_webhooks" },
  // App removido pelo cliente: formulário com signed_request (IG.6b-c)
  { method: "POST", pattern: /^\/api\/webhooks\/meta\/deauthorize$/i, group: "meta_webhooks" },
];

function matchPublicRoute(method: string, path: string) {
  return PUBLIC_ROUTES.find((r) => r.method === method && r.pattern.test(path));
}

export function isPublicRoute(method: string, path: string): boolean {
  const route = matchPublicRoute(method, path);
  return !!route && (!route.group || ingestConfig.enabled.has(route.group));
}

/**
 * Portão global da API: toda rota /api/* exige login, exceto as públicas acima.
 * Rotas fora de /api (arquivos estáticos do SPA, /s/*.js, /l/:slug) passam.
 */
export function requireApiAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "OPTIONS") return next();
  const route = matchPublicRoute(req.method, req.path);
  if (route && (!route.group || ingestConfig.enabled.has(route.group))) return next();
  // Rota pública fora de /api (snippet /s/*.js) com o grupo desligado: some (404)
  if (route && !req.path.toLowerCase().startsWith("/api")) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  // Prefixo checado sem caixa: "/API/..." também exige login
  if (!req.path.toLowerCase().startsWith("/api")) return next();
  if (!req.user) {
    res.status(401).json({ error: "Authentication required", code: "UNAUTHORIZED" });
    return;
  }
  next();
}
