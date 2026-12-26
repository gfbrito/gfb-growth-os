/**
 * IG.poll: consulta periódica de comentários com banco e Graph falsa (sem rede).
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/instagram/commentPoll.job.db.test.ts
 */
import { test, after, afterEach, before } from "node:test";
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
const chaveAntes = process.env.IG_COMMENTS_POLL_ENABLED;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const job = () => import("./commentPoll.job.js");
const cycle = () => import("../channels/inbound.cycle.js");

const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;
/** Hora da Graph: segundos e "+0000". */
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "+0000");
const seg = (ms: number) => new Date(Math.floor(ms / 1000) * 1000);

before(() => {
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
});

after(async () => {
  if (chaveAntes === undefined) delete process.env.IG_COMMENTS_POLL_ENABLED;
  else process.env.IG_COMMENTS_POLL_ENABLED = chaveAntes;
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`DELETE FROM automation_run_steps WHERE client_id LIKE ${like}`;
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
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
  (await cycle()).resetInboundHandlersForTest();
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
  const value = JSON.stringify({ desligado: false, motivo: "teste", por: "teste", em: new Date().toISOString() });
  await p.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES (${SYS}, 'automations.run', ${value}::jsonb, now())
    ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`;
}

type Cli = { id: string; organizationId: string };
type Cenario = { cli: Cli; conta: string; ext: string; flow: string; midia: string };

const GRAFO = {
  schemaVersion: 1, id: "g", gatilho: { tipo: "comentario", palavras: ["quero"] }, inicio: "m1",
  nos: [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "oi" }, { id: "f", tipo: "fim", sideEffect: "nenhum" }],
  arestas: [{ de: "m1", rotulo: "proximo", para: "f" }],
};

/**
 * Conta com um fluxo de comentário no ar cujo gatilho marca o post `${ext}-m1` (só post marcado é consultado).
 * `comFluxo` fica por compatibilidade: todo cenário tem o fluxo.
 */
async function cenario(_o: { comFluxo?: boolean } = {}): Promise<Cenario> {
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const ext = `77${Date.now()}${n}`;
  exts.push(ext);
  // Id com número fixo: entre contas atendidas na mesma hora (ou nunca), a rodada lista em ordem de id.
  const conta = `${f!.prefixo}-ca-${String(n).padStart(3, "0")}`;
  const flow = `${f!.prefixo}-fl-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type, created_at)
    VALUES (${conta}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram', ${new Date(Date.now() - 30 * D)})`;
  {
    await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
      VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo', 'no_ar')`;
    await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
      VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(GRAFO)}::jsonb, 'h1', now())`;
    await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
    await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, media_ids, keywords, created_at)
      VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, 'comentario', false, ${[`${ext}-m1`]}::text[], ARRAY['quero'], ${new Date(Date.now() - 10 * D)})`;
  }
  return { cli, conta, ext, flow, midia: `${ext}-m1` };
}

/** Marca os posts no gatilho do fluxo do cenário (substitui os marcados). */
async function marcar(c: Cenario, midias: string[]) {
  await (await db()).$executeRaw`UPDATE automation_triggers SET media_ids = ${midias}::text[] WHERE flow_id = ${c.flow}`;
}

type Coment = { id: string; at: number; from?: string; text?: string };

/** Graph falsa: mídias por conta, comentários por mídia, erro por caminho; conta as chamadas. */
function graphFalsa() {
  const midias = new Map<string, Array<{ id: string; at: number; n?: number }>>();
  const comentarios = new Map<string, Coment[]>();
  const erros = new Map<string, () => Error>();
  const chamadas: string[] = [];
  let atraso = 0;
  let crescente = false;
  const POR_PAGINA = 50;
  const g = async (path: string, _token?: string, params: Record<string, string | number> = {}) => {
    chamadas.push(path);
    if (atraso) await new Promise((r) => setTimeout(r, atraso));
    const [caminho, query] = path.split("?");
    const [alvo, edge] = caminho.split("/");
    const inicio = Number(params.after ?? new URLSearchParams(query ?? "").get("after") ?? 0);
    const e = erros.get(alvo);
    if (e) throw e();
    if (!edge) {
      // GET /{media-id}: o post monitorado (timestamp e comments_count).
      for (const lista of midias.values()) {
        const m = lista.find((x) => x.id === alvo);
        if (m) return { id: m.id, timestamp: iso(m.at), comments_count: m.n ?? (comentarios.get(m.id) ?? []).length };
      }
      const { GraphError } = await import("../organic/organic.graph.js");
      throw new GraphError("não existe", "not_found", 100);
    }
    if (edge === "media") {
      // Do mais novo ao mais velho, `limit` por página, como a Graph.
      const todas = [...(midias.get(alvo) ?? [])].sort((x, y) => y.at - x.at);
      const fimM = params.limit ? inicio + Number(params.limit) : todas.length;
      return {
        data: todas.slice(inicio, fimM).map((m) => ({ id: m.id, timestamp: iso(m.at), comments_count: m.n ?? (comentarios.get(m.id) ?? []).length })),
        ...(fimM < todas.length ? { paging: { cursors: { after: String(fimM) }, next: `${alvo}/media?after=${fimM}` } } : {}),
      };
    }
    if (edge === "comments") {
      const todos = [...(comentarios.get(alvo) ?? [])].sort((a, b) => (crescente ? a.at - b.at : b.at - a.at));
      const fim = inicio + POR_PAGINA;
      return {
        data: todos.slice(inicio, fim).map((c) => ({ id: c.id, text: c.text ?? "Quero!", timestamp: iso(c.at), from: { id: c.from ?? "5550001" } })),
        ...(fim < todos.length ? { paging: { next: `${alvo}/comments?after=${fim}` } } : {}),
      };
    }
    return { data: [] };
  };
  return {
    g,
    chamadas,
    midias,
    comentarios,
    erros,
    lento(ms: number) {
      atraso = ms;
    },
    doMaisVelho() {
      crescente = true;
    },
    porAlvo: (alvo: string) => chamadas.filter((c) => c.startsWith(`${alvo}/`)).length,
  };
}

