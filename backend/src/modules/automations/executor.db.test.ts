/**
 * Executor do motor com banco: chave, corrida, reinício, envio aguardando, freio, versão, clientes, gatilho, validade,
 * teto de passos, laço, descadastro, tentativas, janela de 24 h.
 * Linhas por SQL cru: o cliente Prisma gerado pode não ter as tabelas do motor.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/automations/executor.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac, hkdfSync, randomUUID } from "node:crypto";
import { parseEncryptionKey } from "../../utils/crypto.js";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { Grafo } from "./graph.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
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
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like} OR id LIKE ${like}`;
  // A tabela não deixa apagar: o gatilho fica desligado só dentro desta transação.
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE client_id LIKE ${like}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

async function limparExecucoes() {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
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
type Cenario = { cli: Cli; conta: string; flow: string; versao: string; channel?: "instagram" | "whatsapp" };

async function cenario(g: Grafo, o: { status?: string; validFor?: number | null; cli?: Cli; channel?: "instagram" | "whatsapp" } = {}): Promise<Cenario> {
  const p = await db();
  const cli = o.cli ?? ((await f!.cliente()) as Cli);
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const flow = `${f!.prefixo}-fl-${n}`;
  const versao = `${flow}-v1`;
  const channel = o.channel ?? "instagram";
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, ${channel}, ${`ext-${conta}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', ${o.status ?? "no_ar"})`;
  await versaoNova(cli, flow, versao, 1, g);
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords, valid_for_seconds)
    VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, 'comentario', ARRAY['quero'], ${o.validFor ?? null}::int)`;
  return { cli, conta, flow, versao, channel };
}

async function versaoNova(cli: Cli, flow: string, id: string, v: number, g: Grafo) {
  const p = await db();
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${id}, ${flow}, ${cli.id}, ${cli.organizationId}, ${v}, 1, ${JSON.stringify(g)}::jsonb, ${`h${v}`}, now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${id} WHERE id = ${flow}`;
}

async function contato(c: Cenario, extra: { takeover?: Date; ultima?: Date; nome?: string; username?: string } = {}): Promise<string> {
  const p = await db();
  const id = `${f!.prefixo}-ct-${++seq}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, human_takeover_until, last_inbound_at, display_name, username)
    VALUES (${id}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, ${c.channel ?? "instagram"}, ${`igsid-${id}`}, ${extra.takeover ?? null}::timestamptz, ${extra.ultima ?? T0}::timestamptz,
      ${extra.nome ?? null}, ${extra.username ?? null})`;
  return id;
}

/**
 * Supressão pending_review por SQL cru: automations/ não importa channels/suppressions.js (imports.test.ts).
 * Hash igual ao de suppressions.ts; se divergir, o teste de descadastro fica vermelho.
 */
async function descadastrar(cli: Cli, igsid: string): Promise<string> {
  const master = parseEncryptionKey(process.env.APP_ENCRYPTION_KEY!)!;
  const k = Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), "growthos:contact-suppression", 32));
  const hash = createHmac("sha256", k).update(`instagram:${igsid}`, "utf8").digest("hex");
  const id = randomUUID();
  await (await db()).$executeRaw`INSERT INTO contact_suppressions (id, channel, scope, organization_id, client_id, contact_hash, origin)
    VALUES (${id}, 'instagram', 'client', ${cli.organizationId}, ${cli.id}, ${hash}, 'mensagem')`;
  return id;
}

