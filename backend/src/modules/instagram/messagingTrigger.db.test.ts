/**
 * Gatilhos do Direct (IG.5/b) com banco: Direct, resposta e menção em Story, ig.me, eco, chaves, isolamento,
 * robô, ciclo de entrada e o primeiro passo do motor.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/instagram/messagingTrigger.db.test.ts
 */
import { test, after, afterEach, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { InboundItem } from "../channels/inbound.cycle.js";
import * as fx from "../../test-fixtures/meta/instagramMessaging.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
const CHAVES = ["automations.run", "sends.all", "instagram.send"];
const contas: string[] = [];
const eventos: string[] = [];
let sysCriada = false;
let seq = 0;
const ENV = process.env.IG_MESSAGING_TRIGGERS_ENABLED;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const mod = () => import("./messagingTrigger.js");
const webhook = () => import("./instagram.webhook.js");
const cycle = () => import("../channels/inbound.cycle.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;
const H = 60 * MIN;

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = ANY(${CHAVES})`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE id = ANY(${eventos}::bigint[])`;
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

beforeEach(() => {
  process.env.IG_MESSAGING_TRIGGERS_ENABLED = "1";
});

afterEach(async () => {
  if (ENV === undefined) delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  else process.env.IG_MESSAGING_TRIGGERS_ENABLED = ENV;
  if (!enabled) return;
  const p = await db();
  const like = `${f!.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = ANY(${CHAVES})`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  (await cycle()).resetInboundHandlersForTest();
  mock.restoreAll();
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

type Cli = { id: string; organizationId: string };
type Cenario = { cli: Cli; conta: string; ext: string; flow: string };
type Kind = "mensagem" | "resposta_story" | "mencao_story" | "link_ref";

const GRAFO = {
  schemaVersion: 1,
  id: "g",
  gatilho: { tipo: "comentario", palavras: ["quero"] },
  inicio: "m1",
  nos: [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "oi" }, { id: "f", tipo: "fim", sideEffect: "nenhum" }],
  arestas: [{ de: "m1", rotulo: "proximo", para: "f" }],
};

async function conta(cli: Cli): Promise<{ conta: string; ext: string }> {
  const n = ++seq;
  const ext = `78${Date.now()}${n}`;
  contas.push(ext);
  const id = `${f!.prefixo}-ca-${n}`;
  await (await db()).$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${id}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  return { conta: id, ext };
}

async function fluxo(cli: Cli, contaId: string | null, kind: Kind, o: { keywords?: string[]; ref?: string | null; allPosts?: boolean } = {}): Promise<string> {
  const p = await db();
  const flow = `${f!.prefixo}-fl-${++seq}`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${contaId}, 'fluxo', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(GRAFO)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, keywords, ref)
    VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, ${kind}, ${o.allPosts ?? true}, ${o.keywords ?? []}, ${o.ref ?? null})`;
  return flow;
}

async function cenario(kind: Kind = "mensagem", o: Parameters<typeof fluxo>[3] = { keywords: ["quero"] }): Promise<Cenario> {
  const cli = (await f!.cliente()) as Cli;
  const ca = await conta(cli);
  return { cli, ...ca, flow: await fluxo(cli, ca.conta, kind, o) };
}

/** Grava como a webhook (IG.2r) grava: parser e chave da própria webhook. */
async function entrada(c: { cli: Cli; conta: string; ext: string }, ev: Record<string, unknown>): Promise<InboundItem> {
  const p = await db();
  const body = fx.igCorpo([ev], c.ext);
  const [parsed] = (await webhook()).splitInstagramBody(body).items;
  assert.ok(parsed, "a webhook aceita a fixture");
  const [e] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes) VALUES ('instagram', 'instagram', ${JSON.stringify(body)}::jsonb, 100)
    RETURNING id`;
  eventos.push(e.id.toString());
  const [it] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, optout_candidate, meta_app_key, provider_at, created_at)
    VALUES (${e.id}, 'instagram', ${c.conta}, ${c.ext}, ${parsed.senderExternalId}, ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT',
      ${parsed.kind}, ${parsed.dedupeKey}, 'recebido', ${parsed.optoutCandidate}, 'instagram', ${parsed.providerAt}, ${parsed.providerAt})
    RETURNING id`;
  return {
    id: it.id.toString(), channel: "instagram", externalAccountId: c.ext, senderExternalId: parsed.senderExternalId,
    clientId: c.cli.id, kind: parsed.kind, optoutCandidate: parsed.optoutCandidate, eventId: e.id.toString(),
  };
}

const ts = (d: Date) => ({ ts: d.getTime() });
const runs = async (flow: string) =>
  (await db()).$queryRaw<Array<{ id: string; status: string; trigger_key: string; state: any }>>`
    SELECT id, status, trigger_key, state FROM automation_runs WHERE flow_id = ${flow} ORDER BY created_at, id`;
const contato = async (c: { conta: string }, de = fx.IG_PESSOA) => {
  const [r] = await (await db()).$queryRaw<Array<{ origin_kind: string | null; origin_ref: string | null; last_inbound_at: Date | null }>>`
    SELECT origin_kind, origin_ref, last_inbound_at FROM channel_contacts WHERE channel_account_id = ${c.conta} AND external_id = ${de}`;
  return r;
};

async function processar(it: InboundItem, agora: Date) {
  const { logger } = await import("../../utils/logger.js");
  const linhas: Array<Record<string, unknown>> = [];
  const m = mock.method(logger, "info", (o: Record<string, unknown>) => {
    linhas.push(o);
  });
  const { criarProcessadorMensagem } = await mod();
  const r = await criarProcessadorMensagem({ db: await db(), agora: () => agora })(it);
  m.mock.restore();
  return { r, motivo: linhas.find((l) => l.itemId === it.id)?.motivo as string | undefined, linhas };
}

test("Direct com Quero!: 1 execução com trigger_key do mid e gatilho casado; reprocessar não cria outra; log sem dado", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const it = await entrada(c, fx.igDirectTexto(`mid-${++seq}`, "Quero!", ts(T0)));
  const r1 = await processar(it, at(MIN));
  assert.equal(r1.r, "feito");
  const rs = await runs(c.flow);
  assert.equal(rs.length, 1);
  assert.ok(rs[0].trigger_key.startsWith("message:mid-"));
  assert.equal(rs[0].state.gatilhoCasado, "mensagem");
  assert.equal(rs[0].state.evento.tipo, "mensagem");
  const ct = await contato(c);
  assert.equal(ct.origin_kind, null);
  assert.equal(ct.last_inbound_at?.getTime(), T0.getTime(), "o Direct abre a janela do contato novo");

  const r2 = await processar(it, at(20 * MIN));
  assert.equal(r2.r, "feito");
  assert.equal((await runs(c.flow)).length, 1);

  const texto = JSON.stringify([...r1.linhas, ...r2.linhas]);
  for (const proibido of ["Quero", fx.IG_PESSOA, "mid-"]) assert.ok(!texto.includes(proibido), `log com ${proibido}`);
});

test("resposta a Story, menção em Story e ig.me (referral e postback) disparam o fluxo do seu tipo", { skip }, async () => {
  await ligar();
  const story = await cenario("resposta_story", { keywords: [] });
  assert.equal((await processar(await entrada(story, fx.igRespostaStory(`m-${++seq}`, "😍", "st1", ts(T0))), at(MIN))).r, "feito");
  assert.equal((await runs(story.flow))[0].state.gatilhoCasado, "resposta_story");

  const mencao = await cenario("mencao_story", {});
  assert.equal((await processar(await entrada(mencao, fx.igMencaoStory(`m-${++seq}`, ts(T0))), at(MIN))).r, "feito");
  const [rm] = await runs(mencao.flow);
  assert.equal(rm.state.evento.texto, "");
  assert.ok(!JSON.stringify(rm.state).includes("lookaside"), "a mídia da menção não é guardada");

  const ref = await cenario("link_ref", { ref: "promo-natal" });
  assert.equal((await processar(await entrada(ref, fx.igReferral("promo-natal", ts(T0))), at(MIN))).r, "feito");
  assert.deepEqual([(await contato(ref)).origin_kind, (await contato(ref)).origin_ref], ["ref", "promo-natal"]);
  assert.equal((await contato(ref)).last_inbound_at?.getTime(), T0.getTime(), "o referral abre a janela do contato");

  const nova = await cenario("link_ref", { ref: "promo-natal" });
  const pb = await entrada(nova, fx.igPostbackRef(`m-${++seq}`, "promo-natal", ts(T0)));
  assert.equal((await processar(pb, at(MIN))).r, "feito");
  assert.equal((await runs(nova.flow)).length, 1);

  const outro = await cenario("link_ref", { ref: "promo-natal" });
  const x = await processar(await entrada(outro, fx.igReferral("outra", ts(T0))), at(MIN));
  assert.deepEqual([x.r, x.motivo], ["ignorado", "sem gatilho"]);
});

test("eco, mensagem da própria conta e mensagem apagada: ignorados, zero contato", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const eco = await entrada(c, fx.igEco(`m-${++seq}`, "quero", { conta: c.ext, ts: T0.getTime() }));
  assert.equal(eco.kind, "echo");
  assert.equal((await processar(eco, at(MIN))).r, "ignorado");
  const propria = await processar(await entrada(c, fx.igDirectTexto(`m-${++seq}`, "quero", { de: c.ext, ts: T0.getTime() })), at(MIN));
  assert.deepEqual([propria.r, propria.motivo], ["ignorado", "própria conta"]);
  const apagada = await processar(await entrada(c, fx.igApagada(`m-${++seq}`, ts(T0))), at(MIN));
  assert.deepEqual([apagada.r, apagada.motivo], ["ignorado", "mensagem apagada"]);
  assert.equal((await runs(c.flow)).length, 0);
  assert.equal(await contato(c), undefined);
});

test("chaves: sem IG_MESSAGING_TRIGGERS_ENABLED ou sem automations.run, ignorado e zero execução", { skip }, async () => {
  const c = await cenario();
  const it = await entrada(c, fx.igDirectTexto(`m-${++seq}`, "quero", ts(T0)));
  assert.equal((await processar(it, at(MIN))).r, "ignorado");
  await ligar();
  delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  assert.equal((await processar(it, at(MIN))).r, "ignorado");
  assert.equal((await runs(c.flow)).length, 0);
  assert.equal(await contato(c), undefined);
  process.env.IG_MESSAGING_TRIGGERS_ENABLED = "1";
  assert.equal((await processar(it, at(MIN))).r, "feito");
});

test("isolamento: gatilho de outro cliente e de outra conta do mesmo cliente não disparam", { skip }, async () => {
  await ligar();
  const a = await cenario();
  const b = await cenario();
  await (await db()).$executeRaw`UPDATE automation_triggers SET enabled = false WHERE flow_id = ${a.flow}`;
  // Outra conta do cliente A com fluxo preso a ela.
  const a2 = await conta(a.cli);
  const preso = await fluxo(a.cli, a2.conta, "mensagem", { keywords: ["quero"] });
  const r = await processar(await entrada(a, fx.igDirectTexto(`m-${++seq}`, "quero", ts(T0))), at(MIN));
  assert.deepEqual([r.r, r.motivo], ["ignorado", "sem gatilho"]);
  assert.equal((await runs(b.flow)).length, 0);
  assert.equal((await runs(preso)).length, 0);
  // Fluxo sem conta (todas as contas do cliente) vale para a conta A.
  const todas = await fluxo(a.cli, null, "mensagem", { keywords: ["quero"] });
  assert.equal((await processar(await entrada(a, fx.igDirectTexto(`m-${++seq}`, "quero", ts(T0))), at(MIN))).r, "feito");
  assert.equal((await runs(todas)).length, 1);
});

test("intervalo mínimo, robô e evento com mais de 24 h", { skip }, async () => {
  await ligar();
  const c = await cenario();
  assert.equal((await processar(await entrada(c, fx.igDirectTexto(`m-${++seq}`, "quero", ts(T0))), T0)).r, "feito");
  await (await db()).$executeRaw`UPDATE automation_runs SET status = 'concluida', finished_at = ${T0}, next_run_at = NULL WHERE flow_id = ${c.flow}`;
  const de2 = await processar(await entrada(c, fx.igDirectTexto(`m-${++seq}`, "quero", ts(at(MIN)))), at(MIN));
  assert.deepEqual([de2.r, de2.motivo], ["ignorado", "intervalo mínimo"]);

  // Dois fluxos de outros tipos disparam em 10 min; o 3º gatilho é possível robô.
  const f2 = await fluxo(c.cli, c.conta, "mencao_story");
  const f3 = await fluxo(c.cli, c.conta, "resposta_story", { keywords: [] });
  assert.equal((await processar(await entrada(c, fx.igMencaoStory(`m-${++seq}`, ts(at(2 * MIN)))), at(2 * MIN))).r, "feito");
  await (await db()).$executeRaw`UPDATE automation_runs SET status = 'concluida', finished_at = ${at(2 * MIN)}, next_run_at = NULL WHERE flow_id = ${f2}`;
  const robo = await processar(await entrada(c, fx.igRespostaStory(`m-${++seq}`, "oi", "st", ts(at(3 * MIN)))), at(3 * MIN));
  assert.deepEqual([robo.r, robo.motivo], ["ignorado", "possível robô"]);
  assert.equal((await runs(f3)).length, 0);

  const velho = await processar(await entrada(c, fx.igRespostaStory(`m-${++seq}`, "oi", "st", ts(at(-25 * H)))), at(30 * MIN));
  assert.deepEqual([velho.r, velho.motivo], ["ignorado", "evento antigo"]);
});

test("ig.me sem Direct anterior: janela aberta no envio e o motor manda o 1º passo (referral e postback)", { skip }, async () => {
  await ligar();
  await chave("sends.all", false);
  await chave("instagram.send", false);
  await (await db()).$executeRaw`UPDATE inbound_items SET state = 'feito' WHERE external_account_id = ANY(${contas}) AND state = 'recebido'`;
  const { canalInstagram } = await import("../automations/policy.js");
  const { runAutomationsOnce } = await import("../automations/index.js");
  for (const ev of [fx.igReferral("promo-natal", ts(T0)), fx.igPostbackRef(`m-${++seq}`, "promo-natal", ts(T0))]) {
    const c = await cenario("link_ref", { ref: "promo-natal" });
    assert.equal((await processar(await entrada(c, ev), at(MIN))).r, "feito");
    // A mesma conta do envio (instagram.send): GREATEST(last_inbound_at, último Direct).
    const [j] = await (await db()).$queryRaw<Array<{ l: Date | null }>>`
      SELECT GREATEST(ct.last_inbound_at, (SELECT max(LEAST(i.provider_at, i.created_at)) FROM inbound_items i
        WHERE i.channel = 'instagram' AND i.external_account_id = a.external_id AND i.sender_external_id = ct.external_id AND i.kind = 'message')) AS l
      FROM channel_contacts ct JOIN channel_accounts a ON a.id = ct.channel_account_id
      WHERE ct.channel_account_id = ${c.conta} AND ct.external_id = ${fx.IG_PESSOA}`;
    assert.equal(canalInstagram(null, j.l, at(2 * MIN)), "direct");
    const [r] = await runs(c.flow);
    await runAutomationsOnce({ agora: at(2 * MIN), db: await db() });
    const [{ n }] = await (await db()).$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM automation_run_steps WHERE run_id = ${r.id} AND effect->>'tipo' = 'enviar'`;
    assert.equal(n, 1);
  }
});

