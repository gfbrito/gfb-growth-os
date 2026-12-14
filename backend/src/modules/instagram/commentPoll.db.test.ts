/**
 * Ponte consulta -> motor (IG.2b) com banco. Linhas por SQL cru.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/instagram/commentPoll.db.test.ts
 */
import { test, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
const exts: string[] = [];
let sysCriada = false;
let seq = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const mod = () => import("./commentPoll.js");
const cycle = () => import("../channels/inbound.cycle.js");

const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const H = 3_600_000;
const D = 24 * H;

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${exts})`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE body::text LIKE ANY (SELECT '%' || x || '%' FROM unnest(${exts}::text[]) x)`;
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
  schemaVersion: 1, id: "g", gatilho: { tipo: "comentario", palavras: ["quero"] }, inicio: "m1",
  nos: [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "oi" }, { id: "f", tipo: "fim", sideEffect: "nenhum" }],
  arestas: [{ de: "m1", rotulo: "proximo", para: "f" }],
};

async function cenario(o: { comConta?: boolean; comFluxo?: boolean } = {}): Promise<Cenario> {
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const ext = `88${Date.now()}${n}`;
  exts.push(ext);
  const conta = `${f!.prefixo}-ca-${n}`;
  const flow = `${f!.prefixo}-fl-${n}`;
  if (o.comConta !== false) {
    await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${conta}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  }
  if (o.comConta !== false && o.comFluxo) {
    await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
      VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', 'no_ar')`;
    await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
      VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(GRAFO)}::jsonb, 'h1', now())`;
    await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
    await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, keywords, created_at)
      VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, 'comentario', true, ARRAY['quero'], ${new Date(T0.getTime() - 10 * D)})`;
  }
  return { cli, conta, ext, flow };
}

const linha = (id: string, o: Record<string, unknown> = {}) => ({
  id, mediaId: "m1", parentId: null, text: "Quero!", userId: "5550001", postedAt: new Date(T0.getTime() - H), fromProfile: false, ...o,
}) as any;

const itens = async (c: Cenario) =>
  (await db()).$queryRaw<Array<{ id: bigint; via: string; state: string; dedupe_key: string; event_id: bigint | null; scope: string }>>`
    SELECT id, via, state, dedupe_key, event_id, scope FROM inbound_items WHERE external_account_id = ${c.ext} ORDER BY id`;
const eventos = async (c: Cenario) =>
  (await db()).$queryRaw<Array<{ id: bigint }>>`SELECT id FROM inbound_events WHERE body::text LIKE ${"%" + c.ext + "%"}`;
const gravar = async (c: Cenario, rows: any[], extra: Record<string, unknown> = {}) =>
  (await mod()).gravarComentariosDaConsulta({ db: await db(), clientId: c.cli.id, igUserId: c.ext, mediaId: "m1", rows, agora: T0, ...extra });

test("3 comentários novos gravam 3 itens poll e 1 evento; repetir não grava nada", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const rows = [linha("p1"), linha("p2", { userId: "5550002" }), linha("p3", { userId: "5550003" })];
  assert.deepEqual(await gravar(c, rows), { gravados: 3, jaExistiam: 0 });
  const is = await itens(c);
  assert.equal(is.length, 3);
  assert.ok(is.every((i) => i.via === "poll" && i.scope === "CLIENT" && i.state === "recebido"));
  assert.deepEqual(is.map((i) => i.dedupe_key), ["comment:p1", "comment:p2", "comment:p3"]);
  assert.equal((await eventos(c)).length, 1);

  assert.deepEqual(await gravar(c, rows), { gravados: 0, jaExistiam: 3 });
  assert.equal((await itens(c)).length, 3);
  assert.equal((await eventos(c)).length, 1);
});

test("filtra resposta, perfil, sem autor e comentário velho", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const r = await gravar(c, [
    linha("a", { parentId: "x" }), linha("b", { fromProfile: true }), linha("c", { userId: null }),
    linha("d", { postedAt: new Date(T0.getTime() - 6 * D) }), linha("ok"),
  ]);
  assert.deepEqual(r, { gravados: 1, jaExistiam: 0 });
});

test("gancho que lança na 1ª chamada entra na 2ª sem duplicata e sem evento órfão", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const real = await db();
  let chamadas = 0;
  const falso = new Proxy(real, {
    get(alvo, k, r) {
      if (k === "$transaction") {
        return async (fn: (tx: any) => Promise<unknown>) =>
          real.$transaction(async (tx) => {
            const t = new Proxy(tx, {
              get(a, kk) {
                if (kk === "$queryRaw") {
                  return (...args: any[]) => {
                    if (++chamadas === 2) throw new Error("falha no INSERT");
                    return (a as any).$queryRaw(...args);
                  };
                }
                const v = (a as any)[kk];
                return typeof v === "function" ? v.bind(a) : v;
              },
            });
            return fn(t);
          });
      }
      const v = Reflect.get(alvo, k, r);
      return typeof v === "function" ? v.bind(alvo) : v;
    },
  });
  const rows = [linha("q1"), linha("q2", { userId: "5550002" })];
  await assert.rejects(gravar(c, rows, { db: falso }));
  assert.equal((await itens(c)).length, 0);
  assert.equal((await eventos(c)).length, 0);
  assert.deepEqual(await gravar(c, rows), { gravados: 2, jaExistiam: 0 });
  assert.equal((await itens(c)).length, 2);
});