async function emitir(c: Cenario, o: { contato?: string; key?: string; eventoId?: string; em?: Date; agora?: Date; texto?: string } = {}) {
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
      evento: { id: o.eventoId ?? `ev-${++seq}`, tipo: "comentario", texto: o.texto ?? "quero!", em: o.em ?? T0 },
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

test("4.11: histórico WhatsApp lê janela, modelo e passo pulado dos dados gravados", { skip }, async () => {
  const c = await cenario(grafo("hist", [fim], []), { channel: "whatsapp" });
  const contactId = await contato(c);
  const p = await db();
  const runId = `${f!.prefixo}-history-run`;
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, mode, status, created_at, updated_at)
    VALUES (${runId}, ${c.cli.id}, ${c.cli.organizationId}, ${c.flow}, ${c.versao}, ${c.conta}, ${contactId}, 'real', 'concluida', ${T0}, ${T0})`;
  const efeitos = [
    { tipo: "enviar", texto: "Oi" },
    { tipo: "enviar", texto: 'Modelo "pedido_saiu" (pt_BR)', modelo: { nome: "pedido_saiu", idioma: "pt_BR", valores: ["Ana"] } },
    { tipo: "pular", motivo: "janela de 24 h fechada e o passo não tem modelo aprovado" },
    { tipo: "enviar", texto: "Modelo pedido_saiu", modelo: { nome: "pedido_saiu", idioma: "pt_BR" } },
    { tipo: "enviar", texto: "Modelo pedido_saiu", modelo: { nome: "pedido_saiu", idioma: "pt_BR" } },
  ];
  for (let i = 0; i < efeitos.length; i++) {
    await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, effect, simulated, outcome, done_at, created_at, updated_at)
      VALUES (${runId}, ${c.cli.id}, ${c.cli.organizationId}, ${`node${i}`}, 1, ${`${runId}-step-${i}`}, ${i === 3 ? "falhou" : i === 4 ? "aguardando" : "feito"}, ${JSON.stringify(efeitos[i])}::jsonb, false, ${i === 2 ? `pulado: ${efeitos[i]!.tipo === "pular" ? efeitos[i]!.motivo : ""}` : i === 3 ? "modelo não saiu: modelo não saiu: provedor recusou" : null}, ${T0}, ${T0}, ${T0})`;
  }
  await p.$executeRaw`UPDATE automation_runs SET reason = 'provedor recusou' WHERE id = ${runId}`;
  const anterior = process.env.AUTOMATION_WHATSAPP_HISTORY_ENABLED;
  process.env.AUTOMATION_WHATSAPP_HISTORY_ENABLED = "1";
  try {
    const { historicoDoContato } = await import("./leituraUi.js");
    const h = await historicoDoContato(p as never, { organizationId: c.cli.organizationId, clientIds: [c.cli.id] }, c.cli.id, contactId);
    assert.deepEqual(h?.itens[0]?.passos.map((s) => s.whatsapp), [
      { janela: "aberta", modelo: null, idioma: null, motivo: null },
      { janela: "modelo", modelo: "pedido_saiu", idioma: "pt_BR", motivo: null },
      { janela: "fechada", modelo: null, idioma: null, motivo: "janela de 24 h fechada e o passo não tem modelo aprovado" },
      { janela: "modelo", modelo: "pedido_saiu", idioma: "pt_BR", motivo: "provedor recusou" },
      { janela: "modelo", modelo: "pedido_saiu", idioma: "pt_BR", motivo: null },
    ]);
    assert.equal(await historicoDoContato(p as never, { organizationId: `${c.cli.organizationId}-outro`, clientIds: [c.cli.id] }, c.cli.id, contactId), null);
    assert.equal(await historicoDoContato(p as never, { organizationId: c.cli.organizationId, clientIds: [`${c.cli.id}-outro`] }, c.cli.id, contactId), null);
    delete process.env.AUTOMATION_WHATSAPP_HISTORY_ENABLED;
    const semFlag = await historicoDoContato(p as never, { organizationId: c.cli.organizationId, clientIds: [c.cli.id] }, c.cli.id, contactId);
    assert.ok(semFlag?.itens[0]?.passos.every((s) => !("whatsapp" in s)));
    process.env.AUTOMATION_WHATSAPP_HISTORY_ENABLED = "1";
    const ig = await cenario(grafo("hist-ig", [fim], []), { cli: c.cli });
    const igContact = await contato(ig);
    const igRunId = `${f!.prefixo}-history-ig-run`;
    await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, mode, status, created_at, updated_at)
      VALUES (${igRunId}, ${ig.cli.id}, ${ig.cli.organizationId}, ${ig.flow}, ${ig.versao}, ${ig.conta}, ${igContact}, 'real', 'concluida', ${T0}, ${T0})`;
    await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, effect, simulated, created_at, updated_at)
      VALUES (${igRunId}, ${ig.cli.id}, ${ig.cli.organizationId}, 'wait', 1, ${`${igRunId}-step`}, 'feito', ${JSON.stringify({ tipo: "espera", segundos: 5 })}::jsonb, false, ${T0}, ${T0})`;
    const igHistory = await historicoDoContato(p as never, { organizationId: ig.cli.organizationId, clientIds: [ig.cli.id] }, ig.cli.id, igContact);
    assert.ok(igHistory?.itens[0]?.passos.every((s) => !("whatsapp" in s)));
  } finally {
    if (anterior === undefined) delete process.env.AUTOMATION_WHATSAPP_HISTORY_ENABLED;
    else process.env.AUTOMATION_WHATSAPP_HISTORY_ENABLED = anterior;
  }
});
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
  const outbox = await p.$queryRaw<Array<{ source_id: string; comment_id: string | null }>>`SELECT source_id, comment_id FROM instagram_outbox WHERE source_id IN (${s[0].idempotency_key}, ${s[2].idempotency_key})`;
  assert.ok(outbox.find((x) => x.source_id === s[0].idempotency_key)?.comment_id);
  assert.equal(outbox.find((x) => x.source_id === s[2].idempotency_key)?.comment_id, null);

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

