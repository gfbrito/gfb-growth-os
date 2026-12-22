/**
 * 4.7 com banco: paradas por compra, por mudança de etapa e por resposta da pessoa (D29) no WhatsApp,
 * chave AUTOMATION_STOPS_ENABLED, cancelamento da linha da fila e isolamento por cliente.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/test/automacaoParadas.db.test.ts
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
const paradaAntes = process.env.AUTOMATION_STOPS_ENABLED;

after(async () => {
  if (flagAntes === undefined) delete process.env.AUTOMATIONS_WHATSAPP_ENABLED;
  else process.env.AUTOMATIONS_WHATSAPP_ENABLED = flagAntes;
  if (paradaAntes === undefined) delete process.env.AUTOMATION_STOPS_ENABLED;
  else process.env.AUTOMATION_STOPS_ENABLED = paradaAntes;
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

async function cenario(o: { status?: string; ultima?: Date | null; cli?: Cli; grafo?: Grafo; oficial?: boolean; fone?: string; semLead?: boolean; etapa?: string } = {}): Promise<Cen> {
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
  const fone = o.fone ?? `55629${String(80000000 + n).slice(-8)}`;
  const contato = `${f!.prefixo}-ct-${n}`;
  const ultima = o.ultima === undefined ? at(-H) : o.ultima;
  // O contato não guarda a entrada no WhatsApp (last_inbound_at nulo): quem guarda é a conversa da 1.9/1.
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at)
    VALUES (${contato}, ${conta}, ${cli.id}, ${cli.organizationId}, 'whatsapp', ${fone}, now())`;
  if (ultima) await entrada(cli, conta, fone, ultima);
  const lead = `${f!.prefixo}-ld-${n}`;
  if (!o.semLead) await p.$executeRaw`INSERT INTO ads_leads (client_id, id, form_id, created_time, phone, stage, routing_state) VALUES (${cli.id}, ${lead}, 'form', ${at(-H)}, ${fone}, ${o.etapa ?? "NOVO"}, 'OWNED')`;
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

async function preparar(paradas = true) {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  if (paradas) process.env.AUTOMATION_STOPS_ENABLED = "1";
  else delete process.env.AUTOMATION_STOPS_ENABLED;
  await registrar();
  await ligarMotor();
}

/** Mudança de etapa gravada como o funil grava (lead e evento). */
async function mudarEtapa(c: Cen, para: string, quando: Date, autor: string | null = "u-equipe"): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ev-${++seq}`;
  await p.$executeRaw`UPDATE ads_leads SET stage = ${para}, stage_changed_at = ${quando} WHERE client_id = ${c.cli.id} AND id = ${c.lead}`;
  await p.$executeRaw`INSERT INTO ads_lead_stage_events (id, client_id, lead_id, from_stage, to_stage, user_id, created_at)
    VALUES (${id}, ${c.cli.id}, ${c.lead}, 'NOVO', ${para}, ${autor}, ${quando})`;
  return id;
}

async function emitirCom(c: Cen, triggerKey: string, leadRef: string | null = c.lead): Promise<string> {
  const p = await db();
  const { emitTrigger } = await motor();
  const r = await p.$transaction((tx) => emitTrigger(tx, {
    clientId: c.cli.id, organizationId: c.cli.organizationId, flowId: c.flow, channelAccountId: c.conta,
    channelContactId: c.contato, evento: { id: triggerKey, tipo: "tempo", em: T0 }, triggerKey, agora: T0, leadRef,
  }));
  assert.ok(r.runId);
  return r.runId!;
}

/** Execução aguardando a fila com a linha PENDING (mensagem de venda já na fila). */
async function naFila(c: Cen, leadRef: string | null = c.lead): Promise<string> {
  const id = await emitir(c, leadRef);
  await ciclo();
  assert.equal((await runDe(id)).status, "aguardando");
  assert.deepEqual((await filaWa(c.cli)).map((l) => l.status), ["PENDING"]);
  return id;
}

test("chave AUTOMATION_STOPS_ENABLED ausente: lead em VENDA, etapa mudada e resposta não param nada (como antes)", { skip }, async () => {
  await preparar(false);
  const c = await cenario({ etapa: "VENDA" });
  const id = await emitir(c);
  await mudarEtapa(c, "VENDA", at(100));
  await entrada(c.cli, c.conta, c.fone, at(200));
  await ciclo(at(300));
  assert.equal((await runDe(id)).status, "aguardando");
  assert.deepEqual((await filaWa(c.cli)).map((l) => l.status), ["PENDING"]);
});

test("comprou antes do passo: a execução para com \"comprou\" e nada entra na fila", { skip }, async () => {
  await preparar();
  const c = await cenario({ etapa: "VENDA" });
  const id = await emitir(c);
  await ciclo();
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
  assert.equal((await filaWa(c.cli)).length, 0);
  assert.equal((await passos(id)).length, 0);
});

test("comprou com a mensagem na fila: linha cancelada, passo cancelado, execução parada (ninguém recebe venda depois de comprar)", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  await mudarEtapa(c, "VENDA", at(100));
  await ciclo(at(200));
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
  assert.deepEqual((await filaWa(c.cli)).map((l) => l.status), ["CANCELED"]);
  assert.deepEqual((await passos(id)).map((s) => s.state), ["cancelado"]);
  const [{ r }] = await (await db()).$queryRaw<Array<{ r: string }>>`SELECT status_reason AS r FROM whatsapp_outbox WHERE client_id = ${c.cli.id}`;
  assert.equal(r, "comprou");
  await ciclo(at(300));
  assert.equal((await filaWa(c.cli)).length, 1, "nada novo na fila");
});

test("comprou para em todas as contas do cliente, achando o lead pelo telefone quando a execução não tem lead", { skip }, async () => {
  await preparar();
  const a = await cenario();
  const b = await cenario({ cli: a.cli, fone: a.fone, semLead: true });
  // Lead gravado com o telefone formatado, como vem do formulário.
  const formatado = `+55 (${a.fone.slice(2, 4)}) ${a.fone.slice(4, 9)}-${a.fone.slice(9)}`;
  await (await db()).$executeRaw`UPDATE ads_leads SET phone = ${formatado} WHERE client_id = ${a.cli.id} AND id = ${a.lead}`;
  const idA = await naFila(a);
  const idB = await emitir(b, null);
  await ciclo(at(10));
  assert.equal((await runDe(idB)).status, "aguardando");
  await mudarEtapa(a, "VENDA", at(100));
  await ciclo(at(200));
  assert.deepEqual(await runDe(idA), { status: "parada", reason: "comprou" });
  assert.deepEqual(await runDe(idB), { status: "parada", reason: "comprou" });
  assert.ok((await filaWa(a.cli)).every((l) => l.status === "CANCELED"));
});

test("pós-venda: fluxo aberto pela própria mudança para VENDA segue", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const ev = await mudarEtapa(c, "VENDA", at(-1000));
  const id = await emitirCom(c, `etapa:${ev}`);
  await ciclo();
  assert.equal((await runDe(id)).status, "aguardando");
  assert.deepEqual((await filaWa(c.cli)).map((l) => l.status), ["PENDING"]);
  await ciclo(at(200));
  assert.equal((await runDe(id)).status, "aguardando");
});

test("mudou de etapa por pessoa depois do início: para com \"mudou de etapa\" e cancela a linha", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  await mudarEtapa(c, "QUALIFICADO", at(100));
  await ciclo(at(200));
  assert.deepEqual(await runDe(id), { status: "parada", reason: "mudou de etapa" });
  assert.deepEqual((await filaWa(c.cli)).map((l) => l.status), ["CANCELED"]);
});

test("etapa: mudança do próprio motor, mudança antes do início e o evento do gatilho não param", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const ev = await mudarEtapa(c, "CONTATO", at(-500));
  const id = await emitirCom(c, `etapa:${ev}`);
  await mudarEtapa(c, "QUALIFICADO", at(100), "sistema");
  await ciclo(at(200));
  assert.equal((await runDe(id)).status, "aguardando");
  assert.deepEqual((await filaWa(c.cli)).map((l) => l.status), ["PENDING"]);
});

test("D29: a pessoa respondeu depois do início: para de vez e cancela a linha; mensagem de antes não para", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  await ciclo(at(50));
  assert.equal((await runDe(id)).status, "aguardando", "a entrada de antes do início não conta");
  await entrada(c.cli, c.conta, c.fone, at(100));
  await ciclo(at(200));
  assert.deepEqual(await runDe(id), { status: "parada", reason: "a pessoa respondeu" });
  assert.deepEqual((await filaWa(c.cli)).map((l) => l.status), ["CANCELED"]);
  assert.deepEqual((await passos(id)).map((s) => s.state), ["cancelado"]);
});

test("D29: resposta antes do primeiro passo também para, sem nada na fila", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await emitir(c);
  await entrada(c.cli, c.conta, c.fone, at(100));
  await ciclo(at(200));
  assert.deepEqual(await runDe(id), { status: "parada", reason: "a pessoa respondeu" });
  assert.equal((await filaWa(c.cli)).length, 0);
});

test("isolamento: lead em VENDA com o mesmo telefone em outro cliente não para a execução", { skip }, async () => {
  await preparar();
  const a = await cenario();
  const b = await cenario({ fone: a.fone, etapa: "VENDA" });
  const id = await naFila(a);
  assert.notEqual(a.cli.id, b.cli.id);
  await ciclo(at(200));
  assert.equal((await runDe(id)).status, "aguardando");
  assert.deepEqual((await filaWa(a.cli)).map((l) => l.status), ["PENDING"]);
});

test("parada: SENDING sem marca é cancelada; SENDING em voo (marcada, aluguel valendo) adia a parada; aluguel vencido, para e cancela", { skip }, async () => {
  await preparar();
  const { MARCA_ENVIO_47 } = await import("../modules/automations/parada.js");
  const a = await cenario();
  const idA = await naFila(a);
  await (await db()).$executeRaw`UPDATE whatsapp_outbox SET status = 'SENDING', status_reason = NULL WHERE client_id = ${a.cli.id}`;
  const b = await cenario();
  const idB = await naFila(b);
  await (await db()).$executeRaw`UPDATE whatsapp_outbox SET status = 'SENDING', status_reason = ${MARCA_ENVIO_47}, next_attempt_at = clock_timestamp() + interval '2 minutes' WHERE client_id = ${b.cli.id}`;
  await mudarEtapa(a, "VENDA", at(100));
  await mudarEtapa(b, "VENDA", at(100));
  await ciclo(at(200));
  assert.deepEqual(await runDe(idA), { status: "parada", reason: "comprou" });
  assert.deepEqual((await filaWa(a.cli)).map((l) => l.status), ["CANCELED"]);
  assert.equal((await runDe(idB)).status, "aguardando", "envio em voo: a parada espera o resultado");
  assert.deepEqual((await filaWa(b.cli)).map((l) => l.status), ["SENDING"]);
  // Aluguel vencido (relógio do banco): a parada sai.
  await (await db()).$executeRaw`UPDATE whatsapp_outbox SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE client_id = ${b.cli.id}`;
  await ciclo(at(300));
  assert.deepEqual(await runDe(idB), { status: "parada", reason: "comprou" });
  assert.deepEqual((await filaWa(b.cli)).map((l) => l.status), ["CANCELED"]);
});

// Despachante real (processOutboxRow; gateway e ctx falsos), como em automacaoWhatsApp.db.test.ts.
const NO_HORARIO = new Date("2027-01-05T18:00:00Z"); // 15:00 BRT

async function linhaDaFila(c: Cen) {
  const p = await db();
  await p.$executeRaw`UPDATE whatsapp_outbox SET expires_at = '2027-02-01T00:00:00Z', next_attempt_at = '2027-01-01T00:00:00Z' WHERE client_id = ${c.cli.id}`;
  const [{ e }] = await p.$queryRaw<Array<{ e: string }>>`SELECT external_id AS e FROM channel_accounts WHERE id = ${c.conta}`;
  if (!(await p.whatsAppInstance.findUnique({ where: { instanceKey: e } }))) await f!.chip(c.cli, { instanceKey: e, status: "CONNECTED" });
  return p.whatsAppOutbox.findFirstOrThrow({ where: { clientId: c.cli.id, sourceType: "AUTOMATION" } });
}

function filaFalsa(duranteEnvio?: () => Promise<void>) {
  const gw = {
    chamadas: 0,
    sendText: async () => {
      if (duranteEnvio) await duranteEnvio();
      return { providerMessageId: `pm-${++gw.chamadas}` };
    },
    sendMedia: async () => ({ providerMessageId: `pm-${++gw.chamadas}` }),
  };
  const ctx = {
    client: async (id: string) => {
      const c = await (await db()).client.findUnique({ where: { id }, select: { organizationId: true, whatsappSendsPausedAt: true } });
      return c ? { organizationId: c.organizationId, paused: !!c.whatsappSendsPausedAt } : null;
    },
    gateway: async () => ({ ok: true, gateway: gw }),
  };
  return { gw, ctx: ctx as never };
}

/** Prisma de verdade; `depoisDoClaim` roda logo depois do claim (linha em SENDING), antes do gateway. */
async function depsFila(depoisDoClaim?: () => Promise<void>) {
  const gate = await import("../modules/whatsapp/sendGate.js");
  const p = await db();
  const dbFila = !depoisDoClaim ? p : new Proxy(p, {
    get(t, k) {
      if (k === "whatsAppOutbox") {
        return {
          findMany: (a: never) => t.whatsAppOutbox.findMany(a),
          updateMany: async (a: { data?: { status?: string } }) => {
            const r = await t.whatsAppOutbox.updateMany(a as never);
            if (a.data?.status === "SENDING" && r.count) await depoisDoClaim();
            return r;
          },
        };
      }
      const v = Reflect.get(t, k);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return {
    db: dbFila as never,
    gate: { reserveSlot: gate.reserveSlot, recordInstanceResult: gate.recordInstanceResult, isOptedOut: gate.isOptedOut },
    sendAllowed: async () => ({ ok: true }) as never,
    ensureSystemTask: (async () => undefined) as never,
  };
}

const statusDaLinha = async (c: Cen) =>
  (await (await db()).$queryRaw<Array<{ status: string; r: string | null }>>`SELECT status, status_reason AS r FROM whatsapp_outbox WHERE client_id = ${c.cli.id}`)[0];

test("despachante: parada (compra varrida) com a linha já em SENDING: nada vai ao gateway, linha cancelada", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  const deps = await depsFila(async () => {
    assert.equal((await statusDaLinha(c)).status, "SENDING");
    await mudarEtapa(c, "VENDA", at(100));
    await ciclo(at(200));
  });
  assert.equal(await ex.processOutboxRow((await linhaDaFila(c)) as never, ctx, NO_HORARIO, deps), "CANCELED");
  assert.equal(gw.chamadas, 0, "nada enviado depois da parada");
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
  assert.deepEqual(await statusDaLinha(c), { status: "CANCELED", r: "comprou" });
});

test("despachante: execução cancelada pelo descadastro (1.10b-2) com a linha já em SENDING: nada vai ao gateway, linha cancelada", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  const deps = await depsFila(async () => {
    assert.equal((await statusDaLinha(c)).status, "SENDING");
    await (await db()).$executeRaw`UPDATE automation_runs SET status = 'cancelada', reason = 'descadastro' WHERE id = ${id}`;
  });
  assert.equal(await ex.processOutboxRow((await linhaDaFila(c)) as never, ctx, NO_HORARIO, deps), "CANCELED");
  assert.equal(gw.chamadas, 0, "nada enviado depois do cancelamento");
  assert.deepEqual(await statusDaLinha(c), { status: "CANCELED", r: "descadastro" });
});

test("despachante: compra gravada com a linha em SENDING e ainda não varrida: a conferência no envio para e nada sai", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  const deps = await depsFila(async () => {
    await mudarEtapa(c, "VENDA", at(100));
  });
  assert.equal(await ex.processOutboxRow((await linhaDaFila(c)) as never, ctx, NO_HORARIO, deps), "CANCELED");
  assert.equal(gw.chamadas, 0);
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
  assert.equal((await statusDaLinha(c)).status, "CANCELED");
});

test("despachante concorrente: parada segurando a trava da execução enquanto a linha está em SENDING; o envio espera e nada sai", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  await mudarEtapa(c, "VENDA", at(100));
  const p = await db();
  const { conferirParada } = await import("../modules/automations/parada.js");
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  let soltar!: () => void;
  const segura = new Promise<void>((r) => (soltar = r));
  let travou!: () => void;
  const travada = new Promise<void>((r) => (travou = r));
  const parada = p.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM automation_runs WHERE id = ${id} FOR UPDATE`;
    travou();
    await segura;
    return conferirParada(tx, id, c.cli.id, at(200));
  }, { timeout: 20_000 });
  await travada;
  const envio = ex.processOutboxRow((await linhaDaFila(c)) as never, ctx, NO_HORARIO, await depsFila());
  // O despachante faz o claim e fica esperando a trava da execução antes do gateway.
  for (let i = 0; i < 50 && (await statusDaLinha(c)).status !== "SENDING"; i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await statusDaLinha(c)).status, "SENDING");
  assert.equal(gw.chamadas, 0);
  soltar();
  assert.equal((await parada).motivo, "comprou");
  assert.equal(await envio, "CANCELED");
  assert.equal(gw.chamadas, 0, "nada enviado depois da parada");
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
  assert.deepEqual(await statusDaLinha(c), { status: "CANCELED", r: "comprou" });
});

