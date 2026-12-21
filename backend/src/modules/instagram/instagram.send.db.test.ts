/**
 * Testes com banco da IG.6/a (Graph API simulada com fetch falso, zero rede real):
 * - chave automations.run ausente/desligada bloqueia tudo;
 * - integração transacional com automations/executor.ts (enfileira na mesma tx, rollback limpa ambos,
 *   conclusão transacional retoma execução e erro no handler desfaz estado final);
 * - resultado ambíguo (timeout/5xx -> ambiguous=true + retry_reason='ambiguous' -> "já respondido"
 *   vira SENT presumido ENVIADO_ANTES; "já respondido" sem tentativa prévia vira SKIPPED;
 *   ambíguo sem comment_id nunca reenvia às cegas; aluguel vencido de SENDING vira ambíguo);
 * - cada erro do mapa 5.7 (10/2018278, 551, 4/32/613/80002, 190 com pausa só da conta IG + 1 aviso/24h,
 *   200 sem pausar, comentário apagado, comentário expirado > 7 dias);
 * - freios (sends.all, instagram.send, pausa do cliente, descadastro);
 * - throttle por conta no banco (1/s, teto por hora, rodízio justo entre clientes, isolamento por conta);
 * - concorrência (dois workers em paralelo, zero envio duplicado);
 * - FK composta cliente/conta/contato e privacidade nos logs (nunca texto, nome, @, IGSID ou token).
 *
 *   ALLOW_DB_TESTS=1 DATABASE_URL=.../growthos_ig6a_test node --import tsx --test src/modules/instagram/instagram.send.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac, hkdfSync, randomUUID } from "node:crypto";
import { parseEncryptionKey } from "../../utils/crypto.js";
import { logger } from "../../utils/logger.js";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { Grafo } from "../automations/graph.js";
import { stepKey } from "../automations/stepKey.js";
import { createDeduper } from "../ops/alertOps.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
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
const H = 3_600_000;
const DAY = 24 * H;

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

async function limparFilas() {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
}

after(async () => {
  if (!f) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = ANY(${CHAVES})`;
  await limparFilas();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM organic_comments WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM organic_stores WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_triggers WHERE client_id LIKE ${like}`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = NULL, draft_version_id = NULL WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${like}`;
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE client_id LIKE ${like}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

test("hora do provedor prevalece sobre recebimento tardio no servidor", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();
  const e = await emitirERodar(c);
  await p.$executeRaw`UPDATE instagram_outbox SET comment_id = NULL WHERE source_id = ${e.stepIdemp}`;
  await p.$executeRaw`UPDATE channel_contacts SET last_inbound_at = NULL WHERE id = ${c.contato}`;
  await p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, provider_at, created_at)
    VALUES ('instagram', ${c.conta}, ${c.contaExt}, ${c.igsid}, ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'message', ${`message-${seq}`}, ${at(-DAY - 1000)}, ${T0})`;
  const f = okFetch();
  await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: f.fetchFn, getPageTokenFn: okToken });
  assert.equal((await lerOutbox(e.stepIdemp))?.status, "NOT_SENT");
  assert.equal(f.calls.length, 0);
});

test("mensagem recebida agora com hora futura do provedor abre Direct; comentário não abre", { skip }, async () => {
  await ligar();
  const p = await db();
  for (const [kind, esperado] of [["message", "SENT"], ["comment", "NOT_SENT"]] as const) {
    const c = await criarCenario();
    const e = await emitirERodar(c);
    await p.$executeRaw`UPDATE instagram_outbox SET comment_id = NULL WHERE source_id = ${e.stepIdemp}`;
    await p.$executeRaw`UPDATE channel_contacts SET last_inbound_at = NULL WHERE id = ${c.contato}`;
    await p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id, organization_id, scope, kind, dedupe_key, provider_at, created_at)
      VALUES ('instagram', ${c.conta}, ${c.contaExt}, ${c.igsid}, ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', ${kind}, ${`janela-${seq}`}, ${at(60_000)}, ${T0})`;
    const fetch = okFetch();
    await (await ig()).runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: fetch.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
    assert.equal((await lerOutbox(e.stepIdemp))?.status, esperado);
    assert.equal(fetch.calls.length, esperado === "SENT" ? 1 : 0);
  }
});

afterEach(async () => {
  if (!enabled) return;
  await limparFilas();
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

const G_SIMPLES: Grafo = {
  schemaVersion: 1,
  id: "g-ig6a",
  gatilho: { tipo: "comentario", palavras: ["quero"] },
  inicio: "m1",
  nos: [
    { id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "Aqui está seu link exclusivo!" },
    { id: "f", tipo: "fim", sideEffect: "nenhum" },
  ] as Grafo["nos"],
  arestas: [{ de: "m1", rotulo: "proximo", para: "f" }],
};

type Cli = { id: string; organizationId: string };
interface Cenario {
  cli: Cli;
  conta: string;
  contaExt: string;
  pageId: string;
  flow: string;
  versao: string;
  contato: string;
  igsid: string;
}

async function criarCenario(opts: { pageId?: string | null; cli?: Cli; store?: boolean } = {}): Promise<Cenario> {
  const p = await db();
  const cli = opts.cli ?? ((await f!.cliente()) as Cli);
  const n = ++seq;
  const conta = `${f!.prefixo}-ca-${n}`;
  const contaExt = `178414000${String(n).padStart(6, "0")}`;
  const pageId = opts.pageId === undefined ? `900100${n}` : opts.pageId;
  const flow = `${f!.prefixo}-fl-${n}`;
  const versao = `${flow}-v1`;
  const contato = `${f!.prefixo}-ct-${n}`;
  const igsid = `178414999${String(n).padStart(6, "0")}`;

  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type, page_id)
    VALUES (${conta}, 'instagram', ${contaExt}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'facebook', ${pageId})`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, username, display_name, last_inbound_at, updated_at)
    VALUES (${contato}, ${conta}, ${cli.id}, ${cli.organizationId}, 'instagram', ${igsid}, 'ana.secreta', 'Ana Clara Secreta', ${T0}, ${T0})`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo-ig6a', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${versao}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(G_SIMPLES)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${versao} WHERE id = ${flow}`;
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords)
    VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, 'comentario', ARRAY['quero'])`;
  if (opts.store) {
    await p.$executeRaw`INSERT INTO organic_stores (client_id, ig_user_id, data, updated_at, token_is_valid)
      VALUES (${cli.id}, ${contaExt}, '{}'::jsonb, ${T0}, true)`;
  }
  return { cli, conta, contaExt, pageId: pageId ?? "", flow, versao, contato, igsid };
}

async function novoContato(c: Cenario): Promise<{ id: string; igsid: string }> {
  const p = await db();
  const n = ++seq;
  const id = `${f!.prefixo}-ct-${n}`;
  const igsid = `178414888${String(n).padStart(6, "0")}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at, updated_at)
    VALUES (${id}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, 'instagram', ${igsid}, ${T0}, ${T0})`;
  return { id, igsid };
}

async function emitirERodar(c: Cenario, opts: { commentId?: string; contato?: string; em?: Date; atraso?: number; antesDoCommit?: () => Promise<void> } = {}) {
  const p = await db();
  const { emitTrigger, runAutomationsOnce } = await motor();
  const commentId = opts.commentId ?? `179000${++seq}`;
  const ct = opts.contato ?? c.contato;
  const { runId } = await p.$transaction((tx) =>
    emitTrigger(tx, {
      clientId: c.cli.id,
      organizationId: c.cli.organizationId,
      flowId: c.flow,
      channelAccountId: c.conta,
      channelContactId: ct,
      evento: { id: commentId, tipo: "comentario", texto: "quero!", em: opts.em ?? T0 },
      triggerKey: `comment:${commentId}`,
      agora: T0,
    }),
  );
  assert.ok(runId);
  const res = await runAutomationsOnce({
    agora: T0,
    db: p,
    atrasoEnvioMs: () => opts.atraso ?? 0,
    antesDoCommit: opts.antesDoCommit,
  });
  return { runId, commentId, stepIdemp: stepKey({ clientId: c.cli.id, runId, nodeId: "m1", passagem: 1 }), res };
}

async function descadastrar(cli: Cli, igsid: string) {
  const master = parseEncryptionKey(process.env.APP_ENCRYPTION_KEY!)!;
  const k = Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), "growthos:contact-suppression", 32));
  const hash = createHmac("sha256", k).update(`instagram:${igsid}`, "utf8").digest("hex");
  await (await db()).$executeRaw`INSERT INTO contact_suppressions (id, channel, scope, organization_id, client_id, contact_hash, origin)
    VALUES (${randomUUID()}, 'instagram', 'client', ${cli.organizationId}, ${cli.id}, ${hash}, 'mensagem')`;
}

type OutboxRow = {
  id: string;
  status: string;
  attempts: number;
  ambiguous: boolean;
  presumed: boolean;
  retry_reason: string | null;
  provider_message_id: string | null;
  last_error: string | null;
  comment_id: string | null;
  source_id: string;
  next_attempt_at: Date;
  sent_at: Date | null;
};

async function lerOutbox(sourceId: string): Promise<OutboxRow | undefined> {
  const [r] = await (await db()).$queryRaw<OutboxRow[]>`
    SELECT id, status, attempts, ambiguous, presumed, retry_reason, provider_message_id, last_error,
      comment_id, source_id, next_attempt_at, sent_at
    FROM instagram_outbox WHERE source_id = ${sourceId}`;
  return r;
}

async function lerRun(runId: string) {
  const [r] = await (await db()).$queryRaw<Array<{ status: string; reason: string | null }>>`
    SELECT status, reason FROM automation_runs WHERE id = ${runId}`;
  return r;
}

async function lerStep(sourceId: string) {
  const [r] = await (await db()).$queryRaw<Array<{ state: string; outcome: string | null }>>`
    SELECT state, outcome FROM automation_run_steps WHERE idempotency_key = ${sourceId}`;
  return r;
}

const okToken = async () => "EAA_FAKE_PAGE_TOKEN_123456789012345";
const okFetch = (): { fetchFn: typeof fetch; calls: Array<{ url: string; body: any }> } => {
  const calls: Array<{ url: string; body: any }> = [];
  return {
    calls,
    fetchFn: async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
      return jsonRes({ recipient_id: "17841400001", message_id: `mid.${calls.length}` });
    },
  };
};

test("Direct respeita a última mensagem, inclusive as bordas e relógio adiantado", { skip }, async () => {
  await ligar();
  const p = await db();
  const { runInstagramOutboxOnce } = await ig();
  for (const [idade, esperado] of [[DAY - 60_000, "SENT"], [DAY, "NOT_SENT"], [DAY + 1000, "NOT_SENT"], [-60_000, "NOT_SENT"]] as const) {
    const c = await criarCenario();
    const e = await emitirERodar(c);
    await p.$executeRaw`UPDATE instagram_outbox SET comment_id = NULL WHERE source_id = ${e.stepIdemp}`;
    await p.$executeRaw`UPDATE channel_contacts SET last_inbound_at = ${at(-idade)} WHERE id = ${c.contato}`;
    const f = okFetch();
    await runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: f.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
    const row = await lerOutbox(e.stepIdemp);
    assert.equal(row?.status, esperado);
    assert.equal(f.calls.length, esperado === "SENT" ? 1 : 0);
    if (esperado === "SENT") assert.deepEqual(f.calls[0].body.recipient, { id: c.igsid });
    else assert.equal(row?.last_error, "pulado, janela fechada");
  }
});

// ---------------------------------------------------------------------------
// 1. Bloqueio sem automations.run
// ---------------------------------------------------------------------------
test("automations.run ausente ou desligada: bloqueia o worker com zero chamadas", { skip }, async () => {
  await ligar();
  const c = await criarCenario();
  const { stepIdemp } = await emitirERodar(c);
  const p = await db();
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;

  const f1 = okFetch();
  const { runInstagramOutboxOnce } = await ig();
  assert.deepEqual(
    await runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: f1.fetchFn, getPageTokenFn: okToken }),
    { bloqueado: "automations.run" },
  );
  assert.equal(f1.calls.length, 0);
  assert.equal((await lerOutbox(stepIdemp))?.status, "PENDING");

  await chave("automations.run", true);
  assert.deepEqual(
    await runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: f1.fetchFn, getPageTokenFn: okToken }),
    { bloqueado: "automations.run" },
  );
  assert.equal(f1.calls.length, 0);
});

// ---------------------------------------------------------------------------
// 2. Fluxo ponta a ponta + rollback transacional no executor e na conclusão
// ---------------------------------------------------------------------------
test("integração transacional: executor enfileira, worker envia via graphWrite e motor conclui; rollback desfaz tudo", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();

  // Rollback no executor: nem step nem outbox são gravados.
  const cRb = await novoContato(c);
  const rb = await emitirERodar(c, {
    contato: cRb.id,
    antesDoCommit: async () => {
      throw new Error("falha simulada antes do commit");
    },
  });
  assert.equal(await lerOutbox(rb.stepIdemp), undefined);
  assert.equal(await lerStep(rb.stepIdemp), undefined);

  // Caminho feliz: executor grava step + instagram_outbox na mesma transação.
  let woken = 0;
  const { runId, commentId, stepIdemp } = await emitirERodar(c);
  const rowAntes = await lerOutbox(stepIdemp);
  assert.ok(rowAntes);
  assert.equal(rowAntes.status, "PENDING");
  assert.equal(rowAntes.comment_id, commentId);
  assert.equal((await lerRun(runId)).status, "aguardando");

  const fake = okFetch();
  const { runInstagramOutboxOnce } = await ig();
  const res = await runInstagramOutboxOnce({
    agora: T0,
    db: p,
    fetchFn: fake.fetchFn,
    getPageTokenFn: okToken,
    throttle: (await ig()).createAccountThrottle(),
    wake: () => { woken++; },
  });
  assert.ok(!("bloqueado" in res));
  assert.equal(res.enviadas, 1);
  assert.equal(woken, 1);
  assert.equal(fake.calls.length, 1);
  assert.match(fake.calls[0].url, new RegExp(`/${c.pageId}/messages$`));
  assert.deepEqual(fake.calls[0].body, {
    recipient: { comment_id: commentId },
    message: { text: "Aqui está seu link exclusivo!\n\nMensagem automática." }, // IG.7a-v: aviso no 1º envio
  });

  const rowDepois = await lerOutbox(stepIdemp);
  assert.equal(rowDepois?.status, "SENT");
  assert.equal(rowDepois?.presumed, false);
  assert.equal(rowDepois?.provider_message_id, "mid.1");
  assert.equal((await lerStep(stepIdemp))?.state, "feito");
  assert.equal((await lerRun(runId)).status, "esperando");

  // Próximo ciclo do motor fecha a execução.
  const { runAutomationsOnce } = await motor();
  await runAutomationsOnce({ agora: at(1000), db: p, atrasoEnvioMs: () => 0 });
  assert.equal((await lerRun(runId)).status, "concluida");
});

test("IG.0 (q): falha na conclusão e aluguel vencido terminam em FAILED sem reenvio", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();
  const { runId, stepIdemp } = await emitirERodar(c);
  const { runInstagramOutboxOnce, createAccountThrottle, LEASE_MS } = await ig();
  const th = createAccountThrottle();

  // 1ª chamada: Meta responde 200, mas o handler de conclusão falha -> rollback.
  const f1 = okFetch();
  const r1 = await runInstagramOutboxOnce({
    agora: T0,
    db: p,
    fetchFn: f1.fetchFn,
    getPageTokenFn: okToken,
    throttle: th,
    onComplete: async () => {
      throw new Error("falha forçada no handler");
    },
  });
  assert.ok(!("bloqueado" in r1));
  assert.equal(r1.falhas, 1);
  // Transação desfeita: não virou SENT, ficou SENDING até o aluguel vencer; passo segue aguardando.
  assert.equal((await lerOutbox(stepIdemp))?.status, "SENDING");
  assert.equal((await lerStep(stepIdemp))?.state, "aguardando");

  // 2ª chamada depois do aluguel vencer: recuperação marca ambiguous=true; Meta responde "já respondido" -> SENT presumido.
  const r2 = await runInstagramOutboxOnce({
    agora: at(LEASE_MS + 5_000),
    db: p,
    fetchFn: async () => jsonRes({ error: { code: 100, error_subcode: 2534022, message: "Private reply already sent" } }, 400),
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.ok(!("bloqueado" in r2));
  assert.equal(r2.falhas, 1);
  assert.equal(r2.presumidas, 0);
  const row = await lerOutbox(stepIdemp);
  assert.equal(row?.status, "FAILED");
  assert.equal(row?.presumed, false);
  assert.equal(row?.ambiguous, true);
  assert.equal(row?.retry_reason, "ambiguous");
  assert.match(row?.last_error ?? "", /resultado ambíguo/);
  assert.notEqual((await lerStep(stepIdemp))?.state, "feito");
});

// ---------------------------------------------------------------------------
// 3. Resultado ambíguo e proteção contra reenvio às cegas
// ---------------------------------------------------------------------------
test("timeout termina em FAILED; já respondido sem ambiguidade vira SKIPPED; ambíguo sem comment_id nunca reenvia", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();
  const { runInstagramOutboxOnce, createAccountThrottle } = await ig();
  const th = createAccountThrottle();

  // Caso A: timeout na 1ª tentativa -> RETRY + ambiguous=true + retry_reason='ambiguous' -> "já respondido" -> SENT presumido.
  const a = await emitirERodar(c);
  const r1 = await runInstagramOutboxOnce({
    agora: T0,
    db: p,
    fetchFn: async () => {
      const e = new Error("timeout");
      e.name = "TimeoutError";
      throw e;
    },
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.ok(!("bloqueado" in r1));
  assert.equal(r1.falhas, 1);
  const mid = await lerOutbox(a.stepIdemp);
  assert.equal(mid?.status, "FAILED");
  assert.equal(mid?.attempts, 1);
  assert.equal(mid?.ambiguous, true);
  assert.equal(mid?.retry_reason, "ambiguous");

  const r2 = await runInstagramOutboxOnce({
    agora: at(120_000),
    db: p,
    fetchFn: async () => jsonRes({ error: { code: 100, error_subcode: 2534022, message: "Private reply already sent" } }, 400),
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.ok(!("bloqueado" in r2));
  assert.equal(r2.enviadas, 0);
  assert.equal(r2.presumidas, 0);
  const finA = await lerOutbox(a.stepIdemp);
  assert.equal(finA?.status, "FAILED");
  assert.equal(finA?.presumed, false);

  // Caso B: "já respondido" sem tentativa ambígua prévia -> SKIPPED ("já respondido por outro app").
  const ctB = await novoContato(c);
  const b = await emitirERodar(c, { contato: ctB.id });
  const rB = await runInstagramOutboxOnce({
    agora: at(240_000),
    db: p,
    fetchFn: async () => jsonRes({ error: { code: 100, error_subcode: 2534022, message: "Private reply already sent" } }, 400),
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.ok(!("bloqueado" in rB));
  assert.equal(rB.puladas, 1);
  const finB = await lerOutbox(b.stepIdemp);
  assert.equal(finB?.status, "SKIPPED");
  assert.equal(finB?.presumed, false);
  assert.equal(finB?.last_error, "já respondido por outro app");
  assert.equal((await lerRun(b.runId)).status, "parada");

  // Caso C: linha ambígua SEM comment_id -> nunca reenvia às cegas (0 chamadas fetch).
  const srcC = `${f!.prefixo}:amb-no-comment`;
  await p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, attempts, ambiguous, retry_reason, next_attempt_at, expires_at)
    VALUES (${`${f!.prefixo}-igo-c`}, ${c.cli.id}, ${c.conta}, ${c.contato}, 'AUTOMATION', ${srcC}, NULL, 'oi', 'RETRY', 1, true, 'ambiguous', ${at(300_000)}, ${at(DAY)})`;
  let callsC = 0;
  await runInstagramOutboxOnce({
    agora: at(300_000),
    db: p,
    fetchFn: async () => { callsC++; return jsonRes({ message_id: "x" }); },
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.equal(callsC, 0);
  const finC = await lerOutbox(srcC);
  assert.equal(finC?.status, "FAILED");
  assert.equal(finC?.ambiguous, true);
});

// ---------------------------------------------------------------------------
// 4. Mapa de erros 5.7 no banco + token 190 isolado e deduplicado em 24 h
// ---------------------------------------------------------------------------
test("mapa de erros 5.7: janela fechada, 551, limite 613, permissão 200, apagado e expirado", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario({ store: true });
  const { runInstagramOutboxOnce, createAccountThrottle } = await ig();
  const th = createAccountThrottle();

  // 10/2018278 -> SKIPPED, não pausa cliente/fluxo.
  const e1 = await emitirERodar(c, { contato: (await novoContato(c)).id });
  await runInstagramOutboxOnce({
    agora: at(10_000),
    db: p,
    fetchFn: async () => jsonRes({ error: { code: 10, error_subcode: 2018278, message: "Outside allowed window" } }, 400),
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.equal((await lerOutbox(e1.stepIdemp))?.status, "NOT_SENT");
  assert.equal((await lerRun(e1.runId)).reason, "pulado, janela fechada");

  // 551 -> FAILED, não pausa cliente/fluxo.
  const e2 = await emitirERodar(c, { contato: (await novoContato(c)).id });
  await runInstagramOutboxOnce({
    agora: at(20_000),
    db: p,
    fetchFn: async () => jsonRes({ error: { code: 551, message: "Person unavailable" } }, 400),
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.equal((await lerOutbox(e2.stepIdemp))?.status, "FAILED");
  assert.equal((await lerOutbox(e2.stepIdemp))?.last_error, "pessoa indisponível");

  // 613 -> RETRY com espera de 1 min, não marca ambiguous e não pausa fluxo.
  const e3 = await emitirERodar(c, { contato: (await novoContato(c)).id });
  await runInstagramOutboxOnce({
    agora: at(30_000),
    db: p,
    fetchFn: async () => jsonRes({ error: { code: 613, message: "Rate limit" } }, 429),
    getPageTokenFn: okToken,
    throttle: th,
  });
  const r3 = await lerOutbox(e3.stepIdemp);
  assert.equal(r3?.status, "RETRY");
  assert.equal(r3?.ambiguous, false);
  assert.ok(r3 && r3.next_attempt_at.getTime() >= at(90_000).getTime() && r3.next_attempt_at.getTime() < at(95_000).getTime());

  // 200 -> FAILED, sem pausar o fluxo.
  const e4 = await emitirERodar(c, { contato: (await novoContato(c)).id });
  await runInstagramOutboxOnce({
    agora: at(40_000),
    db: p,
    fetchFn: async () => jsonRes({ error: { code: 200, message: "Permission missing" } }, 403),
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.equal((await lerOutbox(e4.stepIdemp))?.status, "FAILED");
  const [fl] = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM automation_flows WHERE id = ${c.flow}`;
  assert.equal(fl.status, "no_ar", "só TOKEN pode pausar o cliente/fluxo");

  // Comentário apagado em organic_comments -> CANCELED com zero chamadas à Meta.
  const e5 = await emitirERodar(c, { contato: (await novoContato(c)).id });
  await p.$executeRaw`INSERT INTO organic_comments (client_id, ig_user_id, id, media_id, text, username, posted_at, category, deleted_at, updated_at)
    VALUES (${c.cli.id}, ${c.contaExt}, ${e5.commentId}, 'm1', 'quero', 'u', ${T0}, 'OUTRO', ${T0}, ${T0})`;
  let calls5 = 0;
  await runInstagramOutboxOnce({
    agora: at(50_000),
    db: p,
    fetchFn: async () => { calls5++; return jsonRes({ message_id: "x" }); },
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.equal(calls5, 0);
  assert.equal((await lerOutbox(e5.stepIdemp))?.status, "CANCELED");
  assert.equal((await lerOutbox(e5.stepIdemp))?.last_error, "comentário apagado");

  // Comentário vencido (> 7 dias) -> CANCELED expirado com zero chamadas à Meta.
  const e6 = await emitirERodar(c, { contato: (await novoContato(c)).id });
  let calls6 = 0;
  await runInstagramOutboxOnce({
    agora: at(7 * DAY + 1000),
    db: p,
    fetchFn: async () => { calls6++; return jsonRes({ message_id: "x" }); },
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.equal(calls6, 0);
  assert.equal((await lerOutbox(e6.stepIdemp))?.status, "CANCELED");
  assert.equal((await lerOutbox(e6.stepIdemp))?.last_error, "expirado");
});

test("erro 190 (TOKEN): marca só a conta IG, pausa fluxos, cancela fila aberta e deduplica 5 erros em 1 aviso/24h", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario({ store: true });
  await p.client.update({ where: { id: c.cli.id }, data: { metaTokenValid: true } });

  const { runInstagramOutboxOnce, createAccountThrottle, TOKEN_ALERT_DEDUP_MS } = await ig();
  const th = createAccountThrottle();
  const deduper = createDeduper(TOKEN_ALERT_DEDUP_MS);
  const alertas: string[] = [];

  // 2 linhas abertas na mesma conta: 1ª falha com 190, 2ª é cancelada na mesma transação.
  const a1 = await emitirERodar(c, { contato: (await novoContato(c)).id });
  const a2 = await emitirERodar(c, { contato: (await novoContato(c)).id });

  const res = await runInstagramOutboxOnce({
    agora: T0,
    db: p,
    porConta: 1,
    fetchFn: async () => jsonRes({ error: { code: 190, message: "Invalid OAuth access token" } }, 401),
    getPageTokenFn: okToken,
    throttle: th,
    tokenAlertDeduper: deduper,
    onTokenInvalidAlert: (_cid, acctId) => { alertas.push(acctId); },
  });
  assert.ok(!("bloqueado" in res));
  assert.equal(res.pausasToken, 1);
  assert.equal((await lerOutbox(a1.stepIdemp))?.status, "FAILED");
  assert.equal((await lerOutbox(a2.stepIdemp))?.status, "CANCELED");
  assert.equal((await lerOutbox(a2.stepIdemp))?.last_error, "token inválido");
  assert.equal((await lerRun(a2.runId)).status, "parada");

  // Só a conta do Instagram marcada inválida; Client.metaTokenValid e whatsappSendsPausedAt intactos (Tráfego/WhatsApp não caem).
  const [store] = await p.$queryRaw<Array<{ token_is_valid: boolean }>>`
    SELECT token_is_valid FROM organic_stores WHERE client_id = ${c.cli.id} AND ig_user_id = ${c.contaExt}`;
  assert.equal(store.token_is_valid, false);
  const [flow] = await p.$queryRaw<Array<{ status: string }>>`SELECT status FROM automation_flows WHERE id = ${c.flow}`;
  assert.equal(flow.status, "pausada");
  const cliRow = await p.client.findUniqueOrThrow({ where: { id: c.cli.id }, select: { metaTokenValid: true, whatsappSendsPausedAt: true } });
  assert.equal(cliRow.metaTokenValid, true);
  assert.equal(cliRow.whatsappSendsPausedAt, null);

  // Mais 4 erros 190 dentro de 24 h geram 0 avisos extras (5 erros 190 -> 1 aviso).
  for (let i = 1; i <= 4; i++) {
    const src = `${f!.prefixo}:tok-${i}`;
    await p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at)
      VALUES (${`${f!.prefixo}-igo-t${i}`}, ${c.cli.id}, ${c.conta}, ${c.contato}, 'AUTOMATION', ${src}, ${`17988${i}`}, 'oi', 'PENDING', ${at(i * 10_000)}, ${at(DAY)})`;
    await runInstagramOutboxOnce({
      agora: at(i * 10_000),
      db: p,
      fetchFn: async () => jsonRes({ error: { code: 190, message: "Invalid token" } }, 401),
      getPageTokenFn: okToken,
      throttle: th,
      tokenAlertDeduper: deduper,
      onTokenInvalidAlert: (_cid, acctId) => { alertas.push(acctId); },
    });
  }
  assert.equal(alertas.length, 1);
});

// ---------------------------------------------------------------------------
// 5. Freios (sendAllowed + descadastro)
// ---------------------------------------------------------------------------
test("freios: sends.all, instagram.send, pausa do cliente e descadastro seguram/cancelam com zero chamadas", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();
  const { runInstagramOutboxOnce, createAccountThrottle } = await ig();
  const th = createAccountThrottle();
  const a = await emitirERodar(c);

  const f0 = okFetch();
  // instagram.send desligada -> segura sem gastar tentativa.
  await chave("instagram.send", true);
  const r1 = await runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: f0.fetchFn, getPageTokenFn: okToken, throttle: th });
  assert.ok(!("bloqueado" in r1) && r1.seguradas === 1);
  assert.equal(f0.calls.length, 0);
  assert.equal((await lerOutbox(a.stepIdemp))?.attempts, 0);

  // sends.all desligada -> segura.
  await chave("instagram.send", false);
  await chave("sends.all", true);
  const r2 = await runInstagramOutboxOnce({ agora: at(10 * 60_000), db: p, fetchFn: f0.fetchFn, getPageTokenFn: okToken, throttle: th });
  assert.ok(!("bloqueado" in r2) && r2.seguradas === 1);
  assert.equal(f0.calls.length, 0);

  // Pausa do cliente -> segura.
  await chave("sends.all", false);
  await p.client.update({ where: { id: c.cli.id }, data: { whatsappSendsPausedAt: T0 } });
  const r3 = await runInstagramOutboxOnce({ agora: at(20 * 60_000), db: p, fetchFn: f0.fetchFn, getPageTokenFn: okToken, throttle: th });
  assert.ok(!("bloqueado" in r3) && r3.seguradas === 1);
  assert.equal(f0.calls.length, 0);

  // Soltou pausa, mas contato pediu SAIR -> CANCELED descadastro com zero chamadas.
  await p.client.update({ where: { id: c.cli.id }, data: { whatsappSendsPausedAt: null } });
  await descadastrar(c.cli, c.igsid);
  const r4 = await runInstagramOutboxOnce({ agora: at(30 * 60_000), db: p, fetchFn: f0.fetchFn, getPageTokenFn: okToken, throttle: th });
  assert.ok(!("bloqueado" in r4) && r4.canceladas === 1);
  assert.equal(f0.calls.length, 0);
  assert.equal((await lerOutbox(a.stepIdemp))?.status, "CANCELED");
  assert.equal((await lerOutbox(a.stepIdemp))?.last_error, "descadastro");
});

// ---------------------------------------------------------------------------
// 6. Throttle por conta (1/s, teto/hora, rodízio justo, isolamento de uso)
// ---------------------------------------------------------------------------
test("throttle por conta no banco: ritmo 1/s, teto/hora, rodízio justo entre clientes e uso alto isolado", { skip }, async () => {
  await ligar();
  const p = await db();
  const cA = await criarCenario();
  const cB = await criarCenario();
  const { runInstagramOutboxOnce, createAccountThrottle } = await ig();
  const th = createAccountThrottle();

  // Cliente A com 5 linhas, Cliente B com 2 linhas: no 1º ciclo ambos enviam (rodízio justo).
  for (let i = 0; i < 5; i++) {
    const ct = await novoContato(cA);
    await emitirERodar(cA, { contato: ct.id });
  }
  for (let i = 0; i < 2; i++) {
    const ct = await novoContato(cB);
    await emitirERodar(cB, { contato: ct.id });
  }

  const fake1 = okFetch();
  const r1 = await runInstagramOutboxOnce({
    agora: T0,
    db: p,
    lote: 10,
    porConta: 1,
    hourlyCap: 2,
    fetchFn: fake1.fetchFn,
    getPageTokenFn: okToken,
    throttle: th,
    relogioParado: true,
  });
  assert.ok(!("bloqueado" in r1));
  assert.equal(r1.enviadas, 2, "um envio para o cliente A e um para o cliente B no mesmo ciclo");
  assert.ok(fake1.calls.some((x) => x.url.includes(`/${cA.pageId}/messages`)));
  assert.ok(fake1.calls.some((x) => x.url.includes(`/${cB.pageId}/messages`)));

  // 500 ms depois: ritmo de 1/s nem aluga as duas contas, com zero chamadas.
  const fake2 = okFetch();
  const r2 = await runInstagramOutboxOnce({
    agora: at(500),
    db: p,
    lote: 10,
    porConta: 1,
    hourlyCap: 2,
    fetchFn: fake2.fetchFn,
    getPageTokenFn: okToken,
    throttle: th,
    relogioParado: true,
  });
  assert.ok(!("bloqueado" in r2));
  assert.equal(r2.alugadas, 0);
  assert.equal(fake2.calls.length, 0);

  // 1000 ms depois: ambos enviam o 2º item (atingindo hourlyCap = 2).
  // Na resposta de A, simulamos uso 95% para pausar só A.
  const calls3: string[] = [];
  const r3 = await runInstagramOutboxOnce({
    agora: at(1_500),
    db: p,
    lote: 10,
    porConta: 1,
    hourlyCap: 2,
    fetchFn: async (input) => {
      const u = String(input);
      calls3.push(u);
      const headers: Record<string, string> = u.includes(`/${cA.pageId}/`) ? { "x-app-usage": JSON.stringify({ call_count: 95 }) } : {};
      return jsonRes({ message_id: `mid.t3.${calls3.length}` }, 200, headers);
    },
    getPageTokenFn: okToken,
    throttle: th,
    relogioParado: true,
  });
  assert.ok(!("bloqueado" in r3) && r3.enviadas === 2);

  // Mais 1 linha para B, hourlyCap=5: B envia em 2000ms, mas A continua segurada pelo uso de 95%!
  const ctB3 = await novoContato(cB);
  await emitirERodar(cB, { contato: ctB3.id });
  const fake4 = okFetch();
  const r4 = await runInstagramOutboxOnce({
    agora: at(3_000),
    db: p,
    lote: 10,
    porConta: 1,
    hourlyCap: 5,
    fetchFn: fake4.fetchFn,
    getPageTokenFn: okToken,
    throttle: th,
    relogioParado: true,
  });
  assert.ok(!("bloqueado" in r4));
  assert.equal(r4.enviadas, 1, "B envia normalmente enquanto A está pausada por uso");
  assert.equal(r4.seguradas, 1, "A segurada pelo uso alto só da conta A");
  assert.ok(fake4.calls[0].url.includes(`/${cB.pageId}/messages`));

  // Teto por hora: com hourlyCap=2 e mais 1 linha em A após a pausa de 60 s -> segurada por teto por hora.
  const fake5 = okFetch();
  const r5 = await runInstagramOutboxOnce({
    agora: at(120_000),
    db: p,
    lote: 10,
    porConta: 1,
    hourlyCap: 2,
    fetchFn: fake5.fetchFn,
    getPageTokenFn: okToken,
    throttle: th,
    relogioParado: true,
  });
  assert.ok(!("bloqueado" in r5));
  assert.equal(r5.enviadas, 0);
  assert.ok(r5.seguradas >= 1);
  assert.equal(fake5.calls.length, 0);

  // Após 1 h das tentativas anteriores (last_attempt_at < agora - 1h), o teto libera novamente.
  const fake6 = okFetch();
  const r6 = await runInstagramOutboxOnce({
    agora: at(H + 10_000),
    db: p,
    lote: 10,
    porConta: 1,
    hourlyCap: 2,
    fetchFn: fake6.fetchFn,
    getPageTokenFn: okToken,
    throttle: th,
    relogioParado: true,
  });
  assert.ok(!("bloqueado" in r6));
  assert.equal(r6.enviadas, 1);
  assert.equal(fake6.calls.length, 1);
});

// ---------------------------------------------------------------------------
// 7. Concorrência, integridade de FK e privacidade nos logs
// ---------------------------------------------------------------------------
test("concorrência: dois workers em paralelo sobre 10 contas nunca duplicam envio", { skip }, async () => {
  await ligar();
  const p = await db();
  const { runInstagramOutboxOnce, createAccountThrottle } = await ig();
  const cenarios: Cenario[] = [];
  for (let i = 0; i < 10; i++) {
    const c = await criarCenario();
    await emitirERodar(c);
    cenarios.push(c);
  }

  const sentComments: string[] = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const b = JSON.parse(String(init?.body ?? "{}"));
    sentComments.push(String(b.recipient?.comment_id ?? ""));
    return jsonRes({ message_id: `mid.conc.${sentComments.length}` });
  };
  const th = createAccountThrottle();

  const [a, b] = await Promise.all([
    runInstagramOutboxOnce({ agora: T0, db: p, dono: "W1", lote: 6, porConta: 1, fetchFn: fakeFetch, getPageTokenFn: okToken, throttle: th }),
    runInstagramOutboxOnce({ agora: T0, db: p, dono: "W2", lote: 6, porConta: 1, fetchFn: fakeFetch, getPageTokenFn: okToken, throttle: th }),
  ]);
  assert.ok(!("bloqueado" in a) && !("bloqueado" in b));
  assert.equal(a.enviadas + b.enviadas, 10);
  assert.equal(sentComments.length, 10);
  assert.equal(new Set(sentComments).size, 10, "nenhum comentário pode receber duas respostas privadas");
});

test("integridade de FK composta e privacidade nos logs (nunca texto, nome, @, IGSID ou token)", { skip }, async () => {
  await ligar();
  const p = await db();
  const c1 = await criarCenario();
  const c2 = await criarCenario();

  // Conta do cliente 1 não pode ser inserida com client_id do cliente 2.
  await assert.rejects(
    p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, expires_at)
      VALUES (${`${f!.prefixo}-fk-bad`}, ${c2.cli.id}, ${c1.conta}, ${c1.contato}, 'AUTOMATION', ${`${f!.prefixo}:fk-bad`}, '1791', 'oi', ${at(DAY)})`,
    /instagram_outbox_channel_account_id_client_id_fkey/,
  );

  // Captura logs durante envio com sucesso e com erro: nenhum dado sensível pode aparecer.
  const logged: string[] = [];
  const origInfo = logger.info.bind(logger);
  const origWarn = logger.warn.bind(logger);
  const origError = logger.error.bind(logger);
  const capture = (...args: unknown[]) => {
    logged.push(JSON.stringify(args));
  };
  (logger as any).info = capture;
  (logger as any).warn = capture;
  (logger as any).error = capture;
  try {
    const segredoToken = "EAA_SUPER_SECRET_TOKEN_9876543210";
    const { runInstagramOutboxOnce, createAccountThrottle } = await ig();
    const th = createAccountThrottle();
    await emitirERodar(c1);
    await runInstagramOutboxOnce({
      agora: T0,
      db: p,
      fetchFn: async () => jsonRes({ message_id: "mid.priv" }),
      getPageTokenFn: async () => segredoToken,
      throttle: th,
    });
    const ctErr = await novoContato(c1);
    await emitirERodar(c1, { contato: ctErr.id });
    await runInstagramOutboxOnce({
      agora: at(5_000),
      db: p,
      fetchFn: async () => jsonRes({ error: { code: 551, message: `User @ana.secreta (${c1.igsid}) unavailable` } }, 400),
      getPageTokenFn: async () => segredoToken,
      throttle: th,
    });
  } finally {
    (logger as any).info = origInfo;
    (logger as any).warn = origWarn;
    (logger as any).error = origError;
  }

  assert.ok(logged.length >= 2, "esperava linhas de log de ids/contagens");
  const dump = logged.join("\n");
  for (const proibido of [
    "Aqui está seu link exclusivo!",
    "Ana Clara Secreta",
    "ana.secreta",
    "@ana.secreta",
    c1.igsid,
    "EAA_SUPER_SECRET_TOKEN_9876543210",
  ]) {
    assert.ok(!dump.includes(proibido), `log vazou dado proibido: ${proibido}`);
  }
});

test("índice impede duas respostas privadas ao mesmo comentário na conta", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();
  const primeiro = await emitirERodar(c);
  await assert.rejects(p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, expires_at)
    VALUES (${randomUUID()}, ${c.cli.id}, ${c.conta}, ${c.contato}, 'AUTOMATION', ${randomUUID()}, ${primeiro.commentId}, 'oi', ${at(DAY)})`);
});

test("freio acionado durante o ciclo impede os POSTs seguintes", { skip }, async () => {
  await ligar();
  const p = await db();
  const a = await criarCenario();
  const b = await criarCenario();
  await emitirERodar(a);
  await emitirERodar(b);
  const { runInstagramOutboxOnce } = await ig();
  let calls = 0;
  await runInstagramOutboxOnce({ agora: T0, db: p, lote: 10, porConta: 1, getPageTokenFn: okToken,
    fetchFn: async () => { calls++; await chave("sends.all", true); return jsonRes({ message_id: "m1" }); } });
  assert.equal(calls, 1);
});

test("cada página recebe o token do próprio cliente", { skip }, async () => {
  await ligar();
  const p = await db();
  const a = await criarCenario();
  const b = await criarCenario();
  await emitirERodar(a);
  await emitirERodar(b);
  const { runInstagramOutboxOnce } = await ig();
  const calls: Array<{url: string; auth: string | null}> = [];
  await runInstagramOutboxOnce({ agora: T0, db: p, lote: 10, porConta: 1,
    getPageTokenFn: async (clientId, pageId) => {
      assert.equal(pageId, clientId === a.cli.id ? a.pageId : b.pageId);
      return clientId === a.cli.id ? "token-A" : "token-B";
    },
    fetchFn: async (input, init) => { calls.push({url: String(input), auth: new Headers(init?.headers).get("authorization")}); return jsonRes({message_id: "m"}); } });
  assert.equal(calls.length, 2);
  for (const call of calls) assert.equal(call.auth, call.url.includes(`/${a.pageId}/`) ? "Bearer token-A" : "Bearer token-B");
});

test("ritmo com muitos comentários avança usando o relógio por linha", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();
  for (let i = 0; i < 12; i++) {
    const ct = await novoContato(c);
    await emitirERodar(c, { contato: ct.id });
  }
  const { runInstagramOutboxOnce } = await ig();
  const originalNow = Date.now;
  let fakeNow = originalNow();
  let calls = 0;
  try {
    Date.now = () => fakeNow;
    await runInstagramOutboxOnce({ agora: T0, db: p, lote: 20, porConta: 20, hourlyCap: 20, getPageTokenFn: okToken,
      fetchFn: async () => { calls++; fakeNow += 1000; return jsonRes({ message_id: `m${calls}` }); } });
    assert.equal(calls, 12);
  } finally { Date.now = originalNow; }
});

test("dois fluxos no mesmo comentário pelo executor: sem janela de Direct, a segunda linha termina NOT_SENT com zero chamadas à Graph", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();
  await p.$executeRaw`UPDATE channel_contacts SET last_inbound_at = NULL WHERE id = ${c.contato}`;
  const flow2 = `${f!.prefixo}-fl-${++seq}`;
  const versao2 = `${flow2}-v1`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow2}, ${c.cli.id}, ${c.cli.organizationId}, ${c.conta}, 'fluxo-ig6a-2', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${versao2}, ${flow2}, ${c.cli.id}, ${c.cli.organizationId}, 1, 1, ${JSON.stringify(G_SIMPLES)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${versao2} WHERE id = ${flow2}`;
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, keywords)
    VALUES (${`${flow2}-tg`}, ${flow2}, ${c.cli.id}, ${c.cli.organizationId}, 'comentario', ARRAY['quero'])`;

  const commentId = `179000${++seq}`;
  const { emitTrigger, runAutomationsOnce } = await motor();
  const { runId: run1 } = await p.$transaction((tx) =>
    emitTrigger(tx, {
      clientId: c.cli.id,
      organizationId: c.cli.organizationId,
      flowId: c.flow,
      channelAccountId: c.conta,
      channelContactId: c.contato,
      evento: { id: commentId, tipo: "comentario", texto: "quero!", em: T0 },
      triggerKey: `comment:${commentId}`,
      agora: T0,
    }),
  );
  const { runId: run2 } = await p.$transaction((tx) =>
    emitTrigger(tx, {
      clientId: c.cli.id,
      organizationId: c.cli.organizationId,
      flowId: flow2,
      channelAccountId: c.conta,
      channelContactId: c.contato,
      evento: { id: commentId, tipo: "comentario", texto: "quero!", em: T0 },
      triggerKey: `comment:${commentId}`,
      agora: at(10),
    }),
  );
  assert.ok(run1 && run2);

  let atrasoIdx = 0;
  await runAutomationsOnce({
    agora: at(10),
    db: p,
    atrasoEnvioMs: () => (atrasoIdx++ === 0 ? 0 : 2_000),
  });

  const step1 = stepKey({ clientId: c.cli.id, runId: run1, nodeId: "m1", passagem: 1 });
  const step2 = stepKey({ clientId: c.cli.id, runId: run2, nodeId: "m1", passagem: 1 });
  assert.equal((await lerOutbox(step1))?.comment_id, commentId);
  assert.equal((await lerOutbox(step2))?.comment_id, null);

  const { runInstagramOutboxOnce, createAccountThrottle } = await ig();
  const th = createAccountThrottle();

  // 1ª linha (com comment_id): envia normalmente à Graph.
  const f1 = okFetch();
  const res1 = await runInstagramOutboxOnce({
    agora: at(10),
    db: p,
    fetchFn: f1.fetchFn,
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.ok(!("bloqueado" in res1));
  assert.equal(res1.enviadas, 1);
  assert.equal(f1.calls.length, 1);
  assert.equal((await lerOutbox(step1))?.status, "SENT");

  // 2ª linha (sem comment_id por conflito no mesmo comentário): termina NOT_SENT com zero chamadas à Graph.
  const f2 = okFetch();
  const res2 = await runInstagramOutboxOnce({
    agora: at(2_010),
    db: p,
    fetchFn: f2.fetchFn,
    getPageTokenFn: okToken,
    throttle: th,
  });
  assert.ok(!("bloqueado" in res2));
  assert.equal(res2.enviadas, 0);
  assert.equal(res2.puladas, 1);
  assert.equal(f2.calls.length, 0);
  const row2 = await lerOutbox(step2);
  assert.equal(row2?.status, "NOT_SENT");
  assert.equal(row2?.last_error, "pulado, janela fechada");
  assert.equal((await lerStep(step2))?.state, "falhou");
  assert.equal((await lerRun(run2)).status, "parada");
});

test("aluguel vencido antes do POST: não chama a Graph, incrementa contador e registra warn só com ids", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();
  const { stepIdemp } = await emitirERodar(c);
  const rowAntes = await lerOutbox(stepIdemp);
  assert.ok(rowAntes);

  const { runInstagramOutboxOnce, createAccountThrottle, LEASE_MS } = await ig();
  const warns: unknown[][] = [];
  const origWarn = logger.warn.bind(logger);
  const originalNow = Date.now;
  let fakeNow = originalNow();
  const fake = okFetch();
  const segredoToken = "EAA_SECRET_TOKEN_LEASE_EXPIRED_9999999";

  (logger as any).warn = (...args: unknown[]) => {
    warns.push(args);
  };
  try {
    Date.now = () => fakeNow;
    const res = await runInstagramOutboxOnce({
      agora: T0,
      db: p,
      fetchFn: fake.fetchFn,
      getPageTokenFn: async () => {
        fakeNow += LEASE_MS + 1_000;
        return segredoToken;
      },
      throttle: createAccountThrottle(),
    });
    assert.ok(!("bloqueado" in res));
    assert.equal(res.alugueisPerdidos, 1);
    assert.equal(res.enviadas, 0);
    assert.equal(fake.calls.length, 0);
  } finally {
    Date.now = originalNow;
    (logger as any).warn = origWarn;
  }

  assert.equal((await lerOutbox(stepIdemp))?.status, "SENDING");
  assert.equal(warns.length, 1);
  const [payload] = warns[0] as [Record<string, unknown>, string];
  assert.deepEqual(payload, {
    outboxId: rowAntes.id,
    clientId: c.cli.id,
    channelAccountId: c.conta,
  });
  const dump = JSON.stringify(warns);
  for (const proibido of ["Aqui está seu link exclusivo!", "Ana Clara Secreta", "ana.secreta", c.igsid, segredoToken]) {
    assert.ok(!dump.includes(proibido), `warn vazou dado proibido: ${proibido}`);
  }
});

test("IG.6-d: 300 comentários em 1 min saem no ritmo do teto; conta no teto não é alugada até a hora virar", { skip, timeout: 600_000 }, async () => {
  await ligar();
  const p = await db();
  const a = await criarCenario();
  const b = await criarCenario();
  const { runInstagramOutboxOnce } = await ig();
  const linha = (c: Cenario, tag: string, i: number, quando: Date) => p.$executeRaw`
    INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at)
    VALUES (${`${f!.prefixo}-ig6d-${tag}${i}`}, ${c.cli.id}, ${c.conta}, ${c.contato}, 'AUTOMATION', ${`${f!.prefixo}:ig6d-${tag}${i}`}, ${`1796${tag === "a" ? 1 : 2}${String(i).padStart(4, "0")}`}, 'oi', 'PENDING', ${quando}, ${at(DAY)})`;
  for (let i = 0; i < 300; i++) await linha(a, "a", i, at(i * 200));
  for (let i = 0; i < 5; i++) await linha(b, "b", i, at(0));

  const enviosA: number[] = [];
  const enviosB: number[] = [];
  let agoraSim = 0;
  const fetchFn: typeof fetch = async (input) => {
    (String(input).includes(`/${a.pageId}/`) ? enviosA : enviosB).push(agoraSim);
    return jsonRes({ message_id: `mid.${enviosA.length + enviosB.length}` });
  };
  const alugueis: number[] = [];
  const originalNow = Date.now;
  try {
    for (let k = 0; k <= 3_700; k++) {
      agoraSim = k * 1000;
      Date.now = () => at(agoraSim).getTime();
      const r = await runInstagramOutboxOnce({ agora: at(agoraSim), db: p, fetchFn, getPageTokenFn: okToken });
      assert.ok(!("bloqueado" in r));
      alugueis.push(r.alugadas);
    }
  } finally { Date.now = originalNow; }

  const hora = 3_600_000;
  // A: exatamente 200 na primeira hora, nunca menos de 1 s entre dois envios.
  assert.equal(enviosA.filter((t) => t < hora).length, 200);
  for (let i = 1; i < enviosA.length; i++) assert.ok(enviosA[i]! - enviosA[i - 1]! >= 1000, "intervalo mínimo de 1 s");
  // B não espera por A.
  assert.equal(enviosB.length, 5);
  assert.ok(enviosB.every((t) => t < 10_000));
  // Nenhuma janela de 60 min passa de 200 envios.
  for (let i = 0; i < enviosA.length; i++) assert.ok(enviosA.filter((t) => t >= enviosA[i]! && t < enviosA[i]! + hora).length <= 200);
  // As 100 restantes saem na hora seguinte, a partir da hora livre.
  assert.equal(enviosA.length, 300);
  assert.ok(enviosA.slice(200).every((t) => t >= hora));
  // Sem aluguel da conta A entre o teto e a hora livre (só o ciclo que descobre o teto aluga).
  const noTeto = alugueis.slice(201, 3_600).reduce((s, n) => s + n, 0);
  assert.equal(noTeto, 0, "conta no teto não é alugada até a hora virar");
  assert.ok(alugueis[200]! <= 1);

  const linhas = await p.$queryRaw<Array<{ status: string; attempts: number }>>`
    SELECT status, attempts FROM instagram_outbox WHERE client_id LIKE ${`${f!.prefixo}%`} AND source_id LIKE ${`${f!.prefixo}:ig6d-%`}`;
  assert.equal(linhas.length, 305);
  assert.equal(linhas.filter((l) => l.status === "FAILED").length, 0);
  assert.ok(linhas.every((l) => l.attempts <= 1));
});

test("IG.6-d: no teto, a linha que vence antes da hora livre não é adiada e não chama a Meta", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await criarCenario();
  const { runInstagramOutboxOnce } = await ig();
  const ins = (n: string, prox: number, exp: Date, cm: number) => p.$executeRaw`
    INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at)
    VALUES (${`${f!.prefixo}-ig6d-${n}`}, ${c.cli.id}, ${c.conta}, ${c.contato}, 'AUTOMATION', ${`${f!.prefixo}:ig6d-${n}`}, ${`17970${cm}`}, 'oi', 'PENDING', ${at(prox)}, ${exp})`;
  await ins("p1", 5_000, at(DAY), 1);
  await ins("p2", 5_500, at(DAY), 2);
  await ins("curta", 6_000, at(10_000), 3);
  let chamadas = 0;
  const fetchFn: typeof fetch = async () => { chamadas++; return jsonRes({ message_id: "m" }); };
  const rodar = (ms: number) => runInstagramOutboxOnce({ agora: at(ms), db: p, hourlyCap: 1, fetchFn, getPageTokenFn: okToken });
  const originalNow = Date.now;
  const ler = () => p.$queryRaw<Array<{ id: string; status: string; next_attempt_at: Date; attempts: number }>>`
    SELECT id, status, next_attempt_at, attempts FROM instagram_outbox WHERE client_id = ${c.cli.id} AND source_id LIKE ${`${f!.prefixo}:ig6d-%`}`;
  try {
    Date.now = () => at(5_000).getTime();
    await rodar(5_000); // envia p1
    Date.now = () => at(7_000).getTime();
    await rodar(7_000); // descobre o teto com p2
    const livre = at(5_000 + H).getTime();
    const meio = await ler();
    assert.equal(meio.find((r) => r.id.endsWith("p2"))!.next_attempt_at.getTime(), livre);
    assert.equal(meio.find((r) => r.id.endsWith("curta"))!.next_attempt_at.getTime(), at(6_000).getTime(), "linha que vence antes da hora livre não é adiada");
    assert.ok(meio.every((r) => r.attempts <= 1));
    Date.now = () => at(11_000).getTime();
    await rodar(11_000); // curta venceu: cancelada sem Meta
  } finally { Date.now = originalNow; }
  const fim = await ler();
  assert.equal(fim.find((r) => r.id.endsWith("curta"))!.status, "CANCELED");
  assert.equal(fim.find((r) => r.id.endsWith("curta"))!.attempts, 0);
  assert.equal(chamadas, 1);
});

test("IG.7b/1: Direct leva respostas rápidas, botões e imagem do efeito do passo; resposta ao comentário e chave desligada levam só texto", { skip }, async () => {
  await ligar();
  const TXT = "Aqui está seu link exclusivo!\n\nMensagem automática.";
  const p = await db();
  const { runInstagramOutboxOnce } = await ig();
  const casos: Array<{ efeito: Record<string, unknown>; v1: boolean; comentario?: boolean; esperado: unknown }> = [
    {
      efeito: { opcoes: ["Sim", "Não"], estilo: "respostas_rapidas" }, v1: true,
      esperado: { text: TXT, quick_replies: [
        { content_type: "text", title: "Sim", payload: "opcao:1" }, { content_type: "text", title: "Não", payload: "opcao:2" }] },
    },
    {
      efeito: { opcoes: ["Sim"], estilo: "botoes" }, v1: true,
      esperado: { attachment: { type: "template", payload: { template_type: "button", text: TXT, buttons: [{ type: "postback", title: "Sim", payload: "opcao:1" }] } } },
    },
    { efeito: { imagem: "https://cdn.exemplo.com/a.png" }, v1: true, esperado: { attachment: { type: "image", payload: { url: "https://cdn.exemplo.com/a.png" } } } },
    { efeito: { opcoes: ["Sim"], estilo: "respostas_rapidas" }, v1: false, esperado: { text: TXT } },
    { efeito: { opcoes: ["Sim"], estilo: "respostas_rapidas" }, v1: true, comentario: true, esperado: { text: TXT } },
  ];
  try {
    for (const caso of casos) {
      if (caso.v1) process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
      else delete process.env.IG_FLOW_STEPS_V1_ENABLED;
      const c = await criarCenario();
      const e = await emitirERodar(c);
      if (!caso.comentario) await p.$executeRaw`UPDATE instagram_outbox SET comment_id = NULL WHERE source_id = ${e.stepIdemp}`;
      await p.$executeRaw`UPDATE automation_run_steps SET effect = effect || ${JSON.stringify(caso.efeito)}::jsonb WHERE idempotency_key = ${e.stepIdemp}`;
      const fetch = okFetch();
      await runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: fetch.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
      assert.equal((await lerOutbox(e.stepIdemp))?.status, "SENT");
      assert.equal(fetch.calls.length, 1);
      assert.deepEqual(fetch.calls[0]!.body.message, caso.esperado);
    }
    // Imagem fora do formato no efeito: falha sem chamar a Meta.
    process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
    const c = await criarCenario();
    const e = await emitirERodar(c);
    await p.$executeRaw`UPDATE instagram_outbox SET comment_id = NULL WHERE source_id = ${e.stepIdemp}`;
    await p.$executeRaw`UPDATE automation_run_steps SET effect = effect || '{"imagem":"http://x.com/a.png"}'::jsonb WHERE idempotency_key = ${e.stepIdemp}`;
    const fetch = okFetch();
    await runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: fetch.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
    const linha = await lerOutbox(e.stepIdemp);
    assert.equal(linha?.status, "FAILED");
    assert.equal(linha?.last_error, "passo fora do formato");
    assert.equal(fetch.calls.length, 0);
  } finally {
    delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  }
});

test("IG.7b/2: linha de imagem (texto vazio) enviada com a chave desligada falha com motivo, sem chamar a Meta nem gastar vaga", { skip }, async () => {
  await ligar();
  delete process.env.IG_FLOW_STEPS_V1_ENABLED;
  const p = await db();
  const { runInstagramOutboxOnce, MOTIVO_TEXTO_VAZIO_CHAVE } = await ig();
  const c = await criarCenario();
  const e = await emitirERodar(c);
  await p.$executeRaw`UPDATE instagram_outbox SET comment_id = NULL, text = '' WHERE source_id = ${e.stepIdemp}`;
  await p.$executeRaw`UPDATE automation_run_steps SET effect = effect || '{"texto":"","imagem":"https://cdn.exemplo.com/a.png"}'::jsonb WHERE idempotency_key = ${e.stepIdemp}`;
  const fetch = okFetch();
  await runInstagramOutboxOnce({ agora: T0, db: p, fetchFn: fetch.fetchFn, getPageTokenFn: okToken, minGapMs: 0 });
  const linha = await lerOutbox(e.stepIdemp);
  assert.equal(linha?.status, "FAILED");
  assert.equal(linha?.last_error, MOTIVO_TEXTO_VAZIO_CHAVE);
  assert.equal(fetch.calls.length, 0);
});