const etiqueta = (id: string) => no({ id, tipo: "etiqueta", sideEffect: "contato", etiqueta: id, acao: "adicionar" });
async function aguardandoDe(runId: string) {
  return (await passos(runId)).filter((x) => x.state === "aguardando");
}

test("teto de 20: o 1º ciclo deixa esperando para já, o 2º termina; 25 passos, chaves únicas", { skip }, async () => {
  await ligar();
  const ids = Array.from({ length: 25 }, (_, i) => `e${i}`);
  const g = grafo("g-fila", [...ids.map(etiqueta), fim], ids.map((id, i): [string, string, string] => [id, "proximo", ids[i + 1] ?? "f"]));
  const c = await cenario(g);
  const { runId } = await emitir(c);
  const r1 = await ciclo();
  assert.ok(!("bloqueado" in r1));
  assert.equal(r1.passos, 20);
  assert.equal(r1.continuadas, 1);
  const r = await run(runId!);
  assert.equal(r.status, "esperando");
  assert.equal(r.reason, "passos seguidos demais");
  assert.equal(r.next_run_at?.getTime(), T0.getTime());
  assert.equal(r.lock_owner, null);
  const r2 = await ciclo();
  assert.ok(!("bloqueado" in r2) && r2.passos === 5 && r2.concluidas === 1);
  assert.equal((await run(runId!)).status, "concluida");
  const s = await passos(runId!);
  assert.deepEqual(s.map((x) => x.node_id), ids);
  assert.equal(new Set(s.map((x) => x.idempotency_key)).size, 25);
});

test("laço com envio: passagens 1, 2 e 3; a 4ª entrada para sem passo; repetir não duplica", { skip }, async () => {
  await ligar();
  const g = grafo("g-laco", [msg("m1"), etiqueta("e1")], [["m1", "proximo", "e1"], ["e1", "proximo", "m1"]]);
  const c = await cenario(g);
  const { runId } = await emitir(c);
  const p = await db();
  let antes: { state: unknown } | undefined;
  for (let i = 0; i < 3; i++) {
    await ciclo(at(i * 1000));
    const [a] = await aguardandoDe(runId!);
    assert.ok(a, `envio ${i + 1}`);
    await relatar(a.idempotency_key, "feito", at(i * 1000));
    if (i === 0) [antes] = await p.$queryRaw<Array<{ state: unknown }>>`SELECT state FROM automation_runs WHERE id = ${runId}`;
  }
  const fim4 = await ciclo(at(3000));
  assert.ok(!("bloqueado" in fim4) && fim4.paradas === 1);
  const r = await run(runId!);
  assert.equal(r.status, "parada");
  assert.equal(r.reason, "limite de 3 passagens");
  const s = await passos(runId!);
  const envios = s.filter((x) => x.effect.tipo === "enviar");
  assert.deepEqual(envios.map((x) => x.passagem), [1, 2, 3]);
  assert.equal(new Set(s.map((x) => x.idempotency_key)).size, 6);
  assert.equal(s.length, 6);

  // Nova tentativa a partir da passagem 1: ON CONFLICT, nada duplica.
  await p.$executeRaw`UPDATE automation_runs SET state = ${JSON.stringify(antes!.state)}::jsonb, status = 'esperando', next_run_at = ${at(4000)}, finished_at = NULL WHERE id = ${runId}`;
  for (let i = 0; i < 4; i++) await ciclo(at(4000 + i * 1000));
  assert.equal((await passos(runId!)).length, 6);
});

test("laço sem envio: para na mesma vez com limite de 3 passagens e 6 passos", { skip }, async () => {
  await ligar();
  const g = grafo("g-laco2", [etiqueta("e1"), etiqueta("e2")], [["e1", "proximo", "e2"], ["e2", "proximo", "e1"]]);
  const c = await cenario(g);
  const { runId } = await emitir(c);
  const r1 = await ciclo();
  assert.ok(!("bloqueado" in r1) && r1.paradas === 1 && r1.passos === 6);
  const r = await run(runId!);
  assert.equal(r.status, "parada");
  assert.equal(r.reason, "limite de 3 passagens");
});