test("despachante: compra durante a chamada ao gateway (linha marcada): a parada não faz commit antes do resultado; para depois", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const ordem: string[] = [];
  const { gw, ctx } = filaFalsa(async () => {
    // Entre o commit da marca e a resposta do gateway: compra e varredura (e uma volta do motor).
    await mudarEtapa(c, "VENDA", at(100));
    await ciclo(at(200));
    ordem.push(`gateway:${(await runDe(id)).status}`);
  });
  assert.equal(await ex.processOutboxRow((await linhaDaFila(c)) as never, ctx, NO_HORARIO, await depsFila()), "SENT");
  assert.equal(gw.chamadas, 1);
  assert.deepEqual(ordem, ["gateway:aguardando"], "nenhuma parada com commit antes da chamada ao gateway");
  assert.equal((await statusDaLinha(c)).status, "SENT");
  // O resultado voltou ao passo; a próxima conferência para.
  await ciclo(new Date(NO_HORARIO.getTime() + 1000));
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
  assert.equal(gw.chamadas, 1, "nada sai depois da parada");
});

test("despachante: envio cancelado na conferência devolve a vaga do chip", { skip }, async () => {
  await preparar();
  const c = await cenario();
  await naFila(c);
  const p = await db();
  const linha = await linhaDaFila(c);
  const vaga = async () =>
    (await p.$queryRaw<Array<{ n: number; prox: Date | null }>>`SELECT sent_today_count AS n, next_send_at AS prox FROM whatsapp_instances WHERE instance_key = ${linha.instanceKey}`)[0];
  const antes = await vaga();
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  const deps = await depsFila(async () => {
    assert.equal((await vaga()).n, (antes.n ?? 0) + 1, "a vaga foi reservada antes do claim");
    await mudarEtapa(c, "VENDA", at(100));
  });
  assert.equal(await ex.processOutboxRow(linha as never, ctx, NO_HORARIO, deps), "CANCELED");
  assert.equal(gw.chamadas, 0);
  const depois = await vaga();
  assert.equal(depois.n, antes.n ?? 0, "contador do dia volta");
  assert.ok(!depois.prox || depois.prox.getTime() <= NO_HORARIO.getTime(), "intervalo do chip liberado");
});

