/**
 * IG.8/a com banco real: simulador (contato fictício e escolhido, zero efeito real),
 * hash da versão publicada, trava 409 ao ativar sem simular, chave ligada/desligada,
 * papéis (só OWNER/ADMIN ativam) e isolamento por organização/cliente.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/automations.routes.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { UserRole } from "@prisma/client";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";
import type { Grafo } from "../modules/automations/graph.js";
import { grafoGuia } from "../modules/automations/cenarios.js";
import { hashGrafo } from "../modules/automations/index.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const CHAVE = "AUTOMATIONS_SIMULATOR_ENABLED";
const valorOriginal = process.env[CHAVE];

let f: ReturnType<typeof novaFabrica> | undefined;
let seq = 0;

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}

after(async () => {
  if (valorOriginal === undefined) delete process.env[CHAVE];
  else process.env[CHAVE] = valorOriginal;
  if (!enabled || !f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`UPDATE automation_flows SET draft_version_id = NULL, current_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_run_steps WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

const grafoCondicaoContato: Grafo = {
  schemaVersion: 1,
  id: "cond-vip",
  gatilho: { tipo: "comentario", palavras: ["QUERO"] },
  inicio: "check_vip",
  nos: [
    { id: "check_vip", tipo: "condicao", sideEffect: "nenhum", se: { etiqueta: "vip" } },
    { id: "marca", tipo: "etiqueta", sideEffect: "contato", etiqueta: "simulado_tag", acao: "adicionar" },
    { id: "grava", tipo: "campo", sideEffect: "contato", campo: "origem_sim", valor: "teste" },
    { id: "msg_vip", tipo: "mensagem", sideEffect: "envio", texto: "Olá VIP! Aqui está seu acesso." },
    { id: "msg_padrao", tipo: "mensagem", sideEffect: "envio", texto: "Olá! Aqui está seu acesso padrão." },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "check_vip", rotulo: "sim", para: "marca" },
    { de: "check_vip", rotulo: "nao", para: "msg_padrao" },
    { de: "marca", rotulo: "proximo", para: "grava" },
    { de: "grava", rotulo: "proximo", para: "msg_vip" },
    { de: "msg_vip", rotulo: "proximo", para: "fim" },
    { de: "msg_padrao", rotulo: "proximo", para: "fim" },
  ],
};

const grafoBotoes: Grafo = {
  schemaVersion: 1,
  id: "fluxo-botoes",
  gatilho: { tipo: "comentario", palavras: ["QUERO"] },
  inicio: "pergunta",
  nos: [
    { id: "pergunta", tipo: "botoes", sideEffect: "envio", texto: "Qual trilha você prefere?", opcoes: ["Sim", "Não"] },
    { id: "msg_sim", tipo: "mensagem", sideEffect: "envio", texto: "Beleza, vamos começar!" },
    { id: "msg_nao", tipo: "mensagem", sideEffect: "envio", texto: "Tudo certo, até a próxima!" },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "pergunta", rotulo: "Sim", para: "msg_sim" },
    { de: "pergunta", rotulo: "Não", para: "msg_nao" },
    { de: "msg_sim", rotulo: "proximo", para: "fim" },
    { de: "msg_nao", rotulo: "proximo", para: "fim" },
  ],
};

async function criarCenario() {
  const p = await db();
  f ??= novaFabrica(p as any);
  const cli: any = await f.cliente();
  const n = ++seq;
  const contaId = `${f.prefixo}-ca-${n}`;
  const ext = `178418000${String(n).padStart(6, "0")}`;
  await p.$executeRaw`
    INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${contaId}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'facebook')`;
  const contactId = `${f.prefixo}-ct-${n}`;
  await p.$executeRaw`
    INSERT INTO channel_contacts (id, client_id, organization_id, channel_account_id, channel, external_id, username, tags, custom_fields, last_inbound_at)
    VALUES (${contactId}, ${cli.id}, ${cli.organizationId}, ${contaId}, 'instagram', ${`igsid-${n}`}, 'pessoa_vip',
      ARRAY['vip']::text[], '{"plano":"pro"}'::jsonb, now())`;
  const flowId = `${f.prefixo}-fl-${n}`;
  await p.$executeRaw`
    INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flowId}, ${cli.id}, ${cli.organizationId}, ${contaId}, 'Fluxo Teste', 'rascunho')`;
  return { cli, contaId, contactId, flowId };
}

async function montarApp() {
  await import("../app.js");
  const { clientResourceGuard } = await import("../middlewares/clientResourceGuard.js");
  const { enforceAccess } = await import("../middlewares/access.js");
  const { automationsRoutes } = await import("./automations.routes.js");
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
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    server,
    post: (path: string, opts: { role?: string; orgId: string; clientId?: string; body?: object }) =>
      fetch(base + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-role": opts.role ?? "OWNER",
          "x-org": opts.orgId,
          ...(opts.clientId ? { "x-client": opts.clientId } : {}),
        },
        body: JSON.stringify(opts.body ?? {}),
      }),
  };
}

test("IG.8/a ponta a ponta no Postgres: publish hash, simulate (fictício e escolhido, zero efeitos), 409 sem simular, 200 após simular, papéis e orgScope", { skip }, async () => {
  const p = await db();
  const a = await criarCenario();
  const b = await criarCenario();
  const { server, post } = await montarApp();

  try {
    // 1) Chave desligada: simulate, publish e activate dão 404 sem alterar o fluxo
    delete process.env[CHAVE];
    const v0Id = `${f!.prefixo}-v0`;
    await p.$executeRaw`
      INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
      VALUES (${v0Id}, ${a.flowId}, ${a.cli.id}, ${a.cli.organizationId}, 1, 1, ${JSON.stringify(grafoGuia)}::jsonb, ${hashGrafo(grafoGuia)}, now())`;
    await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${v0Id} WHERE id = ${a.flowId}`;

    assert.equal((await post(`/api/automations/flows/${a.flowId}/simulate`, { orgId: a.cli.organizationId, body: { texto: "QUERO" } })).status, 404);
    assert.equal((await post(`/api/automations/flows/${a.flowId}/publish`, { orgId: a.cli.organizationId, body: { grafo: grafoGuia } })).status, 404);
    assert.equal((await post(`/api/automations/flows/${a.flowId}/activate`, { orgId: a.cli.organizationId })).status, 404);
    const [flOff] = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM automation_flows WHERE id = ${a.flowId}`;
    assert.equal(flOff.status, "rascunho");

    // Liga a chave
    process.env[CHAVE] = "1";

    // 2) Publica v2 com grafo alterado (grava hash normalizado)
    const grafoV2: Grafo = structuredClone(grafoGuia);
    (grafoV2.nos[0] as { texto: string }).texto = "Guia atualizado v2!";
    const pub = await post(`/api/automations/flows/${a.flowId}/publish`, {
      role: "ADMIN",
      orgId: a.cli.organizationId,
      body: { grafo: grafoV2 },
    });
    assert.equal(pub.status, 201);
    const bPub = (await pub.json()) as any;
    assert.equal(bPub.version, 2);
    assert.equal(bPub.graphHash, hashGrafo(grafoV2));

    // 3) Ativar v2 sem simular -> 409 com motivo
    const negado = await post(`/api/automations/flows/${a.flowId}/activate`, {
      role: "OWNER",
      orgId: a.cli.organizationId,
    });
    assert.equal(negado.status, 409);
    const bNeg = (await negado.json()) as any;
    assert.equal(bNeg.code, "SIMULATION_REQUIRED");
    assert.match(bNeg.error, /simulad/i);

    // 4) Papéis: GESTOR, CLIENT e COLLABORATOR não podem ativar (403); CLIENT e COLLABORATOR não simulam (403)
    for (const role of ["GESTOR", "CLIENT", "COLLABORATOR"]) {
      const r = await post(`/api/automations/flows/${a.flowId}/activate`, {
        role,
        orgId: a.cli.organizationId,
        clientId: a.cli.id,
      });
      assert.equal(r.status, 403, `activate ${role}`);
    }
    for (const role of ["CLIENT", "COLLABORATOR"]) {
      const r = await post(`/api/automations/flows/${a.flowId}/simulate`, {
        role,
        orgId: a.cli.organizationId,
        clientId: a.cli.id,
        body: { texto: "QUERO" },
      });
      assert.equal(r.status, 403, `simulate ${role}`);
    }

    // 5) Isolamento entre organizações (Org B não acessa fluxo da Org A -> 404)
    for (const acao of ["publish", "simulate", "activate"]) {
      const r = await post(`/api/automations/flows/${a.flowId}/${acao}`, {
        role: "OWNER",
        orgId: b.cli.organizationId,
        body: acao === "publish" ? { grafo: grafoV2 } : { texto: "QUERO" },
      });
      assert.equal(r.status, 404, `org B ${acao}`);
    }

    // 6) Simula v2 com contato fictício -> 200, relato completo e ZERO efeito real no banco
    const sim = await post(`/api/automations/flows/${a.flowId}/simulate`, {
      role: "GESTOR",
      orgId: a.cli.organizationId,
      clientId: a.cli.id,
      body: { texto: "QUERO" },
    });
    assert.equal(sim.status, 200);
    const bSim = (await sim.json()) as any;
    assert.equal(bSim.modo, "simulacao");
    assert.equal(bSim.contatoTipo, "ficticio");
    assert.equal(bSim.sucesso, true);
    assert.equal(bSim.liberadoParaAtivar, true);
    assert.equal(bSim.envios.length, 1);
    assert.equal(bSim.envios[0].texto, "Guia atualizado v2!\n\nMensagem automática.", "IG.7a-v: aviso no 1º envio");
    assert.ok(Array.isArray(bSim.relato) && bSim.relato.length >= 2);

    const [contagens] = await p.$queryRaw<
      Array<{ ig_outbox: number; runs: number; steps: number; leads: number }>
    >`
      SELECT
        (SELECT count(*)::int FROM instagram_outbox WHERE client_id = ${a.cli.id}) AS ig_outbox,
        (SELECT count(*)::int FROM automation_runs WHERE client_id = ${a.cli.id}) AS runs,
        (SELECT count(*)::int FROM automation_run_steps WHERE client_id = ${a.cli.id}) AS steps,
        (SELECT count(*)::int FROM leads WHERE client_id = ${a.cli.id}) AS leads`;
    assert.deepEqual(contagens, { ig_outbox: 0, runs: 0, steps: 0, leads: 0 });

    // Confere que o comprovante em governance_events guarda o hash e não vaza texto/contato (sem PII)
    const govSim = await p.$queryRaw<Array<{ kind: string; target: string; after: any }>>`
      SELECT kind, target, after FROM governance_events
      WHERE client_id = ${a.cli.id} AND kind = 'fluxo' AND target = ${a.flowId} AND after->>'acao' = 'simulacao_ok'`;
    assert.equal(govSim.length, 1);
    assert.equal(govSim[0].after.graphHash, bPub.graphHash);
    assert.ok(!JSON.stringify(govSim[0].after).includes("Guia atualizado v2!"));

    // 7) OWNER ativa v2 após simulação -> 200
    const ok = await post(`/api/automations/flows/${a.flowId}/activate`, {
      role: "OWNER",
      orgId: a.cli.organizationId,
    });
    assert.equal(ok.status, 200);
    const bOk = (await ok.json()) as any;
    assert.equal(bOk.status, "no_ar");
    assert.equal(bOk.graphHash, bPub.graphHash);
    assert.equal(bOk.exigiuSimulacao, true);

    // 8) Simulação com contato ESCOLHIDO lê etiquetas reais (vip) mas NÃO altera channel_contacts
    //    Publicar v3 num fluxo já no_ar grava em draft_version_id e mantém v2 ativa em current_version_id!
    const pubCond = await post(`/api/automations/flows/${a.flowId}/publish`, {
      role: "ADMIN",
      orgId: a.cli.organizationId,
      body: { grafo: grafoCondicaoContato },
    });
    assert.equal(pubCond.status, 201);
    const bPubCond = (await pubCond.json()) as any;
    const [flVivo] = await p.$queryRaw<Array<{ status: string; current_version_id: string | null; draft_version_id: string | null }>>`
      SELECT status, current_version_id, draft_version_id FROM automation_flows WHERE id = ${a.flowId}`;
    assert.equal(flVivo.status, "no_ar");
    assert.equal(flVivo.current_version_id, bPub.versionId);
    assert.equal(flVivo.draft_version_id, bPubCond.versionId);

    // Ativar v3 sem simular é recusado (409) e v2 permanece ativa
    const negV3 = await post(`/api/automations/flows/${a.flowId}/activate`, {
      role: "OWNER",
      orgId: a.cli.organizationId,
    });
    assert.equal(negV3.status, 409);

    // Contato de outro cliente é recusado (404)
    const ctOutro = await post(`/api/automations/flows/${a.flowId}/simulate`, {
      role: "OWNER",
      orgId: a.cli.organizationId,
      body: { channelContactId: b.contactId, texto: "QUERO" },
    });
    assert.equal(ctOutro.status, 404);

    // Contato escolhido da mesma conta entra no ramo VIP sem alterar o registro no banco;
    // sem APP_ENCRYPTION_KEY, marca "descadastro não conferido" no relato.
    const prevKey = process.env.APP_ENCRYPTION_KEY;
    delete process.env.APP_ENCRYPTION_KEY;
    let simEscolhido: globalThis.Response;
    try {
      simEscolhido = await post(`/api/automations/flows/${a.flowId}/simulate`, {
        role: "OWNER",
        orgId: a.cli.organizationId,
        body: { channelContactId: a.contactId, texto: "QUERO" },
      });
    } finally {
      if (prevKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
      else process.env.APP_ENCRYPTION_KEY = prevKey;
    }
    assert.equal(simEscolhido.status, 200);
    const bEsc = (await simEscolhido.json()) as any;
    assert.equal(bEsc.contatoTipo, "escolhido");
    assert.equal(bEsc.descadastroConferido, false);
    assert.ok(bEsc.relato.some((l: string) => l.includes("descadastro não conferido")));
    assert.equal(bEsc.sucesso, true);
    assert.equal(bEsc.envios[0].texto, "Olá VIP! Aqui está seu acesso.\n\nMensagem automática.", "IG.7a-v: aviso no 1º envio");
    const [ctDepois] = await p.$queryRaw<Array<{ tags: string[]; custom_fields: Record<string, unknown> }>>`
      SELECT tags, custom_fields FROM channel_contacts WHERE id = ${a.contactId}`;
    assert.deepEqual(ctDepois.tags, ["vip"]);
    assert.deepEqual(ctDepois.custom_fields, { plano: "pro" });

    // 9) Fluxo com botões: exige cobrir todos os ramos e passos de envio antes de ativar
    const pubBtn = await post(`/api/automations/flows/${b.flowId}/publish`, {
      role: "OWNER",
      orgId: b.cli.organizationId,
      body: { grafo: grafoBotoes },
    });
    assert.equal(pubBtn.status, 201);

    const simSim = await post(`/api/automations/flows/${b.flowId}/simulate`, {
      role: "OWNER",
      orgId: b.cli.organizationId,
      body: { eventos: [{ tipo: "comentario", texto: "QUERO" }, { tipo: "mensagem", texto: "Sim" }] },
    });
    assert.equal(simSim.status, 200);
    assert.equal(((await simSim.json()) as any).cobertura.completa, false);

    const inc = await post(`/api/automations/flows/${b.flowId}/activate`, {
      role: "ADMIN",
      orgId: b.cli.organizationId,
    });
    assert.equal(inc.status, 409);
    const bInc = (await inc.json()) as any;
    assert.equal(bInc.code, "SIMULATION_INCOMPLETE");
    assert.deepEqual(bInc.faltantes.ramosBotoes, ["pergunta:Não"]);
    assert.deepEqual(bInc.faltantes.nosEnvio, ["msg_nao"]);

    const simNao = await post(`/api/automations/flows/${b.flowId}/simulate`, {
      role: "OWNER",
      orgId: b.cli.organizationId,
      body: { eventos: [{ tipo: "comentario", texto: "QUERO" }, { tipo: "mensagem", texto: "Não" }] },
    });
    assert.equal(simNao.status, 200);
    assert.equal(((await simNao.json()) as any).liberadoParaAtivar, true);

    const okBtn = await post(`/api/automations/flows/${b.flowId}/activate`, {
      role: "ADMIN",
      orgId: b.cli.organizationId,
    });
    assert.equal(okBtn.status, 200);
    assert.equal(((await okBtn.json()) as any).status, "no_ar");

    // 10) Fluxo pausado pelo sistema exige nova simulação para reativar
    await p.$executeRaw`UPDATE automation_flows SET status = 'pausada', updated_at = now() WHERE id = ${b.flowId}`;
    await p.$executeRaw`
      INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
      VALUES (${b.cli.organizationId}, ${b.cli.id}, NULL, 'pausa', ${b.flowId},
        '{"status":"no_ar"}'::jsonb, '{"status":"pausada"}'::jsonb, 'conta desconectada: token inválido')`;

    const negPausa = await post(`/api/automations/flows/${b.flowId}/activate`, {
      role: "OWNER",
      orgId: b.cli.organizationId,
    });
    assert.equal(negPausa.status, 409);
    assert.equal(((await negPausa.json()) as any).code, "SIMULATION_REQUIRED");

    // Simula novamente os dois ramos após a pausa -> agora libera reativação
    assert.equal(
      (
        await post(`/api/automations/flows/${b.flowId}/simulate`, {
          role: "GESTOR",
          orgId: b.cli.organizationId,
          clientId: b.cli.id,
          body: { eventos: [{ tipo: "comentario", texto: "QUERO" }, { tipo: "mensagem", texto: "Sim" }] },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await post(`/api/automations/flows/${b.flowId}/simulate`, {
          role: "GESTOR",
          orgId: b.cli.organizationId,
          clientId: b.cli.id,
          body: { eventos: [{ tipo: "comentario", texto: "QUERO" }, { tipo: "mensagem", texto: "Não" }] },
        })
      ).status,
      200,
    );
    const reativado = await post(`/api/automations/flows/${b.flowId}/activate`, {
      role: "OWNER",
      orgId: b.cli.organizationId,
    });
    assert.equal(reativado.status, 200);
    assert.equal(((await reativado.json()) as any).status, "no_ar");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