test("descadastro entre dois envios: o 2º ciclo para com saída; revogada ou de outro cliente não segura", { skip }, async () => {
  await ligar();
  const p = await db();
  const casos: Array<[string, (c: Cenario, igsid: string) => Promise<void>, boolean]> = [
    ["ativa", async (c, igsid) => void (await descadastrar(c.cli, igsid)), true],
    [
      "revogada",
      async (c, igsid) => {
        const id = await descadastrar(c.cli, igsid);
        await p.$executeRaw`UPDATE contact_suppressions SET revoked_at = now(), revoked_by_user_id = 'dono', revoked_reason = 'engano', updated_at = now() WHERE id = ${id}`;
      },
      false,
    ],
    ["outro cliente", async (_c, igsid) => void (await descadastrar((await f!.cliente()) as Cli, igsid)), false],
  ];
  for (const [nome, segura, para] of casos) {
    const c = await cenario(G_MEM);
    const ct = await contato(c);
    const { runId } = await emitir(c, { contato: ct });
    await ciclo();
    const [a] = await aguardandoDe(runId!);
    await relatar(a.idempotency_key, "feito");
    await segura(c, `igsid-${ct}`);
    const r2 = await ciclo(at(1000));
    assert.ok(!("bloqueado" in r2), nome);
    const r = await run(runId!);
    if (para) {
      assert.equal(r.status, "parada", nome);
      assert.equal(r.reason, "saída", nome);
      assert.equal((await passos(runId!)).length, 1, nome);
    } else {
      assert.equal(r.status, "aguardando", nome);
      assert.equal((await passos(runId!)).length, 3, nome);
    }
  }
});

test("tentativas: pela exceção para na 5ª falha; por aluguel vencido para na entrada da 6ª; mesmo motivo", { skip }, async () => {
  await ligar();
  const c = await cenario(G_UM);
  const { runId: a } = await emitir(c);
  const quebra = { antesDoCommit: async () => { throw new Error("queda"); } };
  for (let i = 1; i <= 5; i++) {
    const res = await ciclo(at(i * H), quebra);
    assert.ok(!("bloqueado" in res) && res.falhas === 1, `falha ${i}`);
    assert.equal((await run(a!)).status, i < 5 ? "nova" : "parada", `falha ${i}`);
  }
  const ra = await run(a!);
  assert.equal(ra.reason, "tentativas esgotadas");
  assert.equal(ra.attempts, 5);

  const { runId: b } = await emitir(c, { agora: at(10 * H) });
  const { alugar } = await exe();
  const p = await db();
  for (let i = 1; i <= 5; i++) {
    const t = at((10 + i) * H);
    assert.equal((await alugar(p, t, "morto")).filter((x) => x.id === b).length, 1, `aluguel ${i}`);
  }
  assert.equal((await run(b!)).attempts, 5);
  const res = await ciclo(at(17 * H));
  assert.ok(!("bloqueado" in res) && res.paradas === 1 && res.passos === 0);
  const rb = await run(b!);
  assert.equal(rb.status, "parada");
  assert.equal(rb.reason, ra.reason);
  assert.equal((await passos(b!)).length, 0);
});

test("resposta privada inicial ao comentário independe da janela do Direct", { skip }, async () => {
  await ligar();
  const M = 60_000;
  const casos: Array<[number, boolean]> = [[24 * H - M, true], [24 * H, false], [24 * H + 10 * M, false]];
  for (const [idade] of casos) {
    const c = await cenario(G_UM);
    const ct = await contato(c, { ultima: at(-idade) });
    const { runId } = await emitir(c, { contato: ct, em: at(-30 * H) });
    await ciclo();
    const r = await run(runId!);
    const s = await passos(runId!);
    assert.equal(r.status, "aguardando", String(idade));
    assert.deepEqual(s.map((x) => x.state), ["aguardando"]);
  }
});

test("evento sem gatilho: execução nova fecha parada com motivo", { skip }, async () => {
  await ligar();
  const c = await cenario(G_UM);
  const { runId } = await emitir(c, { texto: "que legal" });
  await ciclo();
  const r = await run(runId!);
  assert.equal(r.status, "parada");
  assert.equal(r.reason, "sem gatilho");
  assert.equal((await passos(runId!)).length, 0);
});

test("sem APP_ENCRYPTION_KEY o descadastro não é conferido e a execução não anda", { skip }, async () => {
  await ligar();
  const c = await cenario(G_UM);
  const { runId } = await emitir(c);
  const chaveHash = process.env.APP_ENCRYPTION_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
  try {
    const res = await ciclo();
    assert.ok(!("bloqueado" in res) && res.falhas === 1 && res.passos === 0);
  } finally {
    process.env.APP_ENCRYPTION_KEY = chaveHash;
  }
  assert.equal((await passos(runId!)).length, 0);
  assert.equal((await run(runId!)).status, "nova");
});

