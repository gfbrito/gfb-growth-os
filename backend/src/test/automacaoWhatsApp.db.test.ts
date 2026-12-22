/**
 * 4.4 com banco: passos do WhatsApp no motor (enviar texto pela fila, mover etapa, criar tarefa),
 * chave AUTOMATIONS_WHATSAPP_ENABLED, modo sem_envio, janela de 24 h, isolamento, volta da fila e cancelamento.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/test/automacaoWhatsApp.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";
import type { Grafo } from "../modules/automations/graph.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
let sysCriada = false;
let seq = 0;

type Prisma = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}
const motor = () => import("../modules/automations/index.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (ms: number) => new Date(T0.getTime() + ms);
const H = 3600_000;
const flagAntes = process.env.AUTOMATIONS_WHATSAPP_ENABLED;

after(async () => {
  if (flagAntes === undefined) delete process.env.AUTOMATIONS_WHATSAPP_ENABLED;
  else process.env.AUTOMATIONS_WHATSAPP_ENABLED = flagAntes;
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_triggers WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL, draft_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ads_lead_stage_events WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ads_leads WHERE client_id LIKE ${like}`;
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

afterEach(async () => {
  if (!enabled) return;
  const p = await db();
  const like = `${f!.prefixo}%`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
});

async function ligarMotor() {
  const p = await db();
  if (!sysCriada) {
    const [o] = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM organizations WHERE id = ${SYS}`;
    if (!o) {
      await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
      sysCriada = true;
    }
  }
  const value = JSON.stringify({ desligado: false, motivo: "teste", por: "teste", em: T0.toISOString() });
  await p.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES (${SYS}, 'automations.run', ${value}::jsonb, now())
    ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`;
}

const G: Grafo = {
  schemaVersion: 1,
  id: "g-wa",
  gatilho: { tipo: "comentario", palavras: ["nunca"] },
  inicio: "m1",
  nos: [
    { id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Oi, vi seu cadastro" },
    { id: "e1", tipo: "mover_etapa", sideEffect: "crm", etapa: "QUALIFICADO" },
    { id: "t1", tipo: "criar_tarefa", sideEffect: "atendimento", titulo: "Ligar para o lead" },
    { id: "f", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "m1", rotulo: "proximo", para: "e1" },
    { de: "e1", rotulo: "proximo", para: "t1" },
    { de: "t1", rotulo: "proximo", para: "f" },
  ],
};

type Cli = { id: string; organizationId: string };
type Cen = { cli: Cli; conta: string; flow: string; contato: string; fone: string; lead: string };

async function cenario(o: { status?: string; ultima?: Date | null; cli?: Cli; grafo?: Grafo; oficial?: boolean } = {}): Promise<Cen> {
  const p = await db();
  const cli = o.cli ?? ((await f!.cliente()) as Cli);
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${`${f!.prefixo}-chip-${n}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'nenhum', 'chip')`;
  if (o.oficial) await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, updated_at) VALUES (${`${f!.prefixo}-wc-${n}`}, ${conta}, now())`;
  const flow = `${f!.prefixo}-fl-${n}`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', ${o.status ?? "no_ar"})`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(o.grafo ?? G)}::jsonb, 'h1', now() - interval '1 hour')`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  const fone = `55629${String(80000000 + n).slice(-8)}`;
  const contato = `${f!.prefixo}-ct-${n}`;
  const ultima = o.ultima === undefined ? at(-H) : o.ultima;
  // O contato não guarda a entrada no WhatsApp (last_inbound_at nulo): quem guarda é a conversa da 1.9/1.
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at)
    VALUES (${contato}, ${conta}, ${cli.id}, ${cli.organizationId}, 'whatsapp', ${fone}, now())`;
  if (ultima) await entrada(cli, conta, fone, ultima);
  const lead = `${f!.prefixo}-ld-${n}`;
  await p.$executeRaw`INSERT INTO ads_leads (client_id, id, form_id, created_time, phone, routing_state) VALUES (${cli.id}, ${lead}, 'form', ${at(-H)}, ${fone}, 'OWNED')`;
  return { cli, conta, flow, contato, fone, lead };
}

/** Mensagem recebida gravada como a entrada 1.9/1 grava: conversa pela chave (cliente, número = conta, contato) e marcarEntrada. */
async function entrada(cli: Cli, conta: string, fone: string, quando: Date) {
  const p = await db();
  const { acharOuCriarConversa, marcarEntrada } = await import("../modules/whatsapp/chatIdentity.js");
  const { contactKey } = await import("../utils/phone.js");
  const conv = await acharOuCriarConversa(p, { clientId: cli.id, numberId: conta, contactKey: contactKey(fone)! }, {
    phone: fone, contactName: "Contato", contactPhone: fone, chipKey: `chip-${conta}`, stage: "Atendimento",
    lastMessage: "", lastMessageTime: "", tags: [], at: quando,
  });
  await marcarEntrada(p, conv.id, quando);
}

