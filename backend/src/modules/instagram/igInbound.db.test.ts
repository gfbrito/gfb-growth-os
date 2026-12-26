/**
 * IG.poll ponta a ponta com banco e Graph falsa (sem rede): comentário com palavra-chave chega pela consulta
 * periódica -> ciclo de entrada com o processador do Instagram -> execução -> motor -> fila do Instagram com a
 * resposta pública e a privada. Chave IG_INBOUND_PROCESS_ENABLED desligada: nada é processado.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/instagram/igInbound.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { Grafo } from "../automations/graph.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 9).toString("base64");
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
const CHAVES_ENV = [
  "IG_COMMENTS_POLL_ENABLED", "IG_PUBLIC_REPLY_ENABLED", "IG_INBOUND_PROCESS_ENABLED", "IG_INBOUND_PROCESS_DISABLED",
  "AUTOMATIONS_WHATSAPP_ENABLED", "AUTOMATIONS_ENGINE_WHATSAPP_ENABLED", "AUTOMATIONS_ACCOUNTS",
];
const guardado = Object.fromEntries(CHAVES_ENV.map((k) => [k, process.env[k]]));
const exts: string[] = [];
let sysCriada = false;
let seq = 0;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const agenda = () => import("./igInbound.agenda.js");
const cycle = () => import("../channels/inbound.cycle.js");

const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "+0000");
const seg = (ms: number) => Math.floor(ms / 1000) * 1000;
const TEXTO_PUB = "Te chamei no Direct!";
const TEXTO_DM = "Aqui está o link: https://globo.com";

function repor() {
  for (const k of CHAVES_ENV) {
    if (guardado[k] === undefined) delete process.env[k];
    else process.env[k] = guardado[k];
  }
}

afterEach(async () => {
  repor();
  if (enabled) (await cycle()).resetInboundHandlersForTest();
});

after(async () => {
  repor();
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${like}`;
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

async function ligarMotor(ligado = true) {
  const p = await db();
  if (!sysCriada) {
    const [o] = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM organizations WHERE id = ${SYS}`;
    if (!o) {
      await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
      sysCriada = true;
    }
  }
  if (!ligado) {
    await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'automations.run'`;
    return;
  }
  const value = JSON.stringify({ desligado: false, motivo: "teste", por: "teste", em: new Date().toISOString() });
  await p.$executeRaw`INSERT INTO app_settings (organization_id, key, value, updated_at) VALUES (${SYS}, 'automations.run', ${value}::jsonb, now())
    ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`;
}

const GRAFO: Grafo = {
  schemaVersion: 1,
  id: "g-igpoll",
  gatilho: { tipo: "comentario", palavras: ["quero"] },
  inicio: "pub",
  nos: [
    { id: "pub", tipo: "resposta_publica", sideEffect: "publico", texto: TEXTO_PUB },
    { id: "m1", tipo: "mensagem", sideEffect: "envio", texto: TEXTO_DM },
    { id: "f", tipo: "fim", sideEffect: "nenhum" },
  ] as Grafo["nos"],
  arestas: [
    { de: "pub", rotulo: "proximo", para: "m1" },
    { de: "m1", rotulo: "proximo", para: "f" },
  ],
};

type Cli = { id: string; organizationId: string };
type Cenario = { cli: Cli; conta: string; ext: string; flow: string; midia: string };

async function cenario(): Promise<Cenario> {
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const ext = `76${Date.now()}${n}`;
  exts.push(ext);
  const conta = `${f!.prefixo}-ca-${n}`;
  const flow = `${f!.prefixo}-fl-${n}`;
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type, page_id, created_at)
    VALUES (${conta}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'facebook', ${`9003${n}`}, ${new Date(Date.now() - 30 * D)})`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo-igpoll', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(GRAFO)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  // IG.poll: a consulta só lê post marcado no gatilho (media_ids, all_posts falso).
  await p.$executeRaw`INSERT INTO automation_triggers (id, flow_id, client_id, organization_id, kind, all_posts, media_ids, keywords, created_at)
    VALUES (${`${flow}-tg`}, ${flow}, ${cli.id}, ${cli.organizationId}, 'comentario', false, ${[`${ext}-m1`]}::text[], ARRAY['quero'], ${new Date(Date.now() - 10 * D)})`;
  return { cli, conta, ext, flow, midia: `${ext}-m1` };
}

/** Graph falsa só de leitura: o post marcado (GET /{media-id}) e os comentários dele. */
function graphFalsa(c: Cenario, t0: number) {
  const comentarios: Array<{ id: string; at: number; from: string; text: string }> = [];
  const g = async (path: string) => {
    if (path === c.midia) return { id: c.midia, timestamp: iso(t0 - H), comments_count: comentarios.length };
    if (path === `${c.midia}/comments`) {
      return { data: [...comentarios].sort((a, b) => b.at - a.at).map((x) => ({ id: x.id, text: x.text, timestamp: iso(x.at), from: { id: x.from } })) };
    }
    return { data: [] };
  };
  return { g, comentarios };
}