async function rodar(gf: ReturnType<typeof graphFalsa>, agora: Date, extra: Record<string, unknown> = {}) {
  const tokens = new Set(extra.tokens as string[] | undefined);
  return (await job()).rodarConsultaComentarios({
    db: await db(),
    graphGet: gf.g,
    token: async (clientId) => (tokens.size === 0 || tokens.has(clientId) ? `tk-${clientId}` : null),
    tokenInvalido: async () => undefined,
    usoPct: () => 0,
    agora: () => agora,
    log: { info: () => undefined, warn: () => undefined } as any,
    ...extra,
  });
}

const itens = async (c: Cenario) =>
  (await db()).$queryRaw<
    Array<{ id: bigint; via: string; state: string; kind: string; dedupe_key: string; sender_external_id: string | null; scope: string; client_id: string; organization_id: string; channel_account_id: string; provider_at: Date; meta_app_key: string; optout_candidate: boolean; event_id: bigint }>
  >`SELECT id, via, state, kind, dedupe_key, sender_external_id, scope, client_id, organization_id, channel_account_id, provider_at, meta_app_key, optout_candidate, event_id
    FROM inbound_items WHERE external_account_id = ${c.ext} ORDER BY id`;
const cursor = async (c: Cenario) =>
  (
    await (await db()).$queryRaw<
      Array<{ desde: Date; cursor_at: Date; backoff_until: Date | null; falhas: number; last_error: string | null; locked_until: Date | null; lock_owner: string | null; contagens: any; pendentes: any }>
    >`
      SELECT desde, cursor_at, backoff_until, falhas, last_error, locked_until, lock_owner, contagens, pendentes FROM ig_comment_poll_cursors WHERE channel_account_id = ${c.conta}`
  )[0];

/** Primeira rodada da conta em t0: o cursor nasce em t0. */
async function iniciar(c: Cenario, gf: ReturnType<typeof graphFalsa>, t0: number) {
  gf.midias.set(c.ext, [{ id: c.midia, at: t0 - H }]);
  await rodar(gf, new Date(t0));
  assert.equal((await cursor(c)).cursor_at.getTime(), t0);
}

test("comentário novo vira inbound_item igual ao do webhook e o processador abre a execução", { skip }, async () => {
  await ligar();
  const c = await cenario({ comFluxo: true });
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  const quando = t0 + MIN;
  gf.comentarios.set(c.midia, [{ id: `${c.ext}-n1`, at: quando, from: "5550001" }]);
  const agora = new Date(t0 + 3 * MIN);
  const r = await rodar(gf, agora);
  assert.ok("gravados" in r && r.gravados === 1);

  const { splitInstagramBody } = await import("./instagram.webhook.js");
  const corpo = {
    object: "instagram",
    entry: [{ id: c.ext, time: Math.floor(quando / 1000), changes: [{ field: "comments", value: { id: `${c.ext}-n1`, text: "Quero!", timestamp: Math.floor(quando / 1000), media: { id: c.midia }, from: { id: "5550001", username: "x" } } }] }],
  };
  const [w] = splitInstagramBody(corpo).items;
  const [it] = await itens(c);
  assert.equal(it.kind, w.kind);
  assert.equal(it.dedupe_key, w.dedupeKey);
  assert.equal(it.sender_external_id, w.senderExternalId);
  assert.equal(it.provider_at.getTime(), w.providerAt!.getTime());
  assert.equal(it.optout_candidate, w.optoutCandidate);
  assert.deepEqual(
    { via: it.via, state: it.state, scope: it.scope, client: it.client_id, org: it.organization_id, conta: it.channel_account_id, app: it.meta_app_key },
    { via: "poll", state: "recebido", scope: "CLIENT", client: c.cli.id, org: c.cli.organizationId, conta: c.conta, app: "instagram" },
  );
  const cur = await cursor(c);
  assert.equal(cur.cursor_at.getTime(), agora.getTime());
  assert.equal(cur.locked_until, null);

  const cy = await cycle();
  const { criarProcessadorComentario } = await import("./commentTrigger.js");
  const p = await db();
  cy.registerInboundHandler("instagram", criarProcessadorComentario({ db: p, agora: () => agora }));
  await cy.runInboundCycleOnce({ now: agora, db: p });
  const runs = await p.$queryRaw<Array<{ trigger_key: string }>>`SELECT trigger_key FROM automation_runs WHERE flow_id = ${c.flow}`;
  assert.deepEqual(runs.map((x) => x.trigger_key), [`comment:${c.ext}-n1`]);
  assert.equal((await itens(c))[0].state, "feito");

  // A mesma rodada de novo (sobreposição) não grava outra vez.
  const r2 = await rodar(gf, new Date(t0 + 4 * MIN));
  assert.ok("gravados" in r2);
  assert.equal((await itens(c)).length, 1);
});