async function emitir(c: Cen, leadRef: string | null = c.lead): Promise<string> {
  const p = await db();
  const { emitTrigger } = await motor();
  const r = await p.$transaction((tx) => emitTrigger(tx, {
    clientId: c.cli.id, organizationId: c.cli.organizationId, flowId: c.flow, channelAccountId: c.conta,
    channelContactId: c.contato, evento: { id: `lead-criado:${c.lead}`, tipo: "tempo", em: T0 },
    triggerKey: `lead-criado:${c.lead}:${++seq}`, agora: T0, leadRef,
  }));
  assert.ok(r.runId);
  return r.runId!;
}

async function ciclo(agora = T0) {
  const { runAutomationsOnce } = await motor();
  return runAutomationsOnce({ agora, db: await db() });
}

const runDe = async (id: string) =>
  (await (await db()).$queryRaw<Array<{ status: string; reason: string | null }>>`SELECT status, reason FROM automation_runs WHERE id = ${id}`)[0];
const passos = async (id: string) =>
  (await db()).$queryRaw<Array<{ node_id: string; state: string; simulated: boolean; outcome: string | null; idempotency_key: string }>>`
    SELECT node_id, state, simulated, outcome, idempotency_key FROM automation_run_steps WHERE run_id = ${id} ORDER BY id`;
const filaWa = async (cli: Cli) =>
  (await db()).$queryRaw<Array<{ source_type: string; source_id: string; recipient: string; instance_key: string; status: string; text: string; channel_account_id: string; expires_at: Date }>>`
    SELECT source_type, source_id, recipient, instance_key, status, text, channel_account_id, expires_at FROM whatsapp_outbox WHERE client_id = ${cli.id}`;
const etapa = async (c: Cen) =>
  (await (await db()).$queryRaw<Array<{ stage: string }>>`SELECT stage FROM ads_leads WHERE client_id = ${c.cli.id} AND id = ${c.lead}`)[0].stage;
const tarefas = async (cli: Cli) =>
  (await db()).$queryRaw<Array<{ source_ref: string; organization_id: string; area: string; title: string; client_id: string }>>`
    SELECT source_ref, organization_id, area, title, client_id FROM tasks WHERE client_id = ${cli.id}`;

async function registrar() {
  (await import("../boot/automationPorts.js")).registrarPortasAutomacao();
}

test("chave AUTOMATIONS_WHATSAPP_ENABLED ausente: execução do WhatsApp para com canal sem motor, sem fila", { skip }, async () => {
  delete process.env.AUTOMATIONS_WHATSAPP_ENABLED;
  await registrar();
  await ligarMotor();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  assert.deepEqual(await runDe(id), { status: "parada", reason: "canal sem motor" });
  assert.equal((await filaWa(c.cli)).length, 0);
  assert.equal(await etapa(c), "NOVO");
});

