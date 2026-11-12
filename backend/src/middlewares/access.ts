/**
 * Acesso por cliente e por módulo.
 *
 * - OWNER / ADMIN / SUPER_ADMIN: irrestritos (user.access === null).
 * - GESTOR, CLIENT e COLLABORATOR: só os clientes em client_members e, em cada
 *   cliente, só os módulos marcados ali (client_members.modules).
 *
 * enforceAccess nega por padrão: para usuário restrito, toda rota /api que não é
 * de um módulo nem compartilhada (SHARED_PATHS) responde 403.
 */
import { Request, Response, NextFunction } from "express";
import { UserRole } from "@prisma/client";
import { isPublicRoute } from "./auth.js";

export const MODULE_KEYS = ["dashboard", "organic", "traffic", "tasks", "reports", "crm", "whatsapp", "media"] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export const MODULE_LABELS: Record<ModuleKey, string> = {
  dashboard: "Visão geral",
  organic: "Orgânico (Instagram)",
  traffic: "Tráfego pago",
  tasks: "Tarefas",
  reports: "Relatórios",
  crm: "CRM e vendas",
  whatsapp: "WhatsApp e lançamentos",
  media: "Mídia",
};

export const ACTIVE_CLIENT_COOKIE = "gfb_active_client";

export type AccessMap = Record<string, ModuleKey[]>;

export function isModuleKey(v: unknown): v is ModuleKey {
  return typeof v === "string" && (MODULE_KEYS as readonly string[]).includes(v);
}

/** Normaliza a lista gravada no banco (descarta chaves desconhecidas, remove duplicadas). */
export function sanitizeModules(list: unknown): ModuleKey[] {
  if (!Array.isArray(list)) return [];
  return MODULE_KEYS.filter((k) => list.includes(k));
}

const UNRESTRICTED_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN];

export function isUnrestrictedRole(role: UserRole): boolean {
  return UNRESTRICTED_ROLES.includes(role);
}

/** Usuário preso a uma lista de clientes/módulos. */
export function isScopedUser(user: { access?: AccessMap | null } | undefined | null): boolean {
  return Boolean(user && user.access !== null && user.access !== undefined);
}

export function canAccessClient(user: { access?: AccessMap | null } | undefined, clientId: string | null | undefined): boolean {
  if (!user) return false;
  if (!isScopedUser(user)) return true;
  return Boolean(clientId && Object.hasOwn(user.access!, clientId));
}

export function hasModule(
  user: { access?: AccessMap | null } | undefined,
  clientId: string | null | undefined,
  modules: ModuleKey[],
): boolean {
  if (!user) return false;
  if (!isScopedUser(user)) return true;
  if (!clientId || !Object.hasOwn(user.access!, clientId)) return false;
  const granted = user.access![clientId];
  return modules.some((m) => granted.includes(m));
}

/**
 * Caminho → módulos que o liberam (basta um). A primeira regra que casar vale.
 * `methods` restringe a regra a alguns verbos.
 */
const MODULE_PATHS: Array<{ pattern: RegExp; modules: ModuleKey[]; methods?: string[] }> = [
  { pattern: /^\/api\/organic(\/|$)/i, modules: ["organic"] },
  { pattern: /^\/api\/traffic(\/|$)/i, modules: ["traffic"] },
  // Relatórios lê a lista de tarefas para montar o relatório
  { pattern: /^\/api\/tasks\/?$/i, modules: ["tasks", "reports"], methods: ["GET"] },
  // Configuração da organização e encerramento de série: só irrestritos (nega por padrão)
  { pattern: /^\/api\/tasks\/config\/?$/i, modules: ["tasks"], methods: ["GET"] },
  { pattern: /^\/api\/tasks\/config\/?$/i, modules: [] },
  { pattern: /^\/api\/tasks\/[^/]+\/end-series\/?$/i, modules: [] },
  { pattern: /^\/api\/tasks(\/|$)/i, modules: ["tasks"] },
  { pattern: /^\/api\/reports(\/|$)/i, modules: ["reports"] },
  { pattern: /^\/api\/dashboard\/client(\/|$)/i, modules: ["dashboard"] },
  // A inbox do WhatsApp consulta leads do CRM
  { pattern: /^\/api\/crm\/leads(\/|$)/i, modules: ["crm", "whatsapp"], methods: ["GET"] },
  { pattern: /^\/api\/crm(\/|$)/i, modules: ["crm"] },
  { pattern: /^\/api\/webhooks\/simulate(\/|$)/i, modules: ["crm"] },
  { pattern: /^\/api\/whatsapp(\/|$)/i, modules: ["whatsapp"] },
  { pattern: /^\/api\/launches(\/|$)/i, modules: ["whatsapp"] },
  { pattern: /^\/api\/media(\/|$)/i, modules: ["media"] },
];

