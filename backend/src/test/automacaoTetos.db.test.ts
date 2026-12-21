/**
 * 4.6 (ao fim do arquivo): o simulador mostra o teto do fluxo e do chip, o usado hoje e se a próxima segura, só leitura.
 * 4.8 com banco: teto por dia do fluxo e do chip no motor do WhatsApp (AUTOMATION_DAILY_CAPS_ENABLED).
 * Concorrência (N reservas e N ciclos ao mesmo tempo não passam do teto), virada do dia de Brasília,
 * execução segurada sem passo nem linha e retomada no dia seguinte sem repetir, devolução da vaga.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/test/automacaoTetos.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";
import type { Grafo } from "../modules/automations/graph.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
// 20 transações em paralelo disputando a mesma linha: sob carga da máquina a espera pelo pool passa dos 10 s padrão.
process.env.DB_POOL_TIMEOUT ||= "120";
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
const teto = () => import("../modules/automations/tetoDiario.js");
const motor = () => import("../modules/automations/index.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const H = 3600_000;
const envAntes = {
  wa: process.env.AUTOMATIONS_WHATSAPP_ENABLED,
  caps: process.env.AUTOMATION_DAILY_CAPS_ENABLED,
  stops: process.env.AUTOMATION_STOPS_ENABLED,
};
const repor = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));

after(async () => {
  repor("AUTOMATIONS_WHATSAPP_ENABLED", envAntes.wa);
  repor("AUTOMATION_DAILY_CAPS_ENABLED", envAntes.caps);
  repor("AUTOMATION_STOPS_ENABLED", envAntes.stops);
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL, draft_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_instances WHERE instance_key LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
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

async function preparar(caps = true) {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  delete process.env.AUTOMATION_STOPS_ENABLED;
  if (caps) process.env.AUTOMATION_DAILY_CAPS_ENABLED = "1";
  else delete process.env.AUTOMATION_DAILY_CAPS_ENABLED;
  (await import("../boot/automationPorts.js")).registrarPortasAutomacao();
  await ligarMotor();
}

const G: Grafo = {
  schemaVersion: 1,
  id: "g-teto",
  gatilho: { tipo: "comentario", palavras: ["nunca"] },
  inicio: "m1",
  nos: [
    { id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Oi, vi seu cadastro" },
    { id: "f", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [{ de: "m1", rotulo: "proximo", para: "f" }],
};

type Cli = { id: string; organizationId: string };
type Cen = { cli: Cli; conta: string; chip: string; flow: string };

/** Cliente, conta do WhatsApp com chip (teto do chip) e fluxo no ar com uma mensagem. */
async function cenario(o: { tetoChip?: number; chip?: boolean } = {}): Promise<Cen> {
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const chip = `${f!.prefixo}-chip-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${chip}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'nenhum', 'chip')`;
  if (o.chip !== false) {
    await p.$executeRaw`INSERT INTO whatsapp_instances (id, client_id, name, instance_key, status, daily_send_cap, organization_id)
      VALUES (${`${f!.prefixo}-wi-${n}`}, ${cli.id}, 'chip', ${chip}, 'CONNECTED', ${o.tetoChip ?? 50}, ${cli.organizationId})`;
  }
  const flow = `${f!.prefixo}-fl-${n}`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(G)}::jsonb, 'h1', now() - interval '1 hour')`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  return { cli, conta, chip, flow };
}

async function gravarTeto(c: Cen, valor: number) {
  const { gravarTetoFluxo } = await teto();
  await gravarTetoFluxo(await db(), { organizationId: c.cli.organizationId, flowId: c.flow, teto: valor, agora: T0, por: "u-teste" });
}

/** Mensagem recebida gravada como a entrada 1.9/1 grava (abre a janela de 24 h do contato). */
async function entrada(c: Cen, fone: string, quando: Date) {
  const p = await db();
  const { acharOuCriarConversa, marcarEntrada } = await import("../modules/whatsapp/chatIdentity.js");
  const { contactKey } = await import("../utils/phone.js");
  const conv = await acharOuCriarConversa(p, { clientId: c.cli.id, numberId: c.conta, contactKey: contactKey(fone)! }, {
    phone: fone, contactName: "Contato", contactPhone: fone, chipKey: `chip-${c.conta}`, stage: "Atendimento",
    lastMessage: "", lastMessageTime: "", tags: [], at: quando,
  });
  await marcarEntrada(p, conv.id, quando);
}

/** Um contato novo com entrada recente e uma execução do fluxo para ele. */
async function execucao(c: Cen, ultima = new Date(T0.getTime() - H)): Promise<{ run: string; fone: string }> {
  const p = await db();
  const n = ++seq;
  const fone = `55629${String(70000000 + n).slice(-8)}`;
  const contato = `${f!.prefixo}-ct-${n}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at)
    VALUES (${contato}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, 'whatsapp', ${fone}, now())`;
  await entrada(c, fone, ultima);
  const { emitTrigger } = await motor();
  const key = `gatilho:${n}`;
  const r = await p.$transaction((tx) => emitTrigger(tx, {
    clientId: c.cli.id, organizationId: c.cli.organizationId, flowId: c.flow, channelAccountId: c.conta,
    channelContactId: contato, evento: { id: key, tipo: "tempo", em: T0 }, triggerKey: key, agora: T0,
  }));
  assert.ok(r.runId);
  return { run: r.runId!, fone };
}

async function ciclo(agora = T0) {
  const { runAutomationsOnce } = await motor();
  return runAutomationsOnce({ agora, db: await db() });
}

const contador = async (c: Cen) =>
  (await (await db()).$queryRaw<Array<{ value: { dia: string; n: number } }>>`
    SELECT value FROM app_settings WHERE organization_id = ${c.cli.organizationId} AND key = ${`automations.flow.count:${c.flow}`}`)[0]?.value ?? null;
const fila = async (c: Cen) =>
  (await db()).$queryRaw<Array<{ source_id: string; status: string }>>`SELECT source_id, status FROM whatsapp_outbox WHERE client_id = ${c.cli.id}`;
const runs = async (c: Cen) =>
  (await db()).$queryRaw<Array<{ id: string; status: string; reason: string | null; next_run_at: Date | null; passos: number }>>`
    SELECT r.id, r.status, r.reason, r.next_run_at, (SELECT count(*)::int FROM automation_run_steps s WHERE s.run_id = r.id) AS passos
    FROM automation_runs r WHERE r.client_id = ${c.cli.id} ORDER BY r.id`;

async function reservarEmParalelo(c: Cen, n: number, agora: Date) {
  const p = await db();
  const { reservarVagaFluxo } = await teto();
  return Promise.all(Array.from({ length: n }, () =>
    p.$transaction((tx) => reservarVagaFluxo(tx, { organizationId: c.cli.organizationId, flowId: c.flow, channelAccountId: c.conta, agora }))));
}

test("20 reservas em paralelo com teto 5 do fluxo: passam 5, o contador fica em 5", { skip }, async () => {
  const c = await cenario({ tetoChip: 50 });
  await gravarTeto(c, 5);
  const agora = new Date("2026-12-17T15:00:00Z");
  const r = await reservarEmParalelo(c, 20, agora);
  assert.equal(r.filter((x) => x.ok).length, 5);
  const { motivoTetoFluxo, retomadaDiaSeguinte } = await teto();
  for (const x of r.filter((y) => !y.ok)) assert.deepEqual(x, { ok: false, motivo: motivoTetoFluxo(5), ate: retomadaDiaSeguinte(agora) });
  assert.deepEqual(await contador(c), { dia: "2026-12-17", n: 5 });
});

test("teto do fluxo acima do chip: vale o do chip, também em paralelo; sem teto do fluxo, vale o do chip", { skip }, async () => {
  const c = await cenario({ tetoChip: 3 });
  await gravarTeto(c, 100);
  const agora = new Date("2026-12-17T15:00:00Z");
  assert.equal((await reservarEmParalelo(c, 12, agora)).filter((x) => x.ok).length, 3);
  const s = await cenario({ tetoChip: 2 });
  assert.equal((await reservarEmParalelo(s, 6, agora)).filter((x) => x.ok).length, 2);
  // Sem chip achado e sem teto do fluxo: não conta (o portão da fila decide).
  const semChip = await cenario({ chip: false });
  const r = await reservarEmParalelo(semChip, 3, agora);
  assert.ok(r.every((x) => x.ok && "semTeto" in x));
  assert.equal(await contador(semChip), null);
});

test("virada do dia de Brasília: zera às 03:00 UTC, 02:59 ainda é o dia anterior, relógio atrasado não volta o dia", { skip }, async () => {
  const c = await cenario({ tetoChip: 50 });
  await gravarTeto(c, 2);
  const noite = new Date("2026-12-18T02:59:00Z"); // 23:59 do dia 17 em Brasília
  assert.equal((await reservarEmParalelo(c, 4, noite)).filter((x) => x.ok).length, 2);
  assert.deepEqual(await contador(c), { dia: "2026-12-17", n: 2 });
  const madrugada = new Date("2026-12-18T03:00:00Z"); // 00:00 do dia 18
  const r = await reservarEmParalelo(c, 5, madrugada);
  assert.equal(r.filter((x) => x.ok).length, 2);
  assert.deepEqual(await contador(c), { dia: "2026-12-18", n: 2 });
  // Processo com relógio do dia 17 depois da virada: recusa, não zera o dia 18.
  const atrasado = await reservarEmParalelo(c, 1, new Date("2026-12-18T02:59:30Z"));
  assert.equal(atrasado[0].ok, false);
  assert.deepEqual(await contador(c), { dia: "2026-12-18", n: 2 });
});

test("chip que já bateu o teto de hoje segura, com o motivo do chip; chip de ontem não segura", { skip }, async () => {
  const c = await cenario({ tetoChip: 4 });
  const agora = new Date("2026-12-17T15:00:00Z");
  const { motivoTetoChip, diaBrt } = await teto();
  const p = await db();
  await p.$executeRaw`UPDATE whatsapp_instances SET sent_count_day = ${diaBrt(agora)}, sent_today_count = 4 WHERE instance_key = ${c.chip}`;
  const [r] = await reservarEmParalelo(c, 1, agora);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.motivo, motivoTetoChip(4));
  await p.$executeRaw`UPDATE whatsapp_instances SET sent_count_day = '2026-12-16' WHERE instance_key = ${c.chip}`;
  assert.equal((await reservarEmParalelo(c, 1, agora))[0].ok, true);
});

test("motor: teto 2 com 5 execuções grava 2 linhas; 3 esperam até 08:05 do dia seguinte sem passo; no dia seguinte saem mais 2, sem repetir", { skip }, async () => {
  await preparar();
  const c = await cenario({ tetoChip: 50 });
  await gravarTeto(c, 2);
  const ex = [];
  for (let i = 0; i < 5; i++) ex.push(await execucao(c));
  await ciclo(T0);
  const { motivoTetoFluxo, retomadaDiaSeguinte, diaBrt } = await teto();
  const amanha = retomadaDiaSeguinte(T0);
  let linhas = await fila(c);
  assert.equal(linhas.length, 2);
  let rs = await runs(c);
  assert.equal(rs.filter((r) => r.status === "aguardando" && r.passos === 1).length, 2);
  const seguradas = rs.filter((r) => r.status === "esperando");
  assert.equal(seguradas.length, 3);
  for (const r of seguradas) {
    assert.equal(r.reason, motivoTetoFluxo(2));
    assert.equal(r.next_run_at?.toISOString(), amanha.toISOString());
    assert.equal(r.passos, 0);
  }
  assert.deepEqual(await contador(c), { dia: diaBrt(T0), n: 2 });

  // Antes da hora nada muda; ciclo repetido não grava nada novo.
  await ciclo(new Date(amanha.getTime() - 60_000));
  assert.equal((await fila(c)).length, 2);

  // Dia seguinte: a pessoa escreveu de novo (janela de 24 h aberta); saem mais 2 e 1 continua esperando.
  for (const e of ex) await entrada(c, e.fone, new Date(amanha.getTime() - H));
  await ciclo(amanha);
  linhas = await fila(c);
  assert.equal(linhas.length, 4);
  assert.equal(new Set(linhas.map((l) => l.source_id)).size, 4);
  rs = await runs(c);
  assert.equal(rs.filter((r) => r.status === "aguardando" && r.passos === 1).length, 4);
  const resto = rs.filter((r) => r.status === "esperando");
  assert.equal(resto.length, 1);
  assert.equal(resto[0].passos, 0);
  assert.equal(resto[0].next_run_at?.toISOString(), retomadaDiaSeguinte(amanha).toISOString());
  assert.deepEqual(await contador(c), { dia: diaBrt(amanha), n: 2 });
  // Nenhuma execução tem mais de um passo de envio.
  assert.ok(rs.every((r) => r.passos <= 1));
});

test("motor: 3 ciclos em paralelo com 8 execuções e teto 3 gravam exatamente 3 linhas", { skip }, async () => {
  await preparar();
  const c = await cenario({ tetoChip: 50 });
  await gravarTeto(c, 3);
  for (let i = 0; i < 8; i++) await execucao(c);
  await Promise.all([ciclo(T0), ciclo(T0), ciclo(T0)]);
  // Execução que nenhum dos três alugou roda agora.
  await ciclo(T0);
  assert.equal((await fila(c)).length, 3);
  const rs = await runs(c);
  assert.equal(rs.filter((r) => r.passos === 1).length, 3);
  assert.equal(rs.filter((r) => r.status === "esperando" && r.passos === 0).length, 5);
  assert.equal((await contador(c))?.n, 3);
});

test("devolução: passo que falhou devolve 1 vaga uma vez; parada da 4.7 e cancelamento por contato devolvem a da linha cancelada", { skip }, async () => {
  await preparar();
  const c = await cenario({ tetoChip: 50 });
  await gravarTeto(c, 3);
  const ex = [await execucao(c), await execucao(c), await execucao(c)];
  await ciclo(T0);
  const linhas = await fila(c);
  assert.equal(linhas.length, 3);
  assert.equal((await contador(c))?.n, 3);
  const p = await db();
  const { reportStepOutcome } = await motor();

  // Falha (NOT_SENT/FAILED volta como "falhou"): 3 -> 2; repetir não devolve de novo.
  const k0 = linhas[0].source_id;
  assert.equal(await p.$transaction((tx) => reportStepOutcome(tx, k0, "falhou", T0, "não enviado: teste", c.cli.id)), true);
  assert.equal((await contador(c))?.n, 2);
  assert.equal(await p.$transaction((tx) => reportStepOutcome(tx, k0, "falhou", T0, "não enviado: teste", c.cli.id)), false);
  assert.equal((await contador(c))?.n, 2);

  // Parada (4.7): linha PENDING cancelada, 2 -> 1.
  const { pararExecucao } = await import("../modules/automations/parada.js");
  const [r1] = await p.$queryRaw<Array<{ run_id: string }>>`SELECT run_id FROM automation_run_steps WHERE idempotency_key = ${linhas[1].source_id}`;
  const parada = await p.$transaction((tx) => pararExecucao(tx, r1.run_id, c.cli.id, "comprou", T0));
  assert.equal(parada.fila, 1);
  assert.equal((await contador(c))?.n, 1);

  // Cancelamento por contato (IG.4a-c): 1 -> 0, nunca abaixo de zero.
  const { cancelOpenFor } = await import("../modules/automations/cancel.js");
  const k2 = linhas[2].source_id;
  const [l2] = await p.$queryRaw<Array<{ recipient: string }>>`SELECT recipient FROM whatsapp_outbox WHERE source_id = ${k2}`;
  await p.$transaction((tx) => cancelOpenFor(tx, { tipo: "contato", channelAccountId: c.conta, externalId: l2.recipient }, "pediu para sair", T0));
  assert.equal((await fila(c)).find((l) => l.source_id === k2)?.status, "CANCELED");
  assert.equal((await contador(c))?.n, 0);
  assert.ok(ex.length === 3);

  // Com a vaga devolvida, outra execução do mesmo dia passa.
  await execucao(c);
  await ciclo(T0);
  assert.equal((await fila(c)).length, 4);
  assert.equal((await contador(c))?.n, 1);
});

test("passo que reservou num dia e falhou no outro não mexe no contador novo", { skip }, async () => {
  await preparar();
  const c = await cenario({ tetoChip: 50 });
  await gravarTeto(c, 2);
  await execucao(c);
  await ciclo(T0);
  const [l] = await fila(c);
  const { retomadaDiaSeguinte, reservarVagaFluxo, diaBrt } = await teto();
  const amanha = retomadaDiaSeguinte(T0);
  const p = await db();
  await p.$transaction((tx) => reservarVagaFluxo(tx, { organizationId: c.cli.organizationId, flowId: c.flow, channelAccountId: c.conta, agora: amanha }));
  assert.deepEqual(await contador(c), { dia: diaBrt(amanha), n: 1 });
  const { reportStepOutcome } = await motor();
  await p.$transaction((tx) => reportStepOutcome(tx, l.source_id, "falhou", amanha, "não enviado: teste", c.cli.id));
  assert.deepEqual(await contador(c), { dia: diaBrt(amanha), n: 1 });
});

test("chave desligada: igual ao main (sem contador, ninguém segura, teto gravado ignorado)", { skip }, async () => {
  await preparar(false);
  const c = await cenario({ tetoChip: 50 });
  await gravarTeto(c, 1);
  for (let i = 0; i < 3; i++) await execucao(c);
  await ciclo(T0);
  assert.equal((await fila(c)).length, 3);
  assert.equal(await contador(c), null);
  const p = await db();
  const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM automation_run_steps WHERE client_id = ${c.cli.id} AND effect ? 'tetoFluxo'`;
  assert.equal(n, 0);
});

