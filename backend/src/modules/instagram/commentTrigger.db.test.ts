/**
 * Gatilho de comentário (IG.5/a) com banco: disparo, reprocessamento, intervalo, robô, chave, outro cliente, ciclo.
 * Linhas por SQL cru: o cliente Prisma gerado pode não ter as tabelas do motor e da entrada.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/instagram/commentTrigger.db.test.ts
 */
import { test, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { InboundItem } from "../channels/inbound.cycle.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
const contas: string[] = [];
const eventos: string[] = [];
let sysCriada = false;
let seq = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const mod = () => import("./commentTrigger.js");
const cycle = () => import("../channels/inbound.cycle.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;
const H = 60 * MIN;

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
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

afterEach(async () => {
  if (!enabled) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  (await cycle()).resetInboundHandlersForTest();
  mock.restoreAll();
});

async function ligar() {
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
type Cenario = { cli: Cli; conta: string; ext: string; flow: string };

const GRAFO = {
  schemaVersion: 1,
  id: "g",
  gatilho: { tipo: "comentario", palavras: ["quero"] },
  inicio: "m1",
  nos: [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "oi" }, { id: "f", tipo: "fim", sideEffect: "nenhum" }],
  arestas: [{ de: "m1", rotulo: "proximo", para: "f" }],
};

async function cenario(): Promise<Cenario> {
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const ext = `77${Date.now()}${n}`;
  contas.push(ext);
  const conta = `${f!.prefixo}-ca-${n}`;
  const flow = `${f!.prefixo}-fl-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(GRAFO)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, keywords)
    VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, 'comentario', true, ARRAY['quero'])`;
  return { cli, conta, ext, flow };
}

/** Evento e item gravados como a webhook (IG.2r) grava. */
async function comentario(c: Cenario, o: { texto: string; de?: string; em: Date; post?: string }): Promise<InboundItem> {
  const p = await db();
  const cid = `${Date.now()}${++seq}`;
  const de = o.de ?? "5550001";
  const body = {
    object: "instagram",
    entry: [{
      id: c.ext,
      time: Math.floor(o.em.getTime() / 1000),
      changes: [{ field: "comments", value: { id: cid, text: o.texto, from: { id: de, username: "fulano" }, media: { id: o.post ?? "m1" } } }],
    }],
  };
  const [ev] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes) VALUES ('instagram', 'instagram', ${JSON.stringify(body)}::jsonb, 100)
    RETURNING id`;
  eventos.push(ev.id.toString());
  const [it] = await p.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, optout_candidate, meta_app_key, provider_at, created_at)
    VALUES (${ev.id}, 'instagram', ${c.conta}, ${c.ext}, ${de}, ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'comment',
      ${`comment:${cid}`}, 'recebido', false, 'instagram', ${o.em}, ${o.em})
    RETURNING id`;
  return {
    id: it.id.toString(), channel: "instagram", externalAccountId: c.ext, senderExternalId: de,
    clientId: c.cli.id, kind: "comment", optoutCandidate: false, eventId: ev.id.toString(),
  };
}

const commentId = async (it: InboundItem) => {
  const [r] = await (await db()).$queryRaw<Array<{ dedupe_key: string }>>`SELECT dedupe_key FROM inbound_items WHERE id = ${it.id}::bigint`;
  return r.dedupe_key;
};
const runs = async (flow: string) =>
  (await db()).$queryRaw<Array<{ id: string; status: string; trigger_key: string }>>`
    SELECT id, status, trigger_key FROM automation_runs WHERE flow_id = ${flow} ORDER BY created_at, id`;
const contatos = async (c: Cenario) =>
  (await db()).$queryRaw<Array<{ id: string }>>`SELECT id FROM channel_contacts WHERE channel_account_id = ${c.conta}`;

/** Roda o processador no relógio `agora` e devolve resultado e motivo logado. */
async function processar(it: InboundItem, agora: Date) {
  const { logger } = await import("../../utils/logger.js");
  const linhas: Array<Record<string, unknown>> = [];
  const m = mock.method(logger, "info", (o: Record<string, unknown>) => {
    linhas.push(o);
  });
  const { criarProcessadorComentario } = await mod();
  const r = await criarProcessadorComentario({ db: await db(), agora: () => agora })(it);
  m.mock.restore();
  return { r, motivo: linhas.find((l) => l.itemId === it.id)?.motivo as string | undefined, linhas };
}

test("Quero! cria 1 execução nova com trigger_key comment:<id> e 1 contato; reprocessar não cria outra", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const it = await comentario(c, { texto: "Quero!", em: T0 });
  const r1 = await processar(it, T0);
  assert.equal(r1.r, "feito");
  const rs = await runs(c.flow);
  assert.equal(rs.length, 1);
  assert.equal(rs[0].status, "nova");
  assert.equal(rs[0].trigger_key, await commentId(it));
  assert.equal((await contatos(c)).length, 1);

  const r2 = await processar(it, at(15 * MIN));
  assert.equal(r2.r, "feito");
  assert.equal((await runs(c.flow)).length, 1);
  assert.equal((await contatos(c)).length, 1);

  // Log: só ids, motivo e contagens.
  const texto = JSON.stringify([...r1.linhas, ...r2.linhas]);
  for (const proibido of ["Quero", "fulano", "5550001"]) assert.ok(!texto.includes(proibido), `log com ${proibido}`);
});

