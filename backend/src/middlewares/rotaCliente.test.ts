/**
 * GT.1 (GOV-08, R15 P3): toda rota com id na URL tem regra de cliente ou isenção justificada, PARÂMETRO A PARÂMETRO.
 *   cd backend && node --import tsx --test src/middlewares/rotaCliente.test.ts
 *
 * Sem banco. Lê as rotas da pilha real (buildApp, com os prefixos dos app.use) e, para cada parâmetro de cada rota,
 * decide quem garante que um usuário restrito (GESTOR com todos os módulos no cliente A) não alcança recurso de outro
 * cliente da mesma organização:
 *   - publica: rota sem login (isPublicRoute);
 *   - fechada: enforceAccess nega a rota a todo restrito (sem módulo/caminho compartilhado, ou módulos = []);
 *   - portao: o parâmetro é o cliente do caminho e enforceAccess recusa cliente fora do vínculo (CLIENT_IN_PATH);
 *   - guarda: uma regra do clientResourceGuard lê ESTE parâmetro e acha o cliente dono do recurso;
 *   - lista ISENCOES: o handler amarra o parâmetro sozinho (o motivo diz como) ou "FIX pendente".
 * O clientResourceGuard.test.ts (0.5a) olha só o primeiro parâmetro; este teste cobre também os sub-recursos
 * (:groupId, :messageId, :checklistId...), que o guarda não vê. Organização é o orgScopeRoutes.test.ts.
 * Rota nova com parâmetro sem regra que um restrito alcança quebra este teste. Rota fechada a todo restrito passa por
 * desenho (o risco aqui é cliente × cliente; papel é a matriz da governança).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { buildApp } = await import("../app.js");
const { enforceAccess, MODULE_KEYS } = await import("./access.js");
const { ruleFor } = await import("./clientResourceGuard.js");
const { isPublicRoute, setPublicIngestForTests, PUBLIC_INGEST_GROUPS } = await import("./auth.js");

/**
 * Parâmetros que não identificam recurso (valor de calendário, formato, posição). Chave: "MÉTODO caminho :param",
 * rota a rota: o nome do parâmetro sozinho não dispensa a regra (F1 da revisão).
 */
const MES = "mês AAAA-MM, lido dentro do :clientId já conferido (não é recurso)";
const NAO_ID: Record<string, string> = {
  "GET /api/organic/:clientId/boletim/:mes :mes": MES,
  "GET /api/reports/:clientId/notes/:mes :mes": MES,
  "PUT /api/reports/:clientId/notes/:mes :mes": MES,
  "GET /api/reports/:clientId/:mes/completo :mes": MES,
  "GET /api/reports/export/:format? :format": "formato do arquivo (csv/pdf), não é recurso; o export usa só user.clientId para restrito",
  "PUT /api/media/uploads/:id/chunks/:index :index": "posição do pedaço no envio em partes; o envio (:id) é que é conferido",
};

/**
 * Isenções por parâmetro. Chave: "MÉTODO caminho :param".
 * - handler: o handler amarra o parâmetro ao cliente já conferido (ou ao próprio usuário/organização); o motivo diz como.
 * - fix: rota antiga sem regra. Fica registrada como "FIX pendente" e vira tarefa separada; não é corrigida aqui.
 */
type Isencao = { kind: "handler" | "fix"; why: string };
const HND = (why: string): Isencao => ({ kind: "handler", why });
// Nenhuma rota antiga sem regra achada em 21/12/2026; o tipo fica para a próxima (FIX pendente com arquivo:linha no motivo).
// const FIX = (why: string): Isencao => ({ kind: "fix", why: `FIX pendente: ${why}` });

const LANC = (filho: string, tabela: string) => HND(`requireScopedLaunch confere :id; o ${filho} é buscado em ${tabela} com launchId = :id`);
const TRAFEGO = (o: string) => HND(`:clientId conferido pelo portão; ${o} é buscado dentro de ctx.clientId (withConta)`);
const ORGANICO = (o: string) => HND(`:clientId conferido pelo guarda; ${o} é buscado com ctx.clientId e ctx.igUserId da conta do cliente`);
const RELATORIO = (o: string) => HND(`:clientId conferido pelo guarda (clientOf); ${o} é buscado com o id do cliente conferido`);
const TEMPLATE = HND("modelo de relatório é da organização (GESTOR lê/escreve por isOrgTemplatePathFor): templateOf busca por organizationId e exige papel de escrita");
const PUSH_RULE = HND("regra de alerta: findRule busca por organizationId e confere o cliente do autor (actorHasClient)");