test("item do webhook já gravado: a consulta não muda nada", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const p = await db();
  await p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, via, meta_app_key, provider_at)
    VALUES ('instagram', ${c.conta}, ${c.ext}, '5550001', ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'comment', 'comment:w1', 'webhook', 'instagram', ${T0})`;
  assert.deepEqual(await gravar(c, [linha("w1")]), { gravados: 0, jaExistiam: 1 });
  const is = await itens(c);
  assert.equal(is.length, 1);
  assert.equal(is[0].via, "webhook");
  assert.equal((await eventos(c)).length, 0);
});

test("consulta antes, webhook depois: 1 item só, via continua poll", { skip }, async () => {
  await ligar();
  const c = await cenario();
  await gravar(c, [linha("k1")]);
  const p = await db();
  const n = await p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, optout_candidate, meta_app_key, provider_at)
    VALUES ('instagram', ${c.conta}, ${c.ext}, '5550001', ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'comment', 'comment:k1', 'recebido', false, 'instagram', ${T0})
    ON CONFLICT (channel, external_account_id, dedupe_key) DO NOTHING`;
  assert.equal(n, 0);
  const is = await itens(c);
  assert.equal(is.length, 1);
  assert.equal(is[0].via, "poll");
});

test("chave desligada, sem conta ativa ou conta de outro cliente: zero item e zero evento", { skip }, async () => {
  const c = await cenario();
  assert.deepEqual(await gravar(c, [linha("z1")]), { gravados: 0, jaExistiam: 0 });
  await ligar();
  const semConta = await cenario({ comConta: false });
  assert.deepEqual(await gravar(semConta, [linha("z2")]), { gravados: 0, jaExistiam: 0 });
  const outro = (await f!.cliente()) as Cli;
  assert.deepEqual(await gravar(c, [linha("z3")], { clientId: outro.id }), { gravados: 0, jaExistiam: 0 });
  await (await db()).$executeRaw`UPDATE channel_accounts SET status = 'released', released_at = now() WHERE id = ${c.conta}`;
  assert.deepEqual(await gravar(c, [linha("z4")]), { gravados: 0, jaExistiam: 0 });
  for (const x of [c, semConta]) {
    assert.equal((await itens(x)).length, 0);
    assert.equal((await eventos(x)).length, 0);
  }
});

test("ponta a ponta: item da consulta vira execução; o webhook depois não duplica", { skip }, async () => {
  await ligar();
  const c = await cenario({ comFluxo: true });
  assert.deepEqual(await gravar(c, [linha("e1")]), { gravados: 1, jaExistiam: 0 });
  const cy = await cycle();
  const { criarProcessadorComentario } = await import("./commentTrigger.js");
  const p = await db();
  cy.registerInboundHandler("instagram", criarProcessadorComentario({ db: p, agora: () => T0 }));
  try {
    await cy.runInboundCycleOnce({ now: T0, db: p });
  } finally {
    cy.resetInboundHandlersForTest();
  }
  const is = await itens(c);
  assert.equal(is.length, 1);
  assert.equal(is[0].state, "feito");
  const runs = () => p.$queryRaw<Array<{ trigger_key: string }>>`SELECT trigger_key FROM automation_runs WHERE flow_id = ${c.flow}`;
  assert.deepEqual((await runs()).map((r) => r.trigger_key), ["comment:e1"]);

  await p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, meta_app_key, provider_at)
    VALUES ('instagram', ${c.conta}, ${c.ext}, '5550001', ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'comment', 'comment:e1', 'instagram', ${T0})
    ON CONFLICT (channel, external_account_id, dedupe_key) DO NOTHING`;
  assert.equal((await itens(c)).length, 1);
  assert.equal((await runs()).length, 1);
});

test("contarSoPorConsulta conta só poll na janela", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const p = await db();
  await gravar(c, [linha("s1"), linha("s2", { userId: "5550002" })]);
  await p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, via, meta_app_key)
    VALUES ('instagram', ${c.conta}, ${c.ext}, '5550001', ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'comment', 'comment:s9', 'webhook', 'instagram')`;
  const { contarSoPorConsulta } = await mod();
  const agora = new Date();
  assert.equal(await contarSoPorConsulta({ db: p, channelAccountId: c.conta, desde: new Date(agora.getTime() - D), ate: new Date(agora.getTime() + H) }), 2);
  assert.equal(await contarSoPorConsulta({ db: p, channelAccountId: c.conta, desde: new Date(agora.getTime() - 3 * D), ate: new Date(agora.getTime() - 2 * D) }), 0);
});
