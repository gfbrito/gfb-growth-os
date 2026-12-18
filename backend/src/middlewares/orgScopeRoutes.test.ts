/**
 * Guarda do isolamento por organização nas rotas, sem banco (S-org4).
 *   cd backend && node --import tsx --test src/middlewares/orgScopeRoutes.test.ts
 *
 * Lê (AST do TypeScript) as rotas de api.routes.ts e dos routers que ele monta com router.use,
 * e exige que cada rota passe pelo orgScope: o handler, um middleware da rota ou um router.use
 * anterior chama (direto ou por funções que chama, seguindo imports) um helper de
 * middlewares/orgScope.ts. Rota que não passa precisa estar em EXCEPTIONS com o motivo.
 * Rota nova sem escopo de organização quebra este teste.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";

// Importar o router carrega env e prisma (sem conectar): valores falsos
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const here = dirname(fileURLToPath(import.meta.url));
const ORG_SCOPE_FILE = resolve(here, "orgScope.ts");
const API_ROUTES_FILE = resolve(here, "..", "routes", "api.routes.ts");
const METHODS = new Set(["get", "post", "put", "patch", "delete", "all"]);

/**
 * Rotas que não passam pelo orgScope. Chave: "MÉTODO caminho" como no router.
 * - publica: sem login / autenticada por chave ou assinatura própria; não há organização de usuário.
 * - org: o handler filtra por req.user.organizationId (ou pela organização do recurso) sem o helper;
 *        o motivo diz como. Migrar para orgScope quando o handler for mexido.
 * - escopoProprio: o recurso não é da organização (configuração/sessão do próprio usuário) ou o
 *        handler resolve o cliente por canAccessClient/enforceAccess; o motivo diz como.
 */
type Exception = { kind: "publica" | "org" | "escopoProprio"; why: string };
const PUB = (why: string): Exception => ({ kind: "publica", why });
const ORG = (why: string): Exception => ({ kind: "org", why });
const OWN = (why: string): Exception => ({ kind: "escopoProprio", why });

const WA_ORG = "whatsapp.controller: orgDoUsuario + instanceScope/clientAllowed/canManageInstance (chip ou conversa da organização do usuário; sem organização = nada)";
const WA_ADMIN = "requireRole(OWNER) e o handler usa req.user.organizationId (sem organização ou restrito = 403)";
const REPORT_TEMPLATE = "modelo de relatório é da organização: busca/grava por organizationId de req.user (orgOf; sem organização = erro)";
const SALES_WEBHOOK = "webhook de venda da plataforma, sem login; o cliente vem do token/segredo do webhook";

const EXCEPTIONS: Record<string, Exception> = {
  "GET /l/:slug": PUB("redirecionamento público do link do lançamento, sem login; o slug identifica o lançamento"),
  "GET /r/:token/:ref": PUB("IG.7b/2: link rastreado da automação, sem login; o token acha o destino gravado no servidor e o :ref assinado, a execução"),
  "POST /api/webhooks/kiwify": PUB(SALES_WEBHOOK),
  "POST /api/webhooks/hotmart": PUB(SALES_WEBHOOK),
  "POST /api/webhooks/eduzz": PUB(SALES_WEBHOOK),

  "GET /api/agency/portfolio": ORG("só SUPER_ADMIN/OWNER/ADMIN irrestrito; clientes buscados por organizationId de req.user (sem organização = 403)"),
  "GET /api/reports/templates": ORG(REPORT_TEMPLATE),
  "POST /api/reports/templates": ORG(REPORT_TEMPLATE),
  "PUT /api/reports/templates/:id": ORG(REPORT_TEMPLATE),
  "DELETE /api/reports/templates/:id": ORG(REPORT_TEMPLATE),
  "GET /api/tasks/config": ORG("configuração de tarefas da organização: resolveOrganization(req.user) (SUPER_ADMIN cai na primeira)"),
  "PATCH /api/tasks/config": ORG("configuração de tarefas da organização: resolveOrganization(req.user), só agência irrestrita"),
  "GET /api/automations/link-domains": ORG("IG.7b/2: lista de domínios do link rastreado é da organização: soAgencia exige req.user.organizationId (sem = 400, restrito = 403) e o SQL filtra por ela"),
  "POST /api/automations/link-domains": ORG("IG.7b/2: lista de domínios do link rastreado é da organização: soAgencia exige req.user.organizationId (sem = 400, restrito = 403) e o SQL filtra por ela"),
  "DELETE /api/automations/link-domains/:id": ORG("IG.7b/2: lista de domínios do link rastreado é da organização: soAgencia exige req.user.organizationId (sem = 400, restrito = 403) e o SQL filtra por ela"),
  "GET /api/users": ORG("membros por organizationMember.organizationId = req.user.organizationId"),
  "GET /api/whatsapp/instances": ORG(WA_ORG),
  "POST /api/whatsapp/instances": ORG("chip novo nasce com a chave e a organização de orgDoUsuario; restrito só no próprio cliente (clientAllowed)"),
  "POST /api/whatsapp/instances/refresh-status": ORG(WA_ORG),
  "PATCH /api/whatsapp/instances/:instanceKey": ORG(WA_ORG),
  "PATCH /api/whatsapp/instances/:instanceKey/cap": ORG(WA_ORG),
  "GET /api/whatsapp/connect/:instanceKey?": ORG(WA_ORG),
  "GET /api/whatsapp/chats": ORG(WA_ORG),
  "POST /api/whatsapp/chats/open": ORG(WA_ORG),
  "POST /api/whatsapp/chats/send": ORG(WA_ORG),
  "GET /api/whatsapp/chats/:id/messages": ORG(WA_ORG),
  "PATCH /api/whatsapp/chats/:id": ORG(WA_ORG),
  "GET /api/admin/whatsapp/gateway/chips": ORG(WA_ADMIN),
  "PUT /api/admin/whatsapp/gateway/chips/:instanceKey/token": ORG(WA_ADMIN),

  "POST /api/whatsapp/sendgate/preview": OWN("só pré-visualiza o texto enviado no corpo; não lê nem grava nada do banco"),
  "GET /api/terms/status": OWN("aceite dos termos do próprio usuário: o clientId vem só de req.user (sessão), nunca do pedido"),
  "POST /api/terms/accept": OWN("aceite dos termos do próprio usuário: só papel CLIENT, clientId e userId vêm de req.user (sessão)"),
  "GET /api/whatsapp/inbox-recursos": OWN("3.1a: devolve só os booleanos das chaves CONVERSATION_ASSIGN_ENABLED e CONVERSATION_SITUATION_ENABLED, sem ler dados de organização; exige login e passa pelo enforceAccess do módulo whatsapp"),
  "POST /api/usage/tab-open": ORG("V0-c: conta aberturas da própria organização (user.organizationId); clientId só aceito se for da organização (client.findFirst com organizationId)"),
};