test("chave ligada, real: texto entra na fila do WhatsApp; depois de SENT move a etapa e cria a tarefa, uma vez só", { skip }, async () => {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  await registrar();
  await ligarMotor();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  assert.equal((await runDe(id)).status, "aguardando");
  const [m1] = await passos(id);
  assert.equal(m1.state, "aguardando");
  const fila = await filaWa(c.cli);
  assert.equal(fila.length, 1);
  assert.equal(fila[0].source_type, "AUTOMATION");
  assert.equal(fila[0].source_id, m1.idempotency_key);
  assert.equal(fila[0].recipient, c.fone);
  assert.equal(fila[0].instance_key, (await (await db()).$queryRaw<Array<{ e: string }>>`SELECT external_id AS e FROM channel_accounts WHERE id = ${c.conta}`)[0].e);
  assert.equal(fila[0].channel_account_id, c.conta);
  assert.equal(fila[0].status, "PENDING");
  assert.equal(fila[0].text, "Oi, vi seu cadastro");
  assert.equal(fila[0].expires_at.getTime(), T0.getTime() + 6 * H);
  const [{ n: noIg }] = await (await db()).$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM instagram_outbox WHERE client_id = ${c.cli.id}`;
  assert.equal(noIg, 0);
  assert.equal(await etapa(c), "NOVO", "nada além do envio antes da fila responder");

  const { reportarAutomacao } = await import("../modules/whatsapp/automationOutbox.js");
  assert.equal(await reportarAutomacao({ sourceId: m1.idempotency_key, clientId: c.cli.id }, "SENT", null, at(500), await db()), true);
  assert.equal(await reportarAutomacao({ sourceId: m1.idempotency_key, clientId: c.cli.id }, "SENT", null, at(600), await db()), false, "repetido não muda");
  await ciclo(at(1000));
  assert.equal((await runDe(id)).status, "concluida");
  assert.equal(await etapa(c), "QUALIFICADO");
  const ps = await passos(id);
  assert.deepEqual(ps.map((s) => [s.node_id, s.state, s.simulated]), [["m1", "feito", false], ["e1", "feito", false], ["t1", "feito", false]]);
  assert.equal(ps[1].outcome, "ATUALIZADO");
  const [{ n: eventos }] = await (await db()).$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM ads_lead_stage_events WHERE client_id = ${c.cli.id} AND lead_id = ${c.lead} AND to_stage = 'QUALIFICADO'`;
  assert.equal(eventos, 1);
  const ts = await tarefas(c.cli);
  assert.equal(ts.length, 1);
  assert.deepEqual(ts[0], { source_ref: `automacao:${ps[2].idempotency_key}`, organization_id: c.cli.organizationId, area: "AUTOMATION", title: "Ligar para o lead", client_id: c.cli.id });
  await ciclo(at(2000));
  assert.equal((await tarefas(c.cli)).length, 1);
  assert.equal((await filaWa(c.cli)).length, 1);
});

test("sem lead na execução: mover etapa fica pulado e o resto segue", { skip }, async () => {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  await registrar();
  await ligarMotor();
  const c = await cenario();
  const id = await emitir(c, null);
  await ciclo();
  const { reportarAutomacao } = await import("../modules/whatsapp/automationOutbox.js");
  await reportarAutomacao({ sourceId: (await passos(id))[0].idempotency_key, clientId: c.cli.id }, "SENT", null, at(500), await db());
  await ciclo(at(1000));
  assert.equal((await runDe(id)).status, "concluida");
  assert.equal((await passos(id))[1].outcome, "pulado: sem lead");
  assert.equal(await etapa(c), "NOVO");
});

test("fluxo em_teste (sem_envio): só passos simulados; sem fila, sem etapa, sem tarefa", { skip }, async () => {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  await registrar();
  await ligarMotor();
  const c = await cenario({ status: "em_teste" });
  const id = await emitir(c);
  await ciclo();
  assert.equal((await runDe(id)).status, "concluida");
  const ps = await passos(id);
  assert.equal(ps.length, 3);
  assert.ok(ps.every((s) => s.simulated && s.state === "feito"));
  assert.equal((await filaWa(c.cli)).length, 0);
  assert.equal(await etapa(c), "NOVO");
  assert.equal((await tarefas(c.cli)).length, 0);
});

test("D31 provisória: contato que não escreveu nas últimas 24 h não recebe nada", { skip }, async () => {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  await registrar();
  await ligarMotor();
  for (const ultima of [null, at(-25 * H)]) {
    const c = await cenario({ ultima });
    const id = await emitir(c);
    await ciclo();
    assert.deepEqual(await runDe(id), { status: "parada", reason: "janela de 24 h" });
    assert.equal((await filaWa(c.cli)).length, 0);
    assert.equal(await etapa(c), "NOVO");
  }
});