async function consultar(c: Cenario, g: (p: string) => Promise<any>, agora: number) {
  const { rodarConsultaComentarios } = await import("./commentPoll.job.js");
  return rodarConsultaComentarios({
    db: await db(),
    graphGet: g,
    token: async (clientId) => (clientId === c.cli.id ? "tk" : null),
    tokenInvalido: async () => undefined,
    usoPct: () => 0,
    agora: () => new Date(agora),
    log: { info: () => undefined, warn: () => undefined } as any,
  });
}

const itens = async (c: Cenario) =>
  (await db()).$queryRaw<Array<{ dedupe_key: string; state: string; via: string; last_error: string | null }>>`
    SELECT dedupe_key, state, via, last_error FROM inbound_items WHERE external_account_id = ${c.ext} ORDER BY id`;
const fila = async (c: Cenario) =>
  (await db()).$queryRaw<Array<{ comment_id: string | null; status: string; text: string }>>`
    SELECT comment_id, status, text FROM instagram_outbox WHERE channel_account_id = ${c.conta} ORDER BY created_at, id`;

test("ponta a ponta: comentário com palavra-chave pela consulta -> processador -> fila com a resposta pública e a privada", { skip }, async () => {
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
  process.env.IG_PUBLIC_REPLY_ENABLED = "1";
  process.env.IG_INBOUND_PROCESS_ENABLED = "1";
  await ligarMotor();
  const p = await db();
  const c = await cenario();
  const t0 = seg(Date.now());
  const gf = graphFalsa(c, t0);
  await consultar(c, gf.g, t0);
  const commentId = `${c.ext}-c1`;
  gf.comentarios.push({ id: commentId, at: t0 + MIN, from: "178415999000111", text: "Quero o link!" });
  const agora = t0 + 3 * MIN;
  const r = await consultar(c, gf.g, agora);
  assert.ok("gravados" in r && r.gravados === 1);

  // Ciclo de entrada com o processador do boot, registrado pela chave.
  const a = await agenda();
  const registrados: string[] = [];
  let handler: any = null;
  const ok = a.iniciarEntradaInstagram({
    register: (canal, fn) => {
      registrados.push(canal);
      handler = fn;
    },
    registerScheduler: () => undefined,
    agendar: () => ({}),
    repetir: () => ({}),
    rodada: async () => undefined,
  });
  assert.equal(ok, true);
  assert.deepEqual(registrados, ["instagram"]);
  const h = a.criarProcessadorEntradaInstagram({ db: p, agora: () => new Date(agora) });
  assert.equal(typeof handler, "function");
  await a.rodarEntradaInstagram({ db: p, agora: new Date(agora), handler: h });
  assert.deepEqual((await itens(c)).map((i) => [i.state, i.via]), [["feito", "poll"]]);
  const runs = await p.$queryRaw<Array<{ id: string; trigger_key: string }>>`SELECT id, trigger_key FROM automation_runs WHERE flow_id = ${c.flow}`;
  assert.deepEqual(runs.map((x) => x.trigger_key), [`comment:${commentId}`]);

  // Motor: a resposta pública entra na fila.
  const { runAutomationsOnce } = await import("../automations/index.js");
  await runAutomationsOnce({ agora: new Date(agora), db: p, atrasoEnvioMs: () => 0 });
  assert.deepEqual((await fila(c)).map((l) => [l.comment_id, l.status, l.text]), [[`pub:${commentId}`, "PENDING", TEXTO_PUB]]);

  // Fila do Instagram envia a pública (fetch falso); o motor segue e põe a privada (por comment_id) na fila.
  const chamadas: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    chamadas.push(String(input));
    return new Response(JSON.stringify({ id: "17999000222" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const { runInstagramOutboxOnce } = await import("./instagram.send.js");
  await runInstagramOutboxOnce({ agora: new Date(agora + MIN), db: p, fetchFn, getPageTokenFn: async () => "EAA_FAKE", minGapMs: 0, relogioParado: true });
  assert.ok(chamadas.some((u) => u.endsWith(`/${commentId}/replies`)));
  await runAutomationsOnce({ agora: new Date(agora + MIN + 1000), db: p, atrasoEnvioMs: () => 0 });
  const linhas = await fila(c);
  assert.deepEqual(linhas.map((l) => l.comment_id), [`pub:${commentId}`, commentId]);
  assert.equal(linhas[0].status, "SENT");
  assert.ok(linhas[1].text.startsWith(TEXTO_DM));
});

test("chave IG_INBOUND_PROCESS_ENABLED desligada: nada é registrado e o item fica em recebido", { skip }, async () => {
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
  delete process.env.IG_INBOUND_PROCESS_ENABLED;
  await ligarMotor();
  const c = await cenario();
  const t0 = seg(Date.now());
  const gf = graphFalsa(c, t0);
  await consultar(c, gf.g, t0);
  gf.comentarios.push({ id: `${c.ext}-d1`, at: t0 + MIN, from: "178415999000112", text: "quero" });
  await consultar(c, gf.g, t0 + 3 * MIN);

  const a = await agenda();
  let registrou = 0;
  const deps = {
    register: () => void registrou++,
    registerScheduler: () => void registrou++,
    agendar: () => (registrou++, {}),
    repetir: () => ({}),
    rodada: async () => undefined,
  };
  assert.equal(a.iniciarEntradaInstagram(deps), false);
  process.env.IG_INBOUND_PROCESS_ENABLED = "0";
  assert.equal(a.iniciarEntradaInstagram(deps), false);
  process.env.IG_INBOUND_PROCESS_ENABLED = "1";
  process.env.IG_INBOUND_PROCESS_DISABLED = "1";
  assert.equal(a.iniciarEntradaInstagram(deps), false);
  assert.equal(registrou, 0);

  // O ciclo do boot (sem processador do Instagram registrado) não aluga o item.
  const cy = await cycle();
  cy.resetInboundHandlersForTest();
  await cy.runInboundCycleOnce({ now: new Date(t0 + 3 * MIN), db: await db(), limparCorpos: false });
  assert.deepEqual((await itens(c)).map((i) => i.state), ["recebido"]);
  const runs = await (await db()).$queryRaw<Array<{ id: string }>>`SELECT id FROM automation_runs WHERE flow_id = ${c.flow}`;
  assert.equal(runs.length, 0);
});

test("automations.run desligada: a rodada do Instagram não aluga; comentário de mais de 2 h fecha ignorado sem gatilho", { skip }, async () => {
  const c = await cenario();
  const p = await db();
  const t0 = seg(Date.now());
  const inserir = async (id: string, quando: number) =>
    p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
        organization_id, scope, kind, dedupe_key, via, meta_app_key, provider_at)
      VALUES ('instagram', ${c.conta}, ${c.ext}, ${`55${id}`}, ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'comment', ${`comment:${id}`}, 'webhook', 'instagram', ${new Date(quando)})`;
  await inserir(`${c.ext}-velho`, t0 - 3 * H);

  const a = await agenda();
  const h = a.criarProcessadorEntradaInstagram({ db: p, agora: () => new Date(t0) });
  await ligarMotor(false);
  assert.deepEqual(await a.rodarEntradaInstagram({ db: p, agora: new Date(t0), handler: h }), { parada: "automations.run" });
  assert.deepEqual((await itens(c)).map((i) => i.state), ["recebido"]);

  await ligarMotor();
  await a.rodarEntradaInstagram({ db: p, agora: new Date(t0), handler: h });
  assert.deepEqual((await itens(c)).map((i) => [i.state, i.last_error]), [["ignorado", a.MOTIVO_ANTIGO]]);
  const runs = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM automation_runs WHERE flow_id = ${c.flow}`;
  assert.equal(runs.length, 0);
});

test("AUTOMATIONS_ACCOUNTS: conta fora da lista não é consultada, processada, andada nem enviada, com todas as chaves ligadas; a listada funciona; o status segue a lista", { skip }, async () => {
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
  process.env.IG_PUBLIC_REPLY_ENABLED = "1";
  process.env.IG_INBOUND_PROCESS_ENABLED = "1";
  await ligarMotor();
  const p = await db();
  const A = await cenario();
  const B = await cenario();
  const lista = (...cs: Cenario[]) => void (process.env.AUTOMATIONS_ACCOUNTS = ` ${cs.map((c) => c.conta).join(" , ")} ,`);
  const t0 = seg(Date.now());
  const ga = graphFalsa(A, t0);
  const gb = graphFalsa(B, t0);
  const lidas: string[] = [];
  const g = async (path: string) => {
    lidas.push(path);
    if (path.startsWith(A.midia)) return ga.g(path);
    if (path.startsWith(B.midia)) return gb.g(path);
    return { data: [] };
  };
  const { rodarConsultaComentarios } = await import("./commentPoll.job.js");
  const consultarAB = (agora: number) =>
    rodarConsultaComentarios({
      db: p,
      graphGet: g,
      token: async (clientId) => (clientId === A.cli.id || clientId === B.cli.id ? "tk" : null),
      tokenInvalido: async () => undefined,
      usoPct: () => 0,
      agora: () => new Date(agora),
      log: { info: () => undefined, warn: () => undefined } as any,
    });
  const runsDe = (c: Cenario) => p.$queryRaw<Array<{ id: string; status: string }>>`SELECT id, status FROM automation_runs WHERE flow_id = ${c.flow}`;
  const { runAutomationsOnce } = await import("../automations/index.js");
  const { runInstagramOutboxOnce } = await import("./instagram.send.js");
  const enviados: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    enviados.push(String(input));
    return new Response(JSON.stringify({ id: `17999${enviados.length}` }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const fila1 = (agora: number) =>
    runInstagramOutboxOnce({ agora: new Date(agora), db: p, fetchFn, getPageTokenFn: async () => "EAA_FAKE", minGapMs: 0, relogioParado: true });
  const a = await agenda();
  const rodada = (agora: number) =>
    a.rodarEntradaInstagram({ db: p, agora: new Date(agora), handler: a.criarProcessadorEntradaInstagram({ db: p, agora: () => new Date(agora) }) });
  const { lerEstadoEnvios } = await import("../channels/controleEnvios.js");
  const motorDe = async (c: Cenario) =>
    (await lerEstadoEnvios(p as any, { clientId: c.cli.id, scope: {}, agora: new Date(t0) }))!.camadas.find((x) => x.camada === "motor")!;

  // Início da coleta nas duas contas.
  lista(A, B);
  await consultarAB(t0);
  const ca = `${A.ext}-c1`;
  const cb = `${B.ext}-c1`;
  ga.comentarios.push({ id: ca, at: t0 + MIN, from: "178415999000201", text: "quero" });
  gb.comentarios.push({ id: cb, at: t0 + MIN, from: "178415999000202", text: "quero" });

  // Consulta: só A. Nenhuma chamada da Graph sobre o post de B.
  lista(A);
  lidas.length = 0;
  const r1 = await consultarAB(t0 + 3 * MIN);
  assert.ok("gravados" in r1 && r1.gravados === 1);
  assert.ok(lidas.some((x) => x.startsWith(A.midia)));
  assert.deepEqual(lidas.filter((x) => x.startsWith(B.midia)), []);
  assert.deepEqual(await itens(B), []);

  // Status da tela: A liberado; B com o motor desligado, sem o motivo da chave global.
  assert.deepEqual([(await motorDe(A)).segura, (await motorDe(B)).segura, (await motorDe(B)).motivo], [false, true, null]);

  // B na lista: a consulta grava o comentário dele (o cursor não andou enquanto estava fora).
  lista(B);
  const r2 = await consultarAB(t0 + 4 * MIN);
  assert.ok("gravados" in r2 && r2.gravados === 1);

  // Processador: com a lista só de A, o item de B fica em recebido.
  lista(A);
  await rodada(t0 + 4 * MIN);
  assert.deepEqual((await itens(A)).map((i) => i.state), ["feito"]);
  assert.deepEqual((await itens(B)).map((i) => i.state), ["recebido"]);
  lista(B);
  await rodada(t0 + 4 * MIN);
  assert.deepEqual((await itens(B)).map((i) => i.state), ["feito"]);
  assert.equal((await runsDe(B)).length, 1);

  // Motor: só A anda.
  lista(A);
  await runAutomationsOnce({ agora: new Date(t0 + 4 * MIN), db: p, atrasoEnvioMs: () => 0 });
  assert.deepEqual((await fila(A)).map((l) => [l.comment_id, l.status]), [[`pub:${ca}`, "PENDING"]]);
  assert.deepEqual(await fila(B), []);
  lista(B);
  await runAutomationsOnce({ agora: new Date(t0 + 4 * MIN), db: p, atrasoEnvioMs: () => 0 });
  assert.deepEqual((await fila(B)).map((l) => [l.comment_id, l.status]), [[`pub:${cb}`, "PENDING"]]);

  // Fila do Instagram: só A recebe envio.
  lista(A);
  await fila1(t0 + 5 * MIN);
  assert.ok(enviados.some((u) => u.endsWith(`/${ca}/replies`)));
  assert.deepEqual(enviados.filter((u) => u.includes(cb)), []);
  assert.deepEqual((await fila(B)).map((l) => l.status), ["PENDING"]);
  lista(B);
  await fila1(t0 + 5 * MIN);
  assert.ok(enviados.some((u) => u.endsWith(`/${cb}/replies`)));
  assert.deepEqual((await fila(B)).map((l) => l.status), ["SENT"]);

  // Fora da lista, o item também não expira em 24 h (como com automations.run desligada).
  await p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, via, meta_app_key, provider_at, created_at)
    VALUES ('instagram', ${B.conta}, ${B.ext}, '55velho', ${B.cli.id}, ${B.cli.organizationId}, 'CLIENT', 'comment', ${`comment:${B.ext}-velho`},
      'webhook', 'instagram', ${new Date(t0)}, ${new Date(t0)})`;
  lista(A);
  await rodada(t0 + 25 * H);
  assert.deepEqual((await itens(B)).map((i) => i.state), ["feito", "recebido"]);

  // Lista vazia (ou só vírgulas): comportamento de sempre; o status de B volta a seguir só a chave.
  process.env.AUTOMATIONS_ACCOUNTS = " , ";
  assert.equal((await motorDe(B)).segura, false);
  await rodada(t0 + 25 * H);
  assert.deepEqual((await itens(B)).map((i) => i.state), ["feito", "falhou"]);
});

/** Sobe os 3 agendadores como no boot, com timers reais curtos; devolve como parar. */
async function subirAgendadores(env: NodeJS.ProcessEnv, fetchFn: typeof fetch) {
  const a = await agenda();
  const { iniciarMotor, rodadaMotor } = await import("../ops/motorAutomacoes.agenda.js");
  const { iniciarFilaInstagram, rodadaFilaInstagram } = await import("./igOutbox.agenda.js");
  const timers: Array<ReturnType<typeof setInterval>> = [];
  const base = {
    registerScheduler: () => undefined,
    agendar: (fn: () => void) => {
      const t = setTimeout(fn, 0);
      timers.push(t);
      return t;
    },
    repetir: (fn: () => void) => {
      const t = setInterval(fn, 40);
      timers.push(t);
      return t;
    },
  };
  const { registerInboundHandler } = await cycle();
  const ligados = [
    a.iniciarEntradaInstagram({ ...base, register: registerInboundHandler, rodada: (h) => a.rodarEntradaInstagram({ handler: h }) }, env),
    iniciarMotor({ ...base, rodada: () => rodadaMotor({ atrasoEnvioMs: () => 0 }) }, env),
    iniciarFilaInstagram({ ...base, rodada: () => rodadaFilaInstagram({ fetchFn, getPageTokenFn: async () => "EAA_FAKE", minGapMs: 0 }) }, env),
  ];
  return {
    ligados,
    parar: async () => {
      for (const t of timers) clearInterval(t);
      const { waitInFlight } = await import("../ops/heartbeat.js");
      await waitInFlight(10_000);
    },
  };
}

async function esperar(cond: () => Promise<boolean>, ms: number): Promise<boolean> {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return cond();
}

test("boot com as chaves ligadas: \"quero\" pela consulta vira resposta pública e privada enviadas, sem chamada manual", { skip }, async () => {
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
  process.env.IG_PUBLIC_REPLY_ENABLED = "1";
  await ligarMotor();
  const c = await cenario();
  const t0 = seg(Date.now()) - 2 * MIN;
  const gf = graphFalsa(c, t0);
  await consultar(c, gf.g, t0);
  const commentId = `${c.ext}-b1`;
  gf.comentarios.push({ id: commentId, at: t0 + MIN, from: "178415999000113", text: "quero" });
  await consultar(c, gf.g, Date.now());
  assert.equal((await itens(c)).length, 1);

  const enviados: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    enviados.push(String(input));
    return new Response(JSON.stringify({ id: `179990${enviados.length}`, message_id: `mid.${enviados.length}`, recipient_id: "1" }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const boot = await subirAgendadores({ IG_INBOUND_PROCESS_ENABLED: "1", AUTOMATIONS_ENGINE_ENABLED: "1", IG_OUTBOX_ENABLED: "1" }, fetchFn);
  try {
    assert.deepEqual(boot.ligados, [true, true, true]);
    const ok = await esperar(async () => {
      const l = await fila(c);
      return l.length === 2 && l.every((x) => x.status === "SENT");
    }, 30_000);
    const linhas = await fila(c);
    assert.ok(ok, `fila: ${JSON.stringify(linhas.map((l) => [l.comment_id, l.status]))}`);
    assert.deepEqual(linhas.map((l) => l.comment_id), [`pub:${commentId}`, commentId]);
    assert.ok(enviados.some((u) => u.endsWith(`/${commentId}/replies`)), "resposta pública na Graph");
    assert.ok(enviados.some((u) => u.endsWith("/messages")), "resposta privada na Graph");
    assert.deepEqual((await itens(c)).map((i) => i.state), ["feito"]);
  } finally {
    await boot.parar();
  }
});

test("boot com as chaves desligadas: nenhum agendador sobe e o comentário fica parado", { skip }, async () => {
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
  await ligarMotor();
  const c = await cenario();
  const t0 = seg(Date.now()) - 2 * MIN;
  const gf = graphFalsa(c, t0);
  await consultar(c, gf.g, t0);
  gf.comentarios.push({ id: `${c.ext}-b2`, at: t0 + MIN, from: "178415999000114", text: "quero" });
  await consultar(c, gf.g, Date.now());
  let chamadas = 0;
  const fetchFn = (async () => {
    chamadas++;
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  for (const env of [{}, { IG_INBOUND_PROCESS_ENABLED: "1", IG_INBOUND_PROCESS_DISABLED: "1", AUTOMATIONS_ENGINE_ENABLED: "1", AUTOMATIONS_ENGINE_DISABLED: "1", IG_OUTBOX_ENABLED: "1", IG_OUTBOX_DISABLED: "1" }]) {
    const boot = await subirAgendadores(env, fetchFn);
    try {
      assert.deepEqual(boot.ligados, [false, false, false]);
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      await boot.parar();
    }
  }
  assert.equal(chamadas, 0);
  assert.deepEqual((await itens(c)).map((i) => i.state), ["recebido"]);
  assert.equal((await fila(c)).length, 0);
  const runs = await (await db()).$queryRaw<Array<{ id: string }>>`SELECT id FROM automation_runs WHERE flow_id = ${c.flow}`;
  assert.equal(runs.length, 0);
});

/** Conta do WhatsApp com fluxo de 1 mensagem e uma execução em 'nova' vencida. */
async function execucaoWhatsApp(): Promise<{ cli: Cli; run: string }> {
  const p = await db();
  const cli = (await f!.cliente()) as Cli;
  const n = ++seq;
  const conta = `${f!.prefixo}-wa-${n}`;
  const flow = `${f!.prefixo}-wfl-${n}`;
  const g: Grafo = {
    schemaVersion: 1, id: "g-wa", gatilho: { tipo: "comentario", palavras: ["quero"] }, inicio: "m1",
    nos: [{ id: "m1", tipo: "mensagem", sideEffect: "envio", texto: "oi" }, { id: "f", tipo: "fim", sideEffect: "nenhum" }] as Grafo["nos"],
    arestas: [{ de: "m1", rotulo: "proximo", para: "f" }],
  };
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${`ext-${conta}`}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'instagram')`;
  await p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, channel_account_id, name, status)
    VALUES (${flow}, ${cli.id}, ${cli.organizationId}, ${conta}, 'fluxo-wa', 'no_ar')`;
  await p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash, published_at)
    VALUES (${`${flow}-v1`}, ${flow}, ${cli.id}, ${cli.organizationId}, 1, 1, ${JSON.stringify(g)}::jsonb, 'h1', now())`;
  await p.$executeRaw`UPDATE automation_flows SET current_version_id = ${`${flow}-v1`} WHERE id = ${flow}`;
  const ct = `${f!.prefixo}-wct-${n}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at)
    VALUES (${ct}, ${conta}, ${cli.id}, ${cli.organizationId}, 'whatsapp', ${`5511999${n}`}, now())`;
  const run = `${f!.prefixo}-wrun-${n}`;
  await p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, mode, status, next_run_at, created_at, updated_at)
    VALUES (${run}, ${cli.id}, ${cli.organizationId}, ${flow}, ${`${flow}-v1`}, ${conta}, ${ct}, 'real', 'nova', now() - interval '1 minute', now(), now())`;
  return { cli, run };
}

test("rev1 P1: motor agendado com AUTOMATIONS_WHATSAPP_ENABLED=1 não aluga execução do WhatsApp nem mexe na fila dele", { skip }, async () => {
  process.env.AUTOMATIONS_WHATSAPP_ENABLED = "1";
  delete process.env.AUTOMATIONS_ENGINE_WHATSAPP_ENABLED;
  await ligarMotor();
  const p = await db();
  const { cli, run } = await execucaoWhatsApp();
  const linha = async () =>
    (await p.$queryRaw<Array<{ status: string; attempts: number; lock_owner: string | null }>>`
      SELECT status, attempts, lock_owner FROM automation_runs WHERE id = ${run}`)[0];
  const filaWa = async () => Number((await p.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) n FROM whatsapp_outbox WHERE client_id = ${cli.id}`)[0]!.n);
  const antes = await linha();
  const filaAntes = await filaWa();
  const { rodadaMotor, canaisDoMotor } = await import("../ops/motorAutomacoes.agenda.js");
  for (let i = 0; i < 3; i++) await rodadaMotor({ atrasoEnvioMs: () => 0 });
  assert.deepEqual(await linha(), antes);
  assert.deepEqual(antes, { status: "nova", attempts: 0, lock_owner: null });
  assert.equal(await filaWa(), filaAntes);
  // Só a chave própria (desligada por padrão) põe o WhatsApp no motor agendado.
  assert.deepEqual(canaisDoMotor({}), ["instagram"]);
  assert.deepEqual(canaisDoMotor({ AUTOMATIONS_WHATSAPP_ENABLED: "1" }), ["instagram"]);
  assert.deepEqual(canaisDoMotor({ AUTOMATIONS_ENGINE_WHATSAPP_ENABLED: "1" }), ["instagram", "whatsapp"]);
  await p.$executeRaw`DELETE FROM automation_runs WHERE id = ${run}`;
});

