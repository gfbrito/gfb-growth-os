/**
 * IG.8/c com banco (fetch falso, zero rede): cancelOpenFor por fluxo e conta, parada do fluxo com
 * mais de 20% de falha (borda 20% e 21%, mínimo de 20), corrida entre dois ciclos, corrida com o
 * executor, linha de fluxo fora do ar e teto do app. Chave IG_SEND_LIMITS_ENABLED desligada = nada muda.
 *
 *   ALLOW_DB_TESTS=1 DATABASE_URL=.../growthos_ig8c_test node --import tsx --test src/modules/instagram/igLimites.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { Grafo } from "../automations/graph.js";
import { stepKey } from "../automations/stepKey.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 9).toString("base64");
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
const CHAVES = ["automations.run", "instagram.appCap"];
const CHAVE_ENV = "IG_SEND_LIMITS_ENABLED";
let sysCriada = false;
let seq = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const ig = () => import("./instagram.send.js");
const lim = () => import("./igLimites.js");
const canc = () => import("../automations/cancel.js");
const motor = () => import("../automations/index.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;
const H = 60 * MIN;
const ligarChave = () => { process.env[CHAVE_ENV] = "1"; };
const desligarChave = () => { delete process.env[CHAVE_ENV]; };

async function limpar() {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_triggers WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL, draft_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = ANY(${CHAVES})`;
}

afterEach(async () => {
  desligarChave();
  if (enabled) await limpar();
});

after(async () => {
  if (!f) return;
  const p = await db();
  await limpar();
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

async function setting(key: string, value: unknown) {
  const p = await db();
  if (!sysCriada) {
    const [o] = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM organizations WHERE id = ${SYS}`;
    if (!o) {
      await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
      sysCriada = true;
    }
  }
  await p.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES (${SYS}, ${key}, ${JSON.stringify(value)}::jsonb, now())
    ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`;
}
const ligarMotor = () => setting("automations.run", { desligado: false, motivo: "teste", por: "teste", em: T0.toISOString() });

const G: Grafo = {
  schemaVersion: 1,
  id: "g-ig8c",
  gatilho: { tipo: "comentario", palavras: ["quero"] },
  inicio: "m1",
  nos: [
    { id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Oi, segue o link" },
    { id: "f", tipo: "fim", sideEffect: "nenhum" },
  ] as Grafo["nos"],
  arestas: [{ de: "m1", rotulo: "proximo", para: "f" }],
};

type Cli = { id: string; organizationId: string };
interface Conta { cli: Cli; conta: string; contaExt: string }
interface Fluxo extends Conta { flow: string; versao: string }

async function novaConta(cli?: Cli): Promise<Conta> {
  const p = await db();
  const c = cli ?? ((await f!.cliente()) as Cli);
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const contaExt = `178418000${String(n).padStart(6, "0")}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type, page_id)
    VALUES (${conta}, 'instagram', ${contaExt}, ${c.id}, ${c.organizationId}, 'CLIENT', 'instagram', 'facebook', ${`900800${n}`})`;
  return { cli: c, conta, contaExt };
}

async function novoFluxo(c?: Conta, status = "no_ar"): Promise<Fluxo> {
  const p = await db();
  const base = c ?? (await novaConta());
  const n = ++seq;
  const flow = `${f!.prefixo}-fl-${n}`;
  const versao = `${flow}-v1`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${base.cli.id}, ${base.cli.organizationId}, ${base.conta}, 'fluxo-ig8c', ${status})`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${versao}, ${flow}, ${base.cli.id}, ${base.cli.organizationId}, 1, 1, ${JSON.stringify(G)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${versao} WHERE id = ${flow}`;
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords)
    VALUES (${`${flow}-tg`}, ${flow}, ${base.cli.id}, ${base.cli.organizationId}, 'comentario', ARRAY['quero'])`;
  return { ...base, flow, versao };
}

interface Spec {
  status: "PENDING" | "SENDING" | "RETRY" | "SENT" | "FAILED" | "NOT_SENT" | "SKIPPED" | "CANCELED";
  attempts?: number;
  ultima?: Date | null;
  ambiguous?: boolean;
  lastError?: string | null;
  nextAttemptAt?: Date;
  lockedUntil?: Date | null;
}

/** n linhas da fila, cada uma com contato, execução e passo próprios. Devolve as chaves (source_id). */
async function linhas(fl: Fluxo, n: number, s: Spec): Promise<Array<{ key: string; run: string; contato: string }>> {
  const p = await db();
  const aberta = s.status === "PENDING" || s.status === "SENDING" || s.status === "RETRY";
  const out: Array<{ key: string; run: string; contato: string }> = [];
  const ids: string[] = [], exts: string[] = [], runs: string[] = [], keys: string[] = [], obx: string[] = [];
  for (let i = 0; i < n; i++) {
    const k = ++seq;
    const contato = `${f!.prefixo}-ct-${k}`;
    const run = `${f!.prefixo}-run-${k}`;
    const key = stepKey({ clientId: fl.cli.id, runId: run, nodeId: "m1", passagem: 1 });
    ids.push(contato); exts.push(`178418999${String(k).padStart(6, "0")}`); runs.push(run); keys.push(key); obx.push(`${f!.prefixo}-ob-${k}`);
    out.push({ key, run, contato });
  }
  const attempts = s.attempts ?? (aberta && s.status === "PENDING" ? 0 : 1);
  const ultima = s.ultima === undefined ? (attempts > 0 ? at(-10 * MIN) : null) : s.ultima;
  const tempos = attempts > 0 && ultima ? Array.from({ length: attempts }, () => ultima) : [];
  const runStatus = aberta ? "aguardando" : s.status === "SENT" ? "concluida" : "parada";
  const stepState = aberta ? "aguardando" : s.status === "SENT" ? "feito" : "falhou";
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at, updated_at)
    SELECT u.id, ${fl.conta}, ${fl.cli.id}, ${fl.cli.organizationId}, 'instagram', u.ext, ${T0}, ${T0}
    FROM unnest(${ids}::text[], ${exts}::text[]) AS u(id, ext)`;
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status, mode, state, updated_at)
    SELECT u.run, ${fl.cli.id}, ${fl.cli.organizationId}, ${fl.flow}, ${fl.versao}, ${fl.conta}, u.ct, ${runStatus}, 'real', '{}'::jsonb, ${T0}
    FROM unnest(${runs}::text[], ${ids}::text[]) AS u(run, ct)`;
  await p.$executeRaw`INSERT INTO automation_run_steps (run_id, client_id, organization_id, node_id, passagem, idempotency_key, state, effect, updated_at)
    SELECT u.run, ${fl.cli.id}, ${fl.cli.organizationId}, 'm1', 1, u.k, ${stepState}, '{"tipo":"enviar"}'::jsonb, ${T0}
    FROM unnest(${runs}::text[], ${keys}::text[]) AS u(run, k)`;
  await p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text,
      status, attempts, attempt_times, last_attempt_at, ambiguous, last_error, next_attempt_at, expires_at, locked_until, lock_owner, created_at, updated_at)
    SELECT u.id, ${fl.cli.id}, ${fl.conta}, u.ct, 'AUTOMATION', u.k, NULL, 'Oi, segue o link',
      ${s.status}, ${attempts}, ${tempos}::timestamptz[], ${ultima}::timestamptz, ${s.ambiguous ?? false}, ${s.lastError ?? null},
      ${s.nextAttemptAt ?? T0}, ${at(7 * 24 * H)}, ${s.lockedUntil ?? null}::timestamptz, ${s.lockedUntil ? "outro-worker" : null}, ${T0}, ${T0}
    FROM unnest(${obx}::text[], ${ids}::text[], ${keys}::text[]) AS u(id, ct, k)`;
  return out;
}

const contarFila = async (flowOrConta: { conta?: string; flow?: string }) => {
  const p = await db();
  const rows = flowOrConta.flow
    ? await p.$queryRaw<Array<{ status: string; last_error: string | null; n: number }>>`
        SELECT o.status, o.last_error, count(*)::int AS n FROM instagram_outbox o
        JOIN automation_run_steps s ON s.idempotency_key = o.source_id JOIN automation_runs r ON r.id = s.run_id
        WHERE r.flow_id = ${flowOrConta.flow} GROUP BY 1, 2 ORDER BY 1, 2`
    : await p.$queryRaw<Array<{ status: string; last_error: string | null; n: number }>>`
        SELECT status, last_error, count(*)::int AS n FROM instagram_outbox WHERE channel_account_id = ${flowOrConta.conta} GROUP BY 1, 2 ORDER BY 1, 2`;
  return Object.fromEntries(rows.map((r) => [`${r.status}${r.last_error ? `:${r.last_error}` : ""}`, r.n]));
};
const statusFluxo = async (id: string) => ((await (await db()).$queryRaw<Array<{ status: string }>>`SELECT status FROM automation_flows WHERE id = ${id}`)[0]?.status);
const eventos = async (flow: string) => (await db()).$queryRaw<Array<{ kind: string; motivo: string; before: any; after: any; actor_user_id: string | null }>>`
  SELECT kind, motivo, before, after, actor_user_id FROM governance_events WHERE target = ${flow} ORDER BY id`;
const runsPorStatus = async (flow: string) => {
  const rows = await (await db()).$queryRaw<Array<{ status: string; n: number }>>`SELECT status, count(*)::int AS n FROM automation_runs WHERE flow_id = ${flow} GROUP BY 1`;
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
};

const okToken = async () => "EAA_FAKE_PAGE_TOKEN_123456789012345";
function fetchFalso(resposta: () => Response = () => new Response(JSON.stringify({ recipient_id: "1", message_id: "mid.1" }), { status: 200, headers: { "content-type": "application/json" } })) {
  const calls: string[] = [];
  return { calls, fetchFn: (async (input: unknown) => { calls.push(String(input)); return resposta(); }) as typeof fetch };
}

// ---------------------------------------------------------------------------

test("chave desligada: nada muda (fluxo pausado ainda envia, parada não roda, fluxo e conta recusados)", { skip }, async () => {
  desligarChave();
  await ligarMotor();
  const p = await db();
  const fl = await novoFluxo(undefined, "pausada");
  await linhas(fl, 1, { status: "PENDING" });
  await linhas(fl, 25, { status: "FAILED" });
  const net = fetchFalso();
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: net.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(net.calls.length, 1);
  assert.equal((await contarFila({ flow: fl.flow })).SENT, 1);
  await p.$executeRaw`UPDATE automation_flows SET status = 'no_ar' WHERE id = ${fl.flow}`;
  assert.deepEqual(await (await lim()).pararFluxosPorFalha(p, T0), []);
  assert.equal(await statusFluxo(fl.flow), "no_ar");
  const { cancelOpenFor } = await canc();
  await assert.rejects(p.$transaction((tx) => cancelOpenFor(tx, { tipo: "fluxo", clientId: fl.cli.id, flowId: fl.flow }, "x", T0)), /alcance contato/);
});

test("fluxo desligado com 50 linhas abertas: zero envio e 50 canceladas; enviada, em envio e ambígua ficam; repetir não muda nada", { skip }, async () => {
  ligarChave();
  await ligarMotor();
  const p = await db();
  const fl = await novoFluxo();
  const outro = await novoFluxo({ cli: fl.cli, conta: fl.conta, contaExt: fl.contaExt });
  await linhas(fl, 50, { status: "PENDING" });
  await linhas(fl, 1, { status: "SENT" });
  const [emEnvio] = await linhas(fl, 1, { status: "SENDING", attempts: 1, lockedUntil: at(10 * MIN) });
  const [ambigua] = await linhas(fl, 1, { status: "RETRY", attempts: 1, ambiguous: true, nextAttemptAt: at(H) });
  await linhas(outro, 1, { status: "PENDING" });
  const { cancelOpenFor } = await canc();
  const desligar = () => p.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE automation_flows SET status = 'pausada' WHERE id = ${fl.flow}`;
    return cancelOpenFor(tx, { tipo: "fluxo", clientId: fl.cli.id, flowId: fl.flow }, "fluxo desligado", T0);
  });
  assert.deepEqual(await desligar(), { execucoes: 50, passos: 50, fila: 50 });
  assert.deepEqual(await contarFila({ flow: fl.flow }), { "CANCELED:fluxo desligado": 50, RETRY: 1, SENDING: 1, SENT: 1 });
  assert.deepEqual(await runsPorStatus(fl.flow), { cancelada: 50, aguardando: 2, concluida: 1 });
  const abertas = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM automation_runs WHERE id IN (${emEnvio.run}, ${ambigua.run}) AND status = 'aguardando'`;
  assert.equal(abertas.length, 2);
  assert.deepEqual(await desligar(), { execucoes: 0, passos: 0, fila: 0 });

  const net = fetchFalso();
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: net.fetchFn, getPageTokenFn: okToken, minGapMs: 0, porConta: 100, lote: 100 });
  assert.equal(net.calls.length, 1, "só a linha do outro fluxo sai");
  assert.deepEqual(await contarFila({ flow: outro.flow }), { SENT: 1 });
});

test("alcance conta: cancela os fluxos da conta e deixa a outra conta", { skip }, async () => {
  ligarChave();
  const p = await db();
  const a1 = await novoFluxo();
  const a2 = await novoFluxo({ cli: a1.cli, conta: a1.conta, contaExt: a1.contaExt });
  const b = await novoFluxo();
  await linhas(a1, 3, { status: "PENDING" });
  await linhas(a2, 2, { status: "RETRY", attempts: 1 });
  await linhas(b, 4, { status: "PENDING" });
  const { cancelOpenFor } = await canc();
  const r = await p.$transaction((tx) => cancelOpenFor(tx, { tipo: "conta", channelAccountId: a1.conta }, "conta pausada", T0));
  assert.deepEqual(r, { execucoes: 5, passos: 5, fila: 5 });
  assert.deepEqual(await contarFila({ conta: a1.conta }), { "CANCELED:conta pausada": 5 });
  assert.deepEqual(await contarFila({ conta: b.conta }), { PENDING: 4 });
});

test("borda: 21% de falha pausa o fluxo e cancela a fila; 20% não; 19 falhas abaixo do mínimo não; falha velha não conta", { skip }, async () => {
  ligarChave();
  const p = await db();
  const f21 = await novoFluxo();
  await linhas(f21, 79, { status: "SENT" });
  await linhas(f21, 21, { status: "FAILED", lastError: "pessoa indisponível" });
  await linhas(f21, 3, { status: "PENDING" });
  const f20 = await novoFluxo();
  await linhas(f20, 80, { status: "SENT" });
  await linhas(f20, 20, { status: "FAILED" });
  const poucos = await novoFluxo();
  await linhas(poucos, 19, { status: "FAILED" });
  const velho = await novoFluxo();
  await linhas(velho, 30, { status: "FAILED", ultima: at(-H - MIN) });
  await linhas(velho, 5, { status: "SENT" });
  const apagado = await novoFluxo();
  await linhas(apagado, 15, { status: "SENT" });
  await linhas(apagado, 5, { status: "CANCELED", lastError: "comentário apagado" });
  await linhas(apagado, 30, { status: "CANCELED", lastError: "descadastro" });

  const alertas: string[] = [];
  const { pararFluxosPorFalha, motivoParada } = await lim();
  const parados = await pararFluxosPorFalha(p, T0, (k) => alertas.push(k));
  assert.deepEqual(parados.map((x) => x.flowId).sort(), [f21.flow, apagado.flow].sort());
  const p21 = parados.find((x) => x.flowId === f21.flow)!;
  assert.deepEqual({ falhas: p21.falhas, total: p21.total, execucoes: p21.execucoes, fila: p21.fila }, { falhas: 21, total: 100, execucoes: 3, fila: 3 });
  assert.equal(await statusFluxo(f21.flow), "pausado_por_sinal");
  for (const fl of [f20, poucos, velho]) assert.equal(await statusFluxo(fl.flow), "no_ar");
  const ev = await eventos(f21.flow);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].kind, "pausa");
  assert.equal(ev[0].actor_user_id, null);
  assert.equal(ev[0].motivo, motivoParada(21, 100));
  assert.deepEqual(ev[0].before, { status: "no_ar" });
  assert.deepEqual(ev[0].after, { status: "pausado_por_sinal", falhas: 21, total: 100, janelaMin: 60 });
  assert.equal((await contarFila({ flow: f21.flow }))["CANCELED:fluxo pausado pelo sistema"], 3);
  assert.ok(alertas.includes(`ig-fluxo-parado:${f21.flow}`));

  // Nunca volta sozinho: com a fila boa de novo, a próxima conferência não mexe.
  await p.$executeRaw`UPDATE instagram_outbox SET status = 'SENT' WHERE client_id = ${f21.cli.id} AND status = 'FAILED'`;
  assert.deepEqual(await pararFluxosPorFalha(p, at(MIN)), []);
  assert.equal(await statusFluxo(f21.flow), "pausado_por_sinal");
  assert.equal((await eventos(f21.flow)).length, 1);
});

test("corrida entre dois ciclos: um só pausa, um só evento", { skip }, async () => {
  ligarChave();
  const p = await db();
  const fl = await novoFluxo();
  await linhas(fl, 79, { status: "SENT" });
  await linhas(fl, 21, { status: "FAILED" });
  await linhas(fl, 10, { status: "PENDING" });
  const { pararFluxosPorFalha } = await lim();
  const [a, b] = await Promise.all([pararFluxosPorFalha(p, T0, () => {}), pararFluxosPorFalha(p, T0, () => {})]);
  assert.equal(a.length + b.length, 1);
  assert.equal((await eventos(fl.flow)).length, 1);
  assert.equal(await statusFluxo(fl.flow), "pausado_por_sinal");
  assert.equal((await contarFila({ flow: fl.flow }))["CANCELED:fluxo pausado pelo sistema"], 10);
});

test("ciclo da fila: a falha que passa de 20% pausa o fluxo no fim do ciclo, com zero envio depois", { skip }, async () => {
  ligarChave();
  await ligarMotor();
  const p = await db();
  const fl = await novoFluxo();
  await linhas(fl, 16, { status: "SENT" });
  await linhas(fl, 4, { status: "FAILED" });
  await linhas(fl, 1, { status: "PENDING" });
  const { pararFluxosPorFalha } = await lim();
  assert.deepEqual(await pararFluxosPorFalha(p, T0, () => {}), [], "20% com 20 envios não pausa");
  const erro551 = fetchFalso(() => new Response(JSON.stringify({ error: { message: "indisponível", code: 551 } }), { status: 400, headers: { "content-type": "application/json" } }));
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: erro551.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(erro551.calls.length, 1);
  assert.equal(await statusFluxo(fl.flow), "pausado_por_sinal");
  assert.equal((await eventos(fl.flow))[0].motivo.includes("5 de 21"), true);
});

test("linha de fluxo fora do ar é cancelada antes da Meta e a execução para", { skip }, async () => {
  ligarChave();
  await ligarMotor();
  const p = await db();
  const fl = await novoFluxo(undefined, "pausada");
  const [l] = await linhas(fl, 1, { status: "PENDING" });
  const net = fetchFalso();
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: net.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(net.calls.length, 0);
  assert.deepEqual(await contarFila({ flow: fl.flow }), { "CANCELED:fluxo fora do ar": 1 });
  const [r] = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM automation_runs WHERE id = ${l.run}`;
  assert.equal(r.status, "parada");
});