test("isolamento: a fila recusa conta de outro cliente ou organização; o funil não acha lead de outro cliente", { skip }, async () => {
  const p = await db();
  const a = await cenario();
  const b = await cenario();
  const { enfileirarAutomacao } = await import("../modules/whatsapp/automationOutbox.js");
  const base = { channelAccountId: a.conta, channelContactId: a.contato, sourceId: `iso-${++seq}`, texto: "x", agora: T0, expiresAt: at(H) };
  const outroCli = await p.$transaction((tx) => enfileirarAutomacao(tx, { ...base, clientId: b.cli.id, organizationId: b.cli.organizationId }));
  const outraOrg = await p.$transaction((tx) => enfileirarAutomacao(tx, { ...base, clientId: a.cli.id, organizationId: b.cli.organizationId }));
  const contatoDeB = await p.$transaction((tx) => enfileirarAutomacao(tx, { ...base, clientId: a.cli.id, organizationId: a.cli.organizationId, channelContactId: b.contato }));
  assert.deepEqual([outroCli, outraOrg, contatoDeB], [false, false, false]);
  assert.equal((await filaWa(a.cli)).length + (await filaWa(b.cli)).length, 0);
  const { aplicarMudancaTx } = await import("../modules/traffic/traffic.pipeline.js");
  const r = await p.$transaction((tx) => aplicarMudancaTx(tx, a.cli.id, b.lead, { etapa: "VENDA", motivo: null, nota: null, valor: undefined },
    { userId: "sistema", userName: "Sistema", moeda: "BRL", lote: true, agora: T0 }));
  assert.equal(r.resultado, "NAO_ENCONTRADO");
  assert.equal(await etapa(b), "NOVO");
});

test("fila devolve NOT_SENT: passo falhou e a execução para com o motivo da fila", { skip }, async () => {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  await registrar();
  await ligarMotor();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  const { reportarAutomacao } = await import("../modules/whatsapp/automationOutbox.js");
  await reportarAutomacao({ sourceId: (await passos(id))[0].idempotency_key, clientId: c.cli.id }, "NOT_SENT", "não enviado: contato pediu para sair", at(500), await db());
  assert.deepEqual(await runDe(id), { status: "parada", reason: "não enviado: contato pediu para sair" });
  await ciclo(at(1000));
  assert.equal(await etapa(c), "NOVO");
  assert.equal((await tarefas(c.cli)).length, 0);
});

test("cancelar a execução cancela a linha da fila que ainda não saiu", { skip }, async () => {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  await registrar();
  await ligarMotor();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  const p = await db();
  const { cancelOpenFor } = await import("../modules/automations/cancel.js");
  const ext = (await p.$queryRaw<Array<{ e: string }>>`SELECT external_id AS e FROM channel_contacts WHERE id = ${c.contato}`)[0].e;
  const n = await p.$transaction((tx) => cancelOpenFor(tx, { tipo: "contato", channelAccountId: c.conta, externalId: ext }, "descadastro", at(100)));
  assert.deepEqual(n, { execucoes: 1, passos: 1 });
  assert.equal((await runDe(id)).status, "cancelada");
  assert.deepEqual((await filaWa(c.cli)).map((l) => l.status), ["CANCELED"]);
});

// ---- revisão: passo preso, chave, laço entre fluxos, fila real e queda no meio do passo ----

const grafoSo = (id: string, nos: Array<Record<string, unknown>>): Grafo => ({
  schemaVersion: 1, id, gatilho: { tipo: "comentario", palavras: ["nunca"] }, inicio: String(nos[0].id),
  nos: [...nos, { id: "f", tipo: "fim", sideEffect: "nenhum" }] as never,
  arestas: nos.map((n, i) => ({ de: String(n.id), rotulo: "proximo", para: i + 1 < nos.length ? String(nos[i + 1].id) : "f" })),
});

async function preparar() {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  await registrar();
  await ligarMotor();
}

test("varredura: linha AUTOMATION terminal e passo aguardando há mais de 10 min voltam ao passo; antes disso, não", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  const p = await db();
  // A volta da fila "perdeu" o resultado: a linha está SENT e o passo segue aguardando.
  await p.$executeRaw`UPDATE whatsapp_outbox SET status = 'SENT', sent_at = ${at(1000)} WHERE client_id = ${c.cli.id}`;
  const { reconciliarFilaWhatsApp } = await import("../modules/automations/executor.js");
  assert.deepEqual(await reconciliarFilaWhatsApp(p, at(9 * 60_000)), { voltaram: 0, sumidas: 0 });
  assert.equal((await runDe(id)).status, "aguardando");
  await ciclo(at(11 * 60_000));
  assert.equal((await runDe(id)).status, "concluida");
  assert.equal(await etapa(c), "QUALIFICADO");
});

