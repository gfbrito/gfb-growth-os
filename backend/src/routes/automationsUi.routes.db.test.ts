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
const CHAVES = ["AUTOMATIONS_SIMULATOR_ENABLED", "AUTOMATIONS_UI_ENABLED", "AUTOMATION_WHATSAPP_TEMPLATES_ENABLED", "AUTOMATION_CONDITIONS_V2_ENABLED"] as const;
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
  await p.$executeRaw`DELETE FROM whatsapp_templates WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE channel_account_id IN (SELECT id FROM channel_accounts WHERE client_id LIKE ${like})`;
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

test("IG.9c contatos, histórico por contato e resumo de 7 dias: só leitura, papéis e isolamento por cliente", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const b: any = await f.cliente();
  const orgA = a.organizationId as string;
  const { server, req } = await montarApp();
  const agora = new Date();
  const dias = (n: number) => new Date(agora.getTime() - n * 86400000).toISOString();
  try {
    process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
    delete process.env.AUTOMATIONS_UI_ENABLED;
    for (const rota of ["summary", "contacts", "contacts/export", "contact-runs"]) {
      const off = await req("GET", `/api/automations/${rota}?clientId=${a.id}&contactId=x`, { orgId: orgA });
      assert.equal(off.status, 404, "chave desligada");
      assert.equal(off.json.code, "AUTOMATIONS_UI_OFF"); // a tela só esconde a seção por este código
    }
    process.env.AUTOMATIONS_UI_ENABLED = "1";

    // Vazio: sem contato e sem execução
    const vazio = await req("GET", `/api/automations/contacts?clientId=${a.id}`, { orgId: orgA });
    assert.equal(vazio.status, 200);
    assert.deepEqual(vazio.json, { contatos: [], total: 0, pagina: 1, porPagina: 50 });
    const resumoVazio = await req("GET", `/api/automations/summary?clientId=${a.id}`, { orgId: orgA });
    assert.equal(resumoVazio.json.disparos, 0);
    assert.equal(resumoVazio.json.contatosNovos, 0);

    const criada = await req("POST", "/api/automations/flows", { role: "ADMIN", orgId: orgA, body: { clientId: a.id, nome: "Guia", palavras: "quero", resposta: "Oi!" } });
    assert.equal(criada.status, 201, JSON.stringify(criada.json));
    const flowId = criada.json.flowId as string;
    const [fr] = await p.$queryRaw<Array<{ draft_version_id: string }>>`SELECT draft_version_id FROM automation_flows WHERE id = ${flowId}`;
    const contaA = `${f.prefixo}-ca-c9`;
    const contaB = `${f.prefixo}-cb-c9`;
    await p.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${contaA}, 'instagram', ${`17841911${Date.now()}`}, ${a.id}, ${orgA}, 'CLIENT', 'instagram', 'facebook'),
             (${contaB}, 'instagram', ${`17841922${Date.now()}`}, ${b.id}, ${b.organizationId}, 'CLIENT', 'instagram', 'facebook')`;
    const c1 = `${f.prefixo}-c9-1`;
    const c2 = `${f.prefixo}-c9-2`;
    const cb = `${f.prefixo}-c9-b`;
    await p.$executeRaw`
      INSERT INTO channel_contacts (id, client_id, organization_id, channel_account_id, channel, external_id, username, display_name, tags, custom_fields, origin_kind, origin_ref, last_inbound_at, created_at)
      VALUES (${c1}, ${a.id}, ${orgA}, ${contaA}, 'instagram', 'ig-1', 'maria', 'Maria', ARRAY['quente','guia']::text[], '{"cidade":"Recife","idade":30,"aninhado":{"x":1}}'::jsonb, 'post', 'post-9', ${dias(1)}::timestamptz, ${dias(2)}::timestamptz),
             (${c2}, ${a.id}, ${orgA}, ${contaA}, 'instagram', 'ig-2', 'joao', NULL, ARRAY[]::text[], '{}'::jsonb, NULL, NULL, NULL, ${dias(20)}::timestamptz),
             (${cb}, ${b.id}, ${b.organizationId}, ${contaB}, 'instagram', 'ig-b', 'outro', NULL, ARRAY['segredo']::text[], '{}'::jsonb, NULL, NULL, NULL, ${dias(1)}::timestamptz)`;
    const run = (id: string, contato: string, modo: string, status: string, quando: string, motivo: string | null, chave: string | null = null) =>
      p.$executeRaw`
        INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, mode, status, reason, trigger_key, created_at)
        VALUES (${id}, ${a.id}, ${orgA}, ${flowId}, ${fr.draft_version_id}, ${contaA}, ${contato}, ${modo}, ${status}, ${motivo}, ${chave}, ${quando}::timestamptz)`;
    await run(`${f.prefixo}-r9-1`, c1, "real", "concluida", dias(1), null, "comment:abc");
    await run(`${f.prefixo}-r9-2`, c1, "real", "parada", dias(3), "pediu para sair");
    await run(`${f.prefixo}-r9-3`, c1, "simulacao", "concluida", dias(2), null);
    await run(`${f.prefixo}-r9-old`, c2, "real", "concluida", dias(10), null); // fora dos 7 dias
    await p.$executeRaw`
      INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, simulated, done_at)
      VALUES (${`${f.prefixo}-r9-1`}, ${a.id}, ${orgA}, 'resposta', 1, ${`${f.prefixo}-k1`}, 'feito', false, ${dias(1)}::timestamptz),
             (${`${f.prefixo}-r9-3`}, ${a.id}, ${orgA}, 'resposta', 1, ${`${f.prefixo}-k3`}, 'feito', true, ${dias(2)}::timestamptz)`;

    // Contatos: etiquetas, campos só simples, origem, contagem de disparos reais; ordem pelo último contato
    const lista = await req("GET", `/api/automations/contacts?clientId=${a.id}`, { role: "GESTOR", orgId: orgA, clientId: a.id });
    assert.equal(lista.status, 200);
    assert.deepEqual(lista.json.contatos.map((c: any) => c.usuario), ["maria", "joao"]);
    const maria = lista.json.contatos[0];
    assert.deepEqual(maria.etiquetas, ["quente", "guia"]);
    assert.deepEqual(maria.campos, { cidade: "Recife", idade: "30" });
    assert.equal(maria.origem.tipo, "post");
    assert.equal(maria.disparos, 2);
    assert.equal(lista.json.contatos[1].disparos, 1);
    assert.equal(JSON.stringify(lista.json).includes("segredo"), false);

    // Histórico do contato: só dele, mais novo primeiro, passos com simulado marcado
    const hist = await req("GET", `/api/automations/contact-runs?clientId=${a.id}&contactId=${c1}`, { role: "GESTOR", orgId: orgA, clientId: a.id });
    assert.equal(hist.status, 200);
    assert.deepEqual(hist.json.execucoes.map((e: any) => [e.modo, e.estado]), [["real", "concluida"], ["simulacao", "concluida"], ["real", "parada"]]);
    assert.equal(hist.json.execucoes[0].automacao, "Guia");
    assert.deepEqual(hist.json.execucoes.map((e: any) => e.gatilho), ["comentario", null, null]); // só a chave comment: prova a origem
    assert.equal(hist.json.total, 3);
    assert.equal(hist.json.pagina, 1);
    assert.equal((await req("GET", `/api/automations/contact-runs?clientId=${a.id}&contactId=${c1}&pagina=2`, { orgId: orgA })).json.execucoes.length, 0);
    assert.equal(hist.json.execucoes[2].motivo, "pediu para sair");
    assert.deepEqual(hist.json.execucoes[1].passos.map((s: any) => s.simulado), [true]);
    assert.equal(hist.json.execucoes[0].passos[0].passo, "resposta");
    assert.equal((await req("GET", `/api/automations/contact-runs?clientId=${a.id}&contactId=${c2}`, { orgId: orgA })).json.execucoes.length, 1);
    assert.equal((await req("GET", `/api/automations/contact-runs?clientId=${a.id}`, { orgId: orgA })).status, 400);
    // 404 de contato que não existe NÃO usa o código da chave desligada (a tela mostra erro e deixa voltar)
    const semContato = await req("GET", `/api/automations/contact-runs?clientId=${a.id}&contactId=nao-existe`, { orgId: orgA });
    assert.equal(semContato.status, 404);
    assert.equal(semContato.json.code, "NOT_FOUND");

    // Resumo dos 7 dias: real, teste, concluídos, paradas, contatos novos e passos feitos reais (o simulado não conta)
    const resumo = (await req("GET", `/api/automations/summary?clientId=${a.id}`, { role: "CLIENT", orgId: orgA, clientId: a.id })).json;
    assert.equal(resumo.disparos, 2); // a simulação e a execução fora dos 7 dias não entram
    assert.equal(resumo.concluidos, 1);
    assert.equal(resumo.paradas, 1);
    assert.equal(resumo.contatosNovos, 1);
    assert.equal(resumo.passosFeitos, 1);
    // Só números e datas: nenhuma chave de pessoa, e a de teste não existe mais
    assert.deepEqual(Object.keys(resumo).sort(), ["ateDia", "comPessoa", "concluidos", "contatosNovos", "desdeDia", "disparos", "paradas", "passosFeitos"]);
    for (const [k, v] of Object.entries(resumo)) assert.ok(typeof v === "number" || /^\d{4}-\d{2}-\d{2}$/.test(String(v)), k);
    assert.equal(JSON.stringify(resumo).includes("maria"), false);
    // Execução real de outro canal (WhatsApp) do mesmo cliente não entra nos números do Instagram
    const contaW = `${f.prefixo}-cw-c9`;
    await p.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${contaW}, 'whatsapp', ${`5511${Date.now()}`}, ${a.id}, ${orgA}, 'CLIENT', 'whatsapp', 'facebook')`;
    await p.$executeRaw`
      INSERT INTO channel_contacts (id, client_id, organization_id, channel_account_id, channel, external_id, username)
      VALUES (${`${f.prefixo}-c9-w`}, ${a.id}, ${orgA}, ${contaW}, 'whatsapp', 'wa-1', 'zap')`;
    await p.$executeRaw`
      INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, mode, status, created_at)
      VALUES (${`${f.prefixo}-r9-w`}, ${a.id}, ${orgA}, ${flowId}, ${fr.draft_version_id}, ${contaW}, ${`${f.prefixo}-c9-w`}, 'real', 'concluida', ${dias(1)}::timestamptz)`;
    const depoisWa = (await req("GET", `/api/automations/summary?clientId=${a.id}`, { orgId: orgA })).json;
    assert.equal(depoisWa.disparos, 2);
    assert.equal(depoisWa.contatosNovos, 1);

    // Papéis: CLIENT e COLLABORATOR leem o resumo e não veem pessoas
    for (const role of ["CLIENT", "COLLABORATOR"]) {
      assert.equal((await req("GET", `/api/automations/contacts?clientId=${a.id}`, { role, orgId: orgA, clientId: a.id })).status, 403);
      assert.equal((await req("GET", `/api/automations/contact-runs?clientId=${a.id}&contactId=${c1}`, { role, orgId: orgA, clientId: a.id })).status, 403);
      assert.equal((await req("GET", `/api/automations/summary?clientId=${a.id}`, { role, orgId: orgA, clientId: a.id })).status, 200);
    }

    // Busca no servidor, sobre todos os contatos: nome, etiqueta, campo; % e _ valem como texto
    const busca = async (q: string, role = "ADMIN") => (await req("GET", `/api/automations/contacts?clientId=${a.id}&busca=${encodeURIComponent(q)}`, { role, orgId: orgA })).json;
    assert.deepEqual((await busca("quente")).contatos.map((c: any) => c.usuario), ["maria"]);
    assert.deepEqual((await busca("recife")).contatos.map((c: any) => c.usuario), ["maria"]);
    assert.equal((await busca("%")).total, 0);
    assert.equal((await busca("_")).total, 0);

    // Paginação: 55 contatos a mais, 50 por página, nenhum fica de fora
    await p.$executeRaw`
      INSERT INTO channel_contacts (id, client_id, organization_id, channel_account_id, channel, external_id, username, created_at)
      SELECT ${`${f.prefixo}-c9-lote-`} || g, ${a.id}, ${orgA}, ${contaA}, 'instagram', 'lote-' || g, 'lote' || g, ${dias(30)}::timestamptz - g * interval '1 minute'
      FROM generate_series(1, 55) g`;
    const p1 = (await req("GET", `/api/automations/contacts?clientId=${a.id}`, { orgId: orgA })).json;
    const p2 = (await req("GET", `/api/automations/contacts?clientId=${a.id}&pagina=2`, { orgId: orgA })).json;
    assert.equal(p1.total, 57);
    assert.equal(p1.contatos.length, 50);
    assert.equal(p2.contatos.length, 7);
    assert.equal(new Set([...p1.contatos, ...p2.contatos].map((c: any) => c.id)).size, 57);
    assert.equal((await busca("lote")).total, 55);
    assert.equal((await req("GET", `/api/automations/contacts?clientId=${a.id}&pagina=3`, { orgId: orgA })).json.contatos.length, 0);

    // CSV no servidor: todos os contatos da busca, sem o limite da página; só quem vê pessoas
    const exp = (await req("GET", `/api/automations/contacts/export?clientId=${a.id}&busca=lote`, { role: "GESTOR", orgId: orgA, clientId: a.id })).json;
    assert.equal(exp.exportados, 55);
    assert.equal(exp.total, 55);
    assert.deepEqual([exp.parte, exp.partes, exp.de, exp.ate], [1, 1, 1, 55]);
    assert.equal(exp.csv.trimEnd().split("\r\n").length, 56);
    assert.ok(exp.csv.startsWith("\uFEFFUsuário;Nome;"));
    const tudo = (await req("GET", `/api/automations/contacts/export?clientId=${a.id}`, { orgId: orgA })).json;
    assert.equal(tudo.exportados, 57);
    // Partes: com limite de 20, os 57 contatos saem em 3 partes sem repetir nem perder nenhum
    const { exportarContatos } = await import("../modules/automations/leituraUi.js");
    const partes = [];
    for (const n of [1, 2, 3, 4]) partes.push(await exportarContatos(p as any, { organizationId: orgA }, a.id, "", { parte: n, limite: 20 }));
    assert.deepEqual(partes.map((x) => [x.exportados, x.partes, x.de, x.ate]), [[20, 3, 1, 20], [20, 3, 21, 40], [17, 3, 41, 57], [0, 3, 0, 0]]);
    const linhasCsv = partes.flatMap((x) => x.csv.replace("\uFEFF", "").trimEnd().split("\r\n").slice(1));
    assert.equal(linhasCsv.length, 57);
    assert.equal(new Set(linhasCsv.map((l) => l.split(";")[0])).size, 57);
    assert.equal((await req("GET", `/api/automations/contacts/export?clientId=${a.id}&parte=2`, { orgId: orgA })).json.exportados, 0);
    for (const role of ["CLIENT", "COLLABORATOR"]) {
      assert.equal((await req("GET", `/api/automations/contacts/export?clientId=${a.id}`, { role, orgId: orgA, clientId: a.id })).status, 403);
    }
    assert.equal((await req("GET", `/api/automations/contacts/export?clientId=${a.id}`, { orgId: b.organizationId })).status, 404);

    // Isolamento: outra organização e GESTOR de outro cliente não leem nada do a; contato de b não abre pelo cliente a
    for (const rota of ["summary", "contacts"]) {
      assert.equal((await req("GET", `/api/automations/${rota}?clientId=${a.id}`, { orgId: b.organizationId })).status, 404);
      assert.notEqual((await req("GET", `/api/automations/${rota}?clientId=${a.id}`, { role: "GESTOR", orgId: orgA, clientId: b.id })).status, 200);
    }
    assert.equal((await req("GET", `/api/automations/contact-runs?clientId=${a.id}&contactId=${cb}`, { orgId: orgA })).status, 404);
    assert.equal((await req("GET", `/api/automations/contact-runs?clientId=${b.id}&contactId=${c1}`, { orgId: b.organizationId })).status, 404);
    assert.deepEqual((await req("GET", `/api/automations/contacts?clientId=${b.id}`, { orgId: b.organizationId })).json.contatos.map((c: any) => c.usuario), ["outro"]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("4.12 lista traz canal e oficial; modelos aprovados do número do fluxo só com a chave, papéis e isolamento", { skip }, async () => {
  const { deriveParameterSpec } = await import("../modules/channels/templateParams.js");
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const b: any = await f.cliente();
  const orgA = a.organizationId as string;
  process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
  process.env.AUTOMATIONS_UI_ENABLED = "1";
  delete process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED;
  const { server, req } = await montarApp();
  const n = Date.now();
  const nova = async (cli: any, id: string, oficial: boolean) => {
    const conta = `${f!.prefixo}-ca-${id}`;
    await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${conta}, 'whatsapp', ${`1000009${n}${id}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${oficial ? "whatsapp_cloud" : "nenhum"}, ${oficial ? "whatsapp" : "chip"})`;
    let wa: string | null = null;
    if (oficial) {
      wa = `${f!.prefixo}-wc-${id}`;
      await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at) VALUES (${wa}, ${conta}, ${`9988${n}${id}`}, 'CONNECTED', now())`;
    }
    const flow = `${f!.prefixo}-fl-${id}`;
    await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
      VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, ${`Fluxo ${id}`}, 'rascunho')`;
    return { conta, wa, flow };
  };
  const modelo = async (cli: any, wa: string, name: string, extra: { category?: string; status?: string; missing?: boolean; body?: string }) => {
    const BODY = [{ type: "BODY", text: extra.body ?? "Olá {{1}}, seu pedido saiu." }];
    await p.whatsAppTemplate.create({
      data: {
        organizationId: cli.organizationId, clientId: cli.id, whatsappCloudAccountId: wa, name, language: "pt_BR",
        category: extra.category ?? "UTILITY", status: extra.status ?? "APPROVED", components: BODY as object[],
        parameterSpec: deriveParameterSpec(BODY) as object[], contentHash: `${f!.prefixo}-${name}`, syncedAt: new Date(),
        ...(extra.missing ? { missingSince: new Date() } : {}),
      },
    });
  };
  try {
    const oficial = await nova(a, "of", true);
    const chip = await nova(a, "chip", false);
    const alheio = await nova(b, "outro", true);
    await modelo(a, oficial.wa!, "pedido_saiu", {});
    await modelo(a, oficial.wa!, "promo_mes", { category: "MARKETING" });
    await modelo(a, oficial.wa!, "pendente", { status: "PENDING" });
    await modelo(a, oficial.wa!, "sumiu", { missing: true });
    await modelo(a, oficial.wa!, "codigo", { category: "AUTHENTICATION" });
    await modelo(b, alheio.wa!, "do_outro", {});

    const lista = (await req("GET", `/api/automations/flows?clientId=${a.id}`, { orgId: orgA })).json.fluxos as any[];
    const porId = (id: string) => lista.find((x) => x.id === id);
    assert.equal(porId(oficial.flow).canal, "whatsapp");
    assert.equal(porId(oficial.flow).oficial, true);
    assert.equal(porId(chip.flow).canal, "whatsapp");
    assert.equal(porId(chip.flow).oficial, false);

    // chave dos modelos desligada: 404
    assert.equal((await req("GET", `/api/automations/flows/${oficial.flow}/whatsapp-templates`, { orgId: orgA })).status, 404);
    process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED = "1";
    const ok = await req("GET", `/api/automations/flows/${oficial.flow}/whatsapp-templates`, { orgId: orgA });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.oficial, true);
    assert.deepEqual(ok.json.modelos.map((m: any) => m.nome), ["pedido_saiu", "promo_mes"]);
    assert.deepEqual(ok.json.modelos[0].variaveis, ["variável 1"]);
    assert.equal(ok.json.modelos[0].corpo, "Olá {{1}}, seu pedido saiu.");
    // chip: sem modelos
    const c = await req("GET", `/api/automations/flows/${chip.flow}/whatsapp-templates`, { orgId: orgA });
    assert.deepEqual(c.json, { oficial: false, modelos: [], truncado: false });
    // papéis: GESTOR do cliente lê; CLIENT e COLLABORATOR não
    assert.equal((await req("GET", `/api/automations/flows/${oficial.flow}/whatsapp-templates`, { role: "GESTOR", orgId: orgA, clientId: a.id })).status, 200);
    for (const role of ["CLIENT", "COLLABORATOR"]) {
      assert.equal((await req("GET", `/api/automations/flows/${oficial.flow}/whatsapp-templates`, { role, orgId: orgA, clientId: a.id })).status, 403, role);
    }
    // isolamento: outra organização e fluxo inexistente dão 404; o cliente b não vê os modelos do a
    assert.equal((await req("GET", `/api/automations/flows/${oficial.flow}/whatsapp-templates`, { orgId: b.organizationId })).status, 404);
    assert.equal((await req("GET", `/api/automations/flows/nao-existe/whatsapp-templates`, { orgId: orgA })).status, 404);
    const dele = await req("GET", `/api/automations/flows/${alheio.flow}/whatsapp-templates`, { orgId: b.organizationId });
    assert.deepEqual(dele.json.modelos.map((m: any) => m.nome), ["do_outro"]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

async function contaWa(p: any, cli: any, id: string, oficial = true) {
  const conta = `${f!.prefixo}-ca-${id}`;
  const n = Date.now();
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${`1000008${n}${id}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${oficial ? "whatsapp_cloud" : "nenhum"}, ${oficial ? "whatsapp" : "chip"})`;
  let wa: string | null = null;
  if (oficial) {
    wa = `${f!.prefixo}-wc-${id}`;
    await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at) VALUES (${wa}, ${conta}, ${`7766${n}${id}`}, 'CONNECTED', now())`;
  }
  const flow = `${f!.prefixo}-fl-${id}`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, ${`Fluxo ${id}`}, 'rascunho')`;
  return { conta, wa, flow };
}
async function tpl(p: any, cli: any, wa: string, name: string, components: object[], extra: { category?: string } = {}) {
  const { deriveParameterSpec } = await import("../modules/channels/templateParams.js");
  await p.whatsAppTemplate.create({
    data: {
      organizationId: cli.organizationId, clientId: cli.id, whatsappCloudAccountId: wa, name, language: "pt_BR",
      category: extra.category ?? "UTILITY", status: "APPROVED", components, parameterSpec: deriveParameterSpec(components) as object[],
      contentHash: `${f!.prefixo}-${name}`, syncedAt: new Date(),
    },
  });
}

test("4.12 achados 5, 6, 8 e lacunas: mais de 200 modelos, limite de 20 variáveis, slots não textuais, outro número, cliente e flags x papéis", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const a2: any = await f.cliente({ id: a.organizationId });
  const orgA = a.organizationId as string;
  process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
  process.env.AUTOMATIONS_UI_ENABLED = "1";
  process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED = "1";
  const { server, req } = await montarApp();
  try {
    const n1 = await contaWa(p, a, "n1");
    const n2 = await contaWa(p, a, "n2");
    const outro = await contaWa(p, a2, "cli2");
    const corpo = (n: number) => [{ type: "BODY", text: Array.from({ length: n }, (_, i) => `{{${i + 1}}}`).join(" ") }];
    // 205 modelos utilizáveis: todos voltam, sem truncar
    for (let i = 0; i < 205; i++) await tpl(p, a, n1.wa!, `m${String(i).padStart(3, "0")}`, corpo(1));
    await tpl(p, a, n1.wa!, "vinte", corpo(20));
    await tpl(p, a, n1.wa!, "vinte_e_um", corpo(21));
    await tpl(p, a, n1.wa!, "com_imagem", [{ type: "HEADER", format: "IMAGE", example: { header_handle: ["x"] } }, { type: "BODY", text: "Oi" }]);
    await tpl(p, a, n1.wa!, "com_video", [{ type: "HEADER", format: "VIDEO" }, { type: "BODY", text: "Oi" }]);
    await tpl(p, a, n2.wa!, "so_do_n2", corpo(1));
    await tpl(p, a2, outro.wa!, "so_do_cli2", corpo(1));

    const get = (flow: string, o: { role?: string; orgId?: string; clientId?: string } = {}) =>
      req("GET", `/api/automations/flows/${flow}/whatsapp-templates`, { role: o.role, orgId: o.orgId ?? orgA, clientId: o.clientId });
    const r1 = await get(n1.flow);
    assert.equal(r1.status, 200);
    assert.equal(r1.json.truncado, false);
    const nomes = r1.json.modelos.map((m: any) => m.nome);
    assert.equal(nomes.filter((x: string) => /^m\d{3}$/.test(x)).length, 205);
    assert.ok(nomes.includes("vinte"));
    assert.ok(!nomes.includes("vinte_e_um"), "mais de 20 variáveis não serve ao passo");
    assert.ok(!nomes.includes("com_imagem") && !nomes.includes("com_video"), "slot não textual fica de fora");
    // outro número do mesmo cliente não aparece, e o do outro cliente também não
    assert.ok(!nomes.includes("so_do_n2") && !nomes.includes("so_do_cli2"));
    assert.deepEqual((await get(n2.flow)).json.modelos.map((m: any) => m.nome), ["so_do_n2"]);
    // GESTOR restrito ao cliente a: lê o fluxo do cliente a, não o do cliente a2 (mesma organização)
    assert.equal((await get(n1.flow, { role: "GESTOR", clientId: a.id })).status, 200);
    assert.equal((await get(outro.flow, { role: "GESTOR", clientId: a.id })).status, 404);
    assert.equal((await get(outro.flow, { role: "OWNER" })).status, 200);

    // matriz de chaves x papéis: nenhuma combinação com chave desligada vaza 403 ou 200
    for (const role of ["OWNER", "ADMIN", "GESTOR", "CLIENT", "COLLABORATOR"]) {
      for (const [ui, tp] of [[false, false], [false, true], [true, false]] as const) {
        if (ui) process.env.AUTOMATIONS_UI_ENABLED = "1"; else delete process.env.AUTOMATIONS_UI_ENABLED;
        if (tp) process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED = "1"; else delete process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED;
        const r = await get(n1.flow, { role, clientId: role === "OWNER" || role === "ADMIN" ? undefined : a.id });
        assert.equal(r.status, 404, `${role} ui=${ui} modelos=${tp}`);
      }
      process.env.AUTOMATIONS_UI_ENABLED = "1";
      process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED = "1";
      const ok = await get(n1.flow, { role, clientId: role === "OWNER" || role === "ADMIN" ? undefined : a.id });
      assert.equal(ok.status, role === "CLIENT" || role === "COLLABORATOR" ? 403 : 200, role);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("4.12 achado 1: percurso inteiro via endpoint com janela aberta e fechada, cobertura completa e ativação", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const orgA = a.organizationId as string;
  process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
  process.env.AUTOMATIONS_UI_ENABLED = "1";
  process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED = "1";
  process.env.AUTOMATION_CONDITIONS_V2_ENABLED = "1";
  (await import("../boot/automationPorts.js")).registrarPortasAutomacao();
  const { server, req } = await montarApp();
  try {
    const c = await contaWa(p, a, "jan");
    await tpl(p, a, c.wa!, "pedido_saiu", [{ type: "BODY", text: "Oi {{1}}" }]);
    const grafo = {
      schemaVersion: 1, id: c.flow, gatilho: { tipo: "comentario", palavras: ["quero"] }, inicio: "p1",
      nos: [
        { id: "p1", tipo: "condicao", sideEffect: "nenhum", se: { janela: "aberta" } },
        { id: "p2", tipo: "mensagem", sideEffect: "envio", texto: "Oi {{first_name}}, tudo bem?" },
        { id: "p3", tipo: "modelo", sideEffect: "envio", modelo: { nome: "pedido_saiu", idioma: "pt_BR", valores: ["{{first_name}}"] }, semModelo: "parar" },
        { id: "fim", tipo: "fim", sideEffect: "nenhum" },
      ],
      arestas: [
        { de: "p1", rotulo: "sim", para: "p2" }, { de: "p1", rotulo: "nao", para: "p3" },
        { de: "p2", rotulo: "proximo", para: "fim" }, { de: "p3", rotulo: "proximo", para: "fim" },
      ],
    };
    const pub = await req("POST", `/api/automations/flows/${c.flow}/publish`, { role: "GESTOR", orgId: orgA, clientId: a.id, body: { grafo } });
    assert.equal(pub.status, 201, JSON.stringify(pub.json));
    const sim = (contato: object) => req("POST", `/api/automations/flows/${c.flow}/simulate`, {
      role: "GESTOR", orgId: orgA, clientId: a.id, body: { eventos: [{ tipo: "comentario", texto: "quero" }], contato },
    });
    // janela fechada (contato sem mensagem recebida): o comentário do teste NÃO abre a janela e sai o modelo
    const fechada = await sim({ nome: "Ana" });
    assert.equal(fechada.status, 200, JSON.stringify(fechada.json));
    assert.deepEqual(fechada.json.cobertura.nosEnvioFaltantes, ["p2"]);
    assert.equal(fechada.json.liberadoParaAtivar, false);
    // janela aberta: sai o texto, e a soma das duas simulações cobre tudo
    const aberta = await sim({ nome: "Ana", ultimaMensagemEm: new Date(Date.now() - 3600_000).toISOString() });
    assert.equal(aberta.status, 200, JSON.stringify(aberta.json));
    assert.equal(aberta.json.cobertura.completa, true, JSON.stringify(aberta.json.cobertura));
    assert.equal(aberta.json.liberadoParaAtivar, true);
    const act = await req("POST", `/api/automations/flows/${c.flow}/activate`, { role: "ADMIN", orgId: orgA, body: { status: "no_ar" } });
    assert.equal(act.status, 200, JSON.stringify(act.json));
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("4.12 rev2: modelo só com {{username}} fecha a cobertura com o contato de teste e ativa", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const orgA = a.organizationId as string;
  process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
  process.env.AUTOMATIONS_UI_ENABLED = "1";
  process.env.AUTOMATION_WHATSAPP_TEMPLATES_ENABLED = "1";
  (await import("../boot/automationPorts.js")).registrarPortasAutomacao();
  const { server, req } = await montarApp();
  try {
    const c = await contaWa(p, a, "usr");
    await tpl(p, a, c.wa!, "so_usuario", [{ type: "BODY", text: "Seu usuário: {{1}}" }]);
    const grafo = {
      schemaVersion: 1, id: c.flow, gatilho: { tipo: "comentario", palavras: ["quero"] }, inicio: "p1",
      nos: [
        { id: "p1", tipo: "modelo", sideEffect: "envio", modelo: { nome: "so_usuario", idioma: "pt_BR", valores: ["{{username}}"] }, semModelo: "parar" },
        { id: "fim", tipo: "fim", sideEffect: "nenhum" },
      ],
      arestas: [{ de: "p1", rotulo: "proximo", para: "fim" }],
    };
    assert.equal((await req("POST", `/api/automations/flows/${c.flow}/publish`, { role: "GESTOR", orgId: orgA, clientId: a.id, body: { grafo } })).status, 201);
    const sim = (contato: object) => req("POST", `/api/automations/flows/${c.flow}/simulate`, { role: "GESTOR", orgId: orgA, clientId: a.id, body: { eventos: [{ tipo: "comentario", texto: "quero" }], contato } });
    // sem username fictício, o valor fica vazio e o passo para
    const sem = await sim({ nome: "Ana" });
    assert.equal(sem.json.cobertura.completa, false);
    // com o username que a tela manda, sai e a cobertura fecha
    const com = await sim({ nome: "Contato de teste", username: "contato_teste" });
    assert.equal(com.status, 200, JSON.stringify(com.json));
    assert.equal(com.json.cobertura.completa, true, JSON.stringify(com.json.relato));
    assert.equal((await req("POST", `/api/automations/flows/${c.flow}/activate`, { role: "ADMIN", orgId: orgA, body: { status: "no_ar" } })).status, 200);
    // só username, sem nome
    const so = await sim({ username: "contato_teste" });
    assert.equal(so.json.cobertura.completa, true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("IG.poll-ui posts do seletor: só as contas instagram ativas do próprio cliente, papéis e isolamento", { skip }, async () => {
  const p = await db();
  f ??= novaFabrica(p as any);
  const a: any = await f.cliente();
  const b: any = await f.cliente();
  const orgA = a.organizationId as string;
  process.env.AUTOMATIONS_UI_ENABLED = "1";
  process.env.AUTOMATIONS_SIMULATOR_ENABLED = "1";
  const conta = async (sufixo: string, cli: any, canal: string, liberada: boolean, app: string) => {
    const externo = `${f!.prefixo}-ig-${sufixo}`;
    await p.$executeRaw`
      INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type, status, released_at)
      VALUES (${`${f!.prefixo}-ca-${sufixo}`}, ${canal}, ${externo}, ${cli.id}, ${cli.organizationId}, 'CLIENT', ${app}, 'facebook', ${liberada ? "released" : "active"}, ${liberada ? new Date() : null})`;
    return externo;
  };
  const boa = await conta("boa", a, "instagram", false, "instagram");
  await conta("solta", a, "instagram", true, "instagram");
  await conta("zap", a, "whatsapp", false, "whatsapp");
  await conta("alheia", b, "instagram", false, "instagram");
  const { midiasDepsPadrao } = await import("../modules/instagram/midiasRecentes.js");
  assert.deepEqual(await midiasDepsPadrao().contas(a.id, orgA), [boa]);
  assert.deepEqual(await midiasDepsPadrao().contas(a.id, b.organizationId), []);

  const { server, req } = await montarApp();
  try {
    const url = `/api/automations/instagram/midias?clientId=${a.id}`;
    // Sem token do cliente: passa pelas permissões e para antes de chamar a Meta.
    await p.client.update({ where: { id: a.id }, data: { metaToken: null } });
    const semToken = await req("GET", url, { role: "GESTOR", orgId: orgA, clientId: a.id });
    assert.equal(semToken.status, 409, JSON.stringify(semToken.json));
    assert.equal(semToken.json.code, "IG_TOKEN");
    for (const role of ["CLIENT", "COLLABORATOR"]) assert.equal((await req("GET", url, { role, orgId: orgA, clientId: a.id })).status, 403);
    assert.equal((await req("GET", url, { orgId: b.organizationId })).status, 404);
    delete process.env.AUTOMATIONS_UI_ENABLED;
    assert.equal((await req("GET", url, { orgId: orgA })).status, 404);
  } finally {
    server.close();
  }
});