test("corrida com o executor: cancelar enquanto o passo grava a fila espera o passo e cancela a linha nova", { skip }, async () => {
  ligarChave();
  await ligarMotor();
  const p = await db();
  const fl = await novoFluxo();
  const n = ++seq;
  const contato = `${f!.prefixo}-ct-${n}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at, updated_at)
    VALUES (${contato}, ${fl.conta}, ${fl.cli.id}, ${fl.cli.organizationId}, 'instagram', ${`178418777${String(n).padStart(6, "0")}`}, ${T0}, ${T0})`;
  const { emitTrigger, runAutomationsOnce } = await motor();
  const { runId } = await p.$transaction((tx) => emitTrigger(tx, {
    clientId: fl.cli.id, organizationId: fl.cli.organizationId, flowId: fl.flow, channelAccountId: fl.conta,
    channelContactId: contato, evento: { id: `179100${n}`, tipo: "comentario", texto: "quero", em: T0 }, triggerKey: `comment:179100${n}`, agora: T0,
  }));
  assert.ok(runId);
  const { cancelOpenFor } = await canc();
  let cancel: Promise<unknown> | undefined;
  await runAutomationsOnce({
    agora: T0, db: p, atrasoEnvioMs: () => 0,
    antesDoCommit: async () => {
      cancel = p.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE automation_flows SET status = 'pausada' WHERE id = ${fl.flow}`;
        return cancelOpenFor(tx, { tipo: "fluxo", clientId: fl.cli.id, flowId: fl.flow }, "fluxo desligado", T0);
      });
      await new Promise((r) => setTimeout(r, 300));
    },
  });
  assert.deepEqual(await cancel, { execucoes: 1, passos: 1, fila: 1 });
  const key = stepKey({ clientId: fl.cli.id, runId: runId!, nodeId: "m1", passagem: 1 });
  const [o] = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM instagram_outbox WHERE source_id = ${key}`;
  assert.equal(o.status, "CANCELED");
  const net = fetchFalso();
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: net.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(net.calls.length, 0);
});

test("teto do app: no teto da hora ou do dia a linha espera sem chamar a Meta; alerta a 80%; chave desligada envia", { skip }, async () => {
  ligarChave();
  await ligarMotor();
  const p = await db();
  const a = await novoFluxo();
  const b = await novoFluxo();
  await linhas(a, 1, { status: "SENT", attempts: 3, ultima: at(-30 * MIN) });
  const [l] = await linhas(b, 1, { status: "PENDING" });
  const lerLinha = async () => (await p.$queryRaw<Array<{ status: string; last_error: string | null; next_attempt_at: Date }>>`
    SELECT status, last_error, next_attempt_at FROM instagram_outbox WHERE source_id = ${l.key}`)[0];

  await setting("instagram.appCap", { porHora: 3, porDia: 1000 });
  const net = fetchFalso();
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: net.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(net.calls.length, 0);
  let r = await lerLinha();
  assert.equal(r.status, "PENDING");
  assert.equal(r.last_error, "teto do app");
  assert.ok(r.next_attempt_at.getTime() > T0.getTime() && r.next_attempt_at.getTime() <= at(30 * MIN + 1000).getTime());

  await setting("instagram.appCap", { porHora: 600, porDia: 3 });
  await p.$executeRaw`UPDATE instagram_outbox SET next_attempt_at = ${T0} WHERE source_id = ${l.key}`;
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: net.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(net.calls.length, 0);
  r = await lerLinha();
  assert.equal(r.last_error, "teto do app");
  assert.ok(r.next_attempt_at.getTime() > at(H).getTime());

  // 80%: alerta e ainda passa (base de pelo menos 5 tentativas na hora: 5 de 6 = 83%).
  await linhas(a, 1, { status: "SENT", attempts: 2, ultima: at(-20 * MIN) });
  const [{ n: base }] = await p.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM instagram_outbox CROSS JOIN LATERAL unnest(attempt_times) t WHERE last_attempt_at > ${at(-H)} AND t > ${at(-H)}`;
  await setting("instagram.appCap", { porHora: base + 1, porDia: 100000 });
  const alertas: string[] = [];
  const v = await p.$transaction((tx) => (lim()).then((m) => m.vagaNoTetoApp(tx, T0, (k) => alertas.push(k))));
  assert.equal(v.ok, true);
  assert.deepEqual(alertas, ["ig-teto-app"]);

  // Chave desligada: o teto do app não existe.
  desligarChave();
  await setting("instagram.appCap", { porHora: 1, porDia: 1 });
  await p.$executeRaw`UPDATE instagram_outbox SET next_attempt_at = ${T0} WHERE source_id = ${l.key}`;
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: net.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(net.calls.length, 1);
  assert.equal((await lerLinha()).status, "SENT");
});

test("religar dentro da janela não re-pausa com falha velha; 20 tentativas novas com mais de 20% voltam a pausar", { skip }, async () => {
  ligarChave();
  const p = await db();
  const fl = await novoFluxo();
  await linhas(fl, 79, { status: "SENT" });
  await linhas(fl, 21, { status: "FAILED" });
  const { pararFluxosPorFalha } = await lim();
  assert.equal((await pararFluxosPorFalha(p, T0, () => {})).length, 1);
  await p.$executeRaw`UPDATE automation_flows SET status = 'no_ar' WHERE id = ${fl.flow}`;
  assert.deepEqual(await pararFluxosPorFalha(p, at(MIN), () => {}), []);
  assert.equal(await statusFluxo(fl.flow), "no_ar");
  await linhas(fl, 15, { status: "SENT", ultima: at(30_000) });
  await linhas(fl, 4, { status: "FAILED", ultima: at(30_000) });
  assert.deepEqual(await pararFluxosPorFalha(p, at(MIN), () => {}), [], "19 novas: abaixo do mínimo");
  await linhas(fl, 1, { status: "FAILED", ultima: at(30_000) });
  const [r] = await pararFluxosPorFalha(p, at(MIN), () => {});
  assert.deepEqual({ falhas: r.falhas, total: r.total }, { falhas: 5, total: 20 });
  assert.equal(await statusFluxo(fl.flow), "pausado_por_sinal");
  assert.equal((await eventos(fl.flow)).length, 2);
});

test("dois fluxos na mesma conta: as contagens não se misturam", { skip }, async () => {
  ligarChave();
  const p = await db();
  const a = await novoFluxo();
  const conta = { cli: a.cli, conta: a.conta, contaExt: a.contaExt };
  const b = await novoFluxo(conta);
  await linhas(a, 79, { status: "SENT" });
  await linhas(a, 21, { status: "FAILED" });
  await linhas(b, 100, { status: "SENT" });
  const c = await novoFluxo(conta);
  const d = await novoFluxo(conta);
  await linhas(c, 10, { status: "FAILED" });
  await linhas(d, 10, { status: "FAILED" });
  const parados = await (await lim()).pararFluxosPorFalha(p, T0, () => {});
  assert.deepEqual(parados.map((x) => [x.flowId, x.falhas, x.total]), [[a.flow, 21, 100]]);
  for (const fl of [b, c, d]) assert.equal(await statusFluxo(fl.flow), "no_ar");
});

test("cancelOpenFor fluxo com cliente errado não cancela nada; conta preserva linha que não é de automação", { skip }, async () => {
  ligarChave();
  const p = await db();
  const a = await novoFluxo();
  const outro = await novoFluxo();
  await linhas(a, 3, { status: "PENDING" });
  const { cancelOpenFor } = await canc();
  const r = await p.$transaction((tx) => cancelOpenFor(tx, { tipo: "fluxo", clientId: outro.cli.id, flowId: a.flow }, "x", T0));
  assert.deepEqual(r, { execucoes: 0, passos: 0, fila: 0 });
  assert.deepEqual(await contarFila({ flow: a.flow }), { PENDING: 3 });
  assert.deepEqual(await runsPorStatus(a.flow), { aguardando: 3 });

  const [l] = await linhas(a, 1, { status: "PENDING" });
  const [ct] = await p.$queryRaw<Array<{ channel_contact_id: string }>>`SELECT channel_contact_id FROM instagram_outbox WHERE source_id = ${l.key}`;
  await p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, text, status, next_attempt_at, expires_at)
    VALUES (${`${f!.prefixo}-ob-x${++seq}`}, ${a.cli.id}, ${a.conta}, ${ct.channel_contact_id}, 'TESTE', ${`${f!.prefixo}-src-${seq}`}, 'oi', 'PENDING', ${T0}, ${at(H)})`;
  const rc = await p.$transaction((tx) => cancelOpenFor(tx, { tipo: "conta", channelAccountId: a.conta }, "conta pausada", T0));
  assert.deepEqual(rc, { execucoes: 4, passos: 4, fila: 4 });
  assert.deepEqual(await contarFila({ conta: a.conta }), { "CANCELED:conta pausada": 4, PENDING: 1 });
});

test("teto do app com dois workers e duas contas disputando a última vaga: exatamente 1 envia, 1 espera, sem deadlock", { skip }, async () => {
  ligarChave();
  await ligarMotor();
  const p = await db();
  const a = await novoFluxo();
  const b = await novoFluxo();
  const [la] = await linhas(a, 1, { status: "PENDING" });
  const [lb] = await linhas(b, 1, { status: "PENDING" });
  const [{ n: base }] = await p.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM instagram_outbox CROSS JOIN LATERAL unnest(attempt_times) t WHERE last_attempt_at > ${at(-H)} AND t > ${at(-H)}`;
  await setting("instagram.appCap", { porHora: base + 1, porDia: 100000 });
  const net = fetchFalso();
  const { runInstagramOutboxOnce } = await ig();
  const rodar = (dono: string) => runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: net.fetchFn, getPageTokenFn: okToken, minGapMs: 0, lote: 1, dono });
  const res = await Promise.all([rodar("w1"), rodar("w2")]);
  assert.equal(res.reduce((s, r) => s + ("alugadas" in r ? r.alugadas : 0), 0), 2, "cada worker pegou uma conta");
  assert.equal(net.calls.length, 1);
  const st = await p.$queryRaw<Array<{ status: string; last_error: string | null }>>`
    SELECT status, last_error FROM instagram_outbox WHERE source_id IN (${la.key}, ${lb.key}) ORDER BY status`;
  assert.deepEqual(st.map((r) => [r.status, r.status === "SENT" ? null : r.last_error]), [["PENDING", "teto do app"], ["SENT", null]]);
});