test("varredura: linha terminal que não é SENT fecha o passo como falhou, com o motivo da fila", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  const p = await db();
  await p.$executeRaw`UPDATE whatsapp_outbox SET status = 'NOT_SENT', status_reason = 'não enviado: ficou segurado até expirar' WHERE client_id = ${c.cli.id}`;
  await ciclo(at(11 * 60_000));
  assert.deepEqual(await runDe(id), { status: "parada", reason: "não enviado: ficou segurado até expirar" });
});

test("varredura: passo aguardando sem linha na fila, mais velho que 6 h + folga, falha; mais novo, espera", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  const p = await db();
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id = ${c.cli.id}`;
  const { reconciliarFilaWhatsApp, MOTIVO_FILA_SUMIDA } = await import("../modules/automations/executor.js");
  assert.equal((await reconciliarFilaWhatsApp(p, at(6 * H))).sumidas, 0);
  assert.equal((await runDe(id)).status, "aguardando");
  await ciclo(at(6 * H + 31 * 60_000));
  assert.deepEqual(await runDe(id), { status: "parada", reason: MOTIVO_FILA_SUMIDA });
});

test("janela: a linha vence quando fecha a janela de 24 h da última mensagem, se antes de 6 h", { skip }, async () => {
  await preparar();
  const c = await cenario({ ultima: at(-20 * H) });
  await emitir(c);
  await ciclo();
  const [l] = await filaWa(c.cli);
  assert.equal(l.expires_at.getTime(), at(4 * H).getTime());
});

test("chave desligada: fluxo do Instagram com criar_tarefa não cria tarefa e não termina", { skip }, async () => {
  delete process.env.AUTOMATIONS_WHATSAPP_ENABLED;
  await registrar();
  await ligarMotor();
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const conta = `${f!.prefixo}-ig-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'instagram', ${`ext-${conta}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  const flow = `${f!.prefixo}-flig-${n}`;
  const g = { ...grafoSo("g-ig", [{ id: "t1", tipo: "criar_tarefa", sideEffect: "atendimento", titulo: "Ligar" }]), gatilho: { tipo: "comentario", palavras: ["quero"] } };
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(g)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  const ct = `${f!.prefixo}-ctig-${n}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at, updated_at)
    VALUES (${ct}, ${conta}, ${cli.id}, ${cli.organizationId}, 'instagram', ${`igsid-${ct}`}, ${T0}, now())`;
  const { emitTrigger } = await motor();
  const r = await p.$transaction((tx) => emitTrigger(tx, {
    clientId: cli.id, organizationId: cli.organizationId, flowId: flow, channelAccountId: conta, channelContactId: ct,
    evento: { id: `cm-${n}`, tipo: "comentario", texto: "quero", em: T0 }, triggerKey: `tk-ig-${n}`, agora: T0,
  }));
  const res = await ciclo();
  assert.equal("falhas" in res && res.falhas, 1);
  const [row] = await p.$queryRaw<Array<{ status: string; last_error: string | null }>>`SELECT status, last_error FROM automation_runs WHERE id = ${r.runId!}`;
  assert.notEqual(row.status, "concluida");
  assert.ok(row.last_error);
  assert.equal((await tarefas(cli)).length, 0);
  const [{ n: ps }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_run_steps WHERE run_id = ${r.runId!}`;
  assert.equal(ps, 0);
});

