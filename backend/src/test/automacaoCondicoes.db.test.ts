/**
 * 4.9 com banco: condições de etapa e origem do lead no executor do WhatsApp, atrás de AUTOMATION_CONDITIONS_V2_ENABLED,
 * com isolamento por cliente.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/test/automacaoCondicoes.db.test.ts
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
const condAntes = process.env.AUTOMATION_CONDITIONS_V2_ENABLED;

after(async () => {
  if (flagAntes === undefined) delete process.env.AUTOMATIONS_WHATSAPP_ENABLED;
  else process.env.AUTOMATIONS_WHATSAPP_ENABLED = flagAntes;
  if (condAntes === undefined) delete process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
  else process.env.AUTOMATION_CONDITIONS_V2_ENABLED = condAntes;
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_triggers WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL WHERE client_id LIKE ${like}`;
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

type Cli = { id: string; organizationId: string };
type Cen = { cli: Cli; conta: string; flow: string; contato: string; fone: string; lead: string };

async function cenario(o: { status?: string; ultima?: Date | null; cli?: Cli; grafo?: Grafo; oficial?: boolean; fone?: string; semLead?: boolean; etapa?: string; origem?: string } = {}): Promise<Cen> {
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
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(o.grafo ?? grafoCom({ etiqueta: "x" }))}::jsonb, 'h1', now() - interval '1 hour')`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  const fone = o.fone ?? `55629${String(80000000 + n).slice(-8)}`;
  const contato = `${f!.prefixo}-ct-${n}`;
  const ultima = o.ultima === undefined ? at(-H) : o.ultima;
  // O contato não guarda a entrada no WhatsApp (last_inbound_at nulo): quem guarda é a conversa da 1.9/1.
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at)
    VALUES (${contato}, ${conta}, ${cli.id}, ${cli.organizationId}, 'whatsapp', ${fone}, now())`;
  if (ultima) await entrada(cli, conta, fone, ultima);
  const lead = `${f!.prefixo}-ld-${n}`;
  if (!o.semLead) await p.$executeRaw`INSERT INTO ads_leads (client_id, id, form_id, created_time, phone, stage, is_organic, routing_state) VALUES (${cli.id}, ${lead}, 'form', ${at(-H)}, ${fone}, ${o.etapa ?? "NOVO"}, ${o.origem === "ORGANIC"}, 'OWNED')`;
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

async function preparar(v2 = true) {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  if (v2) process.env.AUTOMATION_CONDITIONS_V2_ENABLED = "1";
  else delete process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
  await registrar();
  await ligarMotor();
}


const grafoCom = (se: Record<string, unknown>): Grafo => ({
  schemaVersion: 1,
  id: "g-cond",
  gatilho: { tipo: "comentario", palavras: ["nunca"] },
  inicio: "c",
  nos: [
    { id: "c", tipo: "condicao", sideEffect: "nenhum", se: se as never },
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

async function textoDaFila(cenarioOpts: Parameters<typeof cenario>[0], leadRef: "lead" | null = "lead"): Promise<{ texto: string | undefined; c: Cen }> {
  const c = await cenario(cenarioOpts);
  await emitir(c, leadRef === "lead" ? c.lead : null);
  await ciclo();
  return { texto: (await filaWa(c.cli))[0]?.text, c };
}

test("etapa: lead na etapa vai pelo ramo sim; fora dela, pelo não", { skip }, async () => {
  await preparar();
  const sim = await textoDaFila({ grafo: grafoCom({ etapa: "QUALIFICADO" }), etapa: "QUALIFICADO" });
  assert.equal(sim.texto, "RAMO SIM");
  const nao = await textoDaFila({ grafo: grafoCom({ etapa: "QUALIFICADO" }), etapa: "NOVO" });
  assert.equal(nao.texto, "RAMO NAO");
});

test("origem: lead de anúncio vai pelo ramo sim na condição ADS; orgânico, pelo não", { skip }, async () => {
  await preparar();
  const sim = await textoDaFila({ grafo: grafoCom({ origem: "ADS" }), origem: "ADS" });
  assert.equal(sim.texto, "RAMO SIM");
  const organico = await textoDaFila({ grafo: grafoCom({ origem: "ADS" }), origem: "ORGANIC" });
  assert.equal(organico.texto, "RAMO NAO");
});

test("sem lead achado: a condição de etapa vai pelo não", { skip }, async () => {
  await preparar();
  const r = await textoDaFila({ grafo: grafoCom({ etapa: "QUALIFICADO" }), semLead: true }, null);
  assert.equal(r.texto, "RAMO NAO");
});

test("isolamento: lead de outro cliente com o mesmo telefone e a etapa certa não conta", { skip }, async () => {
  await preparar();
  const outro = await cenario({ etapa: "QUALIFICADO" });
  const c = await cenario({ grafo: grafoCom({ etapa: "QUALIFICADO" }), fone: outro.fone, semLead: true });
  // Execução com lead_ref apontando para o lead do OUTRO cliente: o filtro por cliente descarta.
  await emitir(c, outro.lead);
  await ciclo();
  assert.equal((await filaWa(c.cli))[0]?.text, "RAMO NAO");
  // Sem lead_ref, o telefone só acha lead do próprio cliente.
  const c2 = await cenario({ grafo: grafoCom({ etapa: "QUALIFICADO" }), fone: outro.fone, semLead: true });
  await emitir(c2, null);
  await ciclo();
  assert.equal((await filaWa(c2.cli))[0]?.text, "RAMO NAO");
});

test("chave desligada: versão já publicada com condição nova não quebra; avalia como antes (campo indefinido = não)", { skip }, async () => {
  await preparar(false);
  const c = await cenario({ grafo: grafoCom({ etapa: "QUALIFICADO" }), etapa: "QUALIFICADO" });
  await emitir(c);
  await ciclo();
  assert.equal((await filaWa(c.cli))[0]?.text, "RAMO NAO");
});

test("origem do CRM: lead do modelo Lead (lead_ref do contato) traz o enum real, com INDICATION", { skip }, async () => {
  await preparar();
  const c = await cenario({ grafo: grafoCom({ origem: "INDICATION" }), semLead: true });
  const crm = (await f!.lead(c.cli, { origin: "INDICATION" })) as { id: string };
  await (await db()).$executeRaw`UPDATE channel_contacts SET lead_ref = ${crm.id} WHERE id = ${c.contato}`;
  await emitir(c, null);
  await ciclo();
  assert.equal((await filaWa(c.cli))[0]?.text, "RAMO SIM");
});

test("origem do CRM: lead da conversa (chat_conversations.lead_id) vale; lead de outro cliente não", { skip }, async () => {
  await preparar();
  const c = await cenario({ grafo: grafoCom({ origem: "MANUAL" }), semLead: true });
  const crm = (await f!.lead(c.cli, { origin: "MANUAL" })) as { id: string };
  await (await db()).$executeRaw`UPDATE chat_conversations SET lead_id = ${crm.id} WHERE client_id = ${c.cli.id} AND number_id = ${c.conta}`;
  await emitir(c, null);
  await ciclo();
  assert.equal((await filaWa(c.cli))[0]?.text, "RAMO SIM");
  const o = await cenario({ grafo: grafoCom({ origem: "MANUAL" }), semLead: true });
  const alheio = (await f!.lead(c.cli, { origin: "MANUAL" })) as { id: string };
  await (await db()).$executeRaw`UPDATE channel_contacts SET lead_ref = ${alheio.id} WHERE id = ${o.contato}`;
  await emitir(o, null);
  await ciclo();
  assert.equal((await filaWa(o.cli))[0]?.text, "RAMO NAO");
});

test("dois leads explícitos divergentes (execução e contato) = ambíguo = não, mesmo que um deles case", { skip }, async () => {
  await preparar();
  const c = await cenario({ grafo: grafoCom({ etapa: "QUALIFICADO" }), etapa: "QUALIFICADO" });
  const outro = `${f!.prefixo}-ld-x${++seq}`;
  const p = await db();
  await p.$executeRaw`INSERT INTO ads_leads (client_id, id, form_id, created_time, phone, stage, routing_state) VALUES (${c.cli.id}, ${outro}, 'form', ${at(-H)}, '5511900000001', 'QUALIFICADO', 'OWNED')`;
  await p.$executeRaw`UPDATE channel_contacts SET lead_ref = ${outro} WHERE id = ${c.contato}`;
  await emitir(c, c.lead);
  await ciclo();
  assert.equal((await filaWa(c.cli))[0]?.text, "RAMO NAO");
});

test("ads_leads (execução) e lead do CRM (contato) com ids distintos = ambíguo = não, mesmo com a etapa certa", { skip }, async () => {
  await preparar();
  const c = await cenario({ grafo: grafoCom({ etapa: "QUALIFICADO" }), etapa: "QUALIFICADO" });
  const crm = (await f!.lead(c.cli, { origin: "ADS" })) as { id: string };
  await (await db()).$executeRaw`UPDATE channel_contacts SET lead_ref = ${crm.id} WHERE id = ${c.contato}`;
  await emitir(c, c.lead);
  await ciclo();
  assert.equal((await filaWa(c.cli))[0]?.text, "RAMO NAO");
});
