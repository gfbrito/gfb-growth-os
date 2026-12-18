/**
 * IG.8/a: simulador do fluxo, hash da versão e ativação com trava (sem banco).
 *   cd backend && node --import tsx --test src/modules/automations/fluxoSimulacao.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { grafoGuia, grafoLembrete } from "./cenarios.js";
import type { Grafo } from "./graph.js";
import { hashGrafo } from "./hash.js";
import type { SqlSimulacao } from "./fluxoSimulacao.js";

// Importar fluxoSimulacao carrega services/db (sem conectar): valores falsos para env.ts
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { ativarFluxo, publicarVersaoFluxo, simularFluxo } = await import("./fluxoSimulacao.js");

const T0 = new Date("2026-12-16T12:00:00Z");

const grafoBotoes: Grafo = {
  schemaVersion: 1,
  id: "fluxo-botoes",
  gatilho: { tipo: "comentario", palavras: ["QUERO"] },
  inicio: "pergunta",
  nos: [
    { id: "pergunta", tipo: "botoes", sideEffect: "envio", texto: "Quer ver o guia?", opcoes: ["Sim", "Não"] },
    { id: "msg_sim", tipo: "mensagem", sideEffect: "envio", texto: "Aqui está o link." },
    { id: "msg_nao", tipo: "mensagem", sideEffect: "envio", texto: "Sem problemas!" },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "pergunta", rotulo: "Sim", para: "msg_sim" },
    { de: "pergunta", rotulo: "Não", para: "msg_nao" },
    { de: "msg_sim", rotulo: "proximo", para: "fim" },
    { de: "msg_nao", rotulo: "proximo", para: "fim" },
  ],
};

interface FakeState {
  flows: Array<{
    id: string;
    client_id: string;
    organization_id: string;
    channel_account_id: string | null;
    name: string;
    status: string;
    draft_version_id: string | null;
    current_version_id: string | null;
  }>;
  versions: Array<{
    id: string;
    flow_id: string;
    client_id: string;
    organization_id: string;
    version: number;
    schema_version: number;
    graph: Grafo;
    graph_hash: string;
    published_at: Date | null;
    published_by_user_id: string | null;
  }>;
  contacts: Array<{
    id: string;
    client_id: string;
    organization_id: string;
    channel: string;
    external_id: string;
    tags: string[];
    custom_fields: Record<string, unknown>;
    last_inbound_at: Date | null;
    lead_ref?: string | null;
    channel_account_id?: string;
  }>;
  governanceEvents: Array<{
    id: number;
    organization_id: string | null;
    client_id: string | null;
    actor_user_id: string | null;
    kind: string;
    target: string | null;
    before: unknown;
    after: any;
    motivo: string;
  }>;
  sqlLog: string[];
  /** IG.7b/1: canal da conta do fluxo. */
  contas?: Array<{ id: string; client_id: string; organization_id: string; channel: string }>;
  /** 4.9 */
  adsLeads?: Array<{ id: string; client_id: string; stage: string; is_organic: boolean }>;
  crmLeads?: Array<{ id: string; client_id: string; origin: string | null }>;
}