type Route = { method: string; path: string; file: string; scoped: boolean; via: string };

// ---------------------------------------------------------------------------
// Leitura dos fontes (AST) e resolução de identificadores entre arquivos
// ---------------------------------------------------------------------------

type Parsed = {
  sf: ts.SourceFile;
  /** nome local → { arquivo, nome exportado } */
  imports: Map<string, { file: string; name: string }>;
  /** função/const de nível do arquivo → nó */
  locals: Map<string, ts.Node>;
};
const cache = new Map<string, Parsed>();

function tsPath(fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), spec).replace(/\.js$/, "");
  for (const cand of [base + ".ts", join(base, "index.ts")]) if (existsSync(cand)) return cand;
  return null;
}

function parse(file: string): Parsed {
  const hit = cache.get(file);
  if (hit) return hit;
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const imports = new Map<string, { file: string; name: string }>();
  const locals = new Map<string, ts.Node>();
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const target = tsPath(file, st.moduleSpecifier.text);
      const named = st.importClause?.namedBindings;
      if (target && named && ts.isNamedImports(named)) {
        for (const el of named.elements) imports.set(el.name.text, { file: target, name: (el.propertyName ?? el.name).text });
      }
    } else if (ts.isFunctionDeclaration(st) && st.name) {
      locals.set(st.name.text, st);
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) locals.set(d.name.text, d.initializer);
    } else if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
      const target = tsPath(file, st.moduleSpecifier.text);
      if (target) for (const el of st.exportClause.elements) imports.set(el.name.text, { file: target, name: (el.propertyName ?? el.name).text });
    }
  }
  const p = { sf, imports, locals };
  cache.set(file, p);
  return p;
}

/** Resolve um nome no arquivo: devolve o arquivo e o nó da declaração (seguindo imports e reexports). */
function resolveName(file: string, name: string, depth = 0): { file: string; node: ts.Node } | null {
  if (depth > 8) return null;
  const p = parse(file);
  const local = p.locals.get(name);
  if (local) {
    // export const x = y  → segue y
    if (ts.isIdentifier(local)) return resolveName(file, local.text, depth + 1);
    return { file, node: local };
  }
  const imp = p.imports.get(name);
  return imp ? resolveName(imp.file, imp.name, depth + 1) : null;
}

const reachCache = new Map<string, boolean>();

