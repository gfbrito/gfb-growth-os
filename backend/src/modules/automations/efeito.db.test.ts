/**
 * Modo sem envio com banco (IG.8/b): fluxo em_teste nasce sem_envio, todo efeito vira passo simulated,
 * fila vazia, nada muda fora do motor; o mesmo grafo no ar enfileira. O freio vale igual.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/automations/efeito.db.test.ts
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
const G_UM = grafo("g-um", [msg("m1", "Oi, o guia sai aqui"), fim], [["m1", "proximo", "f"]]);
/** Todo tipo de efeito numa execução só. */
const G_TUDO = grafo(
  "g-tudo",
  [
    msg("m1"),
    no({ id: "e1", tipo: "etiqueta", sideEffect: "contato", etiqueta: "lead", acao: "adicionar" }),
    no({ id: "c1", tipo: "campo", sideEffect: "contato", campo: "origem", valor: "post" }),
    no({ id: "l1", tipo: "iniciar_lead", sideEffect: "crm" }),
    msg("m2"),
    no({ id: "h1", tipo: "humano", sideEffect: "atendimento", nota: "falar" }),
  ],
  [["m1", "proximo", "e1"], ["e1", "proximo", "c1"], ["c1", "proximo", "l1"], ["l1", "proximo", "m2"], ["m2", "proximo", "h1"]],
);
const G_DOIS = grafo("g-dois", [msg("m1"), msg("m2"), fim], [["m1", "proximo", "m2"], ["m2", "proximo", "f"]]);

type Cli = { id: string; organizationId: string };
type Cenario = { cli: Cli; conta: string; flow: string };