function makeFakeDb(st: FakeState): SqlSimulacao {
  const exec = async (q: TemplateStringsArray, values: unknown[]) => {
    const sql = q.join(" ? ").replace(/\s+/g, " ").trim();
    st.sqlLog.push(sql);

    // 4.9: leitura da última entrada e do lead do contato (contatoDados.ts)
    if (sql.includes("GREATEST(ct.last_inbound_at")) {
      return [{ t: st.contacts.find((c) => c.id === String(values[1]))?.last_inbound_at ?? null }];
    }
    if (sql.includes("FROM chat_conversations")) return [{ ids: null }];
    // Conta do fluxo (IG.7b/1 e 4.10). Sem `contas` no estado: conta do Instagram do mesmo cliente e organização.
    if (sql.includes("FROM channel_accounts") && sql.startsWith("SELECT channel")) {
      const contas = st.contas ?? st.flows.map((f) => ({ id: f.channel_account_id ?? "", client_id: f.client_id, organization_id: f.organization_id, channel: "instagram" }));
      return contas.filter((c) => c.id === values[0] && c.client_id === values[1] && c.organization_id === values[2])
        .map((c) => ({ channel: c.channel, scope: "CLIENT" }));
    }
    if (sql.includes("FROM ads_leads l")) {
      const ids = values[1] as string[];
      return (st.adsLeads ?? []).filter((l) => l.client_id === values[0] && ids.includes(l.id)).map((l) => ({ id: l.id, stage: l.stage, organic: l.is_organic }));
    }
    if (sql.includes("FROM leads l")) {
      const ids = values[1] as string[];
      return (st.crmLeads ?? []).filter((l) => l.client_id === values[0] && ids.includes(l.id));
    }

    if (sql.includes("FROM automation_flows f") && sql.startsWith("SELECT")) {
      const flowId = String(values[0]);
      const orgId = values[1] as string | null;
      const clientIds = values[3] as string[] | null;
      return st.flows.filter(
        (f) =>
          f.id === flowId &&
          (orgId === null || f.organization_id === orgId) &&
          (clientIds === null || clientIds.includes(f.client_id)),
      );
    }

    if (sql.includes("SELECT COALESCE(MAX(version), 0)::int AS max_ver FROM automation_flow_versions")) {
      const flowId = String(values[0]);
      const max = st.versions.filter((v) => v.flow_id === flowId).reduce((m, v) => Math.max(m, v.version), 0);
      return [{ max_ver: max }];
    }

    if (sql.startsWith("INSERT INTO automation_flow_versions")) {
      const [id, flow_id, client_id, organization_id, version, schema_version, graphJson, graph_hash, published_at, published_by_user_id] = values;
      st.versions.push({
        id: String(id),
        flow_id: String(flow_id),
        client_id: String(client_id),
        organization_id: String(organization_id),
        version: Number(version),
        schema_version: Number(schema_version),
        graph: JSON.parse(String(graphJson)),
        graph_hash: String(graph_hash),
        published_at: published_at as Date,
        published_by_user_id: published_by_user_id ? String(published_by_user_id) : null,
      });
      return 1;
    }

    if (sql.startsWith("SELECT id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash")) {
      const versionId = String(values[0]);
      const flowId = String(values[1]);
      return st.versions.filter((v) => v.id === versionId && v.flow_id === flowId);
    }

    if (sql.includes("FROM channel_contacts")) {
      const contactId = String(values[0]);
      const clientId = String(values[1]);
      const orgId = String(values[2]);
      return st.contacts.filter((c) => c.id === contactId && c.client_id === clientId && c.organization_id === orgId);
    }

    if (sql.includes("FROM governance_events")) {
      const clientId = String(values[0]);
      const flowId = String(values[1]);
      const graphHash = String(values[2]);
      const exigirAposPausa = sql.includes("kind = 'pausa'");
      let minId = 0;
      if (exigirAposPausa) {
        minId = st.governanceEvents
          .filter(
            (e) =>
              e.client_id === clientId &&
              e.target === flowId &&
              (e.kind === "pausa" || (e.kind === "fluxo" && e.after?.acao === "fluxo_ativado")),
          )
          .reduce((m, e) => Math.max(m, e.id), 0);
      }
      return st.governanceEvents.filter(
        (e) =>
          e.client_id === clientId &&
          e.kind === "fluxo" &&
          e.target === flowId &&
          e.after?.acao === "simulacao_ok" &&
          e.after?.graphHash === graphHash &&
          (!exigirAposPausa || e.id > minId),
      );
    }

    if (sql.startsWith("INSERT INTO governance_events")) {
      const [organization_id, client_id, actor_user_id, kind, target, beforeJson, afterJson, motivo] = values;
      st.governanceEvents.push({
        id: st.governanceEvents.length + 1,
        organization_id: organization_id ? String(organization_id) : null,
        client_id: client_id ? String(client_id) : null,
        actor_user_id: actor_user_id ? String(actor_user_id) : null,
        kind: String(kind),
        target: target ? String(target) : null,
        before: beforeJson ? JSON.parse(String(beforeJson)) : null,
        after: afterJson ? JSON.parse(String(afterJson)) : null,
        motivo: String(motivo),
      });
      return 1;
    }

    if (sql.startsWith("UPDATE automation_flows SET draft_version_id")) {
      const [verId, _agora, flowId] = values;
      const fl = st.flows.find((f) => f.id === String(flowId));
      if (fl) fl.draft_version_id = String(verId);
      return fl ? 1 : 0;
    }

    if (sql.startsWith("UPDATE automation_flows SET status")) {
      const [status, verId, _verIdCheck, _agora, flowId] = values;
      const fl = st.flows.find((f) => f.id === String(flowId));
      if (fl) {
        fl.status = String(status);
        fl.current_version_id = String(verId);
        if (fl.draft_version_id === String(verId)) fl.draft_version_id = null;
      }
      return fl ? 1 : 0;
    }

    throw new Error(`SQL não esperado no fakeDb: ${sql}`);
  };

  return {
    $queryRaw: (q, ...values) => exec(q, values) as any,
    $executeRaw: (q, ...values) => exec(q, values) as any,
  };
}