test("dois fluxos no mesmo comentário: 1ª linha leva comment_id e 2ª entra sem comment_id", { skip }, async () => {
  await ligar();
  const p = await db();
  const c1 = await cenario(G_UM);
  const flow2 = `${f!.prefixo}-fl-${++seq}`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow2}, ${c1.cli.id}, ${c1.cli.organizationId}, ${c1.conta}, 'fluxo-2', 'no_ar')`;
  await versaoNova(c1.cli, flow2, `${flow2}-v1`, 1, G_UM);
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords)
    VALUES (${`${flow2}-tg`}, ${flow2}, ${c1.cli.id}, ${c1.cli.organizationId}, 'comentario', ARRAY['quero'])`;
  const c2: Cenario = { ...c1, flow: flow2, versao: `${flow2}-v1` };

  const ct = await contato(c1);
  const commentId = `cm-${++seq}`;
  const r1 = await emitir(c1, { contato: ct, eventoId: commentId, key: `comment:${commentId}`, agora: T0 });
  const r2 = await emitir(c2, { contato: ct, eventoId: commentId, key: `comment:${commentId}`, agora: at(10) });
  assert.ok(r1.criada && r1.runId);
  assert.ok(r2.criada && r2.runId);

  await ciclo(at(10), { atrasoEnvioMs: () => 0 });
  const [s1] = await passos(r1.runId);
  const [s2] = await passos(r2.runId);
  assert.ok(s1 && s2);
  const rows = await p.$queryRaw<Array<{ source_id: string; comment_id: string | null; status: string }>>`
    SELECT source_id, comment_id, status FROM instagram_outbox WHERE source_id IN (${s1.idempotency_key}, ${s2.idempotency_key})`;
  assert.equal(rows.length, 2);
  assert.equal(rows.find((x) => x.source_id === s1.idempotency_key)?.comment_id, commentId);
  assert.equal(rows.find((x) => x.source_id === s2.idempotency_key)?.comment_id, null);
});

test("emitTrigger: gatilho de conta mestre não dispara; de conta comum dispara", { skip }, async () => {
  const p = await db();
  const { emitTrigger } = await motor();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const contaComum = `${f!.prefixo}-ca-comum-${n}`;
  const contaMestre = `${f!.prefixo}-ca-mestre-${n}`;
  const flow = `${f!.prefixo}-fl-mestre-${n}`;
  const versao = `${flow}-v1`;
  const ct = `${f!.prefixo}-ct-mestre-${n}`;

  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${contaComum}, 'instagram', ${`ext-${contaComum}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${contaMestre}, 'whatsapp', ${`ext-${contaMestre}`}, NULL, ${cli.organizationId}, 'MASTER', 'whatsapp', 'cloud_api')`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id)
    VALUES (${ct}, ${contaComum}, ${cli.id}, ${cli.organizationId}, 'instagram', ${`igsid-${ct}`})`;
  // Fluxo sem conta fixa: só o EXISTS (scope <> 'MASTER') impede a conta mestre de abrir execução.
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, NULL, 'fluxo-mestre', 'no_ar')`;
  await versaoNova(cli, flow, versao, 1, G_UM);

  const gatilhoMestre = await p.$transaction((tx) =>
    emitTrigger(tx, {
      clientId: cli.id,
      organizationId: cli.organizationId,
      flowId: flow,
      channelAccountId: contaMestre,
      channelContactId: ct,
      evento: { id: `ev-${++seq}`, tipo: "comentario", texto: "quero", em: T0 },
      triggerKey: `tk-mestre-${seq}`,
      agora: T0,
    }),
  );
  assert.deepEqual(gatilhoMestre, { criada: false });
  const [antes] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_runs WHERE flow_id = ${flow}`;
  assert.equal(antes.n, 0);

  const gatilhoComum = await p.$transaction((tx) =>
    emitTrigger(tx, {
      clientId: cli.id,
      organizationId: cli.organizationId,
      flowId: flow,
      channelAccountId: contaComum,
      channelContactId: ct,
      evento: { id: `ev-${++seq}`, tipo: "comentario", texto: "quero", em: T0 },
      triggerKey: `tk-comum-${seq}`,
      agora: T0,
    }),
  );
  assert.equal(gatilhoComum.criada, true);
  assert.ok(gatilhoComum.runId);
  const [depois] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_runs WHERE flow_id = ${flow}`;
  assert.equal(depois.n, 1);
});