test("publicação: tetoDiario gravado em app_settings com a chave; ignorado sem ela", { skip }, async () => {
  const { publicarVersaoFluxo } = await motor();
  const c = await cenario({ tetoChip: 50 });
  const p = await db();
  const escopo = { organizationId: c.cli.organizationId, clientIds: null };
  const pub = (tetoDiario?: number) => publicarVersaoFluxo(p as never, { flowId: c.flow, grafo: G, actorUserId: "u-teste", agora: T0, scope: escopo as never, ...(tetoDiario ? { tetoDiario } : {}) });
  const cap = async () =>
    (await p.$queryRaw<Array<{ value: unknown }>>`SELECT value FROM app_settings WHERE organization_id = ${c.cli.organizationId} AND key = ${`automations.flow.cap:${c.flow}`}`)[0]?.value ?? null;
  delete process.env.AUTOMATION_DAILY_CAPS_ENABLED;
  const r0 = await pub(7);
  assert.equal(r0.ok, true, JSON.stringify(r0));
  assert.equal(await cap(), null);
  process.env.AUTOMATION_DAILY_CAPS_ENABLED = "1";
  const r1 = await pub(7);
  assert.equal(r1.ok && r1.tetoDiario, 7);
  assert.deepEqual(await cap(), { dailyCap: 7 });
});