function baseState(grafo: Grafo = grafoGuia): FakeState {
  const h = hashGrafo(grafo);
  return {
    flows: [
      {
        id: "fl-1",
        client_id: "cli-1",
        organization_id: "org-1",
        channel_account_id: "ca-1",
        name: "Fluxo Guia",
        status: "rascunho",
        draft_version_id: "v-1",
        current_version_id: "v-1",
      },
    ],
    versions: [
      {
        id: "v-1",
        flow_id: "fl-1",
        client_id: "cli-1",
        organization_id: "org-1",
        version: 1,
        schema_version: 1,
        graph: grafo,
        graph_hash: h,
        published_at: T0,
        published_by_user_id: "u-owner",
      },
    ],
    contacts: [
      {
        id: "ct-1",
        client_id: "cli-1",
        organization_id: "org-1",
        channel: "instagram",
        external_id: "17841400008460056",
        tags: ["vip"],
        custom_fields: { cidade: "SP" },
        last_inbound_at: T0,
      },
    ],
    governanceEvents: [],
    sqlLog: [],
  };
}

test("ativar sem simular é recusado (409) com exigência ligada; desligada ativa direto", async () => {
  const st = baseState();
  const db = makeFakeDb(st);

  // Chave ligada: recusa com 409 e motivo claro
  const negado = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-owner",
    exigirSimulacao: true,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(negado.ok, false);
  if (!negado.ok) {
    assert.equal(negado.status, 409);
    assert.equal(negado.code, "SIMULATION_REQUIRED");
    assert.match(negado.error, /simulad/i);
  }
  assert.equal(st.flows[0].status, "rascunho");

  // Chave desligada: ativa sem exigir simulação ("funciona como hoje")
  const ok = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-owner",
    exigirSimulacao: false,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(ok.ok, true);
  assert.equal(st.flows[0].status, "no_ar");
});

test("simular com contato fictício roda em modo simulacao sem efeito real e libera ativação", async () => {
  const st = baseState();
  const db = makeFakeDb(st);

  // Texto que não casa com o gatilho NÃO libera ativação
  const semGatilho = await simularFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-gestor",
    texto: "bom dia",
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(semGatilho.ok, true);
  if (semGatilho.ok) {
    assert.equal(semGatilho.resultado.modo, "simulacao");
    assert.equal(semGatilho.resultado.gatilhoCasou, false);
    assert.equal(semGatilho.resultado.sucesso, false);
    assert.equal(semGatilho.resultado.liberadoParaAtivar, false);
  }
  assert.equal(st.governanceEvents.length, 0);

  // Simulação com QUERO funciona, devolve relato e não toca em tabelas de envio/contato
  const sim = await simularFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-gestor",
    texto: "QUERO o guia!",
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(sim.ok, true);
  if (sim.ok) {
    assert.equal(sim.resultado.modo, "simulacao");
    assert.equal(sim.resultado.contatoTipo, "ficticio");
    assert.equal(sim.resultado.gatilhoCasou, true);
    assert.equal(sim.resultado.sucesso, true);
    assert.equal(sim.resultado.envios.length, 1);
    assert.equal(sim.resultado.passos.length, 1);
    assert.equal(sim.resultado.passos[0].simulado, true);
    assert.ok(sim.resultado.relato.length >= 2);
    assert.equal(sim.resultado.cobertura.completa, true);
    assert.equal(sim.resultado.liberadoParaAtivar, true);
  }
  // Nenhum INSERT/UPDATE em tabelas de efeito real
  assert.ok(!st.sqlLog.some((s) => /instagram_outbox|whatsapp_outbox|automation_runs|ads_leads|UPDATE channel_contacts/i.test(s)));

  // Agora ativar funciona!
  const ativado = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-owner",
    exigirSimulacao: true,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(ativado.ok, true);
  assert.equal(st.flows[0].status, "no_ar");
});

