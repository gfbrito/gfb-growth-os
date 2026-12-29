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

export const MODULE_KEYS = ["dashboard", "organic", "traffic", "tasks", "reports", "crm", "automacoes", "whatsapp", "media"] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export const MODULE_LABELS: Record<ModuleKey, string> = {
  dashboard: "Visão geral",
  organic: "Orgânico (Instagram)",
  traffic: "Tráfego pago",
  tasks: "Tarefas",
  reports: "Relatórios",
  crm: "CRM e vendas",
  automacoes: "Automações",
  whatsapp: "WhatsApp e lançamentos",
  media: "Mídia",
};

export const ACTIVE_CLIENT_COOKIE = "gfb_active_client";

/**
 * Abas dos módulos que têm abas. Uma permissão "<módulo>:<aba>" libera só aquela
 * aba; a chave do módulo sozinha ("traffic") continua liberando todas.
 */
export const MODULE_TABS = {
  traffic: ["visao_geral", "campanhas", "criativos", "leads", "publicos", "status", "configuracoes"],
  organic: ["visao_geral", "conteudos", "ranking", "reels", "stories", "publico", "comentarios", "desempenho"],
} as const;
export type TabModule = keyof typeof MODULE_TABS;
export type TabKey<M extends TabModule = TabModule> = (typeof MODULE_TABS)[M][number];

export const TAB_LABELS: { [M in TabModule]: Record<TabKey<M>, string> } = {
  traffic: {
    visao_geral: "Visão geral", campanhas: "Campanhas", criativos: "Criativos", leads: "Leads",
    publicos: "Públicos", status: "Status", configuracoes: "Configurações",
  },
  organic: {
    visao_geral: "Visão geral", conteudos: "Conteúdos", ranking: "Ranking", reels: "Reels",
    stories: "Stories", publico: "Público", comentarios: "Comentários", desempenho: "Desempenho",
  },
};

/** Chave gravada em client_members.modules: módulo inteiro ou "<módulo>:<aba>". */
export type AccessKey = ModuleKey | `${TabModule}:${string}`;

/** Todas as chaves de aba válidas ("traffic:leads", ...), na ordem das abas. */
export const TAB_ACCESS_KEYS: string[] = (Object.keys(MODULE_TABS) as TabModule[]).flatMap((m) =>
  MODULE_TABS[m].map((t) => `${m}:${t}`),
);

export function isTabModule(v: unknown): v is TabModule {
  return typeof v === "string" && Object.hasOwn(MODULE_TABS, v);
}

export function isAccessKey(v: unknown): v is AccessKey {
  return isModuleKey(v) || (typeof v === "string" && TAB_ACCESS_KEYS.includes(v));
}

export type AccessMap = Record<string, AccessKey[]>;

export function isModuleKey(v: unknown): v is ModuleKey {
  return typeof v === "string" && (MODULE_KEYS as readonly string[]).includes(v);
}

/**
 * Normaliza a lista gravada no banco: descarta chaves desconhecidas e duplicadas;
 * se o módulo inteiro está liberado, as chaves de aba dele são redundantes e saem.
 * Ordem estável: módulos na ordem de MODULE_KEYS, depois abas na ordem das abas.
 */
export function sanitizeModules(list: unknown): AccessKey[] {
  if (!Array.isArray(list)) return [];
  const modules: AccessKey[] = MODULE_KEYS.filter((k) => list.includes(k));
  const tabs = TAB_ACCESS_KEYS.filter((k) => list.includes(k) && !modules.includes(k.split(":")[0] as ModuleKey));
  return [...modules, ...(tabs as AccessKey[])];
}

/**
 * Abas liberadas de um módulo dada a lista de chaves de um cliente.
 * null = todas (módulo inteiro); [] = nenhuma.
 */