test("comentário que o webhook já gravou não duplica", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  const p = await db();
  await p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, via, meta_app_key, provider_at)
    VALUES ('instagram', ${c.conta}, ${c.ext}, '5550001', ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'comment', ${`comment:${c.ext}-w1`}, 'webhook', 'instagram', ${new Date(t0 + MIN)})`;
  gf.comentarios.set(c.midia, [{ id: `${c.ext}-w1`, at: t0 + MIN }]);
  const r = await rodar(gf, new Date(t0 + 3 * MIN));
  assert.ok("gravados" in r);
  assert.equal(r.gravados, 0);
  assert.equal(r.jaExistiam, 1);
  const is = await itens(c);
  assert.equal(is.length, 1);
  assert.equal(is[0].via, "webhook");
});

test("primeira rodada não pega comentário antigo, nem nas rodadas seguintes; cursor parado não volta além de 2 h", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  gf.midias.set(c.ext, [{ id: c.midia, at: t0 - 2 * D }]);
  gf.comentarios.set(c.midia, [
    { id: `${c.ext}-v1`, at: t0 - D },
    { id: `${c.ext}-v2`, at: t0 - 5 * MIN },
    { id: `${c.ext}-v3`, at: t0 - 1000, from: "5550002" },
  ]);
  const r1 = await rodar(gf, new Date(t0));
  assert.ok("gravados" in r1);
  assert.equal(r1.gravados, 0);
  const cur = await cursor(c);
  assert.equal(cur.desde.getTime(), t0);
  assert.equal(cur.cursor_at.getTime(), t0);

  // Contagem mudou: relê, e o piso (desde) segura os velhos.
  gf.comentarios.get(c.midia)!.push({ id: `${c.ext}-v4`, at: t0 - 2000, from: "5550003" });
  const r2 = await rodar(gf, new Date(t0 + 3 * MIN));
  assert.ok("gravados" in r2);
  assert.equal(r2.gravados, 0);
  assert.equal((await itens(c)).length, 0);

  // Cursor e desde parados há 1 dia (chave desligada): o piso é agora - 2 h.
  const p = await db();
  await p.$executeRaw`UPDATE ig_comment_poll_cursors SET desde = ${new Date(t0 - 3 * D)}, cursor_at = ${new Date(t0 - D)}, contagens = '{}'::jsonb WHERE channel_account_id = ${c.conta}`;
  gf.comentarios.get(c.midia)!.push({ id: `${c.ext}-v5`, at: t0 - 3 * H, from: "5550004" }, { id: `${c.ext}-v6`, at: t0 + MIN, from: "5550005" });
  const r3 = await rodar(gf, new Date(t0 + 6 * MIN));
  assert.ok("gravados" in r3);
  // v2, v3 e v4 estão dentro das 2 h; v1 e v5 ficam fora.
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key).sort(), [`comment:${c.ext}-v2`, `comment:${c.ext}-v3`, `comment:${c.ext}-v4`, `comment:${c.ext}-v6`].sort());
});

test("comentário da própria conta é ignorado", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  gf.comentarios.set(c.midia, [{ id: `${c.ext}-p1`, at: t0 + MIN, from: c.ext }, { id: `${c.ext}-p2`, at: t0 + MIN, from: "5550009" }]);
  const r = await rodar(gf, new Date(t0 + 3 * MIN));
  assert.ok("gravados" in r);
  assert.equal(r.ignoradosPropria >= 1, true);
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-p2`]);
});

test("limite da Meta (429): a conta recua, a rodada termina sem erro e as contas seguintes esperam", { skip }, async () => {
  await ligar();
  const a = await cenario();
  const b = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  await iniciar(a, gf, t0);
  gf.midias.set(b.ext, [{ id: b.midia, at: t0 - H }]);
  await rodar(gf, new Date(t0));
  gf.comentarios.set(a.midia, [{ id: `${a.ext}-l1`, at: t0 + MIN }]);
  gf.comentarios.set(b.midia, [{ id: `${b.ext}-l1`, at: t0 + MIN }]);
  const { GraphError } = await import("../organic/organic.graph.js");
  gf.erros.set(a.midia, () => new GraphError("limite", "rate_limit", undefined, undefined, { httpStatus: 429 }));
  const antesB = gf.porAlvo(b.midia);
  const r = await rodar(gf, new Date(t0 + 3 * MIN));
  assert.ok("limite" in r && r.limite === true);
  const ca = await cursor(a);
  assert.equal(ca.falhas, 1);
  assert.equal(ca.last_error, "limite de uso da Meta");
  assert.equal(ca.backoff_until!.getTime(), t0 + 3 * MIN + 5 * MIN);
  assert.equal(ca.locked_until, null);
  assert.equal(ca.cursor_at.getTime(), t0, "cursor não anda com erro");
  // rev6: a fase 1 lista todas as contas; o limite encerra a fila de leitura, a conta seguinte não é lida,
  // não recua e fica sem trava.
  assert.equal(gf.porAlvo(b.midia), antesB, "rodada encerrada antes de ler a conta seguinte");
  const cb = await cursor(b);
  assert.equal(cb.backoff_until, null);
  assert.equal(cb.locked_until, null);
  assert.equal(cb.falhas, 0);

  // Durante o recuo a conta não é lida; a outra sim.
  gf.erros.delete(a.midia);
  const antesA = gf.porAlvo(a.ext);
  await rodar(gf, new Date(t0 + 4 * MIN));
  assert.equal(gf.porAlvo(a.ext), antesA);
  assert.equal((await itens(b)).length, 1);
  // Depois do recuo, lê de novo e pega o comentário (o cursor não andou).
  await rodar(gf, new Date(t0 + 9 * MIN));
  assert.equal((await itens(a)).length, 1);
  assert.equal((await cursor(a)).falhas, 0);

  // Código 4/17/32/613 sem 429 também recua.
  gf.erros.set(a.midia, () => new GraphError("limite", "rate_limit", 613));
  gf.comentarios.get(a.midia)!.push({ id: `${a.ext}-l2`, at: t0 + 10 * MIN });
  const r2 = await rodar(gf, new Date(t0 + 12 * MIN));
  assert.ok("limite" in r2 && r2.limite === true);
  assert.ok((await cursor(a)).backoff_until);
});

test("token inválido numa conta não para a outra", { skip }, async () => {
  await ligar();
  const a = await cenario();
  const b = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  await iniciar(a, gf, t0);
  gf.midias.set(b.ext, [{ id: b.midia, at: t0 - H }]);
  await rodar(gf, new Date(t0));
  const { GraphError } = await import("../organic/organic.graph.js");
  gf.erros.set(a.midia, () => new GraphError("token", "token", 190));
  gf.comentarios.set(b.midia, [{ id: `${b.ext}-t1`, at: t0 + MIN }]);
  const invalidos: string[] = [];
  const r = await rodar(gf, new Date(t0 + 3 * MIN), { tokenInvalido: async (id: string) => void invalidos.push(id) });
  assert.ok("falhas" in r && r.falhas >= 1 && r.limite === false);
  assert.deepEqual(invalidos, [a.cli.id]);
  const ca = await cursor(a);
  assert.equal(ca.last_error, "token inválido");
  assert.equal(ca.backoff_until!.getTime(), t0 + 3 * MIN + H);
  assert.deepEqual((await itens(b)).map((i) => i.dedupe_key), [`comment:${b.ext}-t1`]);
});

test("chave desligada não lê, não cria cursor e não grava", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  gf.midias.set(c.ext, [{ id: c.midia, at: Date.now() - H }]);
  delete process.env.IG_COMMENTS_POLL_ENABLED;
  assert.deepEqual(await rodar(gf, new Date()), { parada: "desligada" });
  process.env.IG_COMMENTS_POLL_ENABLED = "0";
  assert.deepEqual(await rodar(gf, new Date()), { parada: "desligada" });
  assert.equal(gf.chamadas.length, 0);
  assert.equal(await cursor(c), undefined);
  assert.equal((await itens(c)).length, 0);
});