test("republicar grafo alterado muda o hash e exige nova simulação antes de ativar", async () => {
  const st = baseState();
  const db = makeFakeDb(st);

  // Simula v1
  const s1 = await simularFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-owner",
    texto: "QUERO",
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(s1.ok, true);

  // Ativa v1 primeiro (fluxo fica no_ar com v1)
  const ativ1 = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-owner",
    exigirSimulacao: true,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(ativ1.ok, true);
  assert.equal(st.flows[0].status, "no_ar");
  assert.equal(st.flows[0].current_version_id, "v-1");

  // Publica v2 com texto modificado: grava em draft_version_id e NÃO troca current_version_id no ar
  const grafoV2: Grafo = structuredClone(grafoGuia);
  (grafoV2.nos[0] as { texto: string }).texto = "Novo texto do guia!";
  const pub = await publicarVersaoFluxo(db, {
    flowId: "fl-1",
    grafo: grafoV2,
    actorUserId: "u-admin",
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(pub.ok, true);
  if (pub.ok) {
    assert.equal(pub.version, 2);
    assert.equal(pub.graphHash, hashGrafo(grafoV2));
    assert.notEqual(pub.graphHash, st.versions[0].graph_hash);
    assert.equal(st.flows[0].current_version_id, "v-1");
    assert.equal(st.flows[0].draft_version_id, pub.versionId);
  }

  // Ativar v2 sem simular v2 -> 409! (v1 segue no ar)
  const negado = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-owner",
    exigirSimulacao: true,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(negado.ok, false);
  if (!negado.ok) {
    assert.equal(negado.status, 409);
    assert.equal(negado.code, "SIMULATION_REQUIRED");
  }
  assert.equal(st.flows[0].current_version_id, "v-1");
});

test("publicar grafo malformado (sem nos/arestas) retorna 400 INVALID_GRAPH sem lançar exceção", async () => {
  const st = baseState();
  const db = makeFakeDb(st);
  const res = await publicarVersaoFluxo(db, {
    flowId: "fl-1",
    grafo: {} as unknown as Grafo,
    actorUserId: "u-owner",
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 400);
    assert.equal(res.code, "INVALID_GRAPH");
    assert.ok(Array.isArray(res.erros) && res.erros.length > 0);
  }
});

test("fluxo com botões exige simular todos os ramos e passos de envio antes de ativar", async () => {
  const st = baseState(grafoBotoes);
  const db = makeFakeDb(st);

  // Simula só o ramo Sim
  const sim1 = await simularFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-admin",
    eventos: [
      { tipo: "comentario", texto: "QUERO" },
      { tipo: "mensagem", texto: "Sim" },
    ],
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(sim1.ok, true);
  if (sim1.ok) {
    assert.equal(sim1.resultado.sucesso, true);
    assert.equal(sim1.resultado.cobertura.completa, false);
    assert.deepEqual(sim1.resultado.cobertura.ramosBotoesFaltantes, ["pergunta:Não"]);
    assert.deepEqual(sim1.resultado.cobertura.nosEnvioFaltantes, ["msg_nao"]);
  }

  // Ativar ainda falha (409 SIMULATION_INCOMPLETE)
  const negado = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-admin",
    exigirSimulacao: true,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(negado.ok, false);
  if (!negado.ok) {
    assert.equal(negado.status, 409);
    assert.equal(negado.code, "SIMULATION_INCOMPLETE");
  }

  // Simula o ramo Não -> completa cobertura
  const sim2 = await simularFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-admin",
    eventos: [
      { tipo: "comentario", texto: "QUERO" },
      { tipo: "mensagem", texto: "Não" },
    ],
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(sim2.ok, true);
  if (sim2.ok) {
    assert.equal(sim2.resultado.cobertura.completa, true);
    assert.equal(sim2.resultado.liberadoParaAtivar, true);
  }

  // Agora ativa!
  const ok = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-admin",
    exigirSimulacao: true,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(ok.ok, true);
});

test("reativar fluxo pausado pelo sistema exige nova simulação e ativação sempre valida o grafo", async () => {
  const st = baseState();
  const db = makeFakeDb(st);

  // Simula e ativa pela primeira vez
  assert.equal(
    (await simularFluxo(db, { flowId: "fl-1", actorUserId: "u-gestor", texto: "QUERO", agora: T0, scope: { organizationId: "org-1" } })).ok,
    true,
  );
  assert.equal(
    (await ativarFluxo(db, { flowId: "fl-1", actorUserId: "u-owner", exigirSimulacao: true, agora: T0, scope: { organizationId: "org-1" } })).ok,
    true,
  );

  // Sistema pausa o fluxo (ex.: token inválido)
  st.flows[0].status = "pausada";
  st.governanceEvents.push({
    id: st.governanceEvents.length + 1,
    organization_id: "org-1",
    client_id: "cli-1",
    actor_user_id: null,
    kind: "pausa",
    target: "fl-1",
    before: { status: "no_ar" },
    after: { status: "pausada" },
    motivo: "conta desconectada: token inválido",
  });

  // Tentar reativar sem simular de novo -> 409 SIMULATION_REQUIRED
  const neg = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-owner",
    exigirSimulacao: true,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(neg.ok, false);
  if (!neg.ok) {
    assert.equal(neg.status, 409);
    assert.equal(neg.code, "SIMULATION_REQUIRED");
  }

  // Simula novamente depois da pausa -> libera reativação
  const simPos = await simularFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-gestor",
    texto: "QUERO",
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(simPos.ok, true);
  if (simPos.ok) assert.equal(simPos.resultado.liberadoParaAtivar, true);

  const ok = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-owner",
    exigirSimulacao: true,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(ok.ok, true);
  assert.equal(st.flows[0].status, "no_ar");

  // Grafo inválido é sempre recusado na ativação
  st.versions[0].graph = { ...structuredClone(grafoGuia), inicio: "nao-existe" };
  const inv = await ativarFluxo(db, {
    flowId: "fl-1",
    actorUserId: "u-owner",
    exigirSimulacao: true,
    agora: T0,
    scope: { organizationId: "org-1" },
  });
  assert.equal(inv.ok, false);
  if (!inv.ok) {
    assert.equal(inv.status, 409);
    assert.equal(inv.code, "INVALID_GRAPH");
  }
});

test("contato escolhido sem APP_ENCRYPTION_KEY marca 'descadastro não conferido' no relato", async () => {
  const prevKey = process.env.APP_ENCRYPTION_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
  try {
    const st = baseState();
    const db = makeFakeDb(st);
    const sim = await simularFluxo(db, {
      flowId: "fl-1",
      channelContactId: "ct-1",
      actorUserId: "u-gestor",
      texto: "QUERO",
      agora: T0,
      scope: { organizationId: "org-1" },
    });
    assert.equal(sim.ok, true);
    if (sim.ok) {
      assert.equal(sim.resultado.contatoTipo, "escolhido");
      assert.equal(sim.resultado.descadastroConferido, false);
      assert.ok(sim.resultado.relato.some((l) => l.includes("descadastro não conferido")));
    }
  } finally {
    if (prevKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = prevKey;
  }
});

// ---- 4.9: condições novas no simulador ----
const grafoCondicao = (se: unknown): Grafo => ({
  schemaVersion: 1,
  id: "fluxo-cond",
  gatilho: { tipo: "comentario", palavras: ["QUERO"] },
  inicio: "c",
  nos: [
    { id: "c", tipo: "condicao", sideEffect: "nenhum", se } as never,
    { id: "ms", tipo: "mensagem", sideEffect: "envio", texto: "RAMO SIM" },
    { id: "mn", tipo: "mensagem", sideEffect: "envio", texto: "RAMO NAO" },
    { id: "f", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "c", rotulo: "sim", para: "ms" },
    { de: "c", rotulo: "nao", para: "mn" },
    { de: "ms", rotulo: "proximo", para: "f" },
    { de: "mn", rotulo: "proximo", para: "f" },
  ],
});

async function comChaveV2<T>(valor: string | undefined, fn: () => Promise<T>): Promise<T> {
  const antes = process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
  if (valor === undefined) delete process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
  else process.env.AUTOMATION_CONDITIONS_V2_ENABLED = valor;
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
    else process.env.AUTOMATION_CONDITIONS_V2_ENABLED = antes;
  }
}
const simCond = (db: SqlSimulacao, extra: Record<string, unknown> = {}) =>
  simularFluxo(db, { flowId: "fl-1", actorUserId: "u-gestor", texto: "QUERO", agora: T0, scope: { organizationId: "org-1" }, ...extra } as never);

test("4.9 chave desligada: versão já publicada com condição nova simula como no main (campo indefinido = não), sem INVALID_GRAPH", async () => {
  await comChaveV2(undefined, async () => {
    const db = makeFakeDb(baseState(grafoCondicao({ etapa: "QUALIFICADO" })));
    const r = await simCond(db);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.resultado.envios[0]?.texto.startsWith("RAMO NAO"), true);
  });
});

test("4.9 chave desligada: a publicação ainda recusa condição nova", async () => {
  await comChaveV2(undefined, async () => {
    const db = makeFakeDb(baseState());
    const r = await publicarVersaoFluxo(db, { flowId: "fl-1", grafo: grafoCondicao({ etapa: "QUALIFICADO" }), actorUserId: "u-admin", agora: T0, scope: { organizationId: "org-1" } });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /AUTOMATION_CONDITIONS_V2_ENABLED/);
  });
});