test("despachante atrasado com o aluguel vencido: a liberação não marca, nada vai ao gateway, a vaga volta; a parada cancela a linha e a nova tentativa não envia", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  const p = await db();
  const linha = await linhaDaFila(c);
  const vaga = async () =>
    (await p.$queryRaw<Array<{ n: number | null }>>`SELECT sent_today_count AS n FROM whatsapp_instances WHERE instance_key = ${linha.instanceKey}`)[0].n ?? 0;
  const antes = await vaga();
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  // Entre o claim e a liberação o despachante "dorme" além do aluguel: vence pelo relógio do banco.
  const deps = await depsFila(async () => {
    await p.$executeRaw`UPDATE whatsapp_outbox SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE client_id = ${c.cli.id}`;
  });
  assert.equal(await ex.processOutboxRow(linha as never, ctx, NO_HORARIO, deps), "SKIP_ALUGUEL");
  assert.equal(gw.chamadas, 0, "aluguel vencido: nada sai");
  assert.equal(await vaga(), antes, "vaga devolvida");
  const s1 = await statusDaLinha(c);
  assert.equal(s1.status, "SENDING");
  assert.notEqual(s1.r, "enviando ao provedor", "sem marca: não está em voo");
  // Compra: a parada não espera (nada em voo) e cancela a linha.
  await mudarEtapa(c, "VENDA", at(100));
  await ciclo(at(200));
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
  assert.equal((await statusDaLinha(c)).status, "CANCELED");
  // A linha relida pelo despachante (estado antigo) não ganha o claim: nada sai.
  assert.equal(await ex.processOutboxRow({ ...linha, status: "SENDING", attempts: linha.attempts + 1 } as never, ctx, NO_HORARIO, await depsFila()), "SKIP_CLAIM");
  assert.equal(gw.chamadas, 0);
});