test("ig.me: referral de duas pessoas no mesmo ms viram 2 itens e 2 execuções", { skip }, async () => {
  await ligar();
  const c = await cenario("link_ref", { ref: "r1" });
  const a = await entrada(c, fx.igReferral("r1", { de: "5550101", ts: T0.getTime() }));
  const b = await entrada(c, fx.igReferral("r1", { de: "5550102", ts: T0.getTime() }));
  assert.equal((await processar(a, at(MIN))).r, "feito");
  assert.equal((await processar(b, at(MIN))).r, "feito");
  assert.equal((await runs(c.flow)).length, 2);
});

test("de ponta a ponta: ciclo de entrada com o processador do Instagram, depois o motor manda o 1º passo", { skip }, async () => {
  await ligar();
  await chave("sends.all", false);
  await chave("instagram.send", false);
  // Itens dos testes anteriores não entram neste ciclo.
  await (await db()).$executeRaw`UPDATE inbound_items SET state = 'feito' WHERE external_account_id = ANY(${contas}) AND state = 'recebido'`;
  const c = await cenario();
  const it = await entrada(c, fx.igDirectTexto(`m-${++seq}`, "Quero o link", ts(T0)));
  const cy = await cycle();
  const { criarProcessadorInstagram } = await mod();
  cy.registerInboundHandler("instagram", criarProcessadorInstagram({ db: await db(), agora: () => at(MIN) }));
  try {
    await cy.runInboundCycleOnce({ now: at(MIN), db: await db() });
  } finally {
    cy.resetInboundHandlersForTest();
  }
  const [linha] = await (await db()).$queryRaw<Array<{ state: string }>>`SELECT state FROM inbound_items WHERE id = ${it.id}::bigint`;
  assert.equal(linha.state, "feito");
  const [r] = await runs(c.flow);
  assert.ok(r);

  const { runAutomationsOnce } = await import("../automations/index.js");
  await runAutomationsOnce({ agora: at(2 * MIN), db: await db() });
  const [depois] = await (await db()).$queryRaw<Array<{ status: string; reason: string | null }>>`SELECT status, reason FROM automation_runs WHERE id = ${r.id}`;
  assert.notEqual(depois.reason, "sem gatilho");
  const [{ n }] = await (await db()).$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM automation_run_steps WHERE run_id = ${r.id} AND effect->>'tipo' = 'enviar'`;
  assert.equal(n, 1);

  // Sem a chave, a mesma execução nova pararia em "sem gatilho" (main).
  delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  const c2 = await cenario();
  process.env.IG_MESSAGING_TRIGGERS_ENABLED = "1";
  await processar(await entrada(c2, fx.igDirectTexto(`m-${++seq}`, "quero", ts(T0))), at(MIN));
  delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  const [r2] = await runs(c2.flow);
  await runAutomationsOnce({ agora: at(2 * MIN), db: await db() });
  const [{ n: n2 }] = await (await db()).$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM automation_run_steps WHERE run_id = ${r2.id} AND effect->>'tipo' = 'enviar'`;
  assert.equal(n2, 0);
});