test("IG.4b: condição lê etiquetas e campos do contato; tags nula vira lista vazia e campo que não é texto é ignorado", { skip }, async () => {
  await ligar();
  const p = await db();
  const etq = (id: string) => no({ id, tipo: "etiqueta", sideEffect: "contato", etiqueta: id, acao: "adicionar" });
  const se = (id: string, cond: Record<string, string>) => no({ id, tipo: "condicao", sideEffect: "nenhum", se: cond });
  const g = grafo(
    "g-le",
    [se("q1", { etiqueta: "vip" }), se("q2", { campo: "cidade" }), se("q3", { campo: "idade" }), etq("s3"), etq("n3"), fim],
    [["q1", "sim", "q2"], ["q1", "nao", "f"], ["q2", "sim", "q3"], ["q2", "nao", "f"], ["q3", "sim", "s3"], ["q3", "nao", "n3"], ["s3", "proximo", "f"], ["n3", "proximo", "f"]],
  );
  const c = await cenario(g);
  const ct = await contato(c);
  await p.$executeRaw`UPDATE channel_contacts SET tags = ARRAY['vip'], custom_fields = '{"cidade":"Goiânia","idade":30}'::jsonb WHERE id = ${ct}`;
  const { runId } = await emitir(c, { contato: ct });
  await ciclo();
  assert.deepEqual((await passos(runId!)).map((x) => x.node_id), ["n3"]);

  const ct2 = await contato(c);
  await p.$executeRaw`UPDATE channel_contacts SET tags = NULL WHERE id = ${ct2}`;
  const { runId: r2 } = await emitir(c, { contato: ct2 });
  await ciclo();
  assert.equal((await run(r2!)).status, "concluida");
  assert.deepEqual(await passos(r2!), []);
});

test("variáveis: a fila recebe o texto preenchido, com aviso só no 1º envio e igual ao simulador", { skip }, async () => {
  await ligar();
  const { AVISO_AUTOMATICO, variaveisDoContato } = await import("./engine.js");
  const { simular } = await import("./simulador.js");
  const g = grafo("g-vars", [msg("m1", "Oi {{first_name}}!"), msg("m2", "Valeu, {{ username }}."), fim], [["m1", "proximo", "m2"], ["m2", "proximo", "f"]]);
  const c = await cenario(g);
  const ct = await contato(c, { nome: "Ana Souza", username: "ana.s" });
  const { runId } = await emitir(c, { contato: ct });
  const p = await db();
  const texto = async (key: string) =>
    (await p.$queryRaw<Array<{ text: string }>>`SELECT text FROM instagram_outbox WHERE source_id = ${key}`)[0]?.text;

  await ciclo(T0);
  let s = await passos(runId!);
  assert.equal(s.length, 1);
  assert.equal(await texto(s[0].idempotency_key), `Oi Ana!\n\n${AVISO_AUTOMATICO}`);
  assert.equal((s[0].effect as { texto?: string }).texto, `Oi Ana!\n\n${AVISO_AUTOMATICO}`);
  await relatar(s[0].idempotency_key, "feito");
  await ciclo(at(2000));
  s = await passos(runId!);
  assert.equal(s.length, 2);
  assert.equal(await texto(s[1].idempotency_key), "Valeu, @ana.s.");

  const fila = await p.$queryRaw<Array<{ text: string }>>`SELECT text FROM instagram_outbox WHERE client_id = ${c.cli.id}`;
  assert.ok(fila.length >= 2 && fila.every((x) => !x.text.includes("{{")));

  const sim = simular(
    {
      grafo: g,
      clientId: c.cli.id,
      conta: { id: c.conta, provider: "instagram", scope: "CLIENT" },
      contato: { id: ct, ultimaMensagemEm: T0, saiu: false, etiquetas: [], campos: {} },
      variaveis: variaveisDoContato({ display_name: "Ana Souza", username: "ana.s" }),
    },
    [{ evento: { id: "ev-sim", tipo: "comentario", texto: "quero!", em: T0 } }],
  );
  assert.deepEqual(sim.envios.map((e) => e.texto), [await texto(s[0].idempotency_key), await texto(s[1].idempotency_key)]);
});

// IG.7b/1: passos v1, parte 1, pelo executor (chave IG_FLOW_STEPS_V1_ENABLED).
const G_V1 = grafo(
  "g-v1",
  [
    msg("m1", "Oi {{first_name}}!"),
    no({ id: "img", tipo: "mensagem", sideEffect: "envio", texto: "", imagem: "https://cdn.exemplo.com/a.png" }),
    no({ id: "b", tipo: "botoes", sideEffect: "envio", texto: "Quer mais?", opcoes: ["Sim", "Não"], estilo: "respostas_rapidas" }),
    fim,
  ],
  [["m1", "proximo", "img"], ["img", "proximo", "b"], ["b", "Sim", "f"], ["b", "Não", "f"]],
);