test("despachante: marca com o aluguel valendo renova o aluguel pelo relógio do banco e o resultado grava com ele", { skip }, async () => {
  await preparar();
  const c = await cenario();
  await naFila(c);
  const p = await db();
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  let aluguel: Date | null = null;
  const { gw, ctx } = filaFalsa(async () => {
    const [l] = await p.$queryRaw<Array<{ a: Date; r: string | null; agora: Date }>>`SELECT next_attempt_at AS a, status_reason AS r, clock_timestamp() AS agora FROM whatsapp_outbox WHERE client_id = ${c.cli.id}`;
    assert.equal(l.r, "enviando ao provedor");
    aluguel = l.a;
    assert.ok(l.a.getTime() - l.agora.getTime() > 100_000, "aluguel renovado (2 min) a partir da marca");
  });
  assert.equal(await ex.processOutboxRow((await linhaDaFila(c)) as never, ctx, NO_HORARIO, await depsFila()), "SENT");
  assert.equal(gw.chamadas, 1);
  assert.ok(aluguel);
  assert.equal((await statusDaLinha(c)).status, "SENT");
});

test("varredura cobre execução esperando resposta (sem próxima data) e espera com data futura: compra para", { skip }, async () => {
  await preparar();
  const p = await db();
  const ids: string[] = [];
  for (const prox of [null, at(48 * H)]) {
    const c = await cenario();
    const id = await naFila(c);
    // O envio saiu e o passo fechou; a execução espera a pessoa (sem data) ou uma espera longa.
    await p.$executeRaw`UPDATE whatsapp_outbox SET status = 'SENT', sent_at = ${at(10)} WHERE client_id = ${c.cli.id}`;
    await p.$executeRaw`UPDATE automation_run_steps SET state = 'feito', outcome = 'feito' WHERE run_id = ${id}`;
    await p.$executeRaw`UPDATE automation_runs SET status = 'esperando', next_run_at = ${prox} WHERE id = ${id}`;
    await mudarEtapa(c, "VENDA", at(100));
    ids.push(id);
  }
  await ciclo(at(200));
  for (const id of ids) assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
});