test("automations.run desligada: não lê a Graph", { skip }, async () => {
  const p = await db();
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  const c = await cenario();
  const gf = graphFalsa();
  assert.deepEqual(await rodar(gf, new Date()), { parada: "automations.run" });
  assert.equal(gf.chamadas.length, 0);
  assert.equal(await cursor(c), undefined);
});

test("duas réplicas ao mesmo tempo não duplicam nem leem a mesma conta duas vezes", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  gf.comentarios.set(c.midia, [
    { id: `${c.ext}-r1`, at: t0 + MIN },
    { id: `${c.ext}-r2`, at: t0 + MIN, from: "5550002" },
  ]);
  gf.lento(30);
  const antes = gf.porAlvo(c.midia);
  const agora = new Date(t0 + 3 * MIN);
  const [x, y] = await Promise.all([rodar(gf, agora, { dono: "replica-1" }), rodar(gf, agora, { dono: "replica-2" })]);
  assert.ok("gravados" in x && "gravados" in y);
  assert.equal(gf.porAlvo(c.midia) - antes, 1, "só uma réplica leu a mídia");
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key).sort(), [`comment:${c.ext}-r1`, `comment:${c.ext}-r2`]);
  assert.equal((await cursor(c)).locked_until, null);

  // Releitura depois (trava vencida, rodada repetida): a dedupe_key é a garantia final.
  const p = await db();
  let soma = 0;
  for (const [dono, min] of [["replica-3", 4], ["replica-4", 5]] as const) {
    await p.$executeRaw`UPDATE ig_comment_poll_cursors SET cursor_at = ${new Date(t0)}, contagens = '{}'::jsonb WHERE channel_account_id = ${c.conta}`;
    const z = await rodar(gf, new Date(t0 + min * MIN), { dono });
    assert.ok("gravados" in z && "jaExistiam" in z);
    soma += z.gravados;
  }
  assert.equal(soma, 0);
  assert.equal((await itens(c)).length, 2);
});

test("mídia com mais de 100 comentários: o mais novo é lido nas duas ordens da Graph", { skip }, async () => {
  await ligar();
  for (const ordem of ["crescente", "decrescente"] as const) {
    const c = await cenario();
    const gf = graphFalsa();
    if (ordem === "crescente") gf.doMaisVelho();
    const t0 = seg(Date.now()).getTime();
    await iniciar(c, gf, t0);
    // 180 comentários de antes do cursor e 1 novo: na ordem crescente o novo está na 4ª página.
    const velhos: Coment[] = Array.from({ length: 180 }, (_, i) => ({ id: `${c.ext}-o${i}`, at: t0 - 60 * MIN + i * 1000, from: `66${i}` }));
    gf.comentarios.set(c.midia, [...velhos, { id: `${c.ext}-novo`, at: t0 + MIN, from: "5550001" }]);
    const antes = gf.porAlvo(c.midia);
    const r = await rodar(gf, new Date(t0 + 3 * MIN));
    assert.ok("gravados" in r);
    assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-novo`], ordem);
    // rev1 P2-02: sem corte antecipado por data (a Graph não promete ordem): lê as 4 páginas nas duas ordens.
    assert.equal(gf.porAlvo(c.midia) - antes, 4, ordem);
  }
});

test("rev1 P2-02: página de 50 comentários no mesmo segundo não é tomada como decrescente; o novo da página 2 entra", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  gf.doMaisVelho();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  const mesmo = t0 - 30 * MIN;
  const velhos: Coment[] = Array.from({ length: 50 }, (_, i) => ({ id: `${c.ext}-s${i}`, at: mesmo, from: `67${i}` }));
  gf.comentarios.set(c.midia, [...velhos, { id: `${c.ext}-novo`, at: t0 + MIN, from: "5550001" }]);
  await rodar(gf, new Date(t0 + 3 * MIN));
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-novo`]);
});

test("rev1 P2-03: teto de 2.000 por mídia: leitura parcial não anda cursor nem contagem e continua na rodada seguinte", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  gf.doMaisVelho();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  const contagemAntes = (await cursor(c)).contagens;
  const velhos: Coment[] = Array.from({ length: 2_100 }, (_, i) => ({ id: `${c.ext}-t${i}`, at: t0 - 60 * MIN + (i % 600) * 1000, from: `68${i}` }));
  gf.comentarios.set(c.midia, [...velhos, { id: `${c.ext}-novo`, at: t0 + MIN, from: "5550001" }]);
  const t1 = t0 + 3 * MIN;
  const antes = gf.porAlvo(c.midia);
  const r1 = await rodar(gf, new Date(t1));
  assert.ok("parciais" in r1 && r1.parciais === 1, JSON.stringify(r1));
  assert.equal(gf.porAlvo(c.midia) - antes, 40, "2.000 comentários = 40 páginas");
  const k1 = await cursor(c);
  assert.equal(k1.cursor_at.getTime(), t0, "cursor não anda");
  assert.deepEqual(k1.contagens, contagemAntes, "contagem não anda");
  assert.deepEqual(Object.keys(k1.pendentes), [c.midia]);
  assert.equal(k1.pendentes[c.midia].after, "2000");
  assert.match(k1.last_error ?? "", /teto_midia/);
  assert.equal(k1.locked_until, null);
  assert.equal((await itens(c)).length, 0);

  const t2 = t1 + 3 * MIN;
  const r2 = await rodar(gf, new Date(t2));
  assert.ok("parciais" in r2 && r2.parciais === 0, JSON.stringify(r2));
  assert.equal(gf.porAlvo(c.midia) - antes, 43, "continua do 2.000: mais 3 páginas");
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-novo`]);
  const k2 = await cursor(c);
  assert.equal(k2.cursor_at.getTime(), t2);
  assert.deepEqual(k2.pendentes, {});
  assert.equal(k2.contagens[c.midia].n, 2_101);
  assert.equal(k2.last_error, null);
});

test("rev1 P2-05: prazo da conta conferido entre páginas: leitura parcial, cursor parado, e a próxima rodada termina", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  gf.doMaisVelho();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  const velhos: Coment[] = Array.from({ length: 200 }, (_, i) => ({ id: `${c.ext}-p${i}`, at: t0 - 60 * MIN + i * 1000, from: `69${i}` }));
  gf.comentarios.set(c.midia, [...velhos, { id: `${c.ext}-novo`, at: t0 + MIN, from: "5550001" }]);
  // Relógio que anda 50 s a cada chamada à Graph: o prazo de 2 min da conta vence na 3ª página.
  const relogio = (inicio: number) => {
    let t = inicio;
    const g = async (path: string, tk?: string, params?: Record<string, string | number>) => {
      if (path.startsWith(c.ext)) t += 50_000;
      return gf.g(path, tk, params);
    };
    return { g, agora: () => new Date(t) };
  };
  const t1 = t0 + 3 * MIN;
  const a = relogio(t1);
  const r1 = await rodar(gf, new Date(t1), { graphGet: a.g, agora: a.agora });
  assert.ok("parciais" in r1 && r1.parciais === 1, JSON.stringify(r1));
  const k1 = await cursor(c);
  assert.equal(k1.cursor_at.getTime(), t0);
  assert.deepEqual(Object.keys(k1.pendentes), [c.midia]);
  assert.match(k1.last_error ?? "", /prazo_conta/);
  assert.equal((await itens(c)).length, 0);

  const t2 = t1 + 5 * MIN;
  const r2 = await rodar(gf, new Date(t2));
  assert.ok("parciais" in r2 && r2.parciais === 0, JSON.stringify(r2));
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-novo`]);
  assert.deepEqual((await cursor(c)).pendentes, {});
});

