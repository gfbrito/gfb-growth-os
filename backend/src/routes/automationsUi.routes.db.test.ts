/**
 * IG.9a com banco real: lista, criar, editar e desligar da tela de automações do Instagram.
 * Chave desligada (404), ativar só depois de simular a versão atual (editou, simula de novo),
 * gatilho sincronizado na ativação, papéis (GESTOR monta e simula, não liga; cliente só lê) e
 * isolamento por organização.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/automationsUi.routes.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import type { UserRole } from "@prisma/client";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const CHAVES = ["AUTOMATIONS_SIMULATOR_ENABLED", "AUTOMATIONS_UI_ENABLED"] as const;
const originais = CHAVES.map((c) => process.env[c]);

let f: ReturnType<typeof novaFabrica> | undefined;

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  CHAVES.forEach((c, i) => {
    if (originais[i] === undefined) delete process.env[c];
    else process.env[c] = originais[i];
  });
  if (!enabled || !f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`UPDATE automation_flows SET draft_version_id = NULL, current_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_run_steps WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_triggers WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

async function montarApp() {
  await import("../app.js");
  const { clientResourceGuard } = await import("../middlewares/clientResourceGuard.js");
  const { enforceAccess } = await import("../middlewares/access.js");
  const { automationsRoutes } = await import("./automations.routes.js");
  const { automationsUiRoutes } = await import("./automationsUi.routes.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers["x-role"] || "OWNER") as UserRole;
    const orgId = String(req.headers["x-org"] || "");
    const cliId = String(req.headers["x-client"] || "");
    const growthRole =
      role === "OWNER" || role === "SUPER_ADMIN"
        ? "MASTER_AGENCY"
        : role === "ADMIN" || role === "GESTOR"
          ? "AGENCY_OPERATOR"
          : role === "CLIENT"
            ? "CLIENT_OWNER"
            : "CLIENT_ATTENDANT";
    const scoped = role === "GESTOR" || role === "CLIENT" || role === "COLLABORATOR";
    req.user = {
      id: `u-${role.toLowerCase()}-${orgId}`,
      name: role,
      role,
      growthRole,
      organizationId: orgId || null,
      clientId: cliId || null,
      access: scoped && cliId ? { [cliId]: ["automacoes"] } : scoped ? {} : null,
    } as any;
    next();
  });
  app.use(clientResourceGuard);
  app.use(enforceAccess);
  app.use(automationsRoutes);
  app.use(automationsUiRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const req = async (method: string, path: string, o: { role?: string; orgId: string; clientId?: string; body?: object }) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        "x-role": o.role ?? "OWNER",
        "x-org": o.orgId,
        ...(o.clientId ? { "x-client": o.clientId } : {}),
      },
      body: method === "GET" ? undefined : JSON.stringify(o.body ?? {}),
    });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  return { server, req };
}

test("IG.9a lista, criar, editar, simular antes de ligar, desligar, papéis e isolamento", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const b: any = await f.cliente();
  const orgA = a.organizationId as string;
  const { server, req } = await montarApp();
  const lista = async (cli = a, role = "OWNER", org = orgA) =>
    req("GET", `/api/automations/flows?clientId=${cli.id}`, { role, orgId: org, clientId: role === "OWNER" || role === "ADMIN" ? undefined : cli.id });
  const gatilho = async (flowId: string) =>
    (await p.$queryRaw<Array<{ keywords: string[]; enabled: boolean }>>`SELECT keywords, enabled FROM automation_triggers WHERE flow_id = ${flowId}`)[0];

  try {
    // 1) Chave desligada: nada responde
    delete process.env.AUTOMATIONS_UI_ENABLED;
    process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
    assert.equal((await lista()).status, 404);
    for (const role of ["CLIENT", "COLLABORATOR", "GESTOR"]) {
      assert.equal((await req("POST", "/api/automations/flows", { role, orgId: orgA, clientId: a.id, body: { clientId: a.id } })).status, 404);
      assert.equal((await req("PUT", "/api/automations/flows/x", { role, orgId: orgA, clientId: a.id, body: {} })).status, 404);
      assert.equal((await req("POST", "/api/automations/flows/x/deactivate", { role, orgId: orgA, clientId: a.id })).status, 404);
    }
    assert.equal((await req("POST", "/api/automations/flows", { orgId: orgA, body: { clientId: a.id, nome: "x", palavras: ["quero"], resposta: "oi" } })).status, 404);
    // UI ligada sem o simulador também não abre (ligar sem a trava não existe)
    process.env.AUTOMATIONS_UI_ENABLED = "1";
    delete process.env.AUTOMATIONS_SIMULATOR_ENABLED;
    assert.equal((await lista()).status, 404);
    process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";

    // 2) Formulário inválido e palavra de saída
    const ruim = await req("POST", "/api/automations/flows", { role: "ADMIN", orgId: orgA, body: { clientId: a.id, nome: "", palavras: [], resposta: "" } });
    assert.equal(ruim.status, 400);
    assert.equal(ruim.json.code, "INVALID_FORM");
    const saida = await req("POST", "/api/automations/flows", { role: "ADMIN", orgId: orgA, body: { clientId: a.id, nome: "S", palavras: "quero, Stop!", resposta: "oi" } });
    assert.equal(saida.status, 400);
    assert.match(saida.json.error, /saída/);
    assert.equal((await lista()).json.fluxos.length, 0);

    // 3) Cria: nasce desligada, sem simulação, com gatilho gravado e sem execução
    const criada = await req("POST", "/api/automations/flows", { role: "ADMIN", orgId: orgA, body: { clientId: a.id, nome: "Guia", palavras: "quero, Guia", resposta: "Oi {{first_name}}! Aqui está o guia." } });
    assert.equal(criada.status, 201, JSON.stringify(criada.json));
    const flowId = criada.json.flowId as string;
    let it = (await lista()).json.fluxos[0];
    assert.equal(it.id, flowId);
    assert.equal(it.estado, "desligado");
    assert.deepEqual([...it.gatilho.palavras].sort(), ["Guia", "quero"]); // o grafo normalizado ordena as palavras
    assert.equal(it.resposta, "Oi {{first_name}}! Aqui está o guia.");
    assert.equal(it.simulada, false);
    assert.equal(it.podeLigar, true);
    assert.equal(it.ultimaExecucaoEm, null);
    // IG.9b: a lista traz o grafo da versão alvo, para o editor em lista
    assert.equal(it.grafo.inicio, "resposta");
    assert.deepEqual(it.grafo.nos.map((n: { tipo: string }) => n.tipo).sort(), ["fim", "mensagem"]);
    assert.deepEqual((await gatilho(flowId))?.keywords, ["quero", "Guia"]);

    // 4) Ligar sem simular é recusado; GESTOR nunca liga
    const sem = await req("POST", `/api/automations/flows/${flowId}/activate`, { role: "ADMIN", orgId: orgA });
    assert.equal(sem.status, 409);
    assert.equal(sem.json.code, "SIMULATION_REQUIRED");
    assert.equal((await req("POST", `/api/automations/flows/${flowId}/activate`, { role: "GESTOR", orgId: orgA, clientId: a.id })).status, 403);

    // 5) GESTOR simula; a lista passa a dizer simulada; ligar funciona e o gatilho fica ativo
    const sim = await req("POST", `/api/automations/flows/${flowId}/simulate`, { role: "GESTOR", orgId: orgA, clientId: a.id, body: { tipoEvento: "comentario", texto: "quero" } });
    assert.equal(sim.status, 200, JSON.stringify(sim.json));
    assert.equal(sim.json.sucesso, true);
    it = (await lista()).json.fluxos[0];
    assert.equal(it.simulada, true);
    await p.$executeRaw`
      INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, keywords, enabled)
      VALUES (${`${f.prefixo}-tg-dup`}, ${flowId}, ${a.id}, ${orgA}, 'comentario', true, ARRAY['velha']::text[], true)`;
    const liga = await req("POST", `/api/automations/flows/${flowId}/activate`, { role: "ADMIN", orgId: orgA });
    assert.equal(liga.status, 200, JSON.stringify(liga.json));
    it = (await lista()).json.fluxos[0];
    assert.equal(it.estado, "ligado");
    assert.equal(it.alteracaoPendente, false);
    assert.equal(it.podeLigar, false);
    const [{ n: nTg }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_triggers WHERE flow_id = ${flowId} AND kind = 'comentario'`;
    assert.equal(nTg, 1, "um gatilho por fluxo e tipo");

    // 6) Editar depois de ligada: a versão nova pede simulação de novo; o gatilho antigo segue valendo
    const edit = await req("PUT", `/api/automations/flows/${flowId}`, { role: "GESTOR", orgId: orgA, clientId: a.id, body: { nome: "Guia v2", palavras: ["eu quero"], resposta: "Texto novo." } });
    assert.equal(edit.status, 200, JSON.stringify(edit.json));
    it = (await lista()).json.fluxos[0];
    assert.equal(it.nome, "Guia v2");
    assert.equal(it.estado, "ligado");
    assert.equal(it.alteracaoPendente, true);
    assert.equal(it.simulada, false);
    assert.equal(it.podeLigar, true);
    assert.deepEqual((await gatilho(flowId))?.keywords, ["Guia", "quero"]);
    const semDeNovo = await req("POST", `/api/automations/flows/${flowId}/activate`, { role: "ADMIN", orgId: orgA });
    assert.equal(semDeNovo.status, 409);
    assert.equal(semDeNovo.json.code, "SIMULATION_REQUIRED");
    assert.equal((await req("POST", `/api/automations/flows/${flowId}/simulate`, { role: "ADMIN", orgId: orgA, body: { tipoEvento: "comentario", texto: "eu quero" } })).status, 200);
    assert.equal((await lista()).json.fluxos[0].simulada, true);
    assert.equal((await req("POST", `/api/automations/flows/${flowId}/activate`, { role: "OWNER", orgId: orgA })).status, 200);
    it = (await lista()).json.fluxos[0];
    assert.equal(it.alteracaoPendente, false);
    assert.equal(it.resposta, "Texto novo.");
    assert.deepEqual((await gatilho(flowId))?.keywords, ["eu quero"]);

    // 7) Última execução vem das execuções do próprio fluxo
    const contaId = `${f.prefixo}-ca-ui`;
    await p.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${contaId}, 'instagram', ${`17841900${Date.now()}`}, ${a.id}, ${orgA}, 'CLIENT', 'instagram', 'facebook')`;
    await p.$executeRaw`
      INSERT INTO channel_contacts (id, client_id, organization_id, channel_account_id, channel, external_id, username)
      VALUES (${`${f.prefixo}-ct-ui`}, ${a.id}, ${orgA}, ${contaId}, 'instagram', 'igsid-ui', 'pessoa')`;
    const [flowRow] = await p.$queryRaw<Array<{ current_version_id: string }>>`SELECT current_version_id FROM automation_flows WHERE id = ${flowId}`;
    await p.$executeRaw`
      INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, mode, status, created_at)
      VALUES (${`${f.prefixo}-run-ui`}, ${a.id}, ${orgA}, ${flowId}, ${flowRow.current_version_id}, ${contaId}, ${`${f.prefixo}-ct-ui`}, 'real', 'concluida', '2026-12-16T10:00:00Z')`;
    assert.equal((await lista()).json.fluxos[0].ultimaExecucaoEm, "2026-12-16T10:00:00.000Z");

    // 8) Papéis: GESTOR e cliente não desligam; ADMIN desliga e precisa simular de novo para religar
    assert.equal((await req("POST", `/api/automations/flows/${flowId}/deactivate`, { role: "GESTOR", orgId: orgA, clientId: a.id })).status, 403);
    assert.equal((await req("POST", `/api/automations/flows/${flowId}/deactivate`, { role: "CLIENT", orgId: orgA, clientId: a.id })).status, 403);
    // Simulação feita com o fluxo ligado não vale depois de desligar
    assert.equal((await req("POST", `/api/automations/flows/${flowId}/simulate`, { role: "ADMIN", orgId: orgA, body: { tipoEvento: "comentario", texto: "eu quero" } })).status, 200);
    const des = await req("POST", `/api/automations/flows/${flowId}/deactivate`, { role: "ADMIN", orgId: orgA, body: { motivo: "teste" } });
    assert.equal(des.status, 200, JSON.stringify(des.json));
    it = (await lista()).json.fluxos[0];
    assert.equal(it.estado, "desligado");
    assert.equal(it.simulada, false);
    assert.equal((await req("POST", `/api/automations/flows/${flowId}/deactivate`, { role: "ADMIN", orgId: orgA })).status, 409);
    const religa = await req("POST", `/api/automations/flows/${flowId}/activate`, { role: "ADMIN", orgId: orgA });
    assert.equal(religa.status, 409);
    assert.equal(religa.json.code, "SIMULATION_REQUIRED");
    const [ev] = await p.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM governance_events WHERE target = ${flowId} AND after->>'acao' = 'fluxo_desligado'`;
    assert.equal(ev.n, 1);

    // 9) Cliente lê a própria lista e não escreve; atendente também só lê
    assert.equal((await lista(a, "CLIENT")).status, 200);
    assert.equal((await lista(a, "COLLABORATOR")).status, 200);
    assert.equal((await req("POST", "/api/automations/flows", { role: "CLIENT", orgId: orgA, clientId: a.id, body: { clientId: a.id, nome: "x", palavras: ["a"], resposta: "b" } })).status, 403);
    assert.equal((await req("PUT", `/api/automations/flows/${flowId}`, { role: "CLIENT", orgId: orgA, clientId: a.id, body: { nome: "x", palavras: ["a"], resposta: "b" } })).status, 403);

    // 10) Isolamento: outra organização não lista, não edita e não desliga
    assert.equal((await lista(a, "OWNER", b.organizationId)).status, 404);
    assert.equal((await req("PUT", `/api/automations/flows/${flowId}`, { orgId: b.organizationId, body: { nome: "x", palavras: ["a"], resposta: "b" } })).status, 404);
    assert.equal((await req("POST", `/api/automations/flows/${flowId}/deactivate`, { orgId: b.organizationId })).status, 404);
    assert.equal((await req("POST", "/api/automations/flows", { orgId: b.organizationId, body: { clientId: a.id, nome: "x", palavras: ["a"], resposta: "b" } })).status, 404);
    assert.equal((await lista(b, "OWNER", b.organizationId)).json.fluxos.length, 0);
    // GESTOR com acesso só ao cliente b não vê a lista do a
    assert.equal((await req("GET", `/api/automations/flows?clientId=${a.id}`, { role: "GESTOR", orgId: orgA, clientId: b.id })).status === 200, false);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("IG.9b editor em lista: palavras trocadas pelo publish valem só na ativação, e a palavra nova passa a disparar", { skip }, async () => {
  const { casaPalavra } = await import("../modules/automations/match.js");
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const orgA = a.organizationId as string;
  process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
  process.env.AUTOMATIONS_UI_ENABLED = "1";
  const { server, req } = await montarApp();
  const gatilho = async (flowId: string) =>
    (await p.$queryRaw<Array<{ keywords: string[]; enabled: boolean }>>`SELECT keywords, enabled FROM automation_triggers WHERE flow_id = ${flowId}`)[0];
  try {
    const criada = await req("POST", "/api/automations/flows", { role: "ADMIN", orgId: orgA, body: { clientId: a.id, nome: "Editor", palavras: ["quero"], resposta: "Oi!" } });
    assert.equal(criada.status, 201, JSON.stringify(criada.json));
    const flowId = criada.json.flowId as string;
    const grafo = {
      schemaVersion: 1, id: flowId, gatilho: { tipo: "comentario", palavras: ["novidade"] }, inicio: "p1",
      nos: [
        { id: "p1", tipo: "mensagem", sideEffect: "envio", texto: "Oi {{first_name}}!" },
        { id: "p2", tipo: "mensagem", sideEffect: "envio", texto: "Segue o link." },
        { id: "fim", tipo: "fim", sideEffect: "nenhum" },
      ],
      arestas: [{ de: "p1", rotulo: "proximo", para: "p2" }, { de: "p2", rotulo: "proximo", para: "fim" }],
    };
    const pub = await req("POST", `/api/automations/flows/${flowId}/publish`, { role: "GESTOR", orgId: orgA, clientId: a.id, body: { grafo } });
    assert.equal(pub.status, 201, JSON.stringify(pub.json));
    // A lista devolve o grafo do rascunho e o gatilho antigo segue valendo até ativar
    const it = (await req("GET", `/api/automations/flows?clientId=${a.id}`, { orgId: orgA })).json.fluxos[0];
    assert.deepEqual(it.grafo.gatilho.palavras, ["novidade"]);
    assert.deepEqual((await gatilho(flowId))?.keywords, ["quero"]);
    const sim = await req("POST", `/api/automations/flows/${flowId}/simulate`, { role: "GESTOR", orgId: orgA, clientId: a.id, body: { eventos: [{ tipo: "comentario", texto: "novidade" }] } });
    assert.equal(sim.status, 200, JSON.stringify(sim.json));
    assert.equal(sim.json.cobertura.completa, true);
    assert.equal((await req("POST", `/api/automations/flows/${flowId}/activate`, { role: "ADMIN", orgId: orgA, body: { status: "no_ar" } })).status, 200);
    const kw = (await gatilho(flowId))!.keywords;
    assert.deepEqual(kw, ["novidade"]);
    assert.equal(casaPalavra("Eu quero a novidade!", kw), true);
    assert.equal(casaPalavra("quero", kw), false);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