test("releaseSlot: devolve o contador e só desfaz o intervalo se ainda for o da própria reserva", { skip }, async () => {
  await preparar();
  const c = await cenario();
  await naFila(c);
  const linha = await linhaDaFila(c);
  const p = await db();
  const { reserveSlot, releaseSlot } = await import("../modules/whatsapp/sendGate.js");
  const k = linha.instanceKey!;
  const ler = async () =>
    (await p.$queryRaw<Array<{ n: number | null; prox: Date | null }>>`SELECT sent_today_count AS n, next_send_at AS prox FROM whatsapp_instances WHERE instance_key = ${k}`)[0];
  const n0 = (await ler()).n ?? 0;
  const a = await reserveSlot(k, c.cli.id, NO_HORARIO);
  assert.ok(a.ok && a.nextSendAt);
  // Outra reserva no mesmo chip depois do intervalo de A grava o seu.
  const tB = new Date((a as { nextSendAt: Date }).nextSendAt.getTime() + 1000);
  const b = await reserveSlot(k, c.cli.id, tB);
  assert.ok(b.ok && b.nextSendAt);
  await releaseSlot(k, NO_HORARIO, (a as { nextSendAt: Date }).nextSendAt);
  const depois = await ler();
  assert.equal(depois.n, n0 + 1, "só a vaga de A volta");
  assert.equal(depois.prox?.getTime(), (b as { nextSendAt: Date }).nextSendAt.getTime(), "o intervalo de B fica");
  await releaseSlot(k, tB, (b as { nextSendAt: Date }).nextSendAt);
  const fim = await ler();
  assert.equal(fim.n, n0);
  assert.equal(fim.prox?.getTime(), tB.getTime(), "o intervalo da própria reserva volta");
});