const ISENCOES: Record<string, Isencao> = {
  // Primeiro parâmetro amarrado no handler (o guarda não tem regra e o portão deixa passar)
  "PUT /api/reports/templates/:id :id": TEMPLATE,
  "DELETE /api/reports/templates/:id :id": TEMPLATE,
  "PUT /api/whatsapp/clients/:clientId/pause :clientId": HND("setClientSendsPaused responde 403 a todo restrito (freio só da agência) e filtra por clientWhere"),
  "DELETE /api/automations/link-domains/:id :id": HND("domínio é da organização; soAgencia responde 403 a restrito e o DELETE filtra por organization_id de req.user"),
  "DELETE /api/push/subscriptions/:id :id": HND("aparelho do próprio usuário: deleteMany com userId de quem pede"),
  "POST /api/push/campaigns/:id/cancel :id": HND("requireManager; busca por organizationId e, para restrito, createdBy = o próprio usuário"),
  "PUT /api/push/rules/:id :id": PUSH_RULE,
  "DELETE /api/push/rules/:id :id": PUSH_RULE,
  "POST /api/push/rules/:id/test :id": PUSH_RULE,

  // Sub-recursos: o guarda/portão confere o pai; o filho é buscado dentro do pai
  "GET /api/organic/:clientId/conteudos/:id :id": ORGANICO("a publicação (b.midias da conta)"),
  "POST /api/organic/:clientId/comentarios/:id/responder :id": ORGANICO("o comentário (getComment)"),
  "POST /api/organic/:clientId/comentarios/:id/status :id": ORGANICO("o comentário (getComment/setCommentStatus)"),
  "GET /api/traffic/:clientId/criativos/:key :key": TRAFEGO("o criativo (buildCriativoDetalhe)"),
  "GET /api/traffic/:clientId/midia/:key/thumb :key": TRAFEGO("o criativo (getCreativeUnique)"),
  "GET /api/traffic/:clientId/midia/:key/video :key": TRAFEGO("o criativo (getCreativeUnique)"),
  "GET /api/traffic/:clientId/leads/:id :id": TRAFEGO("o lead (leadDaConta)"),
  "PATCH /api/traffic/:clientId/leads/:id/etapa :id": TRAFEGO("o lead (leadDaConta e aplicarMudanca)"),
  "DELETE /api/traffic/:clientId/marcos/:id :id": TRAFEGO("o marco (deleteMarker)"),
  "DELETE /api/reports/:clientId/links/:id :id": RELATORIO("o link (row.clientId !== c.id = 404)"),
  "GET /api/reports/:clientId/thumb/:key :key": RELATORIO("a miniatura (sendCreativeThumb)"),
  "GET /api/crm/:clientId/broadcasts/:id :id": HND(":clientId conferido pelo portão; a campanha é buscada com clientId do cliente conferido (getBroadcast)"),
  "PATCH /api/tasks/:id/checklist/:checklistId :checklistId": HND("o guarda confere a tarefa; o item é procurado em task.checklists da tarefa já carregada"),
  "PATCH /api/launches/:id/groups/:groupId :groupId": LANC("grupo", "launchGroup"),
  "DELETE /api/launches/:id/groups/:groupId :groupId": LANC("grupo", "launchGroup (deleteMany)"),
  "GET /api/launches/:id/groups/:groupId/participants :groupId": LANC("participante", "launchParticipant"),
  "DELETE /api/launches/:id/messages/:messageId :messageId": LANC("aviso", "launchMessage"),
  "DELETE /api/launches/:id/actions/:actionId :actionId": LANC("ação agendada", "launchScheduledGroupAction"),
  "POST /api/launches/:id/inbox/:inboxId/send :inboxId": LANC("item da caixa", "launchInboxMessage"),
  "POST /api/launches/:id/inbox/:inboxId/reject :inboxId": LANC("item da caixa", "launchInboxMessage (updateInboxItem)"),
  "POST /api/launches/:id/inbox/:inboxId/ignore :inboxId": LANC("item da caixa", "launchInboxMessage (updateInboxItem)"),
  "POST /api/launches/:id/webhooks/:webhookId/test :webhookId": LANC("webhook", "launchWebhook"),
  "GET /api/launches/:id/webhooks/:webhookId/deliveries :webhookId": LANC("envio", "launchWebhookDelivery"),
};