test("laço entre fluxos: A move CONTATO -> QUALIFICADO e B move QUALIFICADO -> CONTATO; a mudança do sistema não reabre", { skip }, async () => {
  await preparar();
  const p = await db();
  const gA = grafoSo("g-a", [{ id: "e1", tipo: "mover_etapa", sideEffect: "crm", etapa: "QUALIFICADO" }]);
  const gB = grafoSo("g-b", [{ id: "e1", tipo: "mover_etapa", sideEffect: "crm", etapa: "CONTATO" }]);
  const a = await cenario({ grafo: gA, oficial: true });
  // Fluxo B no mesmo cliente, conta e contato.
  const flowB = `${a.flow}-b`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flowB}, ${a.cli.id}, ${a.cli.organizationId}, ${a.conta}, 'fluxo b', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flowB}-v1`}, ${flowB}, ${a.cli.id}, ${a.cli.organizationId}, 1, 1, ${JSON.stringify(gB)}::jsonb, 'h1', now() - interval '1 hour')`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flowB}-v1`} WHERE id = ${flowB}`;
  for (const [flow, etapaGatilho] of [[a.flow, "CONTATO"], [flowB, "QUALIFICADO"]]) {
    await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords, min_interval_seconds)
      VALUES (${`${flow}-tg`}, ${flow}, ${a.cli.id}, ${a.cli.organizationId}, 'etapa_mudou', ARRAY[${etapaGatilho}], 1)`;
  }
  // Pessoa da equipe move para CONTATO pelo funil.
  const { aplicarMudanca } = await import("../modules/traffic/traffic.pipeline.js");
  assert.equal((await aplicarMudanca(a.cli.id, a.lead, { etapa: "CONTATO", motivo: null, nota: null, valor: undefined }, { userId: "u-equipe", userName: "Equipe", moeda: "BRL" })).resultado, "ATUALIZADO");
  const { varrerGatilhosCrm } = await import("../modules/automations/gatilhosCrm.js");
  for (let i = 1; i <= 3; i++) {
    const agora = new Date(Date.now() + i * 2000);
    await varrerGatilhosCrm(p, { agora });
    await ciclo(agora);
  }
  const runs = await p.$queryRaw<Array<{ flow_id: string; status: string }>>`SELECT flow_id, status FROM automation_runs WHERE client_id = ${a.cli.id}`;
  assert.deepEqual(runs, [{ flow_id: a.flow, status: "concluida" }]);
  assert.equal(await etapa(a), "QUALIFICADO");
  const [{ n: sis }] = await p.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM ads_lead_stage_events WHERE client_id = ${a.cli.id} AND user_id = 'sistema'`;
  assert.equal(sis, 1);
});

test("queda no meio do passo: a transação volta inteira e a mesma stepKey roda de novo sem duplicar", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await emitir(c);
  const res = await ciclo(T0) as unknown;
  void res;
  const { runAutomationsOnce } = await motor();
  // Reprocesso em outra execução: a do cenário já foi; abre outra com outra chave e derruba antes do commit.
  const c2 = await cenario();
  const id2 = await emitir(c2);
  const r1 = await runAutomationsOnce({ agora: at(1), db: await db(), antesDoCommit: async () => { throw new Error("queda"); } });
  assert.equal("falhas" in r1 && r1.falhas >= 1, true);
  assert.equal((await filaWa(c2.cli)).length, 0, "linha da fila voltou junto");
  assert.equal((await passos(id2)).length, 0, "passo voltou junto");
  await ciclo(at(2 * 60_000));
  const fila = await filaWa(c2.cli);
  assert.equal(fila.length, 1);
  const ps = await passos(id2);
  assert.equal(ps.length, 1);
  assert.equal(fila[0].source_id, ps[0].idempotency_key);
  assert.equal((await runDe(id)).status, "aguardando");
});

// processOutboxRow de verdade (portão real: opt-out, horário, reserva no chip; gateway e ctx falsos).
const FORA_DO_HORARIO = new Date("2027-01-06T02:30:00Z"); // 23:30 BRT
const NO_HORARIO = new Date("2027-01-05T18:00:00Z"); // 15:00 BRT

async function linhaDaFila(c: Cen) {
  const p = await db();
  await p.$executeRaw`UPDATE whatsapp_outbox SET expires_at = '2027-02-01T00:00:00Z', next_attempt_at = '2027-01-01T00:00:00Z' WHERE client_id = ${c.cli.id}`;
  const [{ e }] = await p.$queryRaw<Array<{ e: string }>>`SELECT external_id AS e FROM channel_accounts WHERE id = ${c.conta}`;
  if (!(await p.whatsAppInstance.findUnique({ where: { instanceKey: e } }))) await f!.chip(c.cli, { instanceKey: e, status: "CONNECTED" });
  return p.whatsAppOutbox.findFirstOrThrow({ where: { clientId: c.cli.id, sourceType: "AUTOMATION" } });
}

function filaFalsa() {
  const gw = { chamadas: 0, sendText: async () => ({ providerMessageId: `pm-${++gw.chamadas}` }), sendMedia: async () => ({ providerMessageId: "pm" }) };
  const ctx = {
    client: async (id: string) => {
      const c = await (await db()).client.findUnique({ where: { id }, select: { organizationId: true, whatsappSendsPausedAt: true } });
      return c ? { organizationId: c.organizationId, paused: !!c.whatsappSendsPausedAt } : null;
    },
    gateway: async () => ({ ok: true, gateway: gw }),
  };
  return { gw, ctx: ctx as never };
}