/** O nó chama (direto ou por funções que chama) algum helper de orgScope.ts? */
function reachesOrgScope(file: string, node: ts.Node, seen = new Set<string>()): boolean {
  if (file === ORG_SCOPE_FILE) return true;
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
      const target = resolveName(file, n.text);
      if (target && target.node !== node) {
        if (target.file === ORG_SCOPE_FILE) { found = true; return; }
        const k = `${target.file}#${target.node.pos}`;
        if (!seen.has(k) && (ts.isFunctionLike(target.node) || ts.isFunctionDeclaration(target.node))) {
          seen.add(k);
          const cached = reachCache.get(k);
          const r = cached ?? reachesOrgScope(target.file, target.node, seen);
          if (cached === undefined) reachCache.set(k, r);
          if (r) { found = true; return; }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(node, visit);
  return found;
}

function argReaches(file: string, arg: ts.Expression): boolean {
  if (ts.isIdentifier(arg)) {
    const t = resolveName(file, arg.text);
    if (!t) return false;
    if (t.file === ORG_SCOPE_FILE) return true;
    return reachesOrgScope(t.file, t.node);
  }
  // middleware inline, fábrica (requireX(...)) ou handler arrow
  return reachesOrgScope(file, arg);
}

/** Rotas de um router (variável `router` do arquivo), incluindo os routers montados com router.use(sub). */
function routesOf(file: string, inherited: { prefix: string; scoped: boolean }[] = []): Route[] {
  const p = parse(file);
  const out: Route[] = [];
  const uses: { prefix: string; scoped: boolean }[] = [...inherited];
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression) && n.expression.expression.text === "router"
    ) {
      const method = n.expression.name.text;
      const [first, ...rest] = n.arguments;
      if (method === "use") {
        const hasPrefix = first && ts.isStringLiteralLike(first);
        const prefix = hasPrefix ? (first as ts.StringLiteralLike).text : "";
        const fns = hasPrefix ? rest : [...n.arguments];
        for (const fn of fns) {
          const t = ts.isIdentifier(fn) ? resolveName(file, fn.text) : null;
          if (t && /Routes$/.test((fn as ts.Identifier).text)) {
            // sub-router montado na raiz: lê as rotas dele com os router.use anteriores
            out.push(...routesOf(t.file, uses));
          } else {
            uses.push({ prefix, scoped: argReaches(file, fn) });
          }
        }
      } else if (METHODS.has(method) && first && ts.isStringLiteralLike(first)) {
        const path = first.text;
        const viaUse = uses.some((u) => u.scoped && (u.prefix === "" || path === u.prefix || path.startsWith(u.prefix + "/")));
        const viaArg = rest.findIndex((a) => argReaches(file, a));
        out.push({
          method: method.toUpperCase(),
          path,
          file: file.slice(file.indexOf("/src/") + 1),
          scoped: viaUse || viaArg >= 0,
          via: viaUse ? "router.use" : viaArg >= 0 ? `argumento ${viaArg + 1}` : "",
        });
      }
    }
    ts.forEachChild(n, visit);
  };
  // Só chamadas de nível do arquivo, em ordem (a ordem dos router.use importa)
  for (const st of p.sf.statements) visit(st);
  return out;
}

// ---------------------------------------------------------------------------
// Rotas montadas de verdade (express), para conferir que a leitura do AST não perdeu nada
// ---------------------------------------------------------------------------

function walk(stack: any[], out: Set<string>): void {
  for (const layer of stack) {
    if (layer.route) {
      for (const m of Object.keys(layer.route.methods)) if (m !== "_all") out.add(`${m.toUpperCase()} ${layer.route.path}`);
    } else if (layer.name === "router") {
      walk(layer.handle.stack, out);
    }
  }
}

const astRoutes = routesOf(API_ROUTES_FILE);
const key = (r: { method: string; path: string }) => `${r.method} ${r.path}`;

test("a leitura das rotas pelo código bate com as rotas montadas no express", async () => {
  const { apiRoutes } = await import("../routes/api.routes.js");
  const live = new Set<string>();
  walk((apiRoutes as any).stack, live);
  const lidas = new Set(astRoutes.map(key));
  assert.ok(live.size > 100, `poucas rotas montadas (${live.size}); a leitura do express quebrou?`);
  assert.deepEqual([...live].filter((k) => !lidas.has(k)).sort(), [], "rota montada que o teste não leu: ensine o teste a ler");
  assert.deepEqual([...lidas].filter((k) => !live.has(k)).sort(), [], "rota lida que não está montada");
});

test("toda rota passa pelo orgScope ou está nas exceções com motivo", () => {
  const erros: string[] = [];
  for (const r of astRoutes) {
    const exc = EXCEPTIONS[key(r)];
    if (r.scoped && exc) erros.push(`${key(r)}: já passa pelo orgScope (${r.via}); tire a exceção`);
    else if (!r.scoped && !exc) {
      erros.push(`${key(r)} (${r.file}): não passa pelo orgScope. Use orgScope/clientWhere/requireScopedClient/requireOrganization ou ponha em EXCEPTIONS com o motivo`);
    } else if (exc && exc.why.trim().length < 20) erros.push(`${key(r)}: motivo curto demais`);
  }
  assert.deepEqual(erros, []);
});

test("exceção de rota que não existe mais é apagada", () => {
  const vivas = new Set(astRoutes.map(key));
  assert.deepEqual(Object.keys(EXCEPTIONS).filter((k) => !vivas.has(k)), []);
});

test("a análise acha o orgScope nas rotas de tarefas e rotinas (sanidade)", () => {
  for (const k of ["GET /api/tasks", "GET /api/tasks/:id", "POST /api/tasks", "GET /api/task-routines", "PUT /api/agency/task-routines/:routineId", "POST /api/tasks/:id/end-series"]) {
    const r = astRoutes.find((x) => key(x) === k);
    assert.ok(r, `${k} não foi lida`);
    assert.ok(r.scoped, `${k} deveria passar pelo orgScope`);
  }
});