test("rev1 P2-05: orçamento de chamadas por conta: 3 mídias de 1.000 comentários passam de 60 chamadas e a última fica pendente", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  gf.doMaisVelho();
  const t0 = seg(Date.now()).getTime();
  const ms = [1, 2, 3].map((k) => `${c.ext}-m${k}`);
  await marcar(c, ms);
  gf.midias.set(c.ext, ms.map((id, k) => ({ id, at: t0 - (k + 1) * H })));
  await rodar(gf, new Date(t0));
  for (const id of ms) {
    gf.comentarios.set(id, [
      ...Array.from({ length: 1_000 }, (_, i) => ({ id: `${id}-o${i}`, at: t0 - 60 * MIN + (i % 600) * 1000, from: `70${i}` })),
      { id: `${id}-novo`, at: t0 + MIN, from: "5550001" },
    ]);
  }
  const t1 = t0 + 3 * MIN;
  const daConta = () => gf.chamadas.filter((x) => x.startsWith(c.ext)).length;
  const antes = daConta();
  const r1 = await rodar(gf, new Date(t1));
  assert.ok("parciais" in r1 && r1.parciais === 1, JSON.stringify(r1));
  const k1 = await cursor(c);
  assert.match(k1.last_error ?? "", /orcamento/);
  assert.equal(k1.cursor_at.getTime(), t0);
  assert.deepEqual(Object.keys(k1.pendentes), [ms[2]]);
  assert.equal(daConta() - antes, 60, "60 chamadas da conta na rodada");
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key).sort(), [`comment:${ms[0]}-novo`, `comment:${ms[1]}-novo`]);

  const r2 = await rodar(gf, new Date(t1 + 3 * MIN));
  assert.ok("parciais" in r2 && r2.parciais === 0, JSON.stringify(r2));
  assert.equal((await itens(c)).length, 3);
  assert.deepEqual((await cursor(c)).pendentes, {});
});

test("rev1 P2-05: trava renovada a cada página; perdida no meio, a leitura para sem cursor nem recuo", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  gf.doMaisVelho();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  const velhos: Coment[] = Array.from({ length: 200 }, (_, i) => ({ id: `${c.ext}-l${i}`, at: t0 - 60 * MIN + i * 1000, from: `71${i}` }));
  gf.comentarios.set(c.midia, [...velhos, { id: `${c.ext}-novo`, at: t0 + MIN, from: "5550001" }]);
  const p = await db();
  let paginas = 0;
  const travas: Array<number | null> = [];
  const g = async (path: string, tk?: string, params?: Record<string, string | number>) => {
    if (path.endsWith("/comments")) {
      paginas++;
      const [k] = await p.$queryRaw<Array<{ locked_until: Date | null }>>`SELECT locked_until FROM ig_comment_poll_cursors WHERE channel_account_id = ${c.conta}`;
      travas.push(k.locked_until?.getTime() ?? null);
      // Depois da 2ª página, outra réplica pega a conta (como se a trava tivesse vencido).
      if (paginas === 2) await p.$executeRaw`UPDATE ig_comment_poll_cursors SET lock_owner = 'outra', locked_until = ${new Date(t0 + 60 * MIN)} WHERE channel_account_id = ${c.conta}`;
    }
    return gf.g(path, tk, params);
  };
  let t = t0 + 3 * MIN;
  const r = await rodar(gf, new Date(t), { graphGet: g, agora: () => new Date((t += 1000)), dono: "esta" });
  assert.ok("trava" in r && r.trava === 1 && r.falhas === 0, JSON.stringify(r));
  assert.equal(paginas, 2, "parou na chamada seguinte à perda da trava");
  assert.ok(travas[1]! > travas[0]!, "a trava foi renovada entre as páginas");
  const k = await cursor(c);
  assert.equal(k.cursor_at.getTime(), t0);
  assert.equal(k.lock_owner, "outra");
  assert.equal(k.backoff_until, null);
  assert.deepEqual(k.pendentes, {});
});