async function depsFila(dbFila?: unknown) {
  const gate = await import("../modules/whatsapp/sendGate.js");
  return {
    db: (dbFila ?? (await db())) as never,
    gate: { reserveSlot: gate.reserveSlot, recordInstanceResult: gate.recordInstanceResult, isOptedOut: gate.isOptedOut },
    sendAllowed: async () => ({ ok: true }) as never,
    ensureSystemTask: (async () => undefined) as never,
  };
}

test("fila real: linha AUTOMATION no horário sai, SENT volta ao passo e a execução segue", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  assert.equal(await ex.processOutboxRow((await linhaDaFila(c)) as never, ctx, NO_HORARIO, await depsFila()), "SENT");
  assert.equal(gw.chamadas, 1);
  assert.equal((await passos(id))[0].state, "feito");
  assert.equal((await runDe(id)).status, "esperando");
});

test("fila real: fora das 08h-21h a linha AUTOMATION fica segurada e o passo segue aguardando", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  const linha = await linhaDaFila(c);
  assert.equal(await ex.processOutboxRow(linha as never, ctx, FORA_DO_HORARIO, await depsFila()), "HOLD");
  assert.equal(gw.chamadas, 0);
  const l = await (await db()).whatsAppOutbox.findUniqueOrThrow({ where: { id: linha.id } });
  assert.equal(l.status, "PENDING");
  assert.match(l.statusReason ?? "", /fora da janela/);
  assert.equal((await passos(id))[0].state, "aguardando");
});

test("fila real: contato descadastrado não recebe; NOT_SENT volta ao passo e a execução para", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  await f!.lead(c.cli, { phone: c.fone, whatsappOptOut: true });
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  const linha = await linhaDaFila(c);
  assert.equal(await ex.processOutboxRow(linha as never, ctx, NO_HORARIO, await depsFila()), "SKIP");
  assert.equal(gw.chamadas, 0);
  assert.equal((await (await db()).whatsAppOutbox.findUniqueOrThrow({ where: { id: linha.id } })).status, "SKIPPED");
  assert.equal((await passos(id))[0].state, "falhou");
  assert.equal((await runDe(id)).status, "parada");
});

test("fila real: erro ao gravar a volta não estraga a linha (fica SENT); a varredura fecha o passo depois", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await emitir(c);
  await ciclo();
  const p = await db();
  const quebrado = new Proxy(p, { get: (t, k) => (k === "$transaction" ? async () => { throw new Error("banco caiu na volta"); } : Reflect.get(t, k)) });
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { ctx } = filaFalsa();
  const linha = await linhaDaFila(c);
  assert.equal(await ex.processOutboxRow(linha as never, ctx, NO_HORARIO, await depsFila(quebrado)), "SENT");
  assert.equal((await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: linha.id } })).status, "SENT");
  assert.equal((await passos(id))[0].state, "aguardando");
  await ciclo(at(11 * 60_000));
  assert.equal((await passos(id))[0].state, "feito");
});

test("fila real: linha AUTOMATION sem passo (sumido) ou de outro cliente fecha normal e não mexe em passo de ninguém", { skip }, async () => {
  await preparar();
  const a = await cenario();
  const idA = await emitir(a);
  await ciclo();
  const b = await cenario();
  const p = await db();
  const [passoA] = await passos(idA);
  // Linha do cliente B com a chave do passo de A: a volta filtra pelo cliente da linha.
  await p.$executeRaw`INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind, text, status, expires_at, channel_account_id)
    SELECT ${`${f!.prefixo}-wao-x`}, ${b.cli.id}, a.external_id, 'AUTOMATION', ${passoA.idempotency_key}, ${b.fone}, 'CONTACT', 'x', 'PENDING', now(), a.id
    FROM channel_accounts a WHERE a.id = ${b.conta}`;
  await p.$executeRaw`INSERT INTO whatsapp_outbox (id, client_id, instance_key, source_type, source_id, recipient, recipient_kind, text, status, expires_at, channel_account_id)
    SELECT ${`${f!.prefixo}-wao-y`}, ${b.cli.id}, a.external_id, 'AUTOMATION', 'chave-que-nao-existe', ${b.fone}, 'CONTACT', 'y', 'PENDING', now(), a.id
    FROM channel_accounts a WHERE a.id = ${b.conta}`;
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { ctx } = filaFalsa();
  await linhaDaFila(b);
  // Uma hora entre as duas: o intervalo mínimo do chip não segura a segunda.
  for (const [i, lid] of [`${f!.prefixo}-wao-x`, `${f!.prefixo}-wao-y`].entries()) {
    const linha = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: lid } });
    assert.equal(await ex.processOutboxRow(linha as never, ctx, new Date(NO_HORARIO.getTime() + i * H), await depsFila()), "SENT");
  }
  assert.equal((await passos(idA))[0].state, "aguardando", "passo de A intocado");
});