export function tabsGranted(granted: readonly string[], module: TabModule): string[] | null {
  if (granted.includes(module)) return null;
  return MODULE_TABS[module].filter((t) => granted.includes(`${module}:${t}`));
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
  // Ter só algumas abas de um módulo ("traffic:leads") já libera o módulo; o corte por aba é em hasTabAccess.
  return modules.some((m) => granted.includes(m) || granted.some((k) => k.startsWith(`${m}:`)));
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
  // Relatórios mostra "Vendas e faturamento": leitura liberada também para quem só tem Relatórios.
  { pattern: /^\/api\/dashboard\/client\/[^/]+\/?$/i, modules: ["dashboard", "reports"], methods: ["GET"] },
  { pattern: /^\/api\/dashboard\/client(\/|$)/i, modules: ["dashboard"] },
  // A inbox do WhatsApp consulta leads do CRM
  { pattern: /^\/api\/crm\/leads(\/|$)/i, modules: ["crm", "whatsapp"], methods: ["GET"] },
  { pattern: /^\/api\/crm(\/|$)/i, modules: ["crm"] },
  { pattern: /^\/api\/automations(\/|$)/i, modules: ["automacoes"] },
  // 6.11: aprovação das sugestões de IA fica na aba Automações
  { pattern: /^\/api\/ai\/suggestions(\/|$)/i, modules: ["automacoes"] },
  // 6.5/2: disparo da qualificação por IA fica no CRM
  { pattern: /^\/api\/ai\/qualification(\/|$)/i, modules: ["crm"] },
  // 6.6/1: base de conhecimento do cliente; serve à IA das duas telas acima (aprovação em Automações, qualificação no CRM)
  { pattern: /^\/api\/ai\/knowledge(\/|$)/i, modules: ["automacoes", "crm"] },
  // 6.7: pedir sugestão de resposta a comentário fica no Orgânico (a aprovação, em Automações, pela rota acima)
  { pattern: /^\/api\/ai\/comment-replies(\/|$)/i, modules: ["organic"] },
  // 6.8/2: pedir sugestão de resposta no WhatsApp fica na caixa (módulo whatsapp); aprovar, pela rota de sugestões
  { pattern: /^\/api\/ai\/whatsapp-replies(\/|$)/i, modules: ["whatsapp"] },
  // HUB.20: registro de episódio das contas de anúncio (a confirmação semanal, sem cliente, está em SHARED_PATHS)
  { pattern: /^\/api\/hub\/episodes\/?$/i, modules: ["traffic"] },
  // Simulação de venda: só agência irrestrita (nega para restritos; IAM-3)
  { pattern: /^\/api\/webhooks\/simulate(\/|$)/i, modules: [] },
  { pattern: /^\/api\/whatsapp(\/|$)/i, modules: ["whatsapp"] },
  { pattern: /^\/api\/launches(\/|$)/i, modules: ["whatsapp"] },
  { pattern: /^\/api\/media(\/|$)/i, modules: ["media"] },
];