test("4.9 chave ligada: versão antiga com condição desconhecida simula por \"não\", igual ao executor", async () => {
  await comChaveV2("1", async () => {
    for (const se of [{ foo: 1 }, {}, { etapa: "XX" }]) {
      const r = await simCond(makeFakeDb(baseState(grafoCondicao(se))));
      assert.equal(r.ok, true, JSON.stringify(se));
      if (r.ok) {
        assert.equal(r.resultado.envios[0]?.texto.startsWith("RAMO NAO"), true);
        assert.ok(r.resultado.relato.some((l) => l.includes("Condição não reconhecida")));
      }
    }
  });
});

test("4.9 chave ligada: leadRef da execução entra na simulação como no executor", async () => {
  await comChaveV2("1", async () => {
    const st = baseState(grafoCondicao({ etapa: "QUALIFICADO" }));
    st.adsLeads = [{ id: "ld-1", client_id: "cli-1", stage: "QUALIFICADO", is_organic: false }];
    const db = makeFakeDb(st);
    const com = await simCond(db, { channelContactId: "ct-1", leadRef: "ld-1" });
    assert.equal(com.ok, true);
    if (com.ok) assert.equal(com.resultado.envios[0]?.texto.startsWith("RAMO SIM"), true);
    const sem = await simCond(db, { channelContactId: "ct-1" });
    if (sem.ok) assert.equal(sem.resultado.envios[0]?.texto.startsWith("RAMO NAO"), true);
    // lead de outro cliente não vale
    st.adsLeads = [{ id: "ld-1", client_id: "cli-2", stage: "QUALIFICADO", is_organic: false }];
    const alheio = await simCond(db, { channelContactId: "ct-1", leadRef: "ld-1" });
    if (alheio.ok) assert.equal(alheio.resultado.envios[0]?.texto.startsWith("RAMO NAO"), true);
  });
});