// ---- IG.7b/1: imagem e texto vazio nunca entram na fila do WhatsApp ----

const G_IMG = grafoSo("g-wa-img", [
  { id: "img", tipo: "mensagem", sideEffect: "envio", texto: "", imagem: "https://cdn.exemplo.com/a.png" },
  { id: "vazio", tipo: "mensagem", sideEffect: "envio", texto: "   " },
  { id: "m2", tipo: "mensagem", sideEffect: "envio", texto: "Depois" },
]);

async function rodarImagemEVazio(c: Cen) {
  const id = await emitir(c);
  await ciclo();
  await ciclo(at(1000));
  await ciclo(at(2000));
  const ps = await passos(id);
  assert.deepEqual(ps.map((s) => [s.node_id, s.state, s.outcome]), [
    ["img", "feito", "pulado: imagem só no Instagram"],
    ["vazio", "feito", "pulado: texto vazio"],
    ["m2", "aguardando", null],
  ]);
  const fila = await filaWa(c.cli);
  assert.deepEqual(fila.map((l) => l.text), ["Depois"], "só o texto de verdade entra na fila");
  assert.equal((await runDe(id)).status, "aguardando");
}

test("IG.7b/1: versão publicada com a chave desligada, imagem e texto vazio no WhatsApp: passos pulados, sem fila, execução segue", { skip }, async () => {
  await preparar();
  delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  const c = await cenario({ grafo: G_IMG });
  await rodarImagemEVazio(c);
});

test("IG.7b/1: conta trocada para WhatsApp depois de publicar (chave ligada): imagem pulada, sem fila, execução segue", { skip }, async () => {
  await preparar();
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  try {
    const p = await db();
    const c = await cenario();
    const g = grafoSo("g-wa-troca", [
      { id: "m0", tipo: "mensagem", sideEffect: "envio", texto: "Oi" },
      { id: "img", tipo: "mensagem", sideEffect: "envio", texto: "", imagem: "https://cdn.exemplo.com/a.png" },
      { id: "m2", tipo: "mensagem", sideEffect: "envio", texto: "Depois" },
    ]);
    // Publicada quando a conta era do Instagram (as regras do Instagram aceitam a imagem depois do 1º envio).
    await p.$executeRaw`UPDATE channel_accounts SET channel = 'instagram' WHERE id = ${c.conta}`;
    const { publicarVersaoFluxo } = await import("../modules/automations/fluxoSimulacao.js");
    const pub = await publicarVersaoFluxo(p as never, { flowId: c.flow, grafo: g, actorUserId: "u-teste", agora: T0, scope: { organizationId: c.cli.organizationId } });
    assert.equal(pub.ok, true, JSON.stringify(pub));
    if (!pub.ok) return;
    await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${pub.versionId} WHERE id = ${c.flow}`;
    await p.$executeRaw`UPDATE channel_accounts SET channel = 'whatsapp' WHERE id = ${c.conta}`;

    const id = await emitir(c);
    await ciclo();
    const [m0] = await passos(id);
    const { reportarAutomacao } = await import("../modules/whatsapp/automationOutbox.js");
    assert.equal(await reportarAutomacao({ sourceId: m0.idempotency_key, clientId: c.cli.id }, "SENT", null, at(500), p), true);
    await ciclo(at(1000));
    await ciclo(at(2000));
    const ps = await passos(id);
    assert.deepEqual(ps.map((s) => [s.node_id, s.state, s.node_id === "m0" ? null : s.outcome]), [
      ["m0", "feito", null],
      ["img", "feito", "pulado: imagem só no Instagram"],
      ["m2", "aguardando", null],
    ]);
    assert.deepEqual((await filaWa(c.cli)).map((l) => l.text).sort(), ["Depois", "Oi"]);
  } finally {
    delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  }
});
