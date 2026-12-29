/**
 * Isolamento por rota, sem banco (tarefa 0.5a).
 *   cd backend && node --import tsx --test src/middlewares/clientResourceGuard.test.ts
 *
 * Percorre as rotas dos routers montados em app.ts e exige, para cada rota com
 * parâmetro no caminho, uma regra do clientResourceGuard ou uma exceção com motivo.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Request, Response } from "express";

// Importar os routers carrega env e prisma (sem conectar): valores falsos
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { ruleFor, createClientResourceGuard } = await import("./clientResourceGuard.js");
const { enforceAccess, MODULE_KEYS } = await import("./access.js");
const { isPublicRoute, setPublicIngestForTests, PUBLIC_INGEST_GROUPS } = await import("./auth.js");

const here = dirname(fileURLToPath(import.meta.url));

// Routers que app.ts monta com app.use; caminho do módulo relativo a este arquivo
const ROUTERS: Record<string, string> = {
  authRoutes: "../modules/auth/auth.routes.js",
  trackingRoutes: "../modules/tracking/tracking.routes.js",
  webhookRoutes: "../modules/tracking/webhooks/webhook.routes.js",
  pixelRoutes: "../modules/tracking/pixels.routes.js",
  clientRoutes: "../modules/clients/clients.routes.js",
  organicRoutes: "../modules/organic/organic.routes.js",
  trafficRoutes: "../modules/traffic/traffic.routes.js",
  trafficWriteRoutes: "../modules/traffic/traffic.write.routes.js",
  userRoutes: "../modules/users/users.routes.js",
  hubEpisodesRoutes: "../routes/hubEpisodes.routes.js",
  leadNotifyAdminRoutes: "../modules/notifications/leadNotify.admin.routes.js",
  publicReportRoutes: "../modules/reports/report.public.js",
  pushRoutes: "../modules/push/push.routes.js",
  pushRulesRoutes: "../modules/push/push.rules.routes.js",
  apiRoutes: "../routes/api.routes.js",
};

/**
 * Rotas com parâmetro que não passam pelo guarda. Chave: "MÉTODO caminho" como no router.
 * - publica: sem login (isPublicRoute); não há usuário restrito para isolar.
 * - acesso: enforceAccess já nega o restrito que não tem o cliente da URL (o teste confere).
 * - handler: o handler filtra sozinho; o motivo diz como.
 */
type Exception = { kind: "publica" | "acesso" | "handler"; why: string };
const PUB = (why: string): Exception => ({ kind: "publica", why });
const ACC = (why: string): Exception => ({ kind: "acesso", why });
const HND = (why: string): Exception => ({ kind: "handler", why });

const SEM_MODULO = "rota sem módulo nem acesso compartilhado: enforceAccess responde 403 a todo restrito";
const ADMIN = "administração da agência; " + SEM_MODULO;
const TRAFFIC = "enforceAccess confere :clientId (CLIENT_IN_PATH); sub-recursos são buscados dentro de ctx.clientId";
const BROADCAST = "enforceAccess confere :clientId (CLIENT_IN_PATH); a campanha é buscada com o clientId do cliente";
const TEMPLATE = "modelo é da organização: handler busca por organizationId e exige papel de escrita";
const PUSH_RULE = "findRule busca por organizationId e confere o cliente do autor (actorHasClient)";