test("4.9 chave ligada: ads_leads e leads com ids distintos (execução e contato) = ambíguo = não", async () => {
  await comChaveV2("1", async () => {
    const st = baseState(grafoCondicao({ etapa: "QUALIFICADO" }));
    st.contacts[0]!.lead_ref = "crm-1";
    st.adsLeads = [{ id: "ld-1", client_id: "cli-1", stage: "QUALIFICADO", is_organic: false }];
    st.crmLeads = [{ id: "crm-1", client_id: "cli-1", origin: "ADS" }];
    const r = await simCond(makeFakeDb(st), { channelContactId: "ct-1", leadRef: "ld-1" });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.resultado.envios[0]?.texto.startsWith("RAMO NAO"), true);
  });
});

test("IG.7b/1: com a chave, publicar espera que passa da janela é recusado (400); desligada, publica como antes", async () => {
  const publicar = (grafo: Grafo) => publicarVersaoFluxo(makeFakeDb(baseState()), {
    flowId: "fl-1", grafo, actorUserId: "u-owner", agora: T0, scope: { organizationId: "org-1" },
  });
  // grafoLembrete espera 25 h antes do lembrete.
  assert.equal((await publicar(grafoLembrete)).ok, true);
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  try {
    const res = await publicar(grafoLembrete);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, "INVALID_GRAPH");
      assert.ok(res.erros?.some((e) => /espera espera de 25 h passa da janela/.test(e)));
    }
    assert.equal((await publicar(grafoGuia)).ok, true);
    // Versão já publicada não revalida (como a condição da 4.9): simular segue aceito.
    const st = baseState(grafoLembrete);
    const sim = await simularFluxo(makeFakeDb(st), { flowId: "fl-1", actorUserId: "u-owner", texto: "QUERO", agora: T0, scope: { organizationId: "org-1" } });
    assert.equal(sim.ok, true);
  } finally {
    delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  }
});

