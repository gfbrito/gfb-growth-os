/**
 * Executor do motor com banco: chave, corrida, reinício, envio aguardando, freio, versão, clientes, gatilho, validade.
 * Linhas por SQL cru: o cliente Prisma gerado pode não ter as tabelas do motor.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/automations/executor.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { Grafo } from "./graph.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
const CHAVES = ["automations.run", "sends.all", "instagram.send"];
let sysCriada = false;
let seq = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const motor = () => import("./index.js");
const exe = () => import("./executor.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (ms: number) => new Date(T0.getTime() + ms);
const H = 3600_000;

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = ANY(${CHAVES})`;
  await limparExecucoes();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM automation_triggers WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL, draft_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

async function limparExecucoes() {
  if (f) await (await db()).$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${`${f.prefixo}%`}`;
}

// Execução de um teste não pode cair no ciclo do seguinte; chave volta a ligada só para quem pedir.
afterEach(async () => {
  if (!enabled) return;
  await limparExecucoes();
  await (await db()).$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = ANY(${CHAVES})`;
});

async function chave(key: string, desligado: boolean) {
  const p = await db();
  if (!sysCriada) {
    const [o] = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM organizations WHERE id = ${SYS}`;
    if (!o) {
      await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
      sysCriada = true;
    }
  }
  const value = JSON.stringify({ desligado, motivo: "teste", por: "teste", em: T0.toISOString() });
  await p.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES (${SYS}, ${key}, ${value}::jsonb, now())
    ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`;
}
const ligar = () => chave("automations.run", false);

const no = (n: Record<string, unknown>) => n;
function grafo(id: string, nos: Array<Record<string, unknown>>, arestas: Array<[string, string, string]>): Grafo {
  return {
    schemaVersion: 1,
    id,
    gatilho: { tipo: "comentario", palavras: ["quero"] },
    inicio: String(nos[0].id),
    nos: nos as unknown as Grafo["nos"],
    arestas: arestas.map(([de, rotulo, para]) => ({ de, rotulo, para })),
  };
}
const msg = (id: string, texto = id) => no({ id, tipo: "mensagem", sideEffect: "envio", texto });
const fim = no({ id: "f", tipo: "fim", sideEffect: "nenhum" });
const G_UM = grafo("g-um", [msg("m1"), fim], [["m1", "proximo", "f"]]);
const G_MEM = grafo(
  "g-mem",
  [msg("m1"), no({ id: "e1", tipo: "etiqueta", sideEffect: "contato", etiqueta: "lead", acao: "adicionar" }), msg("m2"), fim],
  [["m1", "proximo", "e1"], ["e1", "proximo", "m2"], ["m2", "proximo", "f"]],
);

type Cli = { id: string; organizationId: string };
type Cenario = { cli: Cli; conta: string; flow: string; versao: string };

async function cenario(g: Grafo, o: { status?: string; validFor?: number | null; cli?: Cli } = {}): Promise<Cenario> {
  const p = await db();
  const cli = o.cli ?? ((await f!.cliente()) as Cli);
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const flow = `${f!.prefixo}-fl-${n}`;
  const versao = `${flow}-v1`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'instagram', ${`ext-${conta}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', ${o.status ?? "no_ar"})`;
  await versaoNova(cli, flow, versao, 1, g);
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords, valid_for_seconds)
    VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, 'comentario', ARRAY['quero'], ${o.validFor ?? null}::int)`;
  return { cli, conta, flow, versao };
}

async function versaoNova(cli: Cli, flow: string, id: string, v: number, g: Grafo) {
  const p = await db();
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${id}, ${flow}, ${cli.id}, ${cli.organizationId}, ${v}, 1, ${JSON.stringify(g)}::jsonb, ${`h${v}`}, now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${id} WHERE id = ${flow}`;
}

async function contato(c: Cenario, extra: { takeover?: Date } = {}): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ct-${++seq}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, human_takeover_until)
    VALUES (${id}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, 'instagram', ${`igsid-${id}`}, ${extra.takeover ?? null}::timestamptz)`;
  return id;
}

async function emitir(c: Cenario, o: { contato?: string; key?: string; em?: Date; agora?: Date; texto?: string } = {}) {
  const p = await db();
  const { emitTrigger } = await motor();
  const ct = o.contato ?? (await contato(c));
  return p.$transaction((tx) =>
    emitTrigger(tx, {
      clientId: c.cli.id,
      organizationId: c.cli.organizationId,
      flowId: c.flow,
      channelAccountId: c.conta,
      channelContactId: ct,
      evento: { id: `ev-${++seq}`, tipo: "comentario", texto: o.texto ?? "quero!", em: o.em ?? T0 },
      triggerKey: o.key ?? `tk-${seq}`,
      agora: o.agora ?? T0,
    }),
  );
}

async function ciclo(agora = T0, extra: Record<string, unknown> = {}) {
  const { runAutomationsOnce } = await motor();
  return runAutomationsOnce({ agora, db: await db(), ...extra });
}

type Run = { id: string; status: string; attempts: number; locked_until: Date | null; lock_owner: string | null; reason: string | null; last_error: string | null; next_run_at: Date | null; current_node_id: string | null };
async function run(id: string): Promise<Run> {
  const [r] = await (await db()).$queryRaw<Run[]>`
    SELECT id, status, attempts, locked_until, lock_owner, reason, last_error, next_run_at, current_node_id FROM automation_runs WHERE id = ${id}`;
  return r;
}
type Step = { node_id: string; passagem: number; state: string; idempotency_key: string; client_id: string; effect: { tipo: string } };
async function passos(runId: string): Promise<Step[]> {
  return (await db()).$queryRaw<Step[]>`
    SELECT node_id, passagem, state, idempotency_key, client_id, effect FROM automation_run_steps WHERE run_id = ${runId} ORDER BY id`;
}
async function relatar(key: string, outcome: "feito" | "falhou", agora = T0) {
  const p = await db();
  const { reportStepOutcome } = await motor();
  return p.$transaction((tx) => reportStepOutcome(tx, key, outcome, agora));
}

test("chave ausente: zero aluguéis e execução intacta; apagar a chave bloqueia o ciclo seguinte", { skip }, async () => {
  const c = await cenario(G_UM);
  const { runId } = await emitir(c);
  assert.deepEqual(await ciclo(), { bloqueado: "automations.run" });
  const r = await run(runId!);
  assert.equal(r.status, "nova");
  assert.equal(r.attempts, 0);
  assert.equal(r.lock_owner, null);

  await chave("automations.run", true);
  assert.deepEqual(await ciclo(), { bloqueado: "automations.run" });

  await ligar();
  const res = await ciclo();
  assert.ok(!("bloqueado" in res));
  assert.equal((await run(runId!)).status, "aguardando");

  const { runId: outro } = await emitir(c);
  await (await db()).$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  assert.deepEqual(await ciclo(), { bloqueado: "automations.run" });
  assert.equal((await run(outro!)).status, "nova");
});

test("corrida: dois ciclos ao mesmo tempo sobre 30 execuções, nenhuma processada duas vezes", { skip }, async () => {
  await ligar();
  const c = await cenario(G_UM);
  const ids: string[] = [];
  for (let i = 0; i < 30; i++) ids.push((await emitir(c)).runId!);
  const [a, b] = await Promise.all([ciclo(T0, { dono: "A", lote: 20 }), ciclo(T0, { dono: "B", lote: 20 })]);
  assert.ok(!("bloqueado" in a) && !("bloqueado" in b));
  assert.equal(a.alugadas + b.alugadas, 30);
  assert.equal(a.passos + b.passos, 30);
  const p = await db();
  const rows = await p.$queryRaw<Array<{ run_id: string; n: number }>>`
    SELECT run_id, count(*)::int AS n FROM automation_run_steps WHERE run_id = ANY(${ids}) GROUP BY run_id`;
  assert.equal(rows.length, 30);
  assert.ok(rows.every((r) => r.n === 1));
  const [k] = await p.$queryRaw<Array<{ total: number; distintas: number }>>`
    SELECT count(*)::int AS total, count(DISTINCT idempotency_key)::int AS distintas FROM automation_run_steps WHERE run_id = ANY(${ids})`;
  assert.deepEqual(k, { total: 30, distintas: 30 });
});

test("reinício no meio do passo: nada gravado; com o aluguel vencido o passo sai uma vez", { skip }, async () => {
  await ligar();
  const c = await cenario(G_UM);
  const { runId } = await emitir(c);
  const res = await ciclo(T0, {
    antesDoCommit: async () => {
      throw new Error("queda com dado pessoal 5511999999999");
    },
  });
  assert.ok(!("bloqueado" in res));
  assert.equal(res.falhas, 1);
  assert.equal((await passos(runId!)).length, 0);
  const r = await run(runId!);
  assert.equal(r.status, "nova");
  assert.equal(r.attempts, 1);
  assert.ok(r.last_error && !r.last_error.includes("5511"), "erro sem dado pessoal");

  // Queda sem chance de soltar: só o aluguel vence.
  const { alugar, ALUGUEL_MS } = await exe();
  const t1 = at(10 * 60_000);
  assert.equal((await alugar(await db(), t1, "morto")).filter((x) => x.id === runId).length, 1);
  const durante = await ciclo(at(10 * 60_000 + 1000));
  assert.ok(!("bloqueado" in durante) && durante.alugadas === 0);

  const depois = await ciclo(new Date(t1.getTime() + ALUGUEL_MS));
  assert.ok(!("bloqueado" in depois) && depois.passos === 1);
  assert.equal((await passos(runId!)).length, 1);
  assert.equal((await run(runId!)).attempts, 0);
});

test("mensagem, etiqueta, mensagem: um envio aguardando por vez, chaves diferentes, sem repetir a passagem", { skip }, async () => {
  await ligar();
  const c = await cenario(G_MEM);
  const { runId } = await emitir(c);
  const acordou: number[] = [];
  const wake = () => acordou.push(1);

  await ciclo(T0, { wake });
  let s = await passos(runId!);
  assert.deepEqual(s.map((x) => `${x.effect.tipo}:${x.node_id}:${x.state}`), ["enviar:m1:aguardando"]);
  assert.equal((await run(runId!)).status, "aguardando");
  assert.equal(acordou.length, 1);
  const parado = await ciclo(at(1000));
  assert.ok(!("bloqueado" in parado) && parado.alugadas === 0, "aguardando não é alugada");

  assert.equal(await relatar(s[0].idempotency_key, "feito"), true);
  assert.equal(await relatar(s[0].idempotency_key, "feito"), false, "passo já final");
  assert.equal(await relatar("nao-existe", "feito"), false);
  const p = await db();
  const [antes] = await p.$queryRaw<Array<{ state: unknown; status: string }>>`SELECT state, status FROM automation_runs WHERE id = ${runId}`;

  await ciclo(at(2000), { wake });
  s = await passos(runId!);
  assert.deepEqual(s.map((x) => `${x.effect.tipo}:${x.node_id}:${x.state}`), [
    "enviar:m1:feito",
    "etiqueta:e1:feito",
    "enviar:m2:aguardando",
  ]);
  assert.equal(new Set(s.map((x) => x.idempotency_key)).size, 3);

  // Nova tentativa da mesma passagem (estado de antes): ON CONFLICT, nada duplica.
  await relatar(s[2].idempotency_key, "feito");
  await p.$executeRaw`UPDATE automation_runs SET state = ${JSON.stringify(antes.state)}::jsonb, status = ${antes.status}, next_run_at = ${T0} WHERE id = ${runId}`;
  await ciclo(at(3000));
  assert.equal((await passos(runId!)).length, 3);

  await ciclo(at(4000));
  assert.equal((await run(runId!)).status, "concluida");
  assert.equal((await passos(runId!)).length, 3);
});

test("freio: chave geral, chave do canal, cliente pausado ou pessoa com atendente seguram sem passo", { skip }, async () => {
  await ligar();
  const { SEGURA_MS } = await exe();
  const p = await db();
  const casos: Array<[string, (c: Cenario) => Promise<void>, (c: Cenario) => Promise<void>]> = [
    ["sends.all", () => chave("sends.all", true), () => chave("sends.all", false)],
    ["instagram.send", () => chave("instagram.send", true), () => chave("instagram.send", false)],
    [
      "cliente pausado",
      async (c) => void (await p.$executeRaw`UPDATE clients SET whatsapp_sends_paused_at = now() WHERE id = ${c.cli.id}`),
      async (c) => void (await p.$executeRaw`UPDATE clients SET whatsapp_sends_paused_at = NULL WHERE id = ${c.cli.id}`),
    ],
  ];
  let t = 0;
  for (const [nome, segura, solta] of casos) {
    const c = await cenario(G_UM);
    const { runId } = await emitir(c, { agora: at(t) });
    await segura(c);
    const r1 = await ciclo(at(t));
    assert.ok(!("bloqueado" in r1) && r1.seguradas === 1 && r1.passos === 0, nome);
    const r = await run(runId!);
    assert.equal(r.status, "esperando", nome);
    assert.match(r.reason ?? "", /^segurada: /, nome);
    assert.equal(r.next_run_at?.getTime(), at(t + SEGURA_MS).getTime(), nome);
    assert.equal((await passos(runId!)).length, 0, nome);
    await solta(c);
    await ciclo(at(t + SEGURA_MS));
    await ciclo(at(t + SEGURA_MS + 1000));
    assert.equal((await passos(runId!)).length, 1, nome);
    t += SEGURA_MS + 2000;
  }

  const c = await cenario(G_UM);
  const ct = await contato(c, { takeover: at(t + H) });
  const { runId } = await emitir(c, { contato: ct, agora: at(t) });
  const r1 = await ciclo(at(t));
  assert.ok(!("bloqueado" in r1) && r1.seguradas === 1);
  assert.equal((await run(runId!)).next_run_at?.getTime(), at(t + H).getTime());
  await ciclo(at(t + H));
  assert.equal((await passos(runId!)).length, 1);
});

test("fluxo republicado com execução em andamento: a execução segue a versão em que entrou", { skip }, async () => {
  await ligar();
  const v1 = grafo("g-v1", [msg("m1"), msg("v1b"), fim], [["m1", "proximo", "v1b"], ["v1b", "proximo", "f"]]);
  const v2 = grafo("g-v2", [msg("m1"), msg("v2b"), fim], [["m1", "proximo", "v2b"], ["v2b", "proximo", "f"]]);
  const c = await cenario(v1);
  const { runId } = await emitir(c);
  await ciclo();
  await versaoNova(c.cli, c.flow, `${c.flow}-v2`, 2, v2);
  const [s] = await passos(runId!);
  await relatar(s.idempotency_key, "feito");
  await ciclo(at(1000));
  assert.deepEqual((await passos(runId!)).map((x) => x.node_id), ["m1", "v1b"]);
  // Execução nova entra na versão 2.
  const { runId: nova } = await emitir(c);
  const [r] = await (await db()).$queryRaw<Array<{ flow_version_id: string }>>`SELECT flow_version_id FROM automation_runs WHERE id = ${nova}`;
  assert.equal(r.flow_version_id, `${c.flow}-v2`);
});

test("dois clientes com fluxos iguais: os passos de A só têm cliente e conta de A", { skip }, async () => {
  await ligar();
  const a = await cenario(G_UM);
  const b = await cenario(G_UM);
  const ra = (await emitir(a)).runId!;
  const rb = (await emitir(b)).runId!;
  await ciclo();
  const p = await db();
  const rows = await p.$queryRaw<Array<{ run_id: string; client_id: string; conta: string }>>`
    SELECT s.run_id, s.client_id, r.channel_account_id AS conta
    FROM automation_run_steps s JOIN automation_runs r ON r.id = s.run_id WHERE s.run_id = ANY(${[ra, rb]})`;
  assert.equal(rows.length, 2);
  for (const r of rows) {
    const dono = r.run_id === ra ? a : b;
    assert.equal(r.client_id, dono.cli.id);
    assert.equal(r.conta, dono.conta);
  }
  assert.notEqual(a.cli.id, b.cli.id);
});

test("emitTrigger: mesma trigger_key reprocessada 25 h depois não cria; rascunho não cria", { skip }, async () => {
  const c = await cenario(G_UM);
  const ct = await contato(c);
  const r1 = await emitir(c, { contato: ct, key: "item-1" });
  assert.equal(r1.criada, true);
  await (await db()).$executeRaw`UPDATE automation_runs SET status = 'concluida', finished_at = ${T0} WHERE id = ${r1.runId}`;
  const r2 = await emitir(c, { contato: ct, key: "item-1", agora: at(25 * H) });
  assert.deepEqual(r2, { criada: false });
  // Outra chave com execução aberta para o mesmo contato também não cria.
  const r3 = await emitir(c, { contato: ct, key: "item-2" });
  assert.equal(r3.criada, true);
  assert.deepEqual(await emitir(c, { contato: ct, key: "item-3" }), { criada: false });

  const rasc = await cenario(G_UM, { status: "rascunho" });
  assert.deepEqual(await emitir(rasc), { criada: false });
  const [n] = await (await db()).$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_runs WHERE flow_id = ${rasc.flow}`;
  assert.equal(n.n, 0);
});

test("cancelada enquanto alugada: o executor não grava passo e solta a linha", { skip }, async () => {
  await ligar();
  const c = await cenario(G_UM);
  const { runId } = await emitir(c);
  const { alugar, rodarPasso } = await exe();
  const p = await db();
  const alugadas = await alugar(p, T0, "dono-x");
  assert.ok(alugadas.some((x) => x.id === runId));
  await p.$executeRaw`UPDATE automation_runs SET status = 'cancelada' WHERE id = ${runId}`;
  const res = await rodarPasso(p, runId!, T0, "dono-x");
  assert.equal(res.tipo, "solta");
  assert.equal((await passos(runId!)).length, 0);
  const r = await run(runId!);
  assert.equal(r.status, "cancelada");
  assert.equal(r.lock_owner, null);
});

test("validade: evento fora do valid_for_seconds vira parada expirado, sem passo", { skip }, async () => {
  await ligar();
  const c = await cenario(G_UM, { validFor: 60 });
  const { runId } = await emitir(c, { em: at(-120_000) });
  const { runId: dentro } = await emitir(c, { em: at(-30_000) });
  const res = await ciclo();
  assert.ok(!("bloqueado" in res) && res.expiradas === 1);
  const r = await run(runId!);
  assert.equal(r.status, "parada");
  assert.equal(r.reason, "expirado");
  assert.equal((await passos(runId!)).length, 0);
  assert.equal((await passos(dentro!)).length, 1);
});