test("intervalo: 2 h depois ignora; 24 h e 1 min depois, com a primeira concluída, dispara", { skip }, async () => {
  await ligar();
  const c = await cenario();
  assert.equal((await processar(await comentario(c, { texto: "quero", em: T0 }), T0)).r, "feito");

  const dois = await processar(await comentario(c, { texto: "quero de novo", em: at(2 * H) }), at(2 * H));
  assert.deepEqual([dois.r, dois.motivo], ["ignorado", "intervalo mínimo"]);
  assert.equal((await runs(c.flow)).length, 1);

  await (await db()).$executeRaw`UPDATE automation_runs SET status = 'concluida', finished_at = ${at(H)}, next_run_at = NULL WHERE flow_id = ${c.flow}`;
  const t = at(24 * H + MIN);
  const tres = await processar(await comentario(c, { texto: "QUERO", em: t }), t);
  assert.equal(tres.r, "feito");
  assert.equal((await runs(c.flow)).length, 2);
  assert.equal((await contatos(c)).length, 1);
});

test("3 comentários do mesmo remetente em 10 min: o 3º é possível robô, zero execução", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const a = await processar(await comentario(c, { texto: "oi", em: T0 }), T0);
  const b = await processar(await comentario(c, { texto: "tudo bem?", em: at(4 * MIN) }), at(4 * MIN));
  assert.deepEqual([a.motivo, b.motivo], ["sem palavra", "sem palavra"]);
  const terceiro = await processar(await comentario(c, { texto: "Quero!", em: at(9 * MIN) }), at(9 * MIN));
  assert.deepEqual([terceiro.r, terceiro.motivo], ["ignorado", "possível robô"]);
  assert.equal((await runs(c.flow)).length, 0);
  assert.equal((await contatos(c)).length, 0);

  // Outro remetente na mesma janela segue as regras.
  const outro = await processar(await comentario(c, { texto: "quero", de: "5550002", em: at(9 * MIN) }), at(9 * MIN));
  assert.equal(outro.r, "feito");
});

test("chave automations.run ausente: ignorado, zero contato e zero execução", { skip }, async () => {
  const c = await cenario();
  const r = await processar(await comentario(c, { texto: "Quero!", em: T0 }), T0);
  assert.equal(r.r, "ignorado");
  assert.equal((await runs(c.flow)).length, 0);
  assert.equal((await contatos(c)).length, 0);
});

test("gatilho de outro cliente com a mesma palavra não dispara", { skip }, async () => {
  await ligar();
  const a = await cenario();
  const b = await cenario();
  await (await db()).$executeRaw`UPDATE automation_triggers SET enabled = false WHERE flow_id = ${a.flow}`;
  const r = await processar(await comentario(a, { texto: "quero", em: T0 }), T0);
  assert.deepEqual([r.r, r.motivo], ["ignorado", "sem palavra"]);
  assert.equal((await runs(b.flow)).length, 0);
  assert.equal((await runs(a.flow)).length, 0);
});