const EXCEPTIONS: Record<string, Exception> = {
  "GET /s/:pixel_key.js": PUB("script de rastreio do site do cliente, sem login"),
  "POST /api/webhooks/whatsapp/evolution/:numberId/:sig": PUB("webhook com assinatura do caminho e segredo dedicado"),
  "POST /api/webhooks/whatsapp/evogo/:numberId/:sig": PUB("webhook com assinatura do caminho e token do chip"),
  "POST /api/webhook/kiwify/:pixel_key": PUB("webhook da Kiwify, identificado pela chave do pixel"),
  "GET /l/:slug": PUB("redirecionamento do link do lançamento, sem login"),
  "GET /r/:token/:ref": PUB("IG.7b/2: link rastreado da automação, sem login; destino gravado no servidor pelo token, :ref assinado só identifica a execução do clique"),
  "GET /api/public/reports/:token": PUB("relatório público por token revogável"),
  "GET /api/public/reports/:token/thumb/:key": PUB("miniatura do relatório público por token"),

  "GET /api/clients/:id": ACC("enforceAccess confere o :id do cliente (CLIENT_IN_PATH)"),
  "PUT /api/clients/:id": ACC(SEM_MODULO),
  "POST /api/clients/:id/validate-meta-token": ACC(SEM_MODULO),
  "GET /api/clients/:id/instagram-diagnostic": ACC(SEM_MODULO),
  "POST /api/clients/:id/encerrar": ACC(SEM_MODULO),
  "GET /api/clients/:id/export/contatos.csv": ACC(SEM_MODULO),
  "GET /api/clients/:id/export/fluxos.csv": ACC(SEM_MODULO),
  "GET /api/clients/:id/pixels": ACC(SEM_MODULO),
  "POST /api/clients/:id/pixels": ACC(SEM_MODULO),
  "PATCH /api/clients/:id/pixels/:pixelRowId": ACC(SEM_MODULO),
  "PATCH /api/admin/users/:id": ACC(ADMIN),
  "POST /api/admin/users/:id/access-link": ACC(ADMIN),
  "PUT /api/admin/lead-notify/clients/:id": ACC(ADMIN),
  "GET /api/admin/lead-notify/clients/:id/forms/:formId/questions": ACC(ADMIN),
  "PUT /api/admin/whatsapp/gateway/chips/:instanceKey/token": ACC(ADMIN),
  "GET /api/admin/whatsapp/master/:id/cap": ACC(ADMIN),
  "PUT /api/admin/whatsapp/master/:id/cap": ACC(ADMIN),
  "GET /api/admin/whatsapp/master/:id/quality": ACC(ADMIN),
  "PUT /api/admin/whatsapp/master/:id/send": ACC(ADMIN),
  "PUT /api/admin/lead-notify/clients/:id/forms/:formId": ACC(ADMIN),
  "POST /api/admin/lead-notify/clients/:id/forms/:formId/preview": ACC(ADMIN),
  "POST /api/admin/lead-notify/clients/:id/forms/:formId/test": ACC(ADMIN),
  "PATCH /api/task-routines/:id": ACC(SEM_MODULO),
  "DELETE /api/task-routines/:id": ACC(SEM_MODULO),
  "GET /api/clients/:clientId/task-routines": ACC(SEM_MODULO),
  "PUT /api/agency/task-routines/:routineId": ACC(SEM_MODULO),
  "PUT /api/clients/:clientId/task-routines/:routineId": ACC(SEM_MODULO),
  "POST /api/crm/:clientId/broadcasts/preview": ACC(BROADCAST),
  "GET /api/crm/:clientId/broadcasts": ACC(BROADCAST),
  "POST /api/crm/:clientId/broadcasts": ACC(BROADCAST),
  "GET /api/crm/:clientId/broadcasts/:id": ACC(BROADCAST),

  "GET /api/reports/export/:format?": HND(":format não é recurso; para restrito o handler usa só user.clientId"),
  "PUT /api/reports/templates/:id": HND(TEMPLATE),
  "DELETE /api/reports/templates/:id": HND(TEMPLATE),
  "PUT /api/whatsapp/clients/:clientId/pause": HND("handler responde 403 a todo restrito (freio só da agência) e filtra por organizationId"),
  "PUT /api/instagram/clients/:clientId/accounts/:accountId/ice-breakers": HND("IG.6/c: handler responde 403 a todo restrito (só OWNER/ADMIN da agência), confere o cliente por requireScopedClient e a conta por client_id"),
  "DELETE /api/automations/link-domains/:id": HND("IG.7b/2: domínio é da organização; restrito recebe 403 (soAgencia) e o DELETE filtra por organization_id de req.user"),
  "DELETE /api/push/subscriptions/:id": HND("aparelho do próprio usuário: deleteMany com o userId de quem pede"),
  "POST /api/push/campaigns/:id/cancel": HND("requireManager e busca por organizationId (e createdBy, se não for irrestrito)"),
  "PUT /api/push/rules/:id": HND(PUSH_RULE),
  "DELETE /api/push/rules/:id": HND(PUSH_RULE),
  "POST /api/push/rules/:id/test": HND(PUSH_RULE),
};
for (const r of [
  "GET contas", "GET visao-geral", "GET alertas", "GET campanhas", "POST campanhas/status", "GET criativos",
  "GET criativos/:key", "GET midia/:key/thumb", "GET midia/:key/video", "GET leads", "GET leads.csv", "GET leads/funil",
  "GET leads/campanhas", "GET leads/avisos", "POST leads/avisos/reenviar", "GET leads/:id", "PATCH leads/:id/etapa",
  "POST leads/etapas", "GET leads-dataset", "PUT leads-dataset", "POST leads-dataset/teste", "GET leads-meta-status",
  "GET publicos", "GET status", "POST sync", "GET config", "PUT config", "GET marcos", "POST marcos", "DELETE marcos/:id",
]) {
  const [method, rest] = r.split(" ");
  EXCEPTIONS[`${method} /api/traffic/:clientId/${rest}`] = ACC(TRAFFIC);
}