test("rev1 P2-01: ciclo compartilhado com motor parado não aluga nem expira Instagram; o WhatsApp segue", { skip }, async () => {
  const c = await cenario();
  const p = await db();
  const t0 = seg(Date.now());
  const inserir = async (canal: string, id: string, criado: number) =>
    p.$executeRaw`INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
        organization_id, scope, kind, dedupe_key, via, meta_app_key, provider_at, created_at)
      VALUES (${canal}, ${c.conta}, ${c.ext}, ${`55${id}`}, ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT',
        ${canal === "instagram" ? "comment" : "message"}, ${`${canal}:${id}`}, 'webhook', ${canal === "instagram" ? "instagram" : "whatsapp_evolution"},
        ${new Date(criado)}, ${new Date(criado)})`;
  await inserir("instagram", `${c.ext}-novo`, t0 - MIN);
  await inserir("instagram", `${c.ext}-25h`, t0 - 25 * H);
  await inserir("whatsapp", `${c.ext}-wa`, t0 - MIN);
  const cy = await cycle();
  const chamados: string[] = [];
  const meu = (i: { senderExternalId: string | null }) => (i.senderExternalId ?? "").includes(c.ext);
  // Como no boot: o Instagram registrado pelo IG.poll exige o motor; o WhatsApp não.
  const a = await agenda();
  a.iniciarEntradaInstagram(
    {
      register: (canal, _fn, o) => cy.registerInboundHandler(canal, async (i) => (meu(i) && chamados.push(`ig:${i.senderExternalId}`), "feito"), o),
      registerScheduler: () => undefined,
      agendar: () => ({}),
      repetir: () => ({}),
      rodada: async () => undefined,
    },
    { IG_INBOUND_PROCESS_ENABLED: "1" },
  );
  cy.registerInboundHandler("whatsapp", async (i) => (meu(i) && chamados.push(`wa:${i.senderExternalId}`), "feito"));
  const estados = async () =>
    (await p.$queryRaw<Array<{ channel: string; state: string }>>`
      SELECT channel, state FROM inbound_items WHERE external_account_id = ${c.ext} ORDER BY channel, created_at`).map((r) => `${r.channel}:${r.state}`);

  await ligarMotor(false);
  await cy.runInboundCycleOnce({ now: new Date(t0), db: p, limparCorpos: false });
  assert.deepEqual(chamados, [`wa:55${c.ext}-wa`]);
  assert.deepEqual(await estados(), ["instagram:recebido", "instagram:recebido", "whatsapp:feito"]);

  await ligarMotor();
  await cy.runInboundCycleOnce({ now: new Date(t0), db: p, limparCorpos: false });
  assert.deepEqual(chamados, [`wa:55${c.ext}-wa`, `ig:55${c.ext}-novo`]);
  assert.deepEqual(await estados(), ["instagram:falhou", "instagram:feito", "whatsapp:feito"]);
});