test("IG.7b/1: imagem e respostas rápidas pela fila; imagem sem comment_id; repetir o passo não duplica", { skip }, async () => {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  try {
    await ligar();
    const c = await cenario(G_V1);
    const ct = await contato(c, { nome: "Ana Souza" });
    const { runId } = await emitir(c, { contato: ct });
    const p = await db();
    const fila = async (key: string) =>
      (await p.$queryRaw<Array<{ text: string; comment_id: string | null }>>`SELECT text, comment_id FROM instagram_outbox WHERE source_id = ${key}`)[0];

    await ciclo(T0);
    let s = await passos(runId!);
    assert.equal((await fila(s[0].idempotency_key))?.text, "Oi Ana!\n\nMensagem automática.");
    await relatar(s[0].idempotency_key, "feito");
    await ciclo(at(1000));
    s = await passos(runId!);
    assert.deepEqual(s.map((x) => `${x.node_id}:${x.state}`), ["m1:feito", "img:aguardando"]);
    assert.deepEqual(s[1].effect, { tipo: "enviar", nodeId: "img", passagem: 1, texto: "", imagem: "https://cdn.exemplo.com/a.png" });
    assert.deepEqual(await fila(s[1].idempotency_key), { text: "", comment_id: null });

    const [antes] = await p.$queryRaw<Array<{ state: unknown }>>`SELECT state FROM automation_runs WHERE id = ${runId}`;
    await relatar(s[1].idempotency_key, "feito");
    await ciclo(at(2000));
    s = await passos(runId!);
    assert.equal(s.length, 3);
    const b = s[2].effect as unknown as { texto: string; opcoes: string[]; estilo: string };
    assert.equal(b.texto, "Quer mais?\n\nResponda com o número da opção:\n1. Sim\n2. Não");
    assert.deepEqual([b.opcoes, b.estilo], [["Sim", "Não"], "respostas_rapidas"]);
    assert.equal((await fila(s[2].idempotency_key))?.text, b.texto);

    // Mesma passagem de novo (estado de antes da imagem): ON CONFLICT, nada duplica na fila nem nos passos.
    await relatar(s[2].idempotency_key, "feito");
    await p.$executeRaw`UPDATE automation_runs SET state = ${JSON.stringify(antes.state)}::jsonb, status = 'esperando', next_run_at = ${T0} WHERE id = ${runId}`;
    await ciclo(at(3000));
    assert.equal((await passos(runId!)).length, 3);
    const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM instagram_outbox WHERE client_id = ${c.cli.id}`;
    assert.equal(n, 3);
  } finally {
    delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  }
});

test("IG.7b/1: janela fechada depois da resposta ao comentário: imagem não grava passo nem linha; parada com motivo", { skip }, async () => {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  try {
    await ligar();
    const c = await cenario(G_V1);
    const ct = await contato(c, { ultima: at(-25 * H) });
    const { runId } = await emitir(c, { contato: ct });
    await ciclo(T0);
    let s = await passos(runId!);
    assert.equal(s.length, 1, "a resposta privada ao comentário sai");
    await relatar(s[0].idempotency_key, "feito");
    await ciclo(at(1000));
    s = await passos(runId!);
    assert.equal(s.length, 1);
    const r = await run(runId!);
    assert.deepEqual([r.status, r.reason], ["parada", "janela de 24 h"]);
  } finally {
    delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  }
});

test("IG.7b/1: sem_envio e pessoa com atendente: imagem e botões só como passo simulado, zero linha na fila", { skip }, async () => {
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
  try {
    await ligar();
    const c = await cenario(G_V1);
    const ct = await contato(c);
    const { runId } = await emitir(c, { contato: ct });
    const p = await db();
    // Pessoa com atendente segura antes de qualquer efeito.
    await p.$executeRaw`UPDATE channel_contacts SET human_takeover_until = ${at(H)} WHERE id = ${ct}`;
    await ciclo(T0);
    assert.equal((await passos(runId!)).length, 0);
    assert.equal((await run(runId!)).reason, "segurada: pessoa com atendente");
    await p.$executeRaw`UPDATE channel_contacts SET human_takeover_until = NULL WHERE id = ${ct}`;
    await p.$executeRaw`UPDATE automation_runs SET mode = 'sem_envio', next_run_at = ${T0} WHERE id = ${runId}`;
    await ciclo(at(1000));
    const s = await p.$queryRaw<Array<{ node_id: string; simulated: boolean; effect: Record<string, unknown> }>>`
      SELECT node_id, simulated, effect FROM automation_run_steps WHERE run_id = ${runId} ORDER BY id`;
    assert.deepEqual(s.map((x) => `${x.node_id}:${x.simulated}`), ["m1:true", "img:true", "b:true"]);
    assert.equal(s[1].effect.imagem, "https://cdn.exemplo.com/a.png");
    assert.equal(s[2].effect.estilo, "respostas_rapidas");
    const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM instagram_outbox WHERE client_id = ${c.cli.id}`;
    assert.equal(n, 0);
  } finally {
    delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  }
});

