/**
 * IG.6/c com banco (Graph simulada por fetch falso, zero rede real):
 * - resposta pública ponta a ponta: fluxo -> fila (comment_id pub:<id>) -> POST /{comment-id}/replies na
 *   versão de config/metaGraph.ts -> passo feito -> execução segue e a resposta privada continua disponível;
 * - uma por comentário (outra execução no mesmo comentário não enfileira de novo);
 * - ambíguo = FAILED sem reenvio; aluguel vencido = FAILED sem chamada; "já respondido" não vira presumido (D106);
 * - teto próprio por hora da resposta pública, sem travar o Direct da mesma conta;
 * - chave desligada: nada entra na fila e linha pública já na fila fica segurada sem chamar a Meta;
 * - ice breakers: corpo e endereço, erros, conta de outro cliente, papéis, orgScope e chave (404);
 * - logs sem texto, @, IGSID ou token.
 *
 *   ALLOW_DB_TESTS=1 DATABASE_URL=.../growthos_ig6c_test node --import tsx --test src/modules/instagram/publicReply.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { logger } from "../../utils/logger.js";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { DEFAULT_META_GRAPH_API_VERSION } from "../../config/metaGraph.js";
import type { Grafo } from "../automations/graph.js";
import { stepKey } from "../automations/stepKey.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 9).toString("base64");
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
const motor = () => import("../automations/index.js");
const ig = () => import("./instagram.send.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (ms: number) => new Date(T0.getTime() + ms);
const TEXTO_PUB = "Te chamei no Direct, confere lá!";
const TOKEN = "EAA_FAKE_PAGE_TOKEN_123456789012345";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function comChave(nome: string, valor: string | undefined) {
  if (valor === undefined) delete process.env[nome];
  else process.env[nome] = valor;
}

afterEach(async () => {
  comChave("IG_PUBLIC_REPLY_ENABLED", undefined);
  comChave("IG_ICE_BREAKERS_ENABLED", undefined);
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = ANY(${CHAVES})`;
});

after(async () => {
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
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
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

const G_PUB: Grafo = {
  schemaVersion: 1,
  id: "g-ig6c",
  gatilho: { tipo: "comentario", palavras: ["quero"] },
  inicio: "pub",
  nos: [
    { id: "pub", tipo: "resposta_publica", sideEffect: "publico", texto: TEXTO_PUB },
    { id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Aqui está seu link exclusivo!" },
    { id: "f", tipo: "fim", sideEffect: "nenhum" },
  ] as Grafo["nos"],
  arestas: [
    { de: "pub", rotulo: "proximo", para: "m1" },
    { de: "m1", rotulo: "proximo", para: "f" },
  ],
};

type Cli = { id: string; organizationId: string };
interface Cenario { cli: Cli; conta: string; pageId: string; flow: string; contato: string; igsid: string }

async function criarCenario(opts: { cli?: Cli; pageId?: string | null } = {}): Promise<Cenario> {
  const p = await db();
  const cli = opts.cli ?? ((await f!.cliente()) as Cli);
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const contaExt = `178415000${String(n).padStart(6, "0")}`;
  const pageId = opts.pageId === undefined ? `900200${n}` : opts.pageId;
  const flow = `${f!.prefixo}-fl-${n}`;
  const versao = `${flow}-v1`;
  const contato = `${f!.prefixo}-ct-${n}`;
  const igsid = `178415999${String(n).padStart(6, "0")}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type, page_id)
    VALUES (${conta}, 'instagram', ${contaExt}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'facebook', ${pageId})`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, username, display_name, last_inbound_at, updated_at)
    VALUES (${contato}, ${conta}, ${cli.id}, ${cli.organizationId}, 'instagram', ${igsid}, 'ana.secreta', 'Ana Clara Secreta', ${T0}, ${T0})`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo-ig6c', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${versao}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(G_PUB)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${versao} WHERE id = ${flow}`;
  return { cli, conta, pageId: pageId ?? "", flow, contato, igsid };
}

async function emitirERodar(c: Cenario, commentId = `179100${++seq}`, flow = c.flow) {
  const p = await db();
  const { emitTrigger, runAutomationsOnce } = await motor();
  const { runId } = await p.$transaction((tx) =>
    emitTrigger(tx, {
      clientId: c.cli.id, organizationId: c.cli.organizationId, flowId: flow, channelAccountId: c.conta,
      channelContactId: c.contato, evento: { id: commentId, tipo: "comentario", texto: "quero!", em: T0 },
      triggerKey: `comment:${commentId}`, agora: T0,
    }),
  );
  assert.ok(runId);
  await runAutomationsOnce({ agora: T0, db: p, atrasoEnvioMs: () => 0 });
  return { runId, commentId, pub: stepKey({ clientId: c.cli.id, runId, nodeId: "pub", passagem: 1 }), dm: stepKey({ clientId: c.cli.id, runId, nodeId: "m1", passagem: 1 }) };
}

async function linha(sourceId: string) {
  const [r] = await (await db()).$queryRaw<Array<{ status: string; comment_id: string | null; ambiguous: boolean; presumed: boolean; last_error: string | null; provider_message_id: string | null; attempts: number; text: string }>>`
    SELECT status, comment_id, ambiguous, presumed, last_error, provider_message_id, attempts, text FROM instagram_outbox WHERE source_id = ${sourceId}`;
  return r;
}
async function passo(key: string) {
  const [r] = await (await db()).$queryRaw<Array<{ state: string; outcome: string | null }>>`
    SELECT state, outcome FROM automation_run_steps WHERE idempotency_key = ${key}`;
  return r;
}

type Chamada = { url: string; body: any; auth: string | null };
function fetchFalso(resp: (n: number) => Response | Promise<Response> = () => jsonRes({ id: "17999000111" })) {
  const calls: Chamada[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")), auth: h.get("authorization") });
    return resp(calls.length);
  }) as typeof fetch;
  return { calls, fetchFn };
}
const okToken = async () => TOKEN;

test("IG.6/c: resposta pública ponta a ponta, uma chamada a /{comment-id}/replies e a privada continua livre", { skip }, async () => {
  comChave("IG_PUBLIC_REPLY_ENABLED", "1");
  await ligarMotor();
  const p = await db();
  const c = await criarCenario();
  const e = await emitirERodar(c);
  const l = await linha(e.pub);
  assert.equal(l?.status, "PENDING");
  assert.equal(l?.comment_id, `pub:${e.commentId}`);
  assert.equal(l?.text, TEXTO_PUB);
  assert.equal((await passo(e.pub))?.state, "aguardando");

  const fk = fetchFalso();
  const r = await (await ig()).runInstagramOutboxOnce({ agora: at(60_000), db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(fk.calls.length, 1);
  assert.equal(fk.calls[0].url, `https://graph.facebook.com/${DEFAULT_META_GRAPH_API_VERSION}/${e.commentId}/replies`);
  assert.deepEqual(fk.calls[0].body, { message: TEXTO_PUB });
  assert.equal(fk.calls[0].auth, `Bearer ${TOKEN}`);
  assert.equal((r as { enviadas: number }).enviadas, 1);
  const depois = await linha(e.pub);
  assert.equal(depois?.status, "SENT");
  assert.equal(depois?.provider_message_id, "17999000111");
  assert.equal((await passo(e.pub))?.state, "feito");

  // A execução segue: a resposta privada usa o comentário puro (não foi gasta pela pública).
  await (await motor()).runAutomationsOnce({ agora: at(61_000), db: p, atrasoEnvioMs: () => 0 });
  assert.equal((await linha(e.dm))?.comment_id, e.commentId);
});

test("IG.6/c: uma resposta pública por comentário (outro fluxo no mesmo comentário não repete)", { skip }, async () => {
  comChave("IG_PUBLIC_REPLY_ENABLED", "1");
  await ligarMotor();
  const p = await db();
  const c = await criarCenario();
  const e1 = await emitirERodar(c);
  // Segundo fluxo, mesma conta e mesmo comentário.
  const flow2 = `${c.flow}-b`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow2}, ${c.cli.id}, ${c.cli.organizationId}, ${c.conta}, 'fluxo-ig6c-b', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow2}-v1`}, ${flow2}, ${c.cli.id}, ${c.cli.organizationId}, 1, 1, ${JSON.stringify(G_PUB)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow2}-v1`} WHERE id = ${flow2}`;
  const outro = await p.$executeRaw`UPDATE automation_runs SET status = 'concluida' WHERE id = ${e1.runId}`;
  assert.equal(outro, 1);
  const e2 = await emitirERodar(c, e1.commentId, flow2);
  const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM instagram_outbox WHERE channel_account_id = ${c.conta} AND comment_id = ${`pub:${e1.commentId}`}`;
  assert.equal(n, 1);
  assert.deepEqual(await passo(e2.pub), { state: "cancelado", outcome: "comentário já tem resposta pública" });
  await p.$executeRaw`DELETE FROM automation_runs WHERE flow_id = ${flow2}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL WHERE id = ${flow2}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE flow_id = ${flow2}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE id = ${flow2}`;
});

test("IG.6/c (D106): ambíguo vira FAILED sem reenvio; aluguel vencido vira FAILED sem chamada", { skip }, async () => {
  comChave("IG_PUBLIC_REPLY_ENABLED", "1");
  await ligarMotor();
  const p = await db();
  const { runInstagramOutboxOnce } = await ig();
  for (const resp of [() => jsonRes({ error: { message: "x", code: 2 } }, 503), () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }]) {
    const c = await criarCenario();
    const e = await emitirERodar(c);
    const fk = fetchFalso(resp as () => Response);
    await runInstagramOutboxOnce({ agora: at(60_000), db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
    const l = await linha(e.pub);
    assert.equal(l?.status, "FAILED");
    assert.equal(l?.ambiguous, true);
    await runInstagramOutboxOnce({ agora: at(3_600_000), db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
    assert.equal(fk.calls.length, 1, "nunca reenvia");
    assert.equal((await passo(e.pub))?.state, "falhou");
  }
  // Aluguel vencido depois de tentar: FAILED sem chamar a Meta.
  const c = await criarCenario();
  const e = await emitirERodar(c);
  await p.$executeRaw`UPDATE instagram_outbox SET status = 'SENDING', attempts = 1, locked_until = ${at(-1000)}, lock_owner = 'morto' WHERE source_id = ${e.pub}`;
  const fk = fetchFalso();
  await runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(fk.calls.length, 0);
  assert.equal((await linha(e.pub))?.status, "FAILED");
});

test("IG.6/c (D106): \"já respondido\" na pública é falha, nunca SENT presumido", { skip }, async () => {
  comChave("IG_PUBLIC_REPLY_ENABLED", "1");
  await ligarMotor();
  const p = await db();
  const c = await criarCenario();
  const e = await emitirERodar(c);
  const fk = fetchFalso(() => jsonRes({ error: { message: "already replied", code: 10, error_subcode: 2534022 } }, 400));
  await (await ig()).runInstagramOutboxOnce({ agora: at(60_000), db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  const l = await linha(e.pub);
  assert.equal(l?.status, "FAILED");
  assert.equal(l?.presumed, false);
});

test("IG.6/c: teto por hora da resposta pública adia só as públicas da conta", { skip }, async () => {
  comChave("IG_PUBLIC_REPLY_ENABLED", "1");
  await ligarMotor();
  const p = await db();
  const c = await criarCenario();
  const a = await emitirERodar(c);
  const ct2 = `${c.contato}-2`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at, updated_at)
    VALUES (${ct2}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, 'instagram', '178415777000001', ${T0}, ${T0})`;
  const { emitTrigger, runAutomationsOnce } = await motor();
  const cm2 = `179200${++seq}`;
  const { runId } = await p.$transaction((tx) => emitTrigger(tx, {
    clientId: c.cli.id, organizationId: c.cli.organizationId, flowId: c.flow, channelAccountId: c.conta, channelContactId: ct2,
    evento: { id: cm2, tipo: "comentario", texto: "quero", em: T0 }, triggerKey: `comment:${cm2}`, agora: T0,
  }));
  await runAutomationsOnce({ agora: T0, db: p, atrasoEnvioMs: () => 0 });
  const b = stepKey({ clientId: c.cli.id, runId: runId!, nodeId: "pub", passagem: 1 });
  // Linha de Direct na mesma conta, não pública.
  await p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at)
    VALUES (${`${f!.prefixo}-dm-${++seq}`}, ${c.cli.id}, ${c.conta}, ${c.contato}, 'TESTE', ${`${f!.prefixo}-dm-src`}, ${`179300${seq}`}, 'oi', 'PENDING', ${T0}, ${at(86_400_000)})`;

  const fk = fetchFalso((n) => jsonRes({ id: `1799${n}`, message_id: `mid.${n}`, recipient_id: "1" }));
  const { runInstagramOutboxOnce } = await ig();
  for (let i = 0; i < 4; i++) {
    await runInstagramOutboxOnce({ agora: at(60_000 + i * 1000), db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0, publicHourlyCap: 1, porConta: 3 });
  }
  const estados = [(await linha(a.pub))?.status, (await linha(b))?.status].sort();
  assert.deepEqual(estados, ["PENDING", "SENT"]);
  const adiada = (await linha(a.pub))?.status === "PENDING" ? await linha(a.pub) : await linha(b);
  assert.equal(adiada?.last_error, "teto por hora da resposta pública");
  assert.equal((await linha(`${f!.prefixo}-dm-src`))?.status, "SENT", "o Direct da conta não para no teto da pública");
  assert.equal(fk.calls.filter((x) => x.url.endsWith("/replies")).length, 1);
});

test("IG.6/c chave desligada: nada entra na fila e linha pública já na fila fica segurada sem chamar a Meta", { skip }, async () => {
  await ligarMotor();
  const p = await db();
  const c = await criarCenario();
  const e = await emitirERodar(c);
  const [{ n }] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM instagram_outbox WHERE channel_account_id = ${c.conta}`;
  assert.equal(n, 0);
  // Linha pública que entrou com a chave ligada.
  await p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at)
    VALUES (${`${f!.prefixo}-pb-${++seq}`}, ${c.cli.id}, ${c.conta}, ${c.contato}, 'TESTE', ${e.pub}, ${`pub:${e.commentId}`}, ${TEXTO_PUB}, 'PENDING', ${T0}, ${at(86_400_000)})`;
  const fk = fetchFalso();
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(fk.calls.length, 0);
  const l = await linha(e.pub);
  assert.equal(l?.status, "PENDING");
  assert.equal(l?.attempts, 0);
  assert.equal(l?.last_error, "resposta pública desligada");
});

test("IG.6/c: logs sem texto, @, IGSID nem token", { skip }, async () => {
  comChave("IG_PUBLIC_REPLY_ENABLED", "1");
  await ligarMotor();
  const p = await db();
  const linhas: string[] = [];
  const orig = { info: logger.info, warn: logger.warn, error: logger.error };
  const cap = (fn: (...a: unknown[]) => unknown) => (...a: unknown[]) => { linhas.push(JSON.stringify(a)); return fn.apply(logger, a as never); };
  logger.info = cap(orig.info) as never; logger.warn = cap(orig.warn) as never; logger.error = cap(orig.error) as never;
  try {
    const c = await criarCenario();
    await emitirERodar(c);
    const fk = fetchFalso(() => jsonRes({ error: { message: `Invalid token ${TOKEN} ${TEXTO_PUB}`, code: 190 } }, 400));
    await (await ig()).runInstagramOutboxOnce({ agora: at(60_000), db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0, onTokenInvalidAlert: () => {} });
    const { configurarIceBreakers } = await import("./iceBreakers.service.js");
    await configurarIceBreakers({ clientId: c.cli.id, channelAccountId: c.conta, perguntas: ["Pergunta secreta?"], getPageTokenFn: okToken, fetchFn: fetchFalso(() => jsonRes({ result: "success" })).fetchFn });
    assert.ok(linhas.length > 0);
    const tudo = linhas.join("\n");
    for (const proibido of [TEXTO_PUB, TOKEN, "ana.secreta", "Ana Clara", c.igsid, "Pergunta secreta"]) assert.ok(!tudo.includes(proibido), proibido);
  } finally {
    Object.assign(logger, orig);
  }
});

test("revisão: linha pública vencida com a chave desligada vira CANCELED expirado, não fica segurada", { skip }, async () => {
  await ligarMotor();
  const p = await db();
  const c = await criarCenario();
  const src = `${f!.prefixo}-venc-${++seq}`;
  await p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at)
    VALUES (${`${src}-id`}, ${c.cli.id}, ${c.conta}, ${c.contato}, 'TESTE', ${src}, ${`pub:179400${seq}`}, ${TEXTO_PUB}, 'PENDING', ${at(-2000)}, ${at(-1000)})`;
  const fk = fetchFalso();
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  assert.equal(fk.calls.length, 0);
  const l = await linha(src);
  assert.equal(l?.status, "CANCELED");
  assert.equal(l?.last_error, "expirado");
});

test("revisão: automations.run desligada no meio do lote cancela a linha vencida como expirado e segura a válida", { skip }, async () => {
  comChave("IG_PUBLIC_REPLY_ENABLED", "1");
  await ligarMotor();
  const p = await db();
  const a = await criarCenario();
  const b = await criarCenario();
  const c = await criarCenario();
  const ins = async (cen: Cenario, src: string, prox: Date, exp: Date) => p.$executeRaw`
    INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at)
    VALUES (${`${src}-id`}, ${cen.cli.id}, ${cen.conta}, ${cen.contato}, 'TESTE', ${src}, ${`pub:179500${++seq}`}, ${TEXTO_PUB}, 'PENDING', ${prox}, ${exp})`;
  const sa = `${f!.prefixo}-ra-${++seq}`, sb = `${f!.prefixo}-rb-${++seq}`, sc = `${f!.prefixo}-rc-${++seq}`;
  await ins(a, sa, at(-3000), at(86_400_000));
  await ins(b, sb, at(-2000), at(-1000));
  await ins(c, sc, at(-1000), at(86_400_000));
  const fk = fetchFalso();
  // Depois do primeiro envio, a chave automations.run desliga.
  const desliga = async () => {
    const value = JSON.stringify({ desligado: true, motivo: "teste", por: "teste", em: T0.toISOString() });
    await p.$executeRaw`UPDATE app_settings SET value = ${value}::jsonb WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  };
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: fk.fetchFn, getPageTokenFn: okToken, minGapMs: 0, onComplete: desliga });
  assert.equal(fk.calls.length, 1);
  assert.equal((await linha(sa))?.status, "SENT");
  assert.deepEqual([(await linha(sb))?.status, (await linha(sb))?.last_error], ["CANCELED", "expirado"]);
  assert.deepEqual([(await linha(sc))?.status, (await linha(sc))?.last_error], ["PENDING", "automations.run desligada"]);
});

test("revisão: execução que espera e recebe outro comentário responde em público no comentário de origem", { skip }, async () => {
  comChave("IG_PUBLIC_REPLY_ENABLED", "1");
  await ligarMotor();
  const p = await db();
  const c = await criarCenario();
  // Direct primeiro, depois a pública.
  const g: Grafo = {
    ...G_PUB,
    inicio: "m1",
    arestas: [
      { de: "m1", rotulo: "proximo", para: "pub" },
      { de: "pub", rotulo: "proximo", para: "f" },
    ],
  };
  await p.$executeRaw`UPDATE automation_flow_versions SET graph = ${JSON.stringify(g)}::jsonb WHERE flow_id = ${c.flow}`;
  const e = await emitirERodar(c);
  assert.equal((await linha(e.dm))?.status, "PENDING");
  const { reportStepOutcome, runAutomationsOnce } = await motor();
  await p.$transaction((tx) => reportStepOutcome(tx, e.dm, "feito", at(1000)));
  // Chega outro comentário da mesma pessoa e vira o evento gravado da execução.
  const novo = { id: `179600${++seq}`, tipo: "comentario", texto: "quero de novo", em: at(2000).toISOString() };
  await p.$executeRaw`UPDATE automation_runs SET state = jsonb_set(state, '{evento}', ${JSON.stringify(novo)}::jsonb) WHERE id = ${e.runId}`;
  await runAutomationsOnce({ agora: at(3000), db: p, atrasoEnvioMs: () => 0 });
  const pub = stepKey({ clientId: c.cli.id, runId: e.runId, nodeId: "pub", passagem: 1 });
  assert.equal((await linha(pub))?.comment_id, `pub:${e.commentId}`);
});

// ---------------------------------------------------------------------------
// Ice breakers
// ---------------------------------------------------------------------------
test("IG.6/c ice breakers: corpo e endereço na versão de config/metaGraph.ts; erros traduzidos; conta de outro cliente", { skip }, async () => {
  const { configurarIceBreakers } = await import("./iceBreakers.service.js");
  const c = await criarCenario();
  const ok = fetchFalso(() => jsonRes({ result: "success" }));
  const r = await configurarIceBreakers({ clientId: c.cli.id, channelAccountId: c.conta, perguntas: ["Qual o preço?", "Como funciona?"], getPageTokenFn: okToken, fetchFn: ok.fetchFn });
  assert.deepEqual(r, { ok: true, perguntas: 2 });
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].url, `https://graph.facebook.com/${DEFAULT_META_GRAPH_API_VERSION}/${c.pageId}/messenger_profile?platform=instagram`);
  assert.equal(ok.calls[0].auth, `Bearer ${TOKEN}`);
  assert.deepEqual(ok.calls[0].body.ice_breakers[0].call_to_actions[1], { question: "Como funciona?", payload: "ICE_BREAKER_2" });

  const casos: Array<[() => Response, string]> = [
    [() => jsonRes({ error: { message: "x", code: 190 } }, 400), "IG_TOKEN_INVALID"],
    [() => jsonRes({ error: { message: "x", code: 200 } }, 403), "IG_PERMISSION"],
    [() => jsonRes({ error: { message: "x", code: 4 } }, 400), "IG_RATE_LIMIT"],
    [() => jsonRes({ error: { message: "x", code: 2 } }, 503), "IG_AMBIGUOUS"],
    [() => jsonRes({ result: "nope" }), "IG_AMBIGUOUS"],
    [() => jsonRes({ error: { message: "x", code: 100 } }, 400), "IG_REJECTED"],
  ];
  for (const [resp, code] of casos) {
    const fk = fetchFalso(resp);
    const x = await configurarIceBreakers({ clientId: c.cli.id, channelAccountId: c.conta, perguntas: ["Oi?"], getPageTokenFn: okToken, fetchFn: fk.fetchFn });
    assert.equal(x.ok ? "ok" : x.code, code);
    assert.equal(fk.calls.length, 1, "1 tentativa");
  }

  const outro = await criarCenario();
  const zero = fetchFalso();
  const y = await configurarIceBreakers({ clientId: c.cli.id, channelAccountId: outro.conta, perguntas: ["Oi?"], getPageTokenFn: okToken, fetchFn: zero.fetchFn });
  assert.equal(y.ok ? "ok" : y.code, "IG_ACCOUNT_NOT_FOUND");
  const semPagina = await criarCenario({ pageId: null });
  const z = await configurarIceBreakers({ clientId: semPagina.cli.id, channelAccountId: semPagina.conta, perguntas: ["Oi?"], getPageTokenFn: okToken, fetchFn: zero.fetchFn });
  assert.equal(z.ok ? "ok" : z.code, "IG_ACCOUNT_UNAVAILABLE");
  assert.equal(zero.calls.length, 0);
});

function resFalso() {
  const out: { status: number; body: any } = { status: 200, body: null };
  const res = {
    status(n: number) { out.status = n; return res; },
    json(b: unknown) { out.body = b; return res; },
  };
  return { out, res: res as never };
}

test("IG.6/c ice breakers pela rota: chave desligada 404; só OWNER/ADMIN; orgScope; texto inválido 400", { skip }, async () => {
  const { putIceBreakers } = await import("./iceBreakers.controller.js");
  const c = await criarCenario();
  const user = (role: string, extra: Record<string, unknown> = {}) => ({ id: "u1", role, organizationId: c.cli.organizationId, ...extra });
  const req = (u: unknown, body: unknown = { perguntas: ["Oi?"] }, clientId = c.cli.id) => ({ user: u, params: { clientId, accountId: c.conta }, body }) as never;

  let r = resFalso();
  await putIceBreakers(req(user("OWNER")), r.res);
  assert.equal(r.out.status, 404, "chave desligada");

  comChave("IG_ICE_BREAKERS_ENABLED", "1");
  for (const role of ["GESTOR", "COLLABORATOR", "CLIENT"]) {
    r = resFalso();
    await putIceBreakers(req(user(role)), r.res);
    assert.equal(r.out.status, 403, role);
  }
  r = resFalso();
  await putIceBreakers(req(user("ADMIN", { access: { [c.cli.id]: {} } })), r.res);
  assert.equal(r.out.status, 403, "usuário restrito");

  r = resFalso();
  await putIceBreakers(req({ id: "u2", role: "OWNER", organizationId: `${f!.prefixo}-outra-org` }), r.res);
  assert.equal(r.out.status, 404, "cliente de outra organização");

  r = resFalso();
  await putIceBreakers(req(user("ADMIN"), { perguntas: [] }), r.res);
  assert.equal(r.out.status, 400);
  assert.equal(r.out.body.error, "Envie de 1 a 4 perguntas.");
});