test("rev2 R2-P1-02: motor desligado entre a leitura e a gravação não confirma o comentário; volta e grava", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  const contagemAntes = (await cursor(c)).contagens;
  gf.comentarios.set(c.midia, [{ id: `${c.ext}-pausa`, at: t0 + 2 * MIN, from: "5550001" }]);
  const p = await db();
  let desligou = false;
  const g = async (path: string, tk?: string, params?: Record<string, string | number>) => {
    const r = await gf.g(path, tk, params);
    if (path === `${c.midia}/comments` && !desligou) {
      desligou = true;
      await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
    }
    return r;
  };
  const t1 = t0 + 3 * MIN;
  const r1 = await rodar(gf, new Date(t1), { graphGet: g });
  assert.ok(desligou);
  assert.ok("parciais" in r1 && r1.parciais >= 1, JSON.stringify(r1));
  const k1 = await cursor(c);
  assert.equal(k1.cursor_at.getTime(), t0, "cursor não anda");
  assert.deepEqual(k1.contagens, contagemAntes, "contagem não anda");
  assert.match(k1.last_error ?? "", /gravacao_suspensa/);
  assert.equal((await itens(c)).length, 0);

  // 20 min depois, motor de volta: a contagem não confirmada faz reler e o comentário (ainda dentro das 2 h) entra.
  await ligar();
  await rodar(gf, new Date(t1 + 20 * MIN));
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-pausa`]);
  assert.equal((await cursor(c)).cursor_at.getTime(), t1 + 20 * MIN);
});

test("post sem automação nunca é consultado; fluxo de qualquer post não ativa a consulta; sem listagem de /media", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const solta = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  // Conta c: 30 posts recentes com comentário novo, só o m1 marcado. Conta "solta": fluxo de qualquer post.
  const outros = Array.from({ length: 29 }, (_, i) => ({ id: `${c.ext}-r${i}`, at: t0 - (i + 2) * H }));
  gf.midias.set(c.ext, [{ id: c.midia, at: t0 - H }, ...outros]);
  await (await db()).$executeRaw`UPDATE automation_triggers SET all_posts = true, media_ids = '{}' WHERE flow_id = ${solta.flow}`;
  gf.midias.set(solta.ext, [{ id: solta.midia, at: t0 - H }]);
  await rodar(gf, new Date(t0));
  for (const m of outros) gf.comentarios.set(m.id, [{ id: `${m.id}-c`, at: t0 + MIN, from: "5550001" }]);
  gf.comentarios.set(c.midia, [{ id: `${c.ext}-marcado`, at: t0 + MIN, from: "5550001" }]);
  gf.comentarios.set(solta.midia, [{ id: `${solta.ext}-solto`, at: t0 + MIN, from: "5550001" }]);
  await rodar(gf, new Date(t0 + 3 * MIN));
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-marcado`]);
  assert.ok(outros.every((m) => !gf.chamadas.some((x) => x.startsWith(m.id))), "post sem automação: nenhuma chamada");
  assert.equal(gf.chamadas.filter((x) => x.includes("/media")).length, 0, "sem listagem de /media");
  assert.equal(gf.chamadas.filter((x) => x.startsWith(solta.ext)).length, 0, "fluxo de qualquer post não ativa a consulta");
  assert.equal((await itens(solta)).length, 0);
  assert.equal(await cursor(solta), undefined);
});

test("fluxo desativado tira o post da consulta; fluxo novo inclui o post na rodada seguinte", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  const p = await db();
  // Fluxo desligado: o post sai da consulta (nenhuma chamada nem para a contagem).
  await p.$executeRaw`UPDATE automation_flows SET status = 'pausada' WHERE id = ${c.flow}`;
  gf.comentarios.set(c.midia, [{ id: `${c.ext}-d1`, at: t0 + MIN, from: "5550001" }]);
  const antes = gf.chamadas.length;
  await rodar(gf, new Date(t0 + 3 * MIN));
  assert.equal(gf.chamadas.slice(antes).filter((x) => x.startsWith(c.ext)).length, 0);
  assert.equal((await itens(c)).length, 0);
  // Gatilho desligado também tira.
  await p.$executeRaw`UPDATE automation_flows SET status = 'no_ar' WHERE id = ${c.flow}`;
  await p.$executeRaw`UPDATE automation_triggers SET enabled = false WHERE flow_id = ${c.flow}`;
  await rodar(gf, new Date(t0 + 4 * MIN));
  assert.equal(gf.chamadas.slice(antes).filter((x) => x.startsWith(c.ext)).length, 0);

  // Fluxo novo no ar, marcando outro post da conta: entra na rodada seguinte, e o primeiro post continua fora.
  const novo = `${c.ext}-m2`;
  gf.midias.set(c.ext, [{ id: c.midia, at: t0 - H }, { id: novo, at: t0 - 2 * H }]);
  gf.comentarios.set(novo, [{ id: `${c.ext}-n1`, at: t0 + 5 * MIN, from: "5550002" }]);
  const fl = `${c.flow}-b`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${fl}, ${c.cli.id}, ${c.cli.organizationId}, ${c.conta}, 'fluxo 2', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${fl}-v1`}, ${fl}, ${c.cli.id}, ${c.cli.organizationId}, 1, 1, ${JSON.stringify({ ...GRAFO, gatilho: { ...GRAFO.gatilho, midias: [novo] } })}::jsonb, 'h2', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${fl}-v1`} WHERE id = ${fl}`;
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, media_ids, keywords, created_at)
    VALUES (${`${fl}-tg`}, ${fl}, ${c.cli.id}, ${c.cli.organizationId}, 'comentario', false, ${[novo]}::text[], ARRAY['quero'], ${new Date(t0 - D)})`;
  await rodar(gf, new Date(t0 + 6 * MIN));
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-n1`]);
  assert.equal(gf.porAlvo(c.midia), 0, "o post do fluxo desligado continua fora");
});

test("limitação aceita (sem releitura): um comentário apagado e um novo mantêm a contagem e o novo não é lido; contagem nova lê de novo", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  await iniciar(c, gf, t0);
  gf.comentarios.set(c.midia, [{ id: `${c.ext}-a1`, at: t0 + MIN, from: "5550001" }]);
  await rodar(gf, new Date(t0 + 3 * MIN));
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-a1`]);
  // 1 apagado, 1 novo entre duas listagens: comments_count continua 1. A mídia não volta a ser lida (decisão do
  // dono: sem releitura periódica), em nenhuma rodada, e o novo não entra pela consulta.
  gf.comentarios.set(c.midia, [{ id: `${c.ext}-a2`, at: t0 + 4 * MIN, from: "5550002" }]);
  const antes = gf.porAlvo(c.midia);
  for (let k = 0; k < 10; k++) await rodar(gf, new Date(t0 + (6 + 6 * k) * MIN));
  assert.equal(gf.porAlvo(c.midia), antes, "mídia com a mesma contagem não é lida");
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-a1`]);
  // Outro comentário muda a contagem: a mídia é lida e entram os que estiverem acima do piso dela.
  gf.comentarios.get(c.midia)!.push({ id: `${c.ext}-a3`, at: t0 + 65 * MIN, from: "5550003" });
  await rodar(gf, new Date(t0 + 66 * MIN));
  assert.ok((await itens(c)).some((i) => i.dedupe_key === `comment:${c.ext}-a3`));
});

test("rev4 R4-P1-02: 21 posts estáveis de 150 comentários não gastam o orçamento; o 22º, com contagem nova, é lido", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const gf = graphFalsa();
  const t0 = seg(Date.now()).getTime();
  const ids = Array.from({ length: 22 }, (_, i) => `${c.ext}-s${String(i).padStart(2, "0")}`);
  await marcar(c, ids);
  gf.midias.set(c.ext, ids.map((id) => ({ id, at: t0 - 4 * H })));
  for (const id of ids.slice(0, 21)) {
    gf.comentarios.set(id, Array.from({ length: 150 }, (_, k) => ({ id: `${id}-o${k}`, at: t0 - 3 * H - k * 1000, from: `72${k}` })));
  }
  // Estado de conta já em dia: as 21 lidas e confirmadas há 3 min, contagem estável; a 22ª com 0.
  const contagens: Record<string, { n: number; em: number; lido: number }> = {};
  for (const id of ids) contagens[id] = { n: id === ids[21] ? 0 : 150, em: t0 - 3 * H, lido: t0 - 3 * MIN };
  await (await db()).$executeRaw`INSERT INTO ig_comment_poll_cursors (channel_account_id, desde, cursor_at, contagens, updated_at)
    VALUES (${c.conta}, ${new Date(t0 - H)}, ${new Date(t0)}, ${JSON.stringify(contagens)}::jsonb, now())`;
  gf.comentarios.set(ids[21], [{ id: `${c.ext}-alvo`, at: t0 + MIN, from: "5550001" }]);

  const lidas = () => new Map(ids.map((id) => [id, gf.porAlvo(id)]));
  await rodar(gf, new Date(t0 + 2 * MIN));
  assert.equal(lidas().get(ids[21]), 1, "o alvo é lido na 1ª rodada");
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-alvo`]);
  assert.ok(ids.slice(0, 21).every((id) => lidas().get(id) === 0), "estáveis lidas há 3 min ficam de fora");

  // Sem releitura: as estáveis continuam de fora nas rodadas seguintes.
  for (const min of [25, 28, 31]) await rodar(gf, new Date(t0 + min * MIN));
  assert.ok(ids.slice(0, 21).every((id) => lidas().get(id) === 0), JSON.stringify([...lidas()]));
});