test("rev3 R3-P1-01: prazo de frescor do comentário: passo atrasado para como expirado; espera deliberada do fluxo segue", { skip }, async () => {
  await ligar();
  const LIM = 60 * 60_000;
  // Sem espera: o 1º passo 3 h depois do comentário (pausa) para como expirado, sem passo.
  const a = await cenario(G_UM);
  const ra = (await emitir(a)).runId!;
  await ciclo(at(3 * H), { idadeMaxComentarioMs: LIM });
  assert.deepEqual([(await run(ra)).status, (await run(ra)).reason], ["parada", "expirado"]);
  assert.equal((await passos(ra)).length, 0);

  // Com espera de 3 h no fluxo: a espera é deliberada; a mensagem sai depois dela, com validade até o fim dela + 60 min.
  const G_ESP = grafo("g-esp", [no({ id: "e1", tipo: "espera", sideEffect: "nenhum", horas: 3 }), msg("m1"), fim], [["e1", "proximo", "m1"], ["m1", "proximo", "f"]]);
  const b = await cenario(G_ESP);
  const rb = (await emitir(b)).runId!;
  await ciclo(at(1000), { idadeMaxComentarioMs: LIM });
  assert.equal((await run(rb)).status, "esperando");
  await ciclo(at(3 * H + 10 * 60_000), { idadeMaxComentarioMs: LIM });
  const s = await passos(rb);
  assert.deepEqual(s.map((x) => `${x.effect.tipo}:${x.node_id}`), ["enviar:m1"]);
  const [linha] = await (await db()).$queryRaw<Array<{ expires_at: Date }>>`SELECT expires_at FROM instagram_outbox WHERE source_id = ${s[0].idempotency_key}`;
  assert.ok(linha.expires_at.getTime() <= at(3 * H + LIM + 1000).getTime(), linha.expires_at.toISOString());

  // Mesma espera, mas o motor parou 2 h depois do fim dela: expirado.
  const c2 = await cenario(G_ESP);
  const rc = (await emitir(c2)).runId!;
  await ciclo(at(1000), { idadeMaxComentarioMs: LIM });
  await ciclo(at(5 * H + 1000), { idadeMaxComentarioMs: LIM });
  assert.deepEqual([(await run(rc)).status, (await run(rc)).reason], ["parada", "expirado"]);
});

test("rev4 R4-P1-01: espera gravada pelo executor sem o prazo de frescor (estado do commit pai, sem esperaAte) termina no horário e envia", { skip }, async () => {
  await ligar();
  const LIM = 60 * 60_000;
  const G_ESP = grafo("g-esp4", [no({ id: "e1", tipo: "espera", sideEffect: "nenhum", horas: 3 }), msg("m1"), fim], [["e1", "proximo", "m1"], ["m1", "proximo", "f"]]);
  // O executor sem idadeMaxComentarioMs é o do commit pai neste caminho: não grava esperaAte.
  const a = await cenario(G_ESP);
  const ra = (await emitir(a)).runId!;
  await ciclo(at(1000));
  const [st] = await (await db()).$queryRaw<Array<{ state: any; status: string }>>`SELECT state, status FROM automation_runs WHERE id = ${ra}`;
  assert.equal(st.status, "esperando");
  assert.equal(st.state.esperaAte, undefined, "estado sem esperaAte, como o do commit pai");
  assert.equal(st.state.exec.noAtual, "e1");
  // Atualizado durante a espera: o motor novo retoma no fim dela, sem atraso.
  await ciclo(at(3 * H + 2000), { idadeMaxComentarioMs: LIM });
  assert.deepEqual((await passos(ra)).map((x) => `${x.effect.tipo}:${x.node_id}`), ["enviar:m1"]);
  assert.notEqual((await run(ra)).status, "parada");

  // Mesmo estado antigo, mas retomado 2 h depois do fim da espera: expira.
  const c3 = await cenario(G_ESP);
  const rc = (await emitir(c3)).runId!;
  await ciclo(at(1000));
  await ciclo(at(5 * H + 2000), { idadeMaxComentarioMs: LIM });
  assert.deepEqual([(await run(rc)).status, (await run(rc)).reason], ["parada", "expirado"]);
  assert.equal((await passos(rc)).length, 0);
});