// Rotas sem parâmetro que uma regra já pegava antes desta tarefa: a busca pelo nome fixo
// não acha recurso e o guarda segue (só custa uma consulta). Rota nova não entra aqui.
const STATIC_MATCH_OK: Record<string, string> = {
  "POST /api/whatsapp/instances/refresh-status": "regra de instâncias; nenhum chip tem instanceKey 'refresh-status'",
  "POST /api/crm/leads/import-csv": "regra de leads; id de lead é cuid, nunca 'import-csv'",
  "GET /api/crm/automations/birthday-check": "regra de automações; id é cuid, nunca 'birthday-check'",
  "GET /api/ai/suggestions/unconfirmed": "regra de sugestões de IA; id é cuid, nunca 'unconfirmed' (o handler confere o cliente da consulta)",
};

type Route = { router: string; method: string; path: string };

function walk(stack: any[], router: string, prefix: string, out: Route[]): void {
  for (const layer of stack) {
    if (layer.route) {
      const p = layer.route.path;
      assert.equal(typeof p, "string", `${router}: rota com caminho que não é texto (${String(p)}); o teste não sabe ler`);
      for (const m of Object.keys(layer.route.methods)) {
        if (m !== "_all") out.push({ router, method: m.toUpperCase(), path: prefix + p });
      }
    } else if (layer.name === "router") {
      // router.use(sub) só é lido se montado na raiz (sem prefixo)
      assert.ok(layer.regexp?.fast_slash, `${router}: router.use com prefixo; ensine o teste a ler o prefixo`);
      walk(layer.handle.stack, router, prefix, out);
    }
  }
}