test("ordem das travas: a volta do resultado espera a trava da execução antes do passo (sem impasse com a parada)", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  await mudarEtapa(c, "VENDA", at(100));
  const p = await db();
  const { conferirParada } = await import("../modules/automations/parada.js");
  const { reportarAutomacao } = await import("../modules/whatsapp/automationOutbox.js");
  const [{ chave }] = await p.$queryRaw<Array<{ chave: string }>>`SELECT idempotency_key AS chave FROM automation_run_steps WHERE run_id = ${id}`;
  let soltar!: () => void;
  const segura = new Promise<void>((r) => (soltar = r));
  let travou!: () => void;
  const travada = new Promise<void>((r) => (travou = r));
  const parada = p.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM automation_runs WHERE id = ${id} FOR UPDATE`;
    travou();
    await segura;
    return conferirParada(tx, id, c.cli.id, at(200));
  }, { timeout: 20_000 });
  await travada;
  const volta = reportarAutomacao({ sourceId: chave, clientId: c.cli.id }, "SENT", null, at(150), p);
  await new Promise((r) => setTimeout(r, 300));
  soltar();
  assert.equal((await parada).motivo, "comprou");
  assert.equal(await volta, false, "o passo já estava cancelado quando a volta pegou a trava");
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
  assert.deepEqual((await passos(id)).map((s) => s.state), ["cancelado"]);
});

test("despachante com a chave desligada: nada é conferido no envio (como antes)", { skip }, async () => {
  await preparar();
  const c = await cenario();
  await naFila(c);
  delete process.env.AUTOMATION_STOPS_ENABLED;
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { gw, ctx } = filaFalsa();
  const deps = await depsFila(async () => {
    await mudarEtapa(c, "VENDA", at(100));
  });
  assert.equal(await ex.processOutboxRow((await linhaDaFila(c)) as never, ctx, NO_HORARIO, deps), "SENT");
  assert.equal(gw.chamadas, 1);
});

test("varredura: lote pequeno anda por cursor e examina todas (a que comprou atrás de um lote cheio sem motivo para)", { skip }, async () => {
  await preparar();
  const { varrerParadas, reiniciarCursorParadas } = await import("../modules/automations/parada.js");
  const velhas: string[] = [];
  for (let i = 0; i < 3; i++) velhas.push(await naFila(await cenario()));
  const ultima = await cenario();
  const id = await naFila(ultima);
  const p = await db();
  // As sem motivo são as mais antigas: sem cursor, o lote de 2 pegaria sempre as mesmas.
  for (const [i, v] of velhas.entries()) await p.$executeRaw`UPDATE automation_runs SET updated_at = ${at(-10 * H + i)} WHERE id = ${v}`;
  await p.$executeRaw`UPDATE automation_runs SET updated_at = ${at(-H)} WHERE id = ${id}`;
  await mudarEtapa(ultima, "VENDA", at(100));
  reiniciarCursorParadas();
  let voltas = 0;
  while ((await runDe(id)).status !== "parada" && voltas < 20) {
    await varrerParadas(p, at(200), 2);
    voltas++;
  }
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
  for (const v of velhas) assert.equal((await runDe(v)).status, "aguardando");
  reiniciarCursorParadas();
});

test("D29: resposta dada num nó de botões fica isenta e não para depois, quando o fluxo anda; resposta nova para", { skip }, async () => {
  await preparar();
  const c = await cenario();
  const id = await naFila(c);
  const p = await db();
  await p.$executeRaw`UPDATE automation_flow_versions SET graph = jsonb_set(graph, '{nos}', (graph->'nos') || '[{"id":"b1","tipo":"botoes","sideEffect":"envio","texto":"Qual?","opcoes":["A","B"]}]'::jsonb)
    WHERE flow_id = ${c.flow}`;
  await p.$executeRaw`UPDATE automation_runs SET current_node_id = 'b1' WHERE id = ${id}`;
  await entrada(c.cli, c.conta, c.fone, at(100));
  await ciclo(at(150));
  assert.equal((await runDe(id)).status, "aguardando", "a resposta do botão não para");
  const [{ isenta }] = await p.$queryRaw<Array<{ isenta: string | null }>>`SELECT state->>'paradaIsentaAte' AS isenta FROM automation_runs WHERE id = ${id}`;
  assert.ok(isenta);
  // O fluxo anda para um nó que não espera resposta: a mesma mensagem não para.
  await p.$executeRaw`UPDATE automation_runs SET current_node_id = 'm1' WHERE id = ${id}`;
  await ciclo(at(200));
  assert.equal((await runDe(id)).status, "aguardando", "a mensagem isenta não para depois");
  assert.deepEqual((await filaWa(c.cli)).map((l) => l.status), ["PENDING"]);
  await entrada(c.cli, c.conta, c.fone, at(300));
  await ciclo(at(400));
  assert.deepEqual(await runDe(id), { status: "parada", reason: "a pessoa respondeu" });
});

test("telefone: dois leads do cliente com o mesmo telefone (ambíguo) e telefone curto não acham lead; nada para", { skip }, async () => {
  await preparar();
  const a = await cenario({ etapa: "VENDA" });
  const b = await cenario({ cli: a.cli, fone: a.fone, etapa: "NOVO" });
  const idB = await emitir(b, null);
  await (await db()).$executeRaw`UPDATE channel_contacts SET lead_ref = NULL WHERE id = ${b.contato}`;
  await ciclo(at(10));
  assert.equal((await runDe(idB)).status, "aguardando", "dois leads com o telefone: nenhum é o da execução");
  const curto = await cenario({ fone: "62987654", etapa: "VENDA", ultima: null });
  const idC = await emitir(curto, null);
  await ciclo(at(20));
  assert.notEqual((await runDe(idC)).reason, "comprou", "telefone com menos de 10 dígitos não casa");
});

test("telefone: lead com DDI explícito de outro país não casa com o contato brasileiro de mesmos dígitos locais", { skip }, async () => {
  await preparar();
  const a = await cenario({ semLead: true, fone: "5562987654321" });
  const id = await naFila(a, null);
  // Mesmos dígitos locais (62 98765-4321), mas DDI 62 explícito: outra pessoa.
  await (await db()).$executeRaw`INSERT INTO ads_leads (client_id, id, form_id, created_time, phone, stage, routing_state) VALUES (${a.cli.id}, ${`${f!.prefixo}-ld-ddi`}, 'form', ${at(-H)}, '+62987654321', 'VENDA', 'OWNED')`;
  await ciclo(at(100));
  assert.equal((await runDe(id)).status, "aguardando");
  // O mesmo lead gravado com DDI 55 explícito casa.
  await (await db()).$executeRaw`UPDATE ads_leads SET phone = '+55 62 98765-4321' WHERE id = ${`${f!.prefixo}-ld-ddi`}`;
  await ciclo(at(200));
  assert.deepEqual(await runDe(id), { status: "parada", reason: "comprou" });
});

test("telefone: com lead_ref explícito, outro lead do cliente com o mesmo telefone em VENDA não para", { skip }, async () => {
  await preparar();
  const a = await cenario({ etapa: "VENDA" });
  const b = await cenario({ cli: a.cli, fone: a.fone });
  const id = await naFila(b);
  await ciclo(at(200));
  assert.equal((await runDe(id)).status, "aguardando");
});