// ---- 4.6: simulador mostra o teto, só leitura ----

async function simular46(c: Cen, agora: Date) {
  const p = await db();
  const { simularFluxo } = await import("../modules/automations/fluxoSimulacao.js");
  const r = await simularFluxo(p as never, { flowId: c.flow, actorUserId: "u-teste", texto: "nunca", agora, scope: { organizationId: c.cli.organizationId } });
  assert.equal(r.ok, true);
  return (r as { ok: true; resultado: import("../modules/automations/fluxoSimulacao.js").RelatoSimulacao }).resultado;
}

const estadoGravado = async (c: Cen) => {
  const p = await db();
  const [a] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM app_settings WHERE organization_id = ${c.cli.organizationId}`;
  const [i] = await p.$queryRaw<Array<{ sent: number | null }>>`SELECT sent_today_count AS sent FROM whatsapp_instances WHERE instance_key = ${c.chip}`;
  return { settings: a.n, chip: i?.sent ?? null, fila: (await fila(c)).length, contador: await contador(c) };
};

test("4.6: simulador mostra teto do fluxo, usado hoje e vaga restante, sem reservar nada", { skip }, async () => {
  process.env.AUTOMATION_DAILY_CAPS_ENABLED = "1";
  const c = await cenario({ tetoChip: 50 });
  await gravarTeto(c, 5);
  const agora = new Date("2026-12-17T15:00:00Z");
  await reservarEmParalelo(c, 2, agora);
  const antes = await estadoGravado(c);
  const r = await simular46(c, agora);
  assert.deepEqual(r.tetoEstimado && { f: r.tetoEstimado.tetoFluxo, c: r.tetoEstimado.tetoChip, e: r.tetoEstimado.tetoEfetivo, u: r.tetoEstimado.usadoFluxoHoje, r: r.tetoEstimado.restanteHoje, s: r.tetoEstimado.seguraProxima, m: r.tetoEstimado.motivo, v: r.tetoEstimado.voltaEm },
    { f: 5, c: 50, e: 5, u: 2, r: 3, s: false, m: null, v: null });
  assert.match(r.relato[r.relato.length - 1], /usou 2 de 5/);
  assert.deepEqual(await estadoGravado(c), antes, "o simulador não reserva vaga nem grava no contador, no chip ou na fila");
});

test("4.6: teto do fluxo cheio segura a próxima, com motivo e horário de volta; dia seguinte zera", { skip }, async () => {
  process.env.AUTOMATION_DAILY_CAPS_ENABLED = "1";
  const c = await cenario({ tetoChip: 50 });
  await gravarTeto(c, 2);
  const agora = new Date("2026-12-17T15:00:00Z");
  await reservarEmParalelo(c, 3, agora);
  const { motivoTetoFluxo, retomadaDiaSeguinte } = await teto();
  const antes = await estadoGravado(c);
  const r = await simular46(c, agora);
  assert.equal(r.tetoEstimado?.seguraProxima, true);
  assert.equal(r.tetoEstimado?.seguradoPor, "fluxo");
  assert.equal(r.tetoEstimado?.motivo, motivoTetoFluxo(2));
  assert.equal(r.tetoEstimado?.voltaEm, retomadaDiaSeguinte(agora).toISOString());
  assert.equal(r.tetoEstimado?.restanteHoje, 0);
  assert.deepEqual(await estadoGravado(c), antes);
  const amanha = await simular46(c, new Date("2026-12-18T15:00:00Z"));
  assert.equal(amanha.tetoEstimado?.usadoFluxoHoje, 0);
  assert.equal(amanha.tetoEstimado?.seguraProxima, false);
});

test("4.6: chip no teto de hoje segura mesmo com o fluxo folgado", { skip }, async () => {
  process.env.AUTOMATION_DAILY_CAPS_ENABLED = "1";
  const c = await cenario({ tetoChip: 4 });
  const agora = new Date("2026-12-17T15:00:00Z");
  const p = await db();
  await p.$executeRaw`UPDATE whatsapp_instances SET sent_today_count = 4, sent_count_day = '2026-12-17' WHERE instance_key = ${c.chip}`;
  const { motivoTetoChip } = await teto();
  const r = await simular46(c, agora);
  assert.equal(r.tetoEstimado?.seguradoPor, "chip");
  assert.equal(r.tetoEstimado?.usadoChipHoje, 4);
  assert.equal(r.tetoEstimado?.motivo, motivoTetoChip(4));
  assert.equal(r.tetoEstimado?.restanteHoje, 0);
});

test("4.6: chave desligada, a resposta do simulador não tem tetoEstimado", { skip }, async () => {
  delete process.env.AUTOMATION_DAILY_CAPS_ENABLED;
  const c = await cenario({ tetoChip: 4 });
  const r = await simular46(c, new Date("2026-12-17T15:00:00Z"));
  assert.equal("tetoEstimado" in r, false);
  assert.ok(!r.relato.some((l) => /limite|cabem/.test(l)));
});