/** Rotas que qualquer usuário restrito pode chamar (os handlers filtram por cliente). */
const SHARED_PATHS: Array<{ pattern: RegExp; methods: string[] }> = [
  { pattern: /^\/api\/auth\//i, methods: ["GET", "POST"] },
  { pattern: /^\/api\/clients\/?$/i, methods: ["GET"] },
  { pattern: /^\/api\/clients\/[^/]+\/?$/i, methods: ["GET"] },
];

export function modulesForPath(method: string, path: string): ModuleKey[] | null {
  const rule = MODULE_PATHS.find((r) => r.pattern.test(path) && (!r.methods || r.methods.includes(method)));
  return rule ? rule.modules : null;
}

function isSharedPath(method: string, path: string, req?: Request): boolean {
  // Lista de responsáveis de tarefa: só a equipe da agência (sem usuários de outros clientes)
  if (method === "GET" && /^\/api\/users\/?$/i.test(path) && req?.query?.assignable === "true") return true;
  return SHARED_PATHS.some((r) => r.pattern.test(path) && r.methods.includes(method));
}

/** Rotas que recebem o clientId do cliente-alvo direto no caminho. */
const CLIENT_IN_PATH: RegExp[] = [
  /^\/api\/organic\/([^/]+)/i,
  /^\/api\/traffic\/([^/]+)/i,
  /^\/api\/dashboard\/client\/([^/]+)/i,
  /^\/api\/clients\/([^/]+)\/?$/i,
];

function clientIdsInRequest(req: Request): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string" && v !== "") out.push(v);
    else if (Array.isArray(v)) v.forEach(push);
  };
  push(req.query?.clientId);
  if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) push((req.body as any).clientId);
  for (const re of CLIENT_IN_PATH) {
    const m = req.path.match(re);
    if (m) {
      try {
        push(decodeURIComponent(m[1]));
      } catch {
        push(m[1]);
      }
      break;
    }
  }
  return out;
}

function deny(res: Response, status: number, code: string, error: string): void {
  res.status(status).json({ error, code });
}

/**
 * Portão de acesso para usuários restritos. Roda depois de requireApiAuth.
 * Usuários irrestritos passam direto.
 */
export function enforceAccess(req: Request, res: Response, next: NextFunction): void {
  const user = req.user;
  if (req.method === "OPTIONS" || !user || !isScopedUser(user)) return next();
  if (!req.path.toLowerCase().startsWith("/api")) return next();
  if (isPublicRoute(req.method, req.path)) return next();

  const method = req.method.toUpperCase();
  const shared = isSharedPath(method, req.path, req);
  const modules = modulesForPath(method, req.path);

  if (!shared && !modules) {
    return deny(res, 403, "ACESSO_NEGADO", "Seu acesso não inclui esta área.");
  }

  const candidates = clientIdsInRequest(req);
  if (candidates.some((id) => !canAccessClient(user, id))) {
    return deny(res, 403, "CLIENT_ACCESS_DENIED", "Acesso negado a este cliente.");
  }
  if (new Set(candidates).size > 1) {
    return deny(res, 400, "CLIENT_MISMATCH", "Pedido com mais de um cliente.");
  }

  const target = candidates[0] ?? user.clientId;
  if (!shared) {
    if (!target) return deny(res, 403, "NO_CLIENT", "Usuário sem cliente vinculado.");
    if (!hasModule(user, target, modules!)) {
      return deny(res, 403, "MODULE_DENIED", "Seu acesso a este cliente não inclui esta área.");
    }
    user.clientId = target;
    if (req.query && !req.query.clientId) (req.query as any).clientId = target;
  }
  next();
}