test("rev2 R2-P1-03: depois de uma pausa, a rodada da fila cancela como expirada a resposta pública e a privada antigas, sem chamar a Graph", { skip }, async () => {
  process.env.IG_PUBLIC_REPLY_ENABLED = "1";
  const antes = process.env.IG_OUTBOX_MAX_AGE_MIN;
  delete process.env.IG_OUTBOX_MAX_AGE_MIN;
  await ligarMotor();
  const c = await cenario();
  const p = await db();
  const ct = `${f!.prefixo}-ctx-${++seq}`;
  await p.$executeRaw`INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, last_inbound_at)
    VALUES (${ct}, ${c.conta}, ${c.cli.id}, ${c.cli.organizationId}, 'instagram', ${`1784${seq}`}, now())`;
  const tres = new Date(Date.now() - 3 * H);
  const commentId = `${c.ext}9`;
  for (const [k, alvo] of [["pub", `pub:${commentId}`], ["dm", commentId]] as const) {
    await p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, comment_id, text, status, next_attempt_at, expires_at, created_at, updated_at)
      VALUES (${`${f!.prefixo}-old-${k}-${seq}`}, ${c.cli.id}, ${c.conta}, ${ct}, 'AUTOMATION', ${`${f!.prefixo}:old-${k}-${seq}`}, ${alvo}, 'oi', 'PENDING', ${tres}, ${new Date(Date.now() + 7 * D)}, ${tres}, ${tres})`;
  }
  let chamadas = 0;
  const fetchFn = (async () => {
    chamadas++;
    return new Response(JSON.stringify({ id: "1", message_id: "mid.1", recipient_id: "1" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const { rodadaFilaInstagram } = await import("./igOutbox.agenda.js");
  const { MOTIVO_EXPIRADA } = await import("./instagram.send.js");
  try {
    await rodadaFilaInstagram({ fetchFn, getPageTokenFn: async () => "EAA_FAKE", minGapMs: 0 });
    await rodadaFilaInstagram({ fetchFn, getPageTokenFn: async () => "EAA_FAKE", minGapMs: 0 });
  } finally {
    if (antes === undefined) delete process.env.IG_OUTBOX_MAX_AGE_MIN;
    else process.env.IG_OUTBOX_MAX_AGE_MIN = antes;
  }
  assert.equal(chamadas, 0, "nenhuma chamada à Graph");
  const linhas = await p.$queryRaw<Array<{ comment_id: string; status: string; last_error: string | null }>>`
    SELECT comment_id, status, last_error FROM instagram_outbox WHERE channel_account_id = ${c.conta} ORDER BY comment_id`;
  assert.deepEqual(linhas.map((l) => [l.comment_id, l.status, l.last_error]), [
    [commentId, "CANCELED", MOTIVO_EXPIRADA],
    [`pub:${commentId}`, "CANCELED", MOTIVO_EXPIRADA],
  ]);
});

/** Comentário "quero" fresco pela consulta -> execução aberta pelo processador do boot. */
async function execucaoDeComentario(sufixo: string) {
  const p = await db();
  const c = await cenario();
  const t0 = seg(Date.now()) - 4 * MIN;
  const gf = graphFalsa(c, t0);
  await consultar(c, gf.g, t0);
  const commentId = `${c.ext}-${sufixo}`;
  gf.comentarios.push({ id: commentId, at: t0 + MIN, from: `1784159990001${seq}`, text: "quero" });
  const agora = t0 + 2 * MIN;
  await consultar(c, gf.g, agora);
  const a = await agenda();
  await a.rodarEntradaInstagram({ db: p, agora: new Date(agora), handler: a.criarProcessadorEntradaInstagram({ db: p, agora: () => new Date(agora) }) });
  const [run] = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM automation_runs WHERE flow_id = ${c.flow}`;
  assert.ok(run, "execução aberta com o comentário fresco");
  return { c, run: run.id, commentId, comentadoEm: t0 + MIN };
}

/** Simula a pausa: o comentário (evento da execução e item de entrada) passa a ter 3 h. */
async function envelhecer(x: { c: Cenario; run: string; commentId: string }) {
  const p = await db();
  const tres = new Date(Date.now() - 3 * H);
  await p.$executeRaw`UPDATE automation_runs SET state = jsonb_set(state, '{evento,em}', to_jsonb(${tres.toISOString()}::text)) WHERE id = ${x.run}`;
  await p.$executeRaw`UPDATE inbound_items SET provider_at = ${tres} WHERE external_account_id = ${x.c.ext} AND dedupe_key = ${`comment:${x.commentId}`}`;
}

const statusRun = async (id: string) =>
  (await (await db()).$queryRaw<Array<{ status: string; reason: string | null }>>`SELECT status, reason FROM automation_runs WHERE id = ${id}`).map((r) => [r.status, r.reason])[0];

test("rev3 R3-P1-01: pausa antes do 1º passo: o motor agendado para a execução do comentário velho, sem linha nova na fila", { skip }, async () => {
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
  process.env.IG_PUBLIC_REPLY_ENABLED = "1";
  delete process.env.IG_OUTBOX_MAX_AGE_MIN;
  await ligarMotor();
  const x = await execucaoDeComentario("velho1");
  await envelhecer(x);
  const { rodadaMotor } = await import("../ops/motorAutomacoes.agenda.js");
  await rodadaMotor({ atrasoEnvioMs: () => 0 });
  assert.deepEqual(await statusRun(x.run), ["parada", "expirado"]);
  assert.equal((await fila(x.c)).length, 0);
});

test("rev3 R3-P1-01: pausa entre a resposta pública e a privada: a privada não sai; a linha leva a validade do frescor", { skip }, async () => {
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
  process.env.IG_PUBLIC_REPLY_ENABLED = "1";
  delete process.env.IG_OUTBOX_MAX_AGE_MIN;
  await ligarMotor();
  const p = await db();
  const x = await execucaoDeComentario("velho2");
  const { rodadaMotor } = await import("../ops/motorAutomacoes.agenda.js");
  const { rodadaFilaInstagram } = await import("./igOutbox.agenda.js");
  await rodadaMotor({ atrasoEnvioMs: () => 0 });
  const [pub] = await p.$queryRaw<Array<{ comment_id: string; expires_at: Date }>>`SELECT comment_id, expires_at FROM instagram_outbox WHERE channel_account_id = ${x.c.conta}`;
  assert.equal(pub.comment_id, `pub:${x.commentId}`);
  assert.ok(pub.expires_at.getTime() <= x.comentadoEm + 60 * MIN + 1000, `validade ${pub.expires_at.toISOString()} até o prazo do frescor`);

  let chamadas = 0;
  const fetchFn = (async () => {
    chamadas++;
    return new Response(JSON.stringify({ id: "17999000333", message_id: "mid.1", recipient_id: "1" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  await rodadaFilaInstagram({ fetchFn, getPageTokenFn: async () => "EAA_FAKE", minGapMs: 0 });
  assert.equal(chamadas, 1);
  assert.deepEqual((await fila(x.c)).map((l) => [l.comment_id, l.status]), [[`pub:${x.commentId}`, "SENT"]]);

  // Motor parado 3 h antes do passo da privada.
  await envelhecer(x);
  await rodadaMotor({ atrasoEnvioMs: () => 0 });
  await rodadaFilaInstagram({ fetchFn, getPageTokenFn: async () => "EAA_FAKE", minGapMs: 0 });
  assert.equal(chamadas, 1, "a privada não foi enviada");
  assert.deepEqual((await fila(x.c)).map((l) => l.comment_id), [`pub:${x.commentId}`]);
  assert.deepEqual(await statusRun(x.run), ["parada", "expirado"]);
});