// ---------------------------------------------------------------------------
// Rotas da pilha real
// ---------------------------------------------------------------------------

type Rota = { method: string; path: string };

/** Prefixo de um router montado com app.use("/x", r): Express 4 guarda só a regex. */
function prefixo(layer: any): string {
  if (layer.regexp?.fast_slash) return "";
  const m = String(layer.regexp?.source ?? "").match(/^\^\\(\/.*?)\\\/\?\(\?=\\\/\|\$\)/);
  assert.ok(m, `router montado com prefixo que o teste não sabe ler: ${layer.regexp}`);
  return m[1].replace(/\\\//g, "/");
}

function ler(stack: any[], pre: string, out: Rota[]): void {
  for (const layer of stack) {
    if (layer.route) {
      assert.equal(typeof layer.route.path, "string", `rota com caminho que não é texto: ${String(layer.route.path)}`);
      const metodos = Object.keys(layer.route.methods).filter((m) => m !== "_all");
      // app.all registra todos os verbos: vale como uma rota só
      for (const m of metodos.length > 8 ? ["all"] : metodos) out.push({ method: m.toUpperCase(), path: pre + layer.route.path });
    } else if (layer.name === "router") {
      ler(layer.handle.stack, pre + prefixo(layer), out);
    }
  }
}

const app: any = buildApp();
const todas: Rota[] = [];
ler(app._router.stack, "", todas);
const comParam = todas.filter((r) => r.path.includes(":"));
const chave = (r: Rota) => `${r.method} ${r.path}`;
const params = (path: string) => [...path.matchAll(/:(\w+)\??/g)].map((m) => m[1]);

// ---------------------------------------------------------------------------
// Classificação
// ---------------------------------------------------------------------------

const CLIENTE = "cli-A";
const restrito = () => ({
  id: "u-gestor",
  role: "GESTOR",
  growthRole: "AGENCY_OPERATOR",
  organizationId: "org",
  clientId: CLIENTE,
  access: { [CLIENTE]: [...MODULE_KEYS] } as Record<string, string[]>,
});

/** Caminho de exemplo: cada parâmetro vira valores[p] ou "v-<p>". */
const exemplo = (path: string, valores: Record<string, string> = {}) =>
  path.replace(/:(\w+)\??/g, (_, n) => valores[n] ?? `v-${n}`);

/** enforceAccess para o GESTOR do cliente A: null = deixou passar; senão o code da recusa. */
function portao(method: string, path: string): string | null {
  let code: string | null = null;
  let passou = false;
  const res: any = { status: () => res, json: (b: any) => ((code = b?.code ?? "?"), res) };
  const req = { method: method === "ALL" ? "GET" : method, path, query: {}, body: {}, headers: {}, user: restrito() };
  enforceAccess(req as unknown as Request, res as Response, () => (passou = true));
  return passou ? null : code;
}

type Cobertura = "publica" | "fechada" | "portao" | "guarda" | "nao_id" | null;

/** Quem cobre o parâmetro p da rota r (null = ninguém: precisa de isenção). */
function cobertura(r: Rota, p: string): Cobertura {
  const metodo = r.method === "ALL" ? "GET" : r.method;
  if (isPublicRoute(metodo, exemplo(r.path))) return "publica";
  // controle: todo parâmetro vale o cliente permitido. Recusado por outro motivo = rota fechada ao restrito.
  const todosA = Object.fromEntries(params(r.path).map((x) => [x, CLIENTE]));
  const controle = portao(r.method, exemplo(r.path, todosA));
  if (controle && controle !== "CLIENT_ACCESS_DENIED") return "fechada";
  // p é o cliente do caminho? Só se o controle passa e trocar SÓ p por um cliente alheio faz o portão recusar
  // (F2: se o controle já é recusado, a recusa vem de um segmento fixo, não de p)
  if (controle === null && portao(r.method, exemplo(r.path, { ...todosA, [p]: `v-${p}` })) === "CLIENT_ACCESS_DENIED") return "portao";
  const hit = ruleFor(exemplo(r.path));
  if (hit && hit.id === `v-${p}`) return "guarda";
  if (Object.hasOwn(NAO_ID, `${chave(r)} :${p}`)) return "nao_id";
  return null;
}

/** Pendências de um conjunto de rotas contra uma lista de isenções (o teste de sanidade usa com rotas inventadas). */
function pendencias(rotas: Rota[], isencoes: Record<string, Isencao>): string[] {
  const erros: string[] = [];
  for (const r of rotas) {
    // R4: o parâmetro é identificado pelo nome. Nome repetido faz o express guardar só o último valor e o teste
    // atribuiria ao filho a regra do pai: rota com nome repetido é reprovada antes de classificar.
    const nomes = params(r.path);
    const repetidos = [...new Set(nomes.filter((n, i) => nomes.indexOf(n) !== i))];
    if (repetidos.length) {
      for (const p of repetidos) erros.push(`${chave(r)} :${p}: parâmetro repetido no caminho; dê um nome a cada parâmetro`);
      continue;
    }
    for (const p of nomes) {
      const k = `${chave(r)} :${p}`;
      const c = cobertura(r, p);
      const isento = isencoes[k];
      if (c && isento) erros.push(`${k}: já coberto (${c}); tire a isenção`);
      else if (!c && !isento) {
        erros.push(`${k}: sem regra de cliente. Crie a regra no clientResourceGuard, ponha o cliente no caminho conferido pelo portão ou registre em ISENCOES com o motivo`);
      } else if (isento && isento.why.trim().length < 25) erros.push(`${k}: motivo curto demais`);
    }
  }
  return erros;
}

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

test("a leitura da pilha acha as rotas (sanidade)", () => {
  assert.ok(todas.length > 300, `poucas rotas lidas (${todas.length}); a leitura do express quebrou?`);
  assert.ok(comParam.length > 200, `poucas rotas com parâmetro (${comParam.length})`);
  for (const k of ["GET /api/launches/:id/groups/:groupId/participants", "PATCH /api/tasks/:id/checklist/:checklistId", "POST /api/auth/login"]) {
    assert.ok(todas.some((r) => chave(r) === k), `${k} não foi lida`);
  }
});

test("todo parâmetro de id de toda rota tem regra de cliente ou isenção com motivo", () => {
  setPublicIngestForTests(PUBLIC_INGEST_GROUPS.join(","));
  try {
    assert.deepEqual(pendencias(comParam, ISENCOES), []);
  } finally {
    setPublicIngestForTests(undefined);
  }
});

test("isenção e NAO_ID de rota ou parâmetro que não existe mais são apagados", () => {
  const vivas = new Set(comParam.flatMap((r) => params(r.path).map((p) => `${chave(r)} :${p}`)));
  assert.deepEqual([...Object.keys(ISENCOES), ...Object.keys(NAO_ID)].filter((k) => !vivas.has(k)), []);
});

test("rota nova sem regra é reprovada (o teste pega o que deve pegar)", () => {
  setPublicIngestForTests(PUBLIC_INGEST_GROUPS.join(","));
  try {
    const novas: Rota[] = [
      // recurso novo por id, num módulo liberado ao restrito, sem regra no guarda
      { method: "GET", path: "/api/crm/cadencias/:id" },
      // sub-recurso novo debaixo de um lançamento: o guarda confere :id, mas ninguém confere :itemId
      { method: "PATCH", path: "/api/launches/:id/itens/:itemId" },
    ];
    const erros = pendencias(novas, ISENCOES);
    assert.equal(erros.length, 2, erros.join("\n"));
    assert.match(erros[0], /GET \/api\/crm\/cadencias\/:id :id: sem regra/);
    assert.match(erros[1], /PATCH \/api\/launches\/:id\/itens\/:itemId :itemId: sem regra/);
    // e o que já tem regra passa
    assert.deepEqual(pendencias([{ method: "GET", path: "/api/crm/leads/:id/timeline" }, { method: "GET", path: "/api/organic/:clientId/ranking" }], {}), []);
  } finally {
    setPublicIngestForTests(undefined);
  }
});

test("F1: o nome do parâmetro não dispensa a regra (contraexemplos da revisão)", () => {
  setPublicIngestForTests(PUBLIC_INGEST_GROUPS.join(","));
  try {
    const novas: Rota[] = [
      { method: "GET", path: "/api/crm/cadencias/:format" },
      { method: "PATCH", path: "/api/launches/:id/itens/:index" },
      { method: "PATCH", path: "/api/launches/:id/itens/:mes" },
      { method: "GET", path: "/api/traffic/:clientId/itens/:format" },
    ];
    const erros = pendencias(novas, ISENCOES);
    assert.deepEqual(erros.map((e) => e.split(": sem regra")[0]), [
      "GET /api/crm/cadencias/:format :format",
      "PATCH /api/launches/:id/itens/:index :index",
      "PATCH /api/launches/:id/itens/:mes :mes",
      "GET /api/traffic/:clientId/itens/:format :format",
    ]);
  } finally {
    setPublicIngestForTests(undefined);
  }
});

test("F2: segmento fixo recusado pelo portão não vira portão do filho (contraexemplo da revisão)", () => {
  setPublicIngestForTests(PUBLIC_INGEST_GROUPS.join(","));
  try {
    assert.equal(cobertura({ method: "GET", path: "/api/traffic/fixo/itens/:itemId" }, "itemId"), null);
    const erros = pendencias([{ method: "GET", path: "/api/traffic/fixo/itens/:itemId" }], ISENCOES);
    assert.equal(erros.length, 1, erros.join("\n"));
    assert.match(erros[0], /:itemId: sem regra/);
  } finally {
    setPublicIngestForTests(undefined);
  }
});

test("R4: nome de parâmetro repetido não deixa filho sem regra (contraexemplo da 2ª revisão)", () => {
  setPublicIngestForTests(PUBLIC_INGEST_GROUPS.join(","));
  try {
    // o express guarda em req.params.id o ÚLTIMO :id; o guarda confere só o primeiro segmento
    const erros = pendencias([{ method: "PATCH", path: "/api/launches/:id/itens/:id" }], ISENCOES);
    assert.equal(erros.length, 1, erros.join("\n"));
    assert.match(erros[0]!, /PATCH \/api\/launches\/:id\/itens\/:id :id: parâmetro repetido/);
  } finally {
    setPublicIngestForTests(undefined);
  }
});

test("a classificação acerta os casos conhecidos", () => {
  setPublicIngestForTests(PUBLIC_INGEST_GROUPS.join(","));
  try {
    const casos: Array<[string, string, string, Cobertura]> = [
      ["GET", "/l/:slug", "slug", "publica"],
      ["PUT", "/api/clients/:id", "id", "fechada"],
      ["GET", "/api/clients/:id", "id", "portao"],
      ["GET", "/api/traffic/:clientId/leads/:id", "clientId", "portao"],
      ["GET", "/api/traffic/:clientId/leads/:id", "id", null],
      ["GET", "/api/launches/:id/groups/:groupId/participants", "id", "guarda"],
      ["GET", "/api/launches/:id/groups/:groupId/participants", "groupId", null],
      ["GET", "/api/reports/:clientId/notes/:mes", "mes", "nao_id"],
      ["POST", "/api/tasks/:id/end-series", "id", "fechada"],
    ];
    for (const [method, path, p, esperado] of casos) assert.equal(cobertura({ method, path }, p), esperado, `${method} ${path} :${p}`);
  } finally {
    setPublicIngestForTests(undefined);
  }
});

test("lista de rotas FIX pendente (só informa; o relatório da GT.1 copia daqui)", () => {
  const fix = Object.entries(ISENCOES).filter(([, v]) => v.kind === "fix").map(([k, v]) => `${k} — ${v.why}`);
  // Hoje vazia. Quando uma entrar, o motivo leva arquivo:linha e o nome da tarefa FIX.
  for (const linha of fix) assert.match(linha, /FIX pendente: .+\.ts:\d+/);
});