async function cenario(g: Grafo, status: string): Promise<Cenario> {
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const flow = `${f!.prefixo}-fl-${n}`;
  const versao = `${flow}-v1`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'instagram', ${`ext-${conta}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', ${status})`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${versao}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(g)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${versao} WHERE id = ${flow}`;
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords)
    VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, 'comentario', ARRAY['quero'])`;
  return { cli, conta, flow };
}

async function contato(c: Cenario, ultima: Date = T0): Promise<string> {
  const id = `${f!.prefixo}-ct-${++seq}`;
  await (await db()).$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at)
    VALUES (${id}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, 'instagram', ${`igsid-${id}`}, ${ultima}::timestamptz)`;
  return id;
}

async function descadastrar(cli: Cli, igsid: string): Promise<void> {
  const master = parseEncryptionKey(process.env.APP_ENCRYPTION_KEY!)!;
  const k = Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), "growthos:contact-suppression", 32));
  const hash = createHmac("sha256", k).update(`instagram:${igsid}`, "utf8").digest("hex");
  await (await db()).$executeRaw`INSERT INTO contact_suppressions (id, channel, scope, organization_id, client_id, contact_hash, origin)
    VALUES (${randomUUID()}, 'instagram', 'client', ${cli.organizationId}, ${cli.id}, ${hash}, 'mensagem')`;
}

async function emitir(c: Cenario, o: { contato?: string; modo?: "real" | "sem_envio" | "simulacao" } = {}) {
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
      evento: { id: `ev-${++seq}`, tipo: "comentario", texto: "quero!", em: T0 },
      triggerKey: `tk-${seq}`,
      agora: T0,
      ...(o.modo ? { modo: o.modo } : {}),
    }),
  );
}

async function ciclo(agora = T0) {
  const { runAutomationsOnce } = await motor();
  return runAutomationsOnce({ agora, db: await db(), atrasoEnvioMs: () => 0 });
}

type Run = { status: string; mode: string; reason: string | null };
async function run(id: string): Promise<Run> {
  const [r] = await (await db()).$queryRaw<Run[]>`SELECT status, mode, reason FROM automation_runs WHERE id = ${id}`;
  return r;
}
type Step = { node_id: string; state: string; simulated: boolean; done_at: Date | null; effect: { tipo: string; texto?: string } };
async function passos(runId: string): Promise<Step[]> {
  return (await db()).$queryRaw<Step[]>`
    SELECT node_id, state, simulated, done_at, effect FROM automation_run_steps WHERE run_id = ${runId} ORDER BY id`;
}
async function fila(cli: Cli): Promise<Array<{ status: string }>> {
  return (await db()).$queryRaw`SELECT status FROM instagram_outbox WHERE client_id = ${cli.id}`;
}
/** O que mudaria fora do motor: CRM, contato e governança. */
async function foraDoMotor(cli: Cli): Promise<Record<string, unknown>> {
  const p = await db();
  const [r] = await p.$queryRaw<Array<Record<string, unknown>>>`
    SELECT (SELECT count(*)::int FROM ads_leads WHERE client_id = ${cli.id}) AS ads_leads,
      (SELECT count(*)::int FROM leads WHERE client_id = ${cli.id}) AS leads,
      (SELECT count(*)::int FROM tasks WHERE client_id = ${cli.id}) AS tasks,
      (SELECT count(*)::int FROM governance_events WHERE client_id = ${cli.id}) AS governance,
      (SELECT json_agg(json_build_object('id', id, 'tags', tags, 'campos', custom_fields, 'takeover', human_takeover_until) ORDER BY id)
        FROM channel_contacts WHERE client_id = ${cli.id}) AS contatos`;
  return r;
}

test("fluxo em_teste: execução sem_envio, 1 passo enviar simulated e feito, fila vazia, nada muda fora", { skip }, async () => {
  await ligar();
  const c = await cenario(G_UM, "em_teste");
  const ct = await contato(c);
  const antes = await foraDoMotor(c.cli);
  const { criada, runId } = await emitir(c, { contato: ct });
  assert.equal(criada, true);
  assert.equal((await run(runId!)).mode, "sem_envio");

  const r1 = await ciclo();
  assert.ok(!("bloqueado" in r1) && r1.aguardando === 0);
  const r = await run(runId!);
  assert.equal(r.status, "concluida");
  const s = await passos(runId!);
  assert.equal(s.length, 1);
  assert.equal(s[0].effect.tipo, "enviar");
  assert.equal(s[0].effect.texto, "Oi, o guia sai aqui");
  assert.equal(s[0].state, "feito");
  assert.equal(s[0].simulated, true);
  assert.ok(s[0].done_at);
  assert.equal((await fila(c.cli)).length, 0);
  assert.deepEqual(await foraDoMotor(c.cli), antes);
});

test("mesmo grafo no ar: execução real, passo aguardando sem simulated e 1 linha PENDING na fila", { skip }, async () => {
  await ligar();
  const c = await cenario(G_UM, "no_ar");
  const { runId } = await emitir(c);
  assert.equal((await run(runId!)).mode, "real");
  await ciclo();
  assert.equal((await run(runId!)).status, "aguardando");
  const s = await passos(runId!);
  assert.equal(s.length, 1);
  assert.equal(s[0].state, "aguardando");
  assert.equal(s[0].simulated, false);
  assert.deepEqual(await fila(c.cli), [{ status: "PENDING" }]);
});

test("todo efeito fora de real vira passo simulated; a execução não para no envio", { skip }, async () => {
  await ligar();
  for (const [status, modo] of [["em_teste", undefined], ["no_ar", "simulacao"]] as const) {
    const c = await cenario(G_TUDO, status);
    const ct = await contato(c);
    const antes = await foraDoMotor(c.cli);
    const { runId } = await emitir(c, { contato: ct, modo });
    assert.equal((await run(runId!)).mode, modo ?? "sem_envio");
    await ciclo();
    const r = await run(runId!);
    assert.equal(r.status, "humano", status);
    const s = await passos(runId!);
    assert.deepEqual(s.map((x) => x.effect.tipo), ["enviar", "etiqueta", "campo", "iniciar_lead", "enviar", "humano"], status);
    assert.ok(s.every((x) => x.simulated && x.state === "feito" && x.done_at), status);
    assert.equal((await fila(c.cli)).length, 0, status);
    assert.deepEqual(await foraDoMotor(c.cli), antes, status);
  }
});

test("emitTrigger: modo só rebaixa; rascunho, pausada e pausado_por_sinal não criam", { skip }, async () => {
  const teste = await cenario(G_UM, "em_teste");
  const { runId: a } = await emitir(teste, { modo: "real" });
  assert.equal((await run(a!)).mode, "sem_envio");
  const { runId: b } = await emitir(teste, { modo: "simulacao" });
  assert.equal((await run(b!)).mode, "simulacao");
  const noAr = await cenario(G_UM, "no_ar");
  const { runId: d } = await emitir(noAr, { modo: "sem_envio" });
  assert.equal((await run(d!)).mode, "sem_envio");
  for (const status of ["rascunho", "pausada", "pausado_por_sinal"]) {
    const c = await cenario(G_UM, status);
    assert.equal((await emitir(c)).criada, false, status);
  }
  await assert.rejects(emitir(noAr, { modo: "ensaio" as never }), /modo/);
});

test("sem_envio passa pelo mesmo freio: chave, atendente, descadastro e janela de 24 h", { skip }, async () => {
  await ligar();
  const p = await db();

  await chave("sends.all", true);
  const c1 = await cenario(G_UM, "em_teste");
  const { runId: r1 } = await emitir(c1);
  const res = await ciclo();
  assert.ok(!("bloqueado" in res) && res.seguradas === 1);
  assert.match((await run(r1!)).reason ?? "", /^segurada: /);
  assert.equal((await passos(r1!)).length, 0);
  await chave("sends.all", false);

  const c2 = await cenario(G_UM, "em_teste");
  const ct2 = await contato(c2);
  await p.$executeRaw`UPDATE channel_contacts SET human_takeover_until = ${at(H)} WHERE id = ${ct2}`;
  const { runId: r2 } = await emitir(c2, { contato: ct2 });
  await ciclo(at(1000));
  assert.equal((await run(r2!)).reason, "segurada: pessoa com atendente");
  assert.equal((await passos(r2!)).length, 0);

  const c3 = await cenario(G_UM, "em_teste");
  const ct3 = await contato(c3);
  await descadastrar(c3.cli, `igsid-${ct3}`);
  const { runId: r3 } = await emitir(c3, { contato: ct3 });
  await ciclo(at(2000));
  assert.equal((await run(r3!)).status, "parada");
  assert.equal((await run(r3!)).reason, "saída");
  assert.equal((await passos(r3!)).length, 0);

  // Comentário só libera a 1ª resposta: sem Direct recente, o 2º envio para pela janela, como em real.
  const c4 = await cenario(G_DOIS, "em_teste");
  const ct4 = await contato(c4, at(-48 * H));
  const { runId: r4 } = await emitir(c4, { contato: ct4 });
  await ciclo(at(3000));
  const r = await run(r4!);
  assert.equal(r.status, "parada");
  assert.equal(r.reason, "janela de 24 h");
  assert.deepEqual((await passos(r4!)).map((x) => x.node_id), ["m1"]);
  assert.equal((await fila(c4.cli)).length + (await fila(c1.cli)).length + (await fila(c2.cli)).length + (await fila(c3.cli)).length, 0);
});