test("de ponta a ponta: ciclo de entrada deixa o item feito e a execução criada", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const it = await comentario(c, { texto: "Quero o link", em: T0 });
  const cy = await cycle();
  const { criarProcessadorComentario } = await mod();
  cy.registerInboundHandler("instagram", criarProcessadorComentario({ db: await db(), agora: () => T0 }));
  try {
    await cy.runInboundCycleOnce({ now: T0, db: await db() });
  } finally {
    cy.resetInboundHandlersForTest();
  }
  const [linha] = await (await db()).$queryRaw<Array<{ state: string }>>`SELECT state FROM inbound_items WHERE id = ${it.id}::bigint`;
  assert.equal(linha.state, "feito");
  const rs = await runs(c.flow);
  assert.equal(rs.length, 1);
  assert.equal(rs[0].trigger_key, await commentId(it));
});

test("item via poll de comentário feito antes do gatilho fica ignorado; via webhook segue a regra de hoje", { skip }, async () => {
  await ligar();
  const p = await db();
  const c = await cenario();
  // Gatilho criado 1 h depois do comentário.
  await p.$executeRaw`UPDATE automation_triggers SET created_at = ${at(H)} WHERE flow_id = ${c.flow}`;
  const web = await comentario(c, { texto: "Quero!", em: T0 });
  const poll = await comentario(c, { texto: "Quero!", de: "5550002", em: T0 });
  await p.$executeRaw`UPDATE inbound_items SET via = 'poll' WHERE id = ${poll.id}::bigint`;

  const rp = await processar(poll, at(2 * H));
  assert.deepEqual([rp.r, rp.motivo], ["ignorado", "sem palavra"]);
  assert.equal((await runs(c.flow)).length, 0);

  const rw = await processar(web, at(2 * H));
  assert.equal(rw.r, "feito");
  assert.equal((await runs(c.flow)).length, 1);
});

type Origem = { origin_kind: string | null; origin_ref: string | null; origin_at: Date | null };
const origem = async (c: Cenario, de: string) => {
  const [r] = await (await db()).$queryRaw<Origem[]>`
    SELECT origin_kind, origin_ref, origin_at FROM channel_contacts WHERE channel_account_id = ${c.conta} AND external_id = ${de}`;
  return r;
};

test("IG.4b: comentário grava origem post com o id do post; a primeira origem vence", { skip }, async () => {
  await ligar();
  const c = await cenario();
  assert.equal((await processar(await comentario(c, { texto: "quero", em: T0, post: "post-1" }), T0)).r, "feito");
  assert.deepEqual(await origem(c, "5550001"), { origin_kind: "post", origin_ref: "post-1", origin_at: T0 });

  await (await db()).$executeRaw`UPDATE automation_runs SET status = 'concluida', finished_at = ${at(H)}, next_run_at = NULL WHERE flow_id = ${c.flow}`;
  const t = at(24 * H + MIN);
  assert.equal((await processar(await comentario(c, { texto: "quero", em: t, post: "post-2" }), t)).r, "feito");
  assert.equal((await runs(c.flow)).length, 2);
  assert.deepEqual(await origem(c, "5550001"), { origin_kind: "post", origin_ref: "post-1", origin_at: T0 });
});

test("IG.4b: contato que já existe sem origem ganha a origem do comentário", { skip }, async () => {
  await ligar();
  const c = await cenario();
  await (await db()).$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id)
    VALUES (${`${f!.prefixo}-ct-${++seq}`}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, 'instagram', '5550003')`;
  assert.equal((await processar(await comentario(c, { texto: "quero", de: "5550003", em: T0, post: "post-9" }), T0)).r, "feito");
  assert.deepEqual(await origem(c, "5550003"), { origin_kind: "post", origin_ref: "post-9", origin_at: T0 });
  assert.equal((await contatos(c)).length, 1);
});