const PRAZO_RODADA_MS = 8 * MIN;
const PRAZO_LISTAGEM_MS = 4 * MIN;

/** Relógio da rodada que anda `ms` a cada chamada à Graph (latência simulada). */
function relogioPorChamada(gf: ReturnType<typeof graphFalsa>, inicio: number, ms: number) {
  let t = inicio;
  const g = async (path: string, tk?: string, params?: Record<string, string | number>) => {
    t += ms;
    return gf.g(path, tk, params);
  };
  return { g, agora: () => new Date(t) };
}

/**
 * Contas instagram ativas de outros testes também entram na rodada (fase 1); para medir a justiça só entre as contas
 * do cenário, saem da rodada durante o teste e voltam no fim.
 */
async function isolarContas<T>(fn: () => Promise<T>): Promise<T> {
  const p = await db();
  const outras = (await p.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM channel_accounts WHERE channel = 'instagram' AND status = 'active'`).map((x) => x.id);
  await p.$executeRaw`UPDATE channel_accounts SET status = 'released', released_at = now() WHERE id = ANY(${outras}::text[])`;
  try {
    return await fn();
  } finally {
    await p.$executeRaw`UPDATE channel_accounts SET status = 'active', released_at = NULL WHERE id = ANY(${outras}::text[])`;
  }
}

async function cursorDireto(conta: string, desde: number, contagens: Record<string, unknown>, atendida: number) {
  await (await db()).$executeRaw`INSERT INTO ig_comment_poll_cursors (channel_account_id, desde, cursor_at, contagens, atendida_em, updated_at)
    VALUES (${conta}, ${new Date(desde)}, ${new Date(atendida)}, ${JSON.stringify(contagens)}::jsonb, ${new Date(atendida)}, now())`;
}

test("rev6 R6-P1-01: 4 contas grandes não tomam a rodada; a 5ª, com contagem nova, é lida na 1ª rodada", { skip }, async () => {
  await ligar();
  await isolarContas(async () => {
    const cs = [await cenario(), await cenario(), await cenario(), await cenario(), await cenario()].sort((a, b) => (a.conta < b.conta ? -1 : 1));
    const alvo = cs[4]; // a última por id (e a atendida mais recentemente)
    const gf = graphFalsa();
    const t0 = seg(Date.now()).getTime() + 2 * MIN;
    for (const [i, c] of cs.slice(0, 4).entries()) {
      const posts = Array.from({ length: 10 }, (_, k) => ({ id: `${c.ext}-q${k}`, at: t0 - (12 + k) * H }));
      await marcar(c, posts.map((p) => p.id));
      gf.midias.set(c.ext, posts);
      const contagens: Record<string, unknown> = {};
      for (const p of posts) {
        gf.comentarios.set(p.id, Array.from({ length: 200 }, (_, k) => ({ id: `${p.id}-o${k}`, at: t0 - 3 * H - k * 1000, from: `73${k}` })));
        contagens[p.id] = { n: 200, em: t0 - 3 * H, lido: t0 - 21 * MIN };
      }
      await cursorDireto(c.conta, t0 - 2 * H, contagens, t0 - 10 * MIN + i * 1000);
    }
    gf.midias.set(alvo.ext, [{ id: alvo.midia, at: t0 - H }]);
    await cursorDireto(alvo.conta, t0 - 2 * H, { [alvo.midia]: { n: 0, em: t0 - H, lido: t0 - 21 * MIN } }, t0 - 3 * MIN);
    gf.comentarios.set(alvo.midia, [{ id: `${alvo.ext}-quero`, at: t0 - MIN, from: "5550003", text: "quero" }]);

    const rel = relogioPorChamada(gf, t0, 3_200);
    const r = await rodar(gf, new Date(t0), { graphGet: rel.g, agora: rel.agora });
    assert.ok("gravados" in r, JSON.stringify(r));
    assert.deepEqual((await itens(alvo)).map((i) => i.dedupe_key), [`comment:${alvo.ext}-quero`], "a 5ª conta é lida na 1ª rodada");
    assert.equal(gf.porAlvo(alvo.midia), 1);
    assert.ok(rel.agora().getTime() - t0 <= PRAZO_RODADA_MS + 3_200, "a rodada respeita o prazo global");
  });
});

test("tela: criar fluxo com post marcado grava media_ids e all_posts falso; o post entra na consulta; editar sem post volta a qualquer post", { skip }, async () => {
  await ligar();
  const c = await cenario();
  const p = await db();
  // O fluxo do cenário sai do caminho: só o criado pela tela marca o post.
  await p.$executeRaw`UPDATE automation_flows SET status = 'pausada' WHERE id = ${c.flow}`;
  const { criarFluxo, editarFluxo } = await import("../automations/fluxosUi.js");
  const t0 = seg(Date.now()).getTime();
  const escopo = { organizationId: c.cli.organizationId };
  const form = { nome: "Marcado", palavras: ["quero"], resposta: "oi", midias: [c.midia.replace(/\D/g, "")] };
  const r = await criarFluxo(p as any, { clientId: c.cli.id, organizationId: c.cli.organizationId, form, actorUserId: "u", agora: new Date(t0), scope: escopo });
  assert.ok(r.ok, JSON.stringify(r));
  const flowId = (r as { flowId: string }).flowId;
  const tg = async () =>
    (await p.$queryRaw<Array<{ all_posts: boolean; media_ids: string[] }>>`SELECT all_posts, media_ids FROM automation_triggers WHERE flow_id = ${flowId}`)[0];
  assert.deepEqual(await tg(), { all_posts: false, media_ids: form.midias });
  // No ar (a ativação passa pela simulação; aqui direto), o post marcado entra na consulta.
  await p.$executeRaw`UPDATE automation_flows SET status = 'no_ar', current_version_id = draft_version_id, channel_account_id = ${c.conta} WHERE id = ${flowId}`;
  const gf = graphFalsa();
  gf.midias.set(c.ext, [{ id: form.midias[0], at: t0 - H }]);
  gf.comentarios.set(form.midias[0], [{ id: `${c.ext}-tela`, at: t0 + MIN, from: "5550001" }]);
  await rodar(gf, new Date(t0));
  await rodar(gf, new Date(t0 + 3 * MIN));
  assert.deepEqual((await itens(c)).map((i) => i.dedupe_key), [`comment:${c.ext}-tela`]);
  // Editar no ar: o gatilho só muda quando a versão nova for ativada (regra de sempre); desligado, editar sem post
  // volta a valer para qualquer post e o post sai da consulta.
  const e = await editarFluxo(p as any, { flowId, form: { ...form, midias: [] }, actorUserId: "u", agora: new Date(t0 + 4 * MIN), scope: escopo });
  assert.ok(e.ok, JSON.stringify(e));
  assert.deepEqual(await tg(), { all_posts: false, media_ids: form.midias });
  await p.$executeRaw`UPDATE automation_flows SET status = 'pausada' WHERE id = ${flowId}`;
  const e2 = await editarFluxo(p as any, { flowId, form: { ...form, midias: [] }, actorUserId: "u", agora: new Date(t0 + 5 * MIN), scope: escopo });
  assert.ok(e2.ok, JSON.stringify(e2));
  assert.deepEqual(await tg(), { all_posts: true, media_ids: [] });
});

test("rev8 R8-P1-01: ativar versão antiga (sem gatilho.midias) mantém o gatilho restrito e recusa post fora; lista vazia explícita amplia", { skip }, async () => {
  const c = await cenario();
  const p = await db();
  await marcar(c, ["111"]);
  const { gatilhoAoAtivar } = await import("../automations/fluxosUi.js");
  const { ativarFluxo } = await import("../automations/fluxoSimulacao.js");
  const { decidirComentario } = await import("./commentTrigger.js");
  const agora = new Date(seg(Date.now()).getTime());
  const tg = async () =>
    (await p.$queryRaw<Array<{ id: string; all_posts: boolean; media_ids: string[]; keywords: string[] }>>`
      SELECT id, all_posts, media_ids, keywords FROM automation_triggers WHERE flow_id = ${c.flow}`)[0]!;
  const decide = async (mediaId: string) => {
    const t = await tg();
    return decidirComentario({ commentId: `${c.ext}-x`, texto: "quero", mediaId, fromId: "5550009", parentId: null, em: agora }, {
      contaExternalId: c.ext, agora, recentes: 0, ultimaExecucao: {},
      gatilhos: [{ id: t.id, flowId: c.flow, allPosts: t.all_posts, mediaIds: t.media_ids, keywords: t.keywords, minIntervalSeconds: 86400 }],
    });
  };
  const ativar = async (versionId: string) => {
    await p.$executeRaw`UPDATE automation_flows SET status = 'pausada' WHERE id = ${c.flow}`;
    const r = await ativarFluxo(p as any, {
      flowId: c.flow, versionId, targetStatus: "no_ar", actorUserId: "u", exigirSimulacao: false, agora,
      scope: { organizationId: c.cli.organizationId }, aoAtivar: gatilhoAoAtivar(agora),
    });
    assert.ok(r.ok, JSON.stringify(r));
  };

  // Versão antiga do cenário (GRAFO sem gatilho.midias): a seleção do gatilho fica.
  await ativar(`${c.flow}-v1`);
  assert.deepEqual([(await tg()).all_posts, (await tg()).media_ids], [false, ["111"]]);
  assert.equal((await decide("222")).disparar, false);
  assert.equal((await decide("111")).disparar, true);

  // Versão com lista vazia explícita: qualquer post.
  const v2 = `${c.flow}-v2`;
  const grafo = { ...GRAFO, gatilho: { ...GRAFO.gatilho, midias: [] } };
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${v2}, ${c.flow}, ${c.cli.id}, ${c.cli.organizationId}, 2, 1, ${JSON.stringify(grafo)}::jsonb, 'h2', now())`;
  await ativar(v2);
  assert.deepEqual([(await tg()).all_posts, (await tg()).media_ids], [true, []]);
  assert.equal((await decide("222")).disparar, true);
});
