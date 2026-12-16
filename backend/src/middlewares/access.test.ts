/**
 * Testes unitários (puros) do acesso por módulo e por aba.
 *   cd backend && node --import tsx --test src/middlewares/access.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Request, Response } from "express";
import type { AccessMap } from "./access.js";

// access.ts → auth.ts → env: valores falsos, sem banco nem rede
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { MODULE_LABELS, MODULE_TABS, enforceAccess, hasModule, hasTabAccess, sanitizeModules, tabsForPath, tabsGranted } = await import("./access.js");

const here = dirname(fileURLToPath(import.meta.url));

// ---------- sanitizeModules ----------
test("sanitizeModules aceita chaves de aba válidas e descarta as inválidas", () => {
  assert.deepEqual(sanitizeModules(["traffic:leads", "traffic:xyz", "crm:leads", "organic:reels", "foo", "tasks"]), [
    "tasks", "traffic:leads", "organic:reels",
  ]);
});

test("sanitizeModules: módulo inteiro absorve as abas dele; dados antigos não mudam", () => {
  assert.deepEqual(sanitizeModules(["traffic", "traffic:leads", "organic:ranking"]), ["traffic", "organic:ranking"]);
  assert.deepEqual(sanitizeModules(["organic", "traffic", "dashboard"]), ["dashboard", "organic", "traffic"]);
  assert.deepEqual(sanitizeModules(["traffic:leads", "traffic:leads"]), ["traffic:leads"]);
  assert.deepEqual(sanitizeModules(null), []);
});

test("sanitizeModules aceita a chave automacoes e ela tem rótulo", () => {
  assert.deepEqual(sanitizeModules(["whatsapp", "automacoes", "crm"]), ["crm", "automacoes", "whatsapp"]);
  assert.equal(MODULE_LABELS.automacoes, "Automações");
});

test("tabsGranted: null = todas, lista = só aquelas", () => {
  assert.equal(tabsGranted(["traffic"], "traffic"), null);
  assert.deepEqual(tabsGranted(["traffic:status", "traffic:leads"], "traffic"), ["leads", "status"]);
  assert.deepEqual(tabsGranted(["organic"], "traffic"), []);
});

// ---------- tabsForPath ----------
test("tabsForPath mapeia as rotas de tráfego para as abas", () => {
  const T = (m: string, p: string) => tabsForPath(m, `/api/traffic/c1/${p}`)?.tabs;
  assert.equal(T("GET", "contas"), "*");
  assert.equal(T("POST", "sync"), "*");
  assert.deepEqual(T("GET", "campanhas"), ["campanhas"]);
  assert.deepEqual(T("GET", "leads"), ["leads"]);
  assert.deepEqual(T("GET", "leads.csv"), ["leads"]);
  assert.deepEqual(T("GET", "leads/funil"), ["leads"]);
  assert.deepEqual(T("GET", "leads/campanhas"), ["leads"]);
  assert.deepEqual(T("GET", "leads/abc"), ["leads"]);
  assert.deepEqual(T("PATCH", "leads/abc/etapa"), ["leads"]);
  assert.deepEqual(T("POST", "leads/etapas"), ["leads"]);
  assert.deepEqual(T("GET", "midia/k1/thumb"), ["criativos", "campanhas", "visao_geral"]);
  assert.deepEqual(T("PUT", "config"), ["configuracoes"]);
  assert.deepEqual(T("DELETE", "marcos/1"), ["configuracoes"]);
  // verbo ou rota sem regra → nenhuma aba (nega por padrão)
  assert.deepEqual(T("DELETE", "leads/abc"), []);
  assert.deepEqual(T("GET", "nao-existe"), []);
  assert.equal(tabsForPath("GET", "/api/crm/leads"), null);
});

test("tabsForPath mapeia as rotas do orgânico para as abas", () => {
  const O = (m: string, p: string) => tabsForPath(m, `/api/organic/c1/${p}`)?.tabs;
  assert.equal(O("GET", "sync-status"), "*");
  assert.equal(O("GET", "token-status"), "*");
  assert.deepEqual(O("GET", "conteudos/123"), ["conteudos"]);
  assert.deepEqual(O("POST", "comentarios/9/responder"), ["comentarios"]);
  assert.deepEqual(O("GET", "melhor-horario"), ["desempenho"]);
  assert.deepEqual(O("GET", "boletim/2026-10"), ["visao_geral"]);
});

/** Toda rota declarada nos routers tem aba (senão quem tem só algumas abas leva 403 sem querer). */
for (const [module, file] of [["traffic", "../modules/traffic/traffic.routes.ts"], ["organic", "../modules/organic/organic.routes.ts"]] as const) {
  test(`toda rota de ${module} está mapeada para alguma aba`, () => {
    const src = readFileSync(join(here, file), "utf8");
    const routes = [...src.matchAll(/router\.(get|post|put|patch|delete)\(`\$\{BASE\}([^`]*)`/g)];
    assert.ok(routes.length > 10, "rotas não encontradas no arquivo");
    const validTabs: readonly string[] = MODULE_TABS[module];
    for (const [, verb, sub] of routes) {
      const path = `/api/${module}/c1${sub.replace(/:[A-Za-z]+/g, "x")}`;
      const r = tabsForPath(verb.toUpperCase(), path);
      assert.ok(r && (r.tabs === "*" || r.tabs.length > 0), `${verb.toUpperCase()} ${path} sem aba`);
      if (r.tabs !== "*") for (const t of r.tabs) assert.ok(validTabs.includes(t), `aba desconhecida ${t}`);
    }
  });
}

// ---------- hasModule / hasTabAccess ----------
const leadsOnly = { access: { c1: ["traffic:leads"] } as AccessMap };
const full = { access: { c1: ["traffic", "organic:ranking"] } as AccessMap };

test("hasModule: ter só uma aba já libera o módulo (sidebar/menu)", () => {
  assert.equal(hasModule(leadsOnly, "c1", ["traffic"]), true);
  assert.equal(hasModule(leadsOnly, "c1", ["organic"]), false);
  assert.equal(hasModule(leadsOnly, "c2", ["traffic"]), false);
});

test("hasTabAccess corta por aba só quem tem abas escolhidas", () => {
  assert.equal(hasTabAccess(leadsOnly, "c1", "GET", "/api/traffic/c1/leads"), true);
  assert.equal(hasTabAccess(leadsOnly, "c1", "GET", "/api/traffic/c1/contas"), true);
  assert.equal(hasTabAccess(leadsOnly, "c1", "GET", "/api/traffic/c1/campanhas"), false);
  assert.equal(hasTabAccess(leadsOnly, "c1", "GET", "/api/traffic/c1/rota-nova"), false);
  assert.equal(hasTabAccess(full, "c1", "GET", "/api/traffic/c1/campanhas"), true);
  assert.equal(hasTabAccess(full, "c1", "GET", "/api/traffic/c1/rota-nova"), true); // módulo inteiro: o router decide
  assert.equal(hasTabAccess(full, "c1", "GET", "/api/organic/c1/ranking"), true);
  assert.equal(hasTabAccess(full, "c1", "GET", "/api/organic/c1/reels"), false);
  assert.equal(hasTabAccess({ access: null }, "c1", "GET", "/api/traffic/c1/campanhas"), true);
  assert.equal(hasTabAccess(leadsOnly, "c1", "GET", "/api/tasks"), true); // não se aplica
});

// ---------- enforceAccess (fim a fim no middleware) ----------
function run(user: any, method: string, path: string, body?: unknown): { status: number; code?: string } {
  const req = { method, path, query: {}, body, user } as unknown as Request;
  let out: { status: number; code?: string } = { status: 200 };
  const res = {
    status(s: number) { out.status = s; return this; },
    json(b: any) { out.code = b?.code; return this; },
  } as unknown as Response;
  enforceAccess(req, res, () => {});
  return out;
}

test("CLIENT com só traffic:leads: Leads funciona, Campanhas dá 403", () => {
  const user = () => ({ id: "u", role: "CLIENT", clientId: "c1", access: { c1: ["traffic:leads"] } });
  assert.equal(run(user(), "GET", "/api/traffic/c1/leads").status, 200);
  assert.equal(run(user(), "GET", "/api/traffic/c1/leads/funil").status, 200);
  assert.equal(run(user(), "GET", "/api/traffic/c1/leads/campanhas").status, 200);
  assert.equal(run(user(), "PATCH", "/api/traffic/c1/leads/l1/etapa").status, 200);
  assert.equal(run(user(), "GET", "/api/traffic/c1/contas").status, 200);
  assert.deepEqual(run(user(), "GET", "/api/traffic/c1/campanhas"), { status: 403, code: "TAB_DENIED" });
  assert.deepEqual(run(user(), "GET", "/api/traffic/c1/config"), { status: 403, code: "TAB_DENIED" });
  assert.deepEqual(run(user(), "GET", "/api/organic/c1/visao-geral"), { status: 403, code: "MODULE_DENIED" });
  assert.deepEqual(run(user(), "GET", "/api/traffic/c2/leads"), { status: 403, code: "CLIENT_ACCESS_DENIED" });
});

test("acesso antigo (módulo inteiro) continua liberando todas as abas", () => {
  const user = { id: "u", role: "CLIENT", clientId: "c1", access: { c1: ["traffic", "organic"] } };
  for (const p of ["campanhas", "leads", "config", "publicos"]) assert.equal(run({ ...user }, "GET", `/api/traffic/c1/${p}`).status, 200);
  assert.equal(run({ ...user }, "GET", "/api/organic/c1/reels").status, 200);
});

// ---------- Relatórios v2 ----------
test("rotas /api/reports/** exigem o módulo reports", async () => {
  const { modulesForPath } = await import("./access.js");
  for (const [m, p] of [
    ["GET", "/api/reports/c1/2026-10/completo"],
    ["GET", "/api/reports/c1/notes/2026-10"],
    ["PUT", "/api/reports/c1/config"],
    ["GET", "/api/reports/c1/links"],
    ["POST", "/api/reports/c1/links"],
    ["DELETE", "/api/reports/c1/links/abc"],
    ["POST", "/api/reports/c1/enviar"],
    ["GET", "/api/reports/templates"],
  ]) assert.deepEqual(modulesForPath(m, p), ["reports"], `${m} ${p}`);
  // público por token: fora das regras de módulo
  assert.equal(modulesForPath("GET", "/api/public/reports/tok123"), null);
});

test("relatório público por token não exige login; o resto de /api/public não", async () => {
  const { isPublicRoute } = await import("./auth.js");
  assert.equal(isPublicRoute("GET", "/api/public/reports/tok123"), true);
  assert.equal(isPublicRoute("GET", "/api/public/reports/tok123/thumb/act_123%7Cvideo%3A1"), true);
  assert.equal(isPublicRoute("POST", "/api/public/reports/tok123"), false);
  assert.equal(isPublicRoute("GET", "/api/public/reports/tok123/outra/coisa"), false);
  assert.equal(isPublicRoute("GET", "/api/reports/c1/2026-10/completo"), false);
});

test("modelos de relatório: GESTOR lista/edita sem cliente; CLIENT segue a regra do módulo", () => {
  const gestorSemCliente = () => ({ id: "g", role: "GESTOR", clientId: null, access: {} as AccessMap });
  for (const [m, p] of [
    ["GET", "/api/reports/templates"],
    ["POST", "/api/reports/templates"],
    ["PUT", "/api/reports/templates/t1"],
    ["DELETE", "/api/reports/templates/t1"],
  ]) assert.equal(run(gestorSemCliente(), m, p).status, 200, `${m} ${p}`);
  const gestorSemReports = { id: "g", role: "GESTOR", clientId: "c1", access: { c1: ["traffic"] } as AccessMap };
  assert.equal(run(gestorSemReports, "GET", "/api/reports/templates").status, 200);
  // a exceção é só para os modelos: o resto de /api/reports continua exigindo cliente + módulo
  assert.deepEqual(run(gestorSemCliente(), "GET", "/api/reports/c1/config"), { status: 403, code: "CLIENT_ACCESS_DENIED" });
  assert.deepEqual(run(gestorSemReports, "GET", "/api/reports/c1/config"), { status: 403, code: "MODULE_DENIED" });
  const clienteSemReports = { id: "u", role: "CLIENT", clientId: "c1", access: { c1: ["traffic"] } as AccessMap };
  assert.deepEqual(run(clienteSemReports, "GET", "/api/reports/templates"), { status: 403, code: "MODULE_DENIED" });
  const clienteComReports = { id: "u", role: "CLIENT", clientId: "c1", access: { c1: ["reports"] } as AccessMap };
  assert.equal(run(clienteComReports, "GET", "/api/reports/templates").status, 200);
});

test("relatório: restrito só acessa o próprio cliente e precisa de reports", () => {
  const user = () => ({ id: "u", role: "CLIENT", clientId: "c1", access: { c1: ["reports"] } });
  assert.equal(run(user(), "GET", "/api/reports/c1/2026-10/completo").status, 200);
  assert.equal(run(user(), "GET", "/api/reports/c1/config").status, 200);
  assert.equal(run(user(), "GET", "/api/reports/c1/notes/2026-10").status, 200);
  assert.deepEqual(run(user(), "GET", "/api/reports/c2/2026-10/completo"), { status: 403, code: "CLIENT_ACCESS_DENIED" });
  assert.deepEqual(run(user(), "GET", "/api/reports/c2/links"), { status: 403, code: "CLIENT_ACCESS_DENIED" });
  const semReports = { id: "u", role: "CLIENT", clientId: "c1", access: { c1: ["traffic"] } };
  assert.deepEqual(run(semReports, "GET", "/api/reports/c1/2026-10/completo"), { status: 403, code: "MODULE_DENIED" });
  // logado e restrito abrindo o link público: passa (rota pública)
  assert.equal(run(semReports, "GET", "/api/public/reports/tok123").status, 200);
});

test("canal SSE /api/inbox/events: atendente restrito com whatsapp passa no portão; POST continua 403", () => {
  const user = () => ({ id: "u", role: "COLLABORATOR", clientId: "c1", access: { c1: ["whatsapp"] } });
  assert.equal(run(user(), "GET", "/api/inbox/events").status, 200);
  assert.equal(run(user(), "GET", "/api/inbox/events/").status, 200);
  assert.deepEqual(run(user(), "POST", "/api/inbox/events"), { status: 403, code: "ACESSO_NEGADO" });
  assert.equal(run(user(), "GET", "/api/inbox/events/x").status, 403);
});

test("POST /api/usage/tab-open: restrito passa com o cliente dele e leva 403 com cliente alheio", () => {
  const user = () => ({ id: "u", role: "COLLABORATOR", clientId: "c1", access: { c1: ["whatsapp"] } });
  assert.equal(run(user(), "POST", "/api/usage/tab-open", { clientId: "c1" }).status, 200);
  assert.equal(run(user(), "POST", "/api/usage/tab-open").status, 200);
  assert.equal(run(user(), "POST", "/api/usage/tab-open", { clientId: "c2" }).status, 403);
  assert.equal(run(user(), "GET", "/api/usage/tab-open").status, 403);
});

test("aceite dos termos /api/terms: CLIENT restrito passa em GET e POST; PUT, DELETE e /api/termsx continuam 403", () => {
  const user = () => ({ id: "u", role: "CLIENT", clientId: "c1", access: { c1: ["reports"] } });
  assert.equal(run(user(), "GET", "/api/terms/status").status, 200);
  assert.equal(run(user(), "POST", "/api/terms/accept").status, 200);
  assert.deepEqual(run(user(), "PUT", "/api/terms/accept"), { status: 403, code: "ACESSO_NEGADO" });
  assert.deepEqual(run(user(), "DELETE", "/api/terms/accept"), { status: 403, code: "ACESSO_NEGADO" });
  assert.equal(run(user(), "GET", "/api/termsx").status, 403);
});