test("IG.7b/1: no fluxo do WhatsApp as regras do Instagram não valem e imagem ou estilo de botões são recusados", async () => {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  try {
    const estado = () => {
      const st = baseState();
      st.flows[0]!.channel_account_id = "ca-wa";
      st.contas = [{ id: "ca-wa", client_id: st.flows[0]!.client_id, organization_id: st.flows[0]!.organization_id, channel: "whatsapp" }];
      return st;
    };
    const publicar = (grafo: Grafo) => publicarVersaoFluxo(makeFakeDb(estado()), {
      flowId: "fl-1", grafo, actorUserId: "u-owner", agora: T0, scope: { organizationId: "org-1" },
    });
    // Espera de 25 h: no WhatsApp quem decide a janela é a 4.10 (modelo), não a IG.7b/1.
    assert.equal((await publicar(grafoLembrete)).ok, true);
    const comImagem: Grafo = structuredClone(grafoLembrete);
    (comImagem.nos[2] as { texto: string; imagem?: string }).texto = "";
    (comImagem.nos[2] as { imagem?: string }).imagem = "https://cdn.exemplo.com/a.png";
    const r = await publicar(comImagem);
    assert.equal(r.ok, false);
    if (!r.ok) assert.ok(r.erros?.some((e) => /imagem só existe no Instagram/.test(e)));
  } finally {
    delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  }
});

test("IG.7b/1: conta do fluxo fora do cliente ou da organização: publicação recusada (falha fechada)", async () => {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  try {
    const st = baseState();
    st.contas = [{ id: st.flows[0]!.channel_account_id ?? "ca-1", client_id: st.flows[0]!.client_id, organization_id: "org-outra", channel: "instagram" }];
    const r = await publicarVersaoFluxo(makeFakeDb(st), { flowId: "fl-1", grafo: grafoGuia, actorUserId: "u-owner", agora: T0, scope: { organizationId: "org-1" } });
    assert.equal(r.ok, false);
    if (!r.ok) assert.ok(r.erros?.some((e) => /conta do fluxo não encontrada/.test(e)));
  } finally {
    delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  }
});

test("simulação de fluxo do WhatsApp usa a regra do WhatsApp mesmo sem a 4.10 (igual ao executor): sem alternativa numérica", async () => {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  try {
    const g: Grafo = {
      schemaVersion: 1, id: "g-b", gatilho: { tipo: "comentario", palavras: ["QUERO"] }, inicio: "b",
      nos: [{ id: "b", tipo: "botoes", sideEffect: "envio", texto: "Quer?", opcoes: ["Sim"] }, { id: "f", tipo: "fim", sideEffect: "nenhum" }],
      arestas: [{ de: "b", rotulo: "Sim", para: "f" }],
    };
    const st = baseState(g);
    st.contas = [{ id: st.flows[0]!.channel_account_id ?? "ca-1", client_id: st.flows[0]!.client_id, organization_id: st.flows[0]!.organization_id, channel: "whatsapp" }];
    const r = await simularFluxo(makeFakeDb(st), {
      flowId: "fl-1", actorUserId: "u-owner", agora: T0, scope: { organizationId: "org-1" },
      texto: "QUERO",
    } as never);
    assert.equal(r.ok, true);
    if (r.ok) {
      const envio = r.resultado.envios[0];
      assert.ok(envio, "o WhatsApp envia com a janela aberta");
      assert.equal(envio.texto.includes("Responda com o número"), false);
      assert.equal(envio.estilo, undefined);
    }
  } finally {
    delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  }
});