test("validade pelo gatilho casado só com a chave: desligada, vale a do tipo do evento (main)", { skip }, async () => {
  await ligar();
  await chave("sends.all", false);
  await chave("instagram.send", false);
  const p = await db();
  const { runAutomationsOnce } = await import("../automations/index.js");
  const montar = async () => {
    const c = await cenario("link_ref", { ref: "v1" });
    await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, keywords, valid_for_seconds)
      VALUES (${`${c.flow}-tm`}, ${c.flow}, ${c.cli.id}, ${c.cli.organizationId}, 'mensagem', true, ARRAY['zzz'], 86400)`;
    await p.$executeRaw`UPDATE automation_triggers SET valid_for_seconds = 60 WHERE id = ${`${c.flow}-tg`}`;
    assert.equal((await processar(await entrada(c, fx.igReferral("v1", { de: `55509${++seq}`, ts: T0.getTime() })), at(MIN))).r, "feito");
    return (await runs(c.flow))[0].id;
  };
  const motivo = async (id: string) =>
    (await p.$queryRaw<Array<{ reason: string | null }>>`SELECT reason FROM automation_runs WHERE id = ${id}`)[0].reason;

  const ligada = await montar();
  await runAutomationsOnce({ agora: at(2 * H), db: p });
  assert.equal(await motivo(ligada), "expirado");

  const desligada = await montar();
  delete process.env.IG_MESSAGING_TRIGGERS_ENABLED;
  await runAutomationsOnce({ agora: at(2 * H), db: p });
  assert.notEqual(await motivo(desligada), "expirado");
});