/** app.use(<nome>Routes) e app.use("/prefixo", <nome>Routes) de app.ts. */
function mountedInServer(): Map<string, string> {
  const src = readFileSync(join(here, "..", "app.ts"), "utf8");
  const out = new Map<string, string>();
  for (const m of src.matchAll(/app\.use\(\s*(?:["'`]([^"'`]+)["'`]\s*,\s*)?(\w+Routes)\s*\)/g)) out.set(m[2], m[1] ?? "");
  return out;
}

const mounted = mountedInServer();
const routes: Route[] = [];
for (const [name, file] of Object.entries(ROUTERS)) {
  const mod = await import(file);
  assert.ok(mod[name], `${file} não exporta ${name}`);
  walk(mod[name].stack, name, mounted.get(name) ?? "", routes);
}
const key = (r: Route) => `${r.method} ${r.path}`;
const withParam = routes.filter((r) => r.path.includes(":"));

/** Caminho de exemplo: cada :param vira "v-<param>" (opcional também entra). */
const sample = (path: string) => path.replace(/:(\w+)\??/g, (_, n) => `v-${n}`);
const firstParam = (path: string) => path.match(/:(\w+)/)![1];

test("todo router montado em app.ts está na lista do teste, e vice-versa", () => {
  const faltam = [...mounted.keys()].filter((n) => !(n in ROUTERS));
  assert.deepEqual(faltam, [], `router novo em app.ts: inclua em ROUTERS deste teste: ${faltam.join(", ")}`);
  const sobram = Object.keys(ROUTERS).filter((n) => !mounted.has(n));
  assert.deepEqual(sobram, [], `ROUTERS lista router que app.ts não monta: ${sobram.join(", ")}`);
  assert.ok(withParam.length > 100, `poucas rotas lidas (${withParam.length}); a leitura dos routers quebrou?`);
});

test("toda rota com parâmetro tem regra no guarda ou exceção com motivo", () => {
  const erros: string[] = [];
  for (const r of withParam) {
    const hit = ruleFor(sample(r.path));
    const exc = EXCEPTIONS[key(r)];
    if (hit && exc) {
      erros.push(`${key(r)}: tem regra e exceção; tire a exceção`);
    } else if (hit) {
      const want = `v-${firstParam(r.path)}`;
      if (hit.id !== want) erros.push(`${key(r)}: a regra ${hit.index} lê "${hit.id}" em vez de :${firstParam(r.path)}`);
    } else if (!exc) {
      erros.push(
        `${key(r)} (${r.router}): sem regra em clientResourceGuard e sem exceção. ` +
          "Crie a regra que acha o cliente do recurso ou ponha a rota em EXCEPTIONS com o motivo",
      );
    } else if (exc.why.trim().length < 20) {
      erros.push(`${key(r)}: motivo curto demais`);
    }
  }
  assert.deepEqual(erros, []);
});

test("exceção de rota que não existe mais é apagada", () => {
  const vivas = new Set(withParam.map(key));
  assert.deepEqual(Object.keys(EXCEPTIONS).filter((k) => !vivas.has(k)), []);
});

test("exceção 'publica' é mesmo rota sem login", () => {
  setPublicIngestForTests(PUBLIC_INGEST_GROUPS.join(","));
  try {
    for (const r of withParam) {
      if (EXCEPTIONS[key(r)]?.kind !== "publica") continue;
      assert.ok(isPublicRoute(r.method, sample(r.path)), `${key(r)} está como pública, mas exige login`);
    }
  } finally {
    setPublicIngestForTests(undefined);
  }
});

test("exceção 'acesso': enforceAccess nega restrito sem o cliente da URL", () => {
  // Restrito com todos os módulos em um cliente; os ids da URL são de outro
  const access = { "cli-A": [...MODULE_KEYS] };
  for (const r of withParam) {
    if (EXCEPTIONS[key(r)]?.kind !== "acesso") continue;
    const user = { id: "u1", role: "CLIENT", clientId: "cli-A", organizationId: "org", access };
    const req = { method: r.method, path: sample(r.path), query: {}, body: {}, user };
    let status = 0;
    let passou = false;
    const res: any = { status: (s: number) => ((status = s), res), json: () => res };
    enforceAccess(req as unknown as Request, res as Response, () => (passou = true));
    assert.ok(!passou && status === 403, `${key(r)}: enforceAccess deixou passar (status ${status}); a exceção não vale`);
  }
});

test("nenhuma regra pega rota sem parâmetro fora da lista conhecida", () => {
  const extras = routes.filter((r) => !r.path.includes(":") && ruleFor(r.path)).map(key).filter((k) => !(k in STATIC_MATCH_OK));
  assert.deepEqual(extras, [], "regex de regra casa com rota fixa: ajuste o padrão");
});

test("casos do plano: grupos de lançamento, orgânico, relatórios e conversas", () => {
  assert.equal(ruleFor("/api/launches/groups/g1")?.id, "g1");
  assert.ok(ruleFor("/api/launches/groups/g1")!.index < ruleFor("/api/launches/l1")!.index);
  assert.equal(ruleFor("/api/organic/c1/visao-geral")?.id, "c1");
  assert.equal(ruleFor("/api/reports/c1/2026-11/completo")?.id, "c1");
  assert.equal(ruleFor("/api/reports/export/csv"), null);
  assert.equal(ruleFor("/api/reports/templates/t1"), null);
  assert.equal(ruleFor("/api/whatsapp/chats/conv1/messages")?.id, "conv1");
  assert.equal(ruleFor("/api/whatsapp/chats/conv1")?.id, "conv1");
  assert.equal(ruleFor("/api/whatsapp/chats/open"), null);
  assert.equal(ruleFor("/api/whatsapp/chats/send/"), null);
});

// ---------- guarda com prisma falso ----------

/** owners[modelo][id] = clientId (launchGroup: id do lançamento). Anota cada consulta em calls. */
function fakeDb(owners: Record<string, Record<string, string | null>>, calls: string[] = []): any {
  const model = (name: string) => ({
    findUnique: async ({ where }: any) => {
      const id = where.id ?? where.instanceKey;
      calls.push(`${name}:${id}`);
      const row = owners[name];
      if (!row || !(id in row)) return null;
      return name === "launchGroup" ? { launchId: row[id] } : { clientId: row[id] };
    },
  });
  return new Proxy({}, { get: (_, name) => model(String(name)) });
}

async function run(db: any, method: string, path: string, user: any) {
  let status = 0;
  let nexted = false;
  const res: any = { status: (s: number) => ((status = s), res), json: () => res };
  await createClientResourceGuard(db)({ method, path, user } as unknown as Request, res as Response, () => {
    nexted = true;
  });
  return { status, nexted };
}

const scoped = (access: Record<string, string[]>, clientId: string) => ({ id: "u1", role: "CLIENT", organizationId: "org", clientId, access });

test("conversa de outro cliente: 404; de cliente permitido: troca user.clientId", async () => {
  const db = fakeDb({ chatConversation: { conv1: "cli-B" } });
  const semB = scoped({ "cli-A": ["whatsapp"] }, "cli-A");
  assert.deepEqual(await run(db, "GET", "/api/whatsapp/chats/conv1/messages", semB), { status: 404, nexted: false });
  assert.deepEqual(await run(db, "PATCH", "/api/whatsapp/chats/conv1", semB), { status: 404, nexted: false });
  assert.equal(semB.clientId, "cli-A");

  const comB = scoped({ "cli-A": ["whatsapp"], "cli-B": ["whatsapp"] }, "cli-A");
  assert.deepEqual(await run(db, "GET", "/api/whatsapp/chats/conv1/messages", comB), { status: 0, nexted: true });
  assert.equal(comB.clientId, "cli-B");

  // Tem o cliente, mas sem o módulo do WhatsApp nele
  const semModulo = scoped({ "cli-A": ["whatsapp"], "cli-B": ["crm"] }, "cli-A");
  assert.deepEqual(await run(db, "PATCH", "/api/whatsapp/chats/conv1", semModulo), { status: 404, nexted: false });
  assert.equal(semModulo.clientId, "cli-A");
});

test("conversa inexistente segue para o handler, que responde 404", async () => {
  const user = scoped({ "cli-A": ["whatsapp"] }, "cli-A");
  assert.deepEqual(await run(fakeDb({}), "GET", "/api/whatsapp/chats/nao-existe/messages", user), { status: 0, nexted: true });
  assert.equal(user.clientId, "cli-A");
});

test("a primeira regra que casa é a usada: /api/launches/groups/:id resolve pelo grupo", async () => {
  const calls: string[] = [];
  const db = fakeDb({ launchGroup: { g1: "l1" }, launch: { l1: "cli-B" } }, calls);
  const user = scoped({ "cli-A": ["whatsapp"], "cli-B": ["whatsapp"] }, "cli-A");
  assert.deepEqual(await run(db, "PATCH", "/api/launches/groups/g1", user), { status: 0, nexted: true });
  assert.deepEqual(calls, ["launchGroup:g1", "launch:l1"]);
  assert.equal(user.clientId, "cli-B");
});

test("orgânico e relatórios: cliente da URL é conferido e vira user.clientId", async () => {
  const db = fakeDb({});
  const user = scoped({ "cli-A": ["organic", "reports"], "cli-B": ["reports"] }, "cli-A");
  assert.deepEqual(await run(db, "GET", "/api/organic/cli-B/visao-geral", user), { status: 404, nexted: false });
  assert.deepEqual(await run(db, "GET", "/api/reports/cli-C/config", user), { status: 404, nexted: false });
  assert.equal(user.clientId, "cli-A");
  assert.deepEqual(await run(db, "GET", "/api/reports/cli-B/config", user), { status: 0, nexted: true });
  assert.equal(user.clientId, "cli-B");
});

test("rota sem regra e usuário irrestrito passam sem consultar o banco", async () => {
  const calls: string[] = [];
  const db = fakeDb({}, calls);
  const user = scoped({ "cli-A": ["whatsapp"] }, "cli-A");
  assert.deepEqual(await run(db, "GET", "/api/whatsapp/chats", user), { status: 0, nexted: true });
  const owner = { id: "o1", role: "OWNER", organizationId: "org", access: null };
  assert.deepEqual(await run(db, "GET", "/api/whatsapp/chats/conv1/messages", owner), { status: 0, nexted: true });
  assert.deepEqual(calls, []);
});