/** Rotas que qualquer usuário restrito pode chamar (os handlers filtram por cliente). */
const SHARED_PATHS: Array<{ pattern: RegExp; methods: string[] }> = [
  { pattern: /^\/api\/auth\//i, methods: ["GET", "POST"] },
  { pattern: /^\/api\/clients\/?$/i, methods: ["GET"] },
  { pattern: /^\/api\/clients\/[^/]+\/?$/i, methods: ["GET"] },
  // Notificações push: aparelhos e preferências do próprio usuário; mensagens e regras checam papel e cliente no router
  { pattern: /^\/api\/push(\/|$)/i, methods: ["GET", "POST", "PUT", "DELETE"] },
  // Canal SSE da caixa de entrada: o handler filtra cada evento por organização e módulo whatsapp
  { pattern: /^\/api\/inbox\/events\/?$/i, methods: ["GET"] },
  // Contagem de abertura de aba: o enforceAccess recusa clientId fora do acesso do usuário
  { pattern: /^\/api\/usage\/tab-open\/?$/i, methods: ["POST"] },
  // HUB.20: confirmação semanal do próprio usuário; o router confere o papel
  { pattern: /^\/api\/hub\/episodes\/weekly\/?$/i, methods: ["GET", "POST"] },
  // Aceite dos termos: o handler confere papel CLIENT e cliente ativo
  { pattern: /^\/api\/terms(\/|$)/i, methods: ["GET", "POST"] },
  // HUB.14: índice de identidade entre clientes; o router recusa CLIENT e COLLABORATOR e só dá nome dos clientes do gestor
  { pattern: /^\/api\/hub\/registry\/numero\/?$/i, methods: ["POST"] },
  { pattern: /^\/api\/hub\/registry\/conflitos\/?$/i, methods: ["GET"] },
];

export function modulesForPath(method: string, path: string): ModuleKey[] | null {
  const rule = MODULE_PATHS.find((r) => r.pattern.test(path) && (!r.methods || r.methods.includes(method)));
  return rule ? rule.modules : null;
}

/**
 * Rotas dos módulos com abas → abas que as usam (basta ter uma). "*" = usada pela
 * moldura do painel em qualquer aba (lista de contas, status de sync, token...).
 * Caminho relativo a /api/<módulo>/:clientId. A primeira regra que casar vale;
 * rota sem regra é negada a quem só tem algumas abas (nega por padrão).
 * Escritas continuam sujeitas às checagens de perfil dos próprios routers.
 */
type TabRule = { pattern: RegExp; tabs: readonly string[] | "*"; methods?: string[] };
const ANY = "*" as const;
const TAB_PATHS: { [M in TabModule]: TabRule[] } = {
  traffic: [
    { pattern: /^\/contas\/?$/i, tabs: ANY, methods: ["GET"] },
    { pattern: /^\/sync\/?$/i, tabs: ANY, methods: ["POST"] },
    { pattern: /^\/(visao-geral|alertas)\/?$/i, tabs: ["visao_geral"], methods: ["GET"] },
    { pattern: /^\/campanhas\/?$/i, tabs: ["campanhas"], methods: ["GET"] },
    // Ligar/desligar (perfil de edição checado no router); também no detalhe do criativo aberto pela aba Criativos
    { pattern: /^\/campanhas\/status\/?$/i, tabs: ["campanhas", "criativos"], methods: ["POST"] },
    // Detalhe do criativo abre a partir de Criativos, Campanhas (árvore) e Visão geral (alertas)
    { pattern: /^\/criativos\/?$/i, tabs: ["criativos"], methods: ["GET"] },
    { pattern: /^\/criativos\/[^/]+\/?$/i, tabs: ["criativos", "campanhas", "visao_geral"], methods: ["GET"] },
    { pattern: /^\/midia\/[^/]+\/(thumb|video)\/?$/i, tabs: ["criativos", "campanhas", "visao_geral"], methods: ["GET"] },
    { pattern: /^\/leads(\.csv|\/funil|\/campanhas)?\/?$/i, tabs: ["leads"], methods: ["GET"] },
    { pattern: /^\/leads\/[^/]+\/?$/i, tabs: ["leads"], methods: ["GET"] },
    { pattern: /^\/leads\/[^/]+\/etapa\/?$/i, tabs: ["leads"], methods: ["PATCH"] },
    { pattern: /^\/leads\/etapas\/?$/i, tabs: ["leads"], methods: ["POST"] },
    { pattern: /^\/leads\/avisos\/reenviar\/?$/i, tabs: ["leads"], methods: ["POST"] },
    { pattern: /^\/leads-meta-status\/?$/i, tabs: ["status"], methods: ["GET"] },
    { pattern: /^\/status\/?$/i, tabs: ["status"], methods: ["GET"] },
    { pattern: /^\/publicos\/?$/i, tabs: ["publicos"], methods: ["GET"] },
    { pattern: /^\/(config|leads-dataset)\/?$/i, tabs: ["configuracoes"], methods: ["GET", "PUT"] },
    { pattern: /^\/leads-dataset\/teste\/?$/i, tabs: ["configuracoes"], methods: ["POST"] },
    { pattern: /^\/marcos\/?$/i, tabs: ["configuracoes"], methods: ["GET", "POST"] },
    { pattern: /^\/marcos\/[^/]+\/?$/i, tabs: ["configuracoes"], methods: ["DELETE"] },
  ],
  organic: [
    { pattern: /^\/(sync-status|token-status|diagnostico|conexao-automacoes)\/?$/i, tabs: ANY, methods: ["GET"] },
    { pattern: /^\/sync\/?$/i, tabs: ANY, methods: ["POST"] },
    { pattern: /^\/(visao-geral|seguidores-curva|formatos)\/?$/i, tabs: ["visao_geral"], methods: ["GET"] },
    // Boletim mensal resume a conta inteira: vai junto com a visão geral
    { pattern: /^\/boletim\/[^/]+\/?$/i, tabs: ["visao_geral"], methods: ["GET"] },
    { pattern: /^\/conteudos(\/[^/]+)?\/?$/i, tabs: ["conteudos"], methods: ["GET"] },
    { pattern: /^\/preferencias\/temas\/?$/i, tabs: ["conteudos"], methods: ["GET", "PUT"] },
    { pattern: /^\/ranking\/?$/i, tabs: ["ranking"], methods: ["GET"] },
    { pattern: /^\/reels\/?$/i, tabs: ["reels"], methods: ["GET"] },
    { pattern: /^\/stories\/?$/i, tabs: ["stories"], methods: ["GET"] },
    { pattern: /^\/publico\/?$/i, tabs: ["publico"], methods: ["GET"] },
    { pattern: /^\/(comentarios|fila)\/?$/i, tabs: ["comentarios"], methods: ["GET"] },
    { pattern: /^\/comentarios\/[^/]+\/(responder|status)\/?$/i, tabs: ["comentarios"], methods: ["POST"] },
    { pattern: /^\/(desempenho|melhor-horario)\/?$/i, tabs: ["desempenho"], methods: ["GET"] },
  ],
};

const TAB_MODULE_PATH = /^\/api\/(traffic|organic)\/[^/]+(\/.*)?$/i;

/**
 * Abas que liberam um caminho de módulo com abas.
 * - null: o caminho não é de módulo com abas (não se aplica);
 * - { module, tabs: "*" }: qualquer aba do módulo serve;
 * - { module, tabs: [] }: rota não mapeada (nega para quem tem só algumas abas).
 */
export function tabsForPath(method: string, path: string): { module: TabModule; tabs: readonly string[] | "*" } | null {
  const m = path.match(TAB_MODULE_PATH);
  if (!m) return null;
  const module = m[1].toLowerCase() as TabModule;
  const rest = m[2] ?? "/";
  const verb = method.toUpperCase();
  const rule = TAB_PATHS[module].find((r) => r.pattern.test(rest) && (!r.methods || r.methods.includes(verb)));
  return { module, tabs: rule ? rule.tabs : [] };
}

/** Usuário pode chamar este caminho de módulo com abas para o cliente? (true se não se aplica) */
export function hasTabAccess(
  user: { access?: AccessMap | null } | undefined,
  clientId: string | null | undefined,
  method: string,
  path: string,
): boolean {
  const need = tabsForPath(method, path);
  if (!need) return true;
  if (!user) return false;
  if (!isScopedUser(user)) return true;
  if (!clientId || !Object.hasOwn(user.access!, clientId)) return false;
  const tabs = tabsGranted(user.access![clientId], need.module);
  if (tabs === null) return true; // módulo inteiro
  if (tabs.length === 0) return false;
  if (need.tabs === "*") return true;
  return need.tabs.some((t) => tabs.includes(t));
}

/**
 * 6.7 (R2 da revisão): comentários do Orgânico no cliente (módulo inteiro ou a aba Comentários). Serve às rotas de IA
 * que leem ou publicam resposta a comentário sem o caminho /api/organic/:clientId (o corte por aba não se aplica a elas).
 */
export function hasOrganicCommentsAccess(user: { access?: AccessMap | null } | undefined, clientId: string | null | undefined): boolean {
  if (!user) return false;
  if (!isScopedUser(user)) return true;
  if (!clientId || !Object.hasOwn(user.access!, clientId)) return false;
  const tabs = tabsGranted(user.access![clientId], "organic");
  return tabs === null || tabs.includes("comentarios");
}

/**
 * Modelos de relatório são da organização, não de um cliente: o GESTOR (que escreve relatório)
 * lista e edita mesmo sem nenhum cliente vinculado ou sem o módulo reports em algum deles —
 * coerente com o menu "Modelos de relatório", que aparece para OWNER/ADMIN/GESTOR.
 * CLIENT/COLLABORATOR continuam pela regra do módulo (só leitura, no cliente deles).
 */
const REPORT_TEMPLATES_PATH = /^\/api\/reports\/templates(\/[^/]+)?\/?$/i;
export function isOrgTemplatePathFor(user: { role?: unknown } | undefined | null, path: string): boolean {
  return !!user && user.role === UserRole.GESTOR && REPORT_TEMPLATES_PATH.test(path);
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
  // /api/reports/:clientId/** (notas, completo, config, links, enviar); export e modelos não levam cliente no caminho
  /^\/api\/reports\/(?!export(?:\/|$)|templates(?:\/|$))([^/]+)\//i,
  /^\/api\/clients\/([^/]+)\/?$/i,
  /^\/api\/crm\/([^/]+)\/broadcasts(\/|$)/i,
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
  const shared = isSharedPath(method, req.path, req) || isOrgTemplatePathFor(user, req.path);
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
    if (!hasTabAccess(user, target, method, req.path)) {
      return deny(res, 403, "TAB_DENIED", "Seu acesso a este cliente não inclui esta aba.");
    }
    user.clientId = target;
    if (req.query && !req.query.clientId) (req.query as any).clientId = target;
  }
  next();
}

/**
 * Papéis dentro do módulo (IAM-2): o atendente (COLLABORATOR → CLIENT_ATTENDANT)
 * opera, mas não exclui, não exporta e não configura. Responde 403 e devolve true
 * quando recusou (mesmo padrão do CRM).
 */
export function denyAttendant(req: Request, res: Response, what: string): boolean {
  if ((req.user as any)?.growthRole !== "CLIENT_ATTENDANT") return false;
  res.status(403).json({ error: `Atendentes não podem ${what}.`, code: "ATTENDANT_DENIED" });
  return true;
}
