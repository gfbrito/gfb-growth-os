/**
 * IG.dm rev1 com banco real: eco × resposta do envio sem corrida, janela conferida antes do POST, não lidas pela
 * hora da Meta, retenção sem a busca e cursor da busca que não anda no erro.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/instagram/dmEnvio.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
const CHAVES = ["IG_DM_INBOX_ENABLED", "IG_DM_SEND_ENABLED", "IG_DM_ACCOUNTS", "IG_DM_POLL_ENABLED"] as const;
const originais = CHAVES.map((c) => process.env[c]);
let f: ReturnType<typeof novaFabrica> | undefined;
const contasExt: string[] = [];
const contasIds: string[] = [];

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  CHAVES.forEach((c, i) => (originais[i] === undefined ? delete process.env[c] : (process.env[c] = originais[i])));
  if (!enabled || !f) return;
  const p = await db();
  const pre = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM ig_dm_messages WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM ig_dm_conversations WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM ig_dm_sync WHERE channel_account_id = ANY(${contasIds})`;
  await p.$executeRaw`DELETE FROM instagram_outbox WHERE client_id LIKE ${pre}`.catch(() => 0);
  await p.$executeRaw`DELETE FROM automation_run_steps WHERE client_id LIKE ${pre}`.catch(() => 0);
  await p.$executeRaw`DELETE FROM automation_runs WHERE client_id LIKE ${pre}`.catch(() => 0);
  await p.$executeRaw`UPDATE automation_flows SET draft_version_id = NULL, current_version_id = NULL WHERE client_id LIKE ${pre}`.catch(() => 0);
  await p.$executeRaw`DELETE FROM automation_flow_versions WHERE client_id LIKE ${pre}`.catch(() => 0);
  await p.$executeRaw`DELETE FROM automation_flows WHERE client_id LIKE ${pre}`.catch(() => 0);
  await p.$executeRaw`DELETE FROM channel_contacts WHERE client_id LIKE ${pre}`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contasExt})`;
  await p.$executeRaw`DELETE FROM inbound_events WHERE body->'entry'->0->>'id' = ANY(${contasExt})`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE client_id LIKE ${pre}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

type Chamada = { pageId: string; token: string; recipientId: string; texto: string };

/** Cliente, conta liberada e uma conversa com mensagem recebida há `minutos`. */
async function cenario(minutos = 10) {
  const p = await db();
  f ??= novaFabrica(p as any);
  const cli: any = await f.cliente();
  const ext = `178415${Date.now() % 1e9}${randomInt(1000, 9999)}`;
  contasExt.push(ext);
  const contaId = `${f.prefixo}-ca-${randomInt(1e6, 9e6)}`;
  contasIds.push(contaId);
  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type, page_id)
    VALUES (${contaId}, 'instagram', ${ext}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'instagram', 'facebook', ${`pg${randomInt(1e6, 9e6)}`})`;
  process.env.IG_DM_INBOX_ENABLED = "1";
  process.env.IG_DM_SEND_ENABLED = "1";
  process.env.IG_DM_ACCOUNTS = [...new Set([...(process.env.IG_DM_ACCOUNTS ?? "").split(",").filter(Boolean), contaId])].join(",");
  const { contasDaCaixa, projetarEventos } = await import("./dmProjecao.js");
  const [conta] = await contasDaCaixa(p as any, [contaId]);
  assert.ok(conta);
  const pessoa = `56${randomInt(1e9, 9e9)}`;
  const t0 = Date.now() - minutos * 60_000;
  await projetarEventos(p as any, conta, [{ sender: { id: pessoa }, recipient: { id: ext }, timestamp: t0, message: { mid: `in.${pessoa}`, text: "Oi" } }], "webhook");
  const [cv] = await p.$queryRaw<Array<{ id: string }>>`SELECT id FROM ig_dm_conversations WHERE channel_account_id = ${contaId}`;
  const { acharConversa } = await import("./dmCaixa.js");
  const conv = async () => (await acharConversa(p as any, cli.id, cv.id))!;
  const eco = (mid: string, texto: string, em = Date.now()) =>
    projetarEventos(p as any, conta, [{ sender: { id: ext }, recipient: { id: pessoa }, timestamp: em, message: { mid, text: texto, is_echo: true } }], "webhook");
  const entrada = (mid: string, em: number) =>
    projetarEventos(p as any, conta, [{ sender: { id: pessoa }, recipient: { id: ext }, timestamp: em, message: { mid, text: "Mais uma" } }], "poll");
  const linhas = () => p.$queryRaw<Array<{ id: string; mid: string; origin: string; status: string; client_request_id: string | null; error_reason: string | null }>>`
    SELECT id, mid, origin, status, client_request_id, error_reason FROM ig_dm_messages
    WHERE conversation_id = ${cv.id} AND direction = 'out' ORDER BY created_at, id`;
  return { p, cli, conta, contaId, ext, pessoa, convId: cv.id, conv, eco, entrada, linhas, t0 };
}

/** Envio cuja resposta da Meta fica presa até `soltar` (ou `falhar`). */
function portao() {
  const chamadas: Chamada[] = [];
  const pendentes: Array<{ ok: (mid: string) => void; erro: (e: unknown) => void; chamou: Promise<void> }> = [];
  const avisos: Array<() => void> = [];
  const esperarChamada = (n: number) => new Promise<void>((r) => {
    const ver = () => (chamadas.length >= n ? r() : avisos.push(ver));
    ver();
  });
  const enviar = (c: Chamada) => new Promise<string>((ok, erro) => {
    chamadas.push(c);
    pendentes.push({ ok, erro, chamou: Promise.resolve() });
    avisos.splice(0).forEach((a) => a());
  });
  return { chamadas, pendentes, esperarChamada, enviar };
}

const deps = (enviar: (c: Chamada) => Promise<string>, extra: Record<string, unknown> = {}) => ({
  getPageToken: async () => "tok",
  enviar,
  sendAllowed: async () => ({ ok: true }),
  agora: () => new Date(),
  ...extra,
}) as any;

test("IG.dm rev1: dois envios em voo com o mesmo texto, eco antes da resposta; pedidoId repetido nunca reenvia", { skip }, async () => {
  const s = await cenario();
  const { enviarMensagem } = await import("./dmCaixa.js");
  const g = portao();
  const pA = enviarMensagem(s.p as any, await s.conv(), { texto: "Ok", pedidoId: "pedido-AAAA1", userId: "u1" }, deps(g.enviar));
  await g.esperarChamada(1);
  const pB = enviarMensagem(s.p as any, await s.conv(), { texto: "Ok", pedidoId: "pedido-BBBB1", userId: "u1" }, deps(g.enviar));
  await g.esperarChamada(2);
  // Eco de B chega antes de qualquer resposta: não casa pelo texto com envio em voo (vira linha própria).
  await s.eco("mid.B", "Ok");
  let l = await s.linhas();
  assert.deepEqual(l.map((x) => [x.origin, x.status]).sort(), [["equipe", "nao_confirmada"], ["equipe", "nao_confirmada"], ["instagram", "enviada"]].sort());
  g.pendentes[1].ok("mid.B");
  const rB = await pB;
  assert.equal(rB.http, 201);
  g.pendentes[0].ok("mid.A");
  const rA = await pA;
  assert.equal(rA.http, 201, JSON.stringify(rA));
  l = await s.linhas();
  assert.deepEqual(l.map((x) => [x.client_request_id, x.mid, x.status]), [["pedido-AAAA1", "mid.A", "enviada"], ["pedido-BBBB1", "mid.B", "enviada"]]);
  // Eco de A depois da resposta: casa pelo mid, nada novo.
  await s.eco("mid.A", "Ok");
  assert.equal((await s.linhas()).length, 2);
  // Repetir o pedido de A: 200, sem chamar a Meta.
  const rA2 = await enviarMensagem(s.p as any, await s.conv(), { texto: "Ok", pedidoId: "pedido-AAAA1", userId: "u1" }, deps(g.enviar));
  assert.equal(rA2.http, 200);
  assert.equal(g.chamadas.length, 2);
});

test("IG.dm rev1: tempo esgotado depois do eco fecha a linha com o mid do eco; antes do eco, o eco fecha depois", { skip }, async () => {
  const s = await cenario();
  const { enviarMensagem } = await import("./dmCaixa.js");
  const { GraphError } = await import("../organic/organic.graph.js");
  const tempo = () => new GraphError("Tempo esgotado ao chamar a Meta (30 s)", "transient", undefined, undefined, { timedOut: true });
  // Eco no voo, depois tempo esgotado.
  const g = portao();
  const pC = enviarMensagem(s.p as any, await s.conv(), { texto: "Combinado", pedidoId: "pedido-CCCC1", userId: "u1" }, deps(g.enviar));
  await g.esperarChamada(1);
  await s.eco("mid.C", "Combinado");
  g.pendentes[0].erro(tempo());
  const rC = await pC;
  assert.equal(rC.http, 201, JSON.stringify(rC));
  assert.deepEqual((await s.linhas()).map((x) => [x.client_request_id, x.mid, x.status, x.origin]), [["pedido-CCCC1", "mid.C", "enviada", "equipe"]]);
  // Tempo esgotado antes do eco: 202 não confirmada; o eco fecha.
  const rD = await enviarMensagem(s.p as any, await s.conv(), { texto: "Até amanhã", pedidoId: "pedido-DDDD1", userId: "u1" }, deps(async () => { throw tempo(); }));
  assert.deepEqual([rD.http, "mensagem" in rD && rD.mensagem?.status], [202, "nao_confirmada"]);
  await s.eco("mid.D", "Até amanhã");
  const d = (await s.linhas()).find((x) => x.client_request_id === "pedido-DDDD1")!;
  assert.deepEqual([d.mid, d.status, d.error_reason], ["mid.D", "enviada", null]);
  // Repetir D depois de confirmado: 200 enviada, nunca reenvia.
  let chamou = false;
  const rD2 = await enviarMensagem(s.p as any, await s.conv(), { texto: "Até amanhã", pedidoId: "pedido-DDDD1", userId: "u1" }, deps(async () => { chamou = true; return "x"; }));
  assert.deepEqual([rD2.http, chamou], [200, false]);
  // Erro da Meta depois de a linha já estar confirmada não a sobrescreve (UPDATE só em nao_confirmada).
  await s.p.$executeRaw`UPDATE ig_dm_messages SET status = 'falhou', error_reason = 'x' WHERE id = ${d.id} AND status = 'nao_confirmada'`;
  assert.equal((await s.linhas()).find((x) => x.id === d.id)!.status, "enviada");
});

test("IG.dm rev1: a janela fecha enquanto o token chega: 409 sem chamar a Meta; a reserva fica e o pedido não reenvia", { skip }, async () => {
  const s = await cenario(24 * 60 - 1); // 1 min de janela
  const { enviarMensagem } = await import("./dmCaixa.js");
  let relogio = new Date();
  let chamou = 0;
  const d = deps(async () => { chamou++; return "mid.X"; }, {
    agora: () => relogio,
    getPageToken: async () => { relogio = new Date(relogio.getTime() + 2 * 60_000); return "tok"; },
  });
  const r = await enviarMensagem(s.p as any, await s.conv(), { texto: "Oi", pedidoId: "pedido-JJJJ1", userId: "u1" }, d);
  assert.deepEqual([r.http, "code" in r && r.code, chamou], [409, "JANELA_FECHADA", 0]);
  const r2 = await enviarMensagem(s.p as any, await s.conv(), { texto: "Oi", pedidoId: "pedido-JJJJ1", userId: "u1" }, d);
  assert.deepEqual([r2.http, chamou], [200, 0]);
  assert.deepEqual((await s.linhas()).map((x) => x.status), ["falhou"]);
});

test("IG.dm rev1: lida até a última mensagem recebida (hora da Meta); a que chega depois com hora maior fica não lida", { skip }, async () => {
  const s = await cenario(10);
  const { marcarLida } = await import("./dmCaixa.js");
  const naoLidas = async () => (await s.p.$queryRaw<Array<{ n: number; r: Date | null }>>`SELECT unread_count AS n, last_read_at AS r FROM ig_dm_conversations WHERE id = ${s.convId}`)[0];
  assert.equal((await naoLidas()).n, 1);
  // Leitura agora (relógio do servidor bem à frente): last_read_at fica na hora da última recebida.
  await marcarLida(s.p as any, { id: s.convId, client_id: s.cli.id }, new Date());
  const lida = await naoLidas();
  assert.equal(lida.n, 0);
  assert.equal(lida.r!.getTime(), s.t0);
  // A busca grava depois uma mensagem com hora entre a última lida e a leitura: conta como não lida.
  await s.entrada(`tarde.${s.pessoa}`, s.t0 + 60_000);
  assert.equal((await naoLidas()).n, 1);
});

test("IG.dm rev1: retenção roda no ciclo diário só com a caixa ligada, sem a busca", { skip }, async () => {
  const s = await cenario();
  delete process.env.IG_DM_POLL_ENABLED;
  const velha = new Date(Date.now() - 100 * 24 * 3600_000);
  await s.p.$executeRaw`
    INSERT INTO ig_dm_messages (id, conversation_id, client_id, channel_account_id, mid, direction, origin, kind, text, status, via, provider_at)
    VALUES (${`${s.convId}-velha`}, ${s.convId}, ${s.cli.id}, ${s.contaId}, ${`velha.${s.pessoa}`}, 'in', 'contato', 'texto', 'antiga', 'recebida', 'webhook', ${velha})`;
  const { runRetentionOnce } = await import("../ops/dataRetention.js");
  const st = await runRetentionOnce({ db: s.p as any, deleteEnabled: false });
  assert.ok((st.caixaDirect?.mensagens ?? 0) >= 1, JSON.stringify(st.caixaDirect));
  const [n] = await s.p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM ig_dm_messages WHERE id = ${`${s.convId}-velha`}`;
  assert.equal(n.n, 0);
  // Caixa desligada: o ciclo não toca na IG.dm.
  delete process.env.IG_DM_INBOX_ENABLED;
  assert.equal((await runRetentionOnce({ db: s.p as any, deleteEnabled: false })).caixaDirect, undefined);
  process.env.IG_DM_INBOX_ENABLED = "1";
});

test("IG.dm rev1: erro no meio da busca não anda o cursor", { skip }, async () => {
  const s = await cenario();
  const { buscarConta, depsBuscaPadrao } = await import("./dmBusca.js");
  const agora = new Date();
  const r = await buscarConta(s.conta, {
    ...depsBuscaPadrao(),
    db: s.p as any,
    agora: () => agora,
    getPageToken: async () => "tok",
    graphGet: (async (path: string) => {
      if (path.endsWith("/conversations")) return { data: [{ id: "t_1", updated_time: agora.toISOString() }, { id: "t_2", updated_time: new Date(agora.getTime() - 3600_000).toISOString() }] };
      if (path === "t_1") return { messages: { data: [] } };
      if (path === "t_2") throw new Error("falha transitória");
      return {};
    }) as any,
  });
  assert.ok(r.erro);
  const [e] = await s.p.$queryRaw<Array<{ t: Date | null; err: string | null }>>`SELECT last_updated_time AS t, last_error AS err FROM ig_dm_sync WHERE channel_account_id = ${s.contaId}`;
  assert.equal(e.t, null);
  assert.ok(e.err);
});

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
const semDeadlock = (rs: PromiseSettledResult<unknown>[]) => {
  for (const r of rs) if (r.status === "rejected") assert.fail(`transação falhou: ${String((r.reason as Error)?.message ?? r.reason).slice(0, 300)}`);
};

test("IG.dm rev2: offboarding (cliente FOR UPDATE) × gravarDm com contato existente: sem deadlock", { skip }, async () => {
  const s = await cenario();
  // Contato existe, conversa ainda não (o caso em que a FK de cliente era pedida depois do contato).
  await s.p.$executeRaw`DELETE FROM ig_dm_messages WHERE conversation_id = ${s.convId}`;
  await s.p.$executeRaw`DELETE FROM ig_dm_conversations WHERE id = ${s.convId}`;
  const { gravarDm } = await import("./dmProjecao.js");
  const { channelsPrivacy } = await import("../channels/privacy.js");
  let travou!: () => void;
  const travado = new Promise<void>((r) => (travou = r));
  const erase = s.p.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM clients WHERE id = ${s.cli.id} FOR UPDATE`;
    travou();
    await dormir(600); // o gravarDm entra agora e tem de esperar no cliente, antes do contato
    return channelsPrivacy.privacy.eraseClient(tx, s.cli.id);
  }, { timeout: 30_000 });
  await travado;
  const grava = gravarDm(s.p as any, s.conta, {
    mid: `corrida.${s.pessoa}`, direcao: "in", contato: s.pessoa, tipo: "texto", texto: "Oi de novo",
    storyId: null, storyUrl: null, anexoTipo: null, anexoUrl: null, em: new Date(), apagada: false,
  } as any, "webhook");
  const rs = await Promise.allSettled([erase, grava]);
  semDeadlock(rs);
  assert.equal((rs[0] as PromiseFulfilledResult<any>).value.contacts, 1, "o offboarding apagou o contato antigo");
});

test("IG.dm rev2: ERASE do titular × confirmação (conversa travada antes da mensagem): sem deadlock", { skip }, async () => {
  const s = await cenario();
  const { travarClienteEConversa } = await import("./dmProjecao.js");
  const { channelsPrivacy } = await import("../channels/privacy.js");
  const [m] = await s.p.$queryRaw<Array<{ id: string }>>`SELECT id FROM ig_dm_messages WHERE conversation_id = ${s.convId} LIMIT 1`;
  let travou!: () => void;
  const travado = new Promise<void>((r) => (travou = r));
  // A confirmação segura cliente (KEY SHARE) e conversa e, depois, pede a mensagem (mesma sequência de confirmarEnvio).
  const confirma = s.p.$transaction(async (tx) => {
    assert.ok(await travarClienteEConversa(tx, s.cli.id, s.convId));
    travou();
    await dormir(600); // o ERASE entra agora: tem de esperar na conversa sem ter travado mensagem nenhuma
    await tx.$queryRaw`SELECT id FROM ig_dm_messages WHERE id = ${m.id} FOR UPDATE`;
    await tx.$executeRaw`UPDATE ig_dm_messages SET updated_at = now() WHERE id = ${m.id}`;
  }, { timeout: 30_000 });
  await travado;
  const erase = s.p.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM clients WHERE id = ${s.cli.id} FOR KEY SHARE`;
    return channelsPrivacy.privacy.eraseContact(tx, s.cli.id, { channel: "instagram", key: s.pessoa } as any);
  }, { timeout: 30_000 });
  const rs = await Promise.allSettled([confirma, erase]);
  semDeadlock(rs);
  assert.equal((rs[1] as PromiseFulfilledResult<any>).value.dmConversations, 1);
});

test("IG.dm rev2: a Meta aceita depois do ERASE da conversa: 404, sem erro 500", { skip }, async () => {
  const s = await cenario();
  const { enviarMensagem } = await import("./dmCaixa.js");
  const { channelsPrivacy } = await import("../channels/privacy.js");
  const g = portao();
  const p = enviarMensagem(s.p as any, await s.conv(), { texto: "Olá", pedidoId: "pedido-EEEE1", userId: "u1" }, deps(g.enviar));
  await g.esperarChamada(1);
  await s.p.$transaction((tx) => channelsPrivacy.privacy.eraseContact(tx, s.cli.id, { channel: "instagram", key: s.pessoa } as any));
  g.pendentes[0].ok("mid.E");
  const r = await p;
  assert.deepEqual([r.http, "code" in r && r.code], [404, "NOT_FOUND"]);
});

test("IG.dm rev2: retenção recalcula as não lidas pelas recebidas que restam depois da última lida", { skip }, async () => {
  const s = await cenario(5);
  const velha = new Date(Date.now() - 100 * 24 * 3600_000);
  const unread = async () => (await s.p.$queryRaw<Array<{ n: number }>>`SELECT unread_count AS n FROM ig_dm_conversations WHERE id = ${s.convId}`)[0].n;
  // Uma recebida antiga não lida + a recente (cenário): 2 não lidas; saída recente deixa last_message_at novo.
  await s.p.$executeRaw`
    INSERT INTO ig_dm_messages (id, conversation_id, client_id, channel_account_id, mid, direction, origin, kind, text, status, via, provider_at)
    VALUES (${`${s.convId}-v1`}, ${s.convId}, ${s.cli.id}, ${s.contaId}, ${`v1.${s.pessoa}`}, 'in', 'contato', 'texto', 'antiga', 'recebida', 'webhook', ${velha})`;
  await s.p.$executeRaw`UPDATE ig_dm_conversations SET unread_count = 2 WHERE id = ${s.convId}`;
  await s.eco(`saida.${s.pessoa}`, "Resposta");
  const { aplicarRetencao } = await import("./dmProjecao.js");
  await aplicarRetencao(s.p as any);
  assert.equal(await unread(), 1, "só a recebida que restou");
  // Toda recebida apagada: 0.
  await s.p.$executeRaw`UPDATE ig_dm_messages SET provider_at = ${velha} WHERE conversation_id = ${s.convId} AND direction = 'in'`;
  await aplicarRetencao(s.p as any);
  assert.equal(await unread(), 0);
});

test("IG.dm rev3: retenção não zera recebida nova: conversa travada fica para a próxima rodada e o recálculo é sob trava", { skip }, async () => {
  const s = await cenario(5);
  const velha = new Date(Date.now() - 100 * 24 * 3600_000);
  const unread = async () => (await s.p.$queryRaw<Array<{ n: number }>>`SELECT unread_count AS n FROM ig_dm_conversations WHERE id = ${s.convId}`)[0].n;
  await s.p.$executeRaw`
    INSERT INTO ig_dm_messages (id, conversation_id, client_id, channel_account_id, mid, direction, origin, kind, text, status, via, provider_at)
    VALUES (${`${s.convId}-r3`}, ${s.convId}, ${s.cli.id}, ${s.contaId}, ${`r3.${s.pessoa}`}, 'in', 'contato', 'texto', 'antiga', 'recebida', 'webhook', ${velha})`;
  await s.p.$executeRaw`UPDATE ig_dm_conversations SET unread_count = 2 WHERE id = ${s.convId}`;
  const { aplicarRetencao, travarClienteEConversa } = await import("./dmProjecao.js");
  let travou!: () => void;
  const travado = new Promise<void>((r) => (travou = r));
  // Uma gravação (como gravarDm) segura cliente e conversa, grava uma recebida nova e soma 1, e só depois faz commit.
  const grava = s.p.$transaction(async (tx) => {
    assert.ok(await travarClienteEConversa(tx, s.cli.id, s.convId));
    await tx.$executeRaw`
      INSERT INTO ig_dm_messages (id, conversation_id, client_id, channel_account_id, mid, direction, origin, kind, text, status, via, provider_at)
      VALUES (${`${s.convId}-nova`}, ${s.convId}, ${s.cli.id}, ${s.contaId}, ${`nova.${s.pessoa}`}, 'in', 'contato', 'texto', 'nova', 'recebida', 'webhook', now())`;
    await tx.$executeRaw`UPDATE ig_dm_conversations SET unread_count = unread_count + 1 WHERE id = ${s.convId}`;
    travou();
    await dormir(800);
  }, { timeout: 30_000 });
  await travado;
  const inicio = Date.now();
  const ret = aplicarRetencao(s.p as any);
  const rs = await Promise.allSettled([grava, ret]);
  semDeadlock(rs);
  assert.ok(Date.now() - inicio < 5000);
  // A retenção pulou a conversa travada (3 = 2 + 1, com a antiga já apagada): nunca zerou a nova.
  assert.ok((await unread()) >= 2);
  // Próxima rodada: recalcula sob trava e enxerga as duas recebidas que restam (a do cenário e a nova).
  await aplicarRetencao(s.p as any);
  assert.equal(await unread(), 2);
});

/** Contato pausado com `n` execuções seguradas pela pausa. Devolve a limpeza. */
async function pausadoComExecucoes(s: Awaited<ReturnType<typeof cenario>>, n: number) {
  const { definirPausa } = await import("./dmCaixa.js");
  const pre = `${f!.prefixo}-r4-${randomInt(1e6, 9e6)}`;
  const l = await s.conv();
  await definirPausa(s.p as any, l, true, new Date());
  // Uma execução aberta por fluxo e contato: um fluxo para cada.
  for (let k = 0; k < n; k++) {
    await s.p.$executeRaw`INSERT INTO automation_flows (id, client_id, organization_id, name, status, updated_at) VALUES (${`${pre}-fl${k}`}, ${s.cli.id}, ${s.cli.organizationId}, 'Fluxo', 'no_ar', now())`;
    await s.p.$executeRaw`INSERT INTO automation_flow_versions (id, flow_id, client_id, organization_id, version, schema_version, graph, graph_hash)
      VALUES (${`${pre}-fv${k}`}, ${`${pre}-fl${k}`}, ${s.cli.id}, ${s.cli.organizationId}, 1, 1, '{"nodes":[]}'::jsonb, 'h')`;
    await s.p.$executeRaw`INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id, channel_contact_id, status, next_run_at, updated_at)
      VALUES (${`${pre}-run${k}`}, ${s.cli.id}, ${s.cli.organizationId}, ${`${pre}-fl${k}`}, ${`${pre}-fv${k}`}, ${s.contaId}, ${l.contact_id}, 'esperando', '2100-01-01T00:00:00Z', now())`;
  }
  const limpar = async () => {
    await s.p.$executeRaw`DELETE FROM automation_run_steps WHERE run_id LIKE ${`${pre}-run%`}`.catch(() => 0);
    await s.p.$executeRaw`DELETE FROM automation_runs WHERE id LIKE ${`${pre}-run%`}`.catch(() => 0);
    await s.p.$executeRaw`UPDATE automation_flows SET draft_version_id = NULL, current_version_id = NULL WHERE id LIKE ${`${pre}-fl%`}`.catch(() => 0);
    await s.p.$executeRaw`DELETE FROM automation_flow_versions WHERE id LIKE ${`${pre}-fv%`}`.catch(() => 0);
    await s.p.$executeRaw`DELETE FROM automation_flows WHERE id LIKE ${`${pre}-fl%`}`.catch(() => 0);
  };
  return { l, pre, limpar };
}

test("IG.dm rev4: retomar acorda as execuções depois de liberar o contato, sem segurar os dois", { skip }, async () => {
  const s = await cenario();
  const { definirPausa } = await import("./dmCaixa.js");
  const { l, pre, limpar } = await pausadoComExecucoes(s, 3);
  await definirPausa(s.p as any, l, false, new Date());
  const [ct] = await s.p.$queryRaw<Array<{ h: Date | null }>>`SELECT human_takeover_until AS h FROM channel_contacts WHERE id = ${l.contact_id}`;
  assert.equal(ct.h, null);
  const [r] = await s.p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM automation_runs WHERE id LIKE ${`${pre}-run%`} AND next_run_at < '2100-01-01'`;
  assert.equal(r.n, 3);
  await limpar();
});

test("IG.dm rev4: retomar × ERASE do titular (execuções -> contato), 3 execuções: sem deadlock", { skip }, async () => {
  const s = await cenario();
  const { definirPausa } = await import("./dmCaixa.js");
  const { automationsPrivacy } = await import("../automations/privacy.js");
  const { channelsPrivacy } = await import("../channels/privacy.js");
  const { l, limpar } = await pausadoComExecucoes(s, 3);
  let travou!: () => void;
  const travado = new Promise<void>((r) => (travou = r));
  // Como runModuleErase: cliente (KEY SHARE), automações (trava as execuções), pausa, canais (trava o contato).
  const erase = s.p.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM clients WHERE id = ${s.cli.id} FOR KEY SHARE`;
    await automationsPrivacy.privacy.eraseContact(tx, s.cli.id, { channel: "instagram", key: s.pessoa } as any);
    travou();
    await dormir(800); // o retomar entra agora
    return channelsPrivacy.privacy.eraseContact(tx, s.cli.id, { channel: "instagram", key: s.pessoa } as any);
  }, { timeout: 30_000 });
  await travado;
  const retoma = definirPausa(s.p as any, l, false, new Date());
  semDeadlock(await Promise.allSettled([erase, retoma]));
  await limpar();
});

test("IG.dm rev4: retomar × PARAR (contato -> execuções), 2 execuções: sem deadlock; e com o save real", { skip }, async () => {
  const s = await cenario();
  const { definirPausa } = await import("./dmCaixa.js");
  const { l, pre, limpar } = await pausadoComExecucoes(s, 2);
  let travou!: () => void;
  const travado = new Promise<void>((r) => (travou = r));
  // Ordem do PARAR (save -> supressão + cancelOpenFor): contato, depois as execuções.
  const parar = s.p.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM channel_contacts WHERE id = ${l.contact_id} FOR UPDATE`;
    travou();
    await dormir(800); // o retomar entra agora
    await tx.$executeRaw`UPDATE automation_runs SET status = 'cancelada', updated_at = now() WHERE id LIKE ${`${pre}-run%`} AND status = 'esperando'`;
  }, { timeout: 30_000 });
  await travado;
  const retoma = definirPausa(s.p as any, l, false, new Date());
  semDeadlock(await Promise.allSettled([parar, retoma]));
  await limpar();

  // Com o caminho real do PARAR (gravarCorpoInstagram -> save), em corrida com o retomar.
  const b = await pausadoComExecucoes(s, 2);
  const { gravarCorpoInstagram } = await import("./instagram.webhook.js");
  const corpo = { object: "instagram", entry: [{ id: s.ext, time: Date.now(), messaging: [{ sender: { id: s.pessoa }, recipient: { id: s.ext }, timestamp: Date.now(), message: { mid: `parar.${s.pessoa}`, text: "PARAR" } }] }] };
  semDeadlock(await Promise.allSettled([gravarCorpoInstagram(corpo, "webhook"), definirPausa(s.p as any, b.l, false, new Date())]));
  await b.limpar();
});

test("IG.dm rev4: retomar × eraseSubjectByKey real, 2 execuções: sem deadlock", { skip }, async () => {
  const s = await cenario();
  const { definirPausa } = await import("./dmCaixa.js");
  const { eraseSubjectByKey } = await import("../crm/privacy.service.js");
  const { l, limpar } = await pausadoComExecucoes(s, 2);
  semDeadlock(await Promise.allSettled([
    eraseSubjectByKey(s.cli.id, { channel: "instagram", key: s.pessoa } as any, s.p as any),
    definirPausa(s.p as any, l, false, new Date()),
  ]));
  await limpar();
});

const SENTINELA = new Date("2100-01-01T00:00:00.000Z");
const datasRuns = async (s: Awaited<ReturnType<typeof cenario>>, pre: string) =>
  (await s.p.$queryRaw<Array<{ id: string; t: Date }>>`SELECT id, next_run_at AS t FROM automation_runs WHERE id LIKE ${`${pre}-run%`} ORDER BY id`)
    .map((x) => x.t.getTime() === SENTINELA.getTime());

test("IG.dm rev5: execução travada durante o retomar não é pulada para sempre: a rede de segurança acorda", { skip }, async () => {
  const s = await cenario();
  const { definirPausa } = await import("./dmCaixa.js");
  const { redeDeRetomadas } = await import("./dmRetomada.js");
  const { l, pre, limpar } = await pausadoComExecucoes(s, 2);
  let travou!: () => void;
  let soltar!: () => void;
  const travado = new Promise<void>((r) => (travou = r));
  const solto = new Promise<void>((r) => (soltar = r));
  // Outra transação (executor, ERASE...) segura a execução 0 durante todo o retomar.
  const outra = s.p.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM automation_runs WHERE id = ${`${pre}-run0`} FOR UPDATE`;
    travou();
    await solto;
  }, { timeout: 60_000 });
  await travado;
  await definirPausa(s.p as any, l, false, new Date()); // 200: o contato foi liberado mesmo sem acordar a 0
  assert.deepEqual(await datasRuns(s, pre), [true, false], "a 0 ficou no sentinela (travada); a 1 acordou");
  soltar();
  await outra;
  const r = await redeDeRetomadas(s.p as any, "automation_runs", new Date());
  assert.ok(r.acordadas >= 1);
  assert.deepEqual(await datasRuns(s, pre), [false, false]);
  await limpar();
});

test("IG.dm rev5: a rede não acorda nada com o contato ainda pausado nem de outro cliente; acorda envio da fila", { skip }, async () => {
  const a = await cenario();
  const b = await cenario();
  const { definirPausa } = await import("./dmCaixa.js");
  const { redeDeRetomadas, acordarLinha } = await import("./dmRetomada.js");
  const pa = await pausadoComExecucoes(a, 1);
  const pb = await pausadoComExecucoes(b, 1);
  // Envio da fila segurado pela pausa, nos dois clientes.
  for (const [s, x] of [[a, pa], [b, pb]] as const) {
    await s.p.$executeRaw`INSERT INTO instagram_outbox (id, client_id, channel_account_id, channel_contact_id, source_type, source_id, text, status, next_attempt_at, expires_at)
      VALUES (${`${x.pre}-ob`}, ${s.cli.id}, ${s.contaId}, ${x.l.contact_id}, 'TESTE', ${`${x.pre}-src`}, 'oi', 'PENDING', ${SENTINELA}, now() + interval '1 day')`;
  }
  const filaDormindo = async (pre: string) =>
    (await a.p.$queryRaw<Array<{ t: Date }>>`SELECT next_attempt_at AS t FROM instagram_outbox WHERE id = ${`${pre}-ob`}`)[0].t.getTime() === SENTINELA.getTime();
  // Com os dois pausados, nada acorda (nem pela rede, nem linha a linha).
  await redeDeRetomadas(a.p as any, "automation_runs", new Date());
  await redeDeRetomadas(a.p as any, "instagram_outbox", new Date());
  assert.equal(await acordarLinha(a.p as any, "automation_runs", `${pa.pre}-run0`, new Date()), false);
  assert.deepEqual([await datasRuns(a, pa.pre), await datasRuns(b, pb.pre), await filaDormindo(pa.pre), await filaDormindo(pb.pre)], [[true], [true], true, true]);
  // Só A volta, e o acordar do retomar "falha": o contato fica liberado no sentinela, como se T2 tivesse caído.
  await a.p.$executeRaw`UPDATE channel_contacts SET human_takeover_until = NULL WHERE id = ${pa.l.contact_id}`;
  await redeDeRetomadas(a.p as any, "automation_runs", new Date());
  await redeDeRetomadas(a.p as any, "instagram_outbox", new Date());
  assert.deepEqual([await datasRuns(a, pa.pre), await datasRuns(b, pb.pre), await filaDormindo(pa.pre), await filaDormindo(pb.pre)], [[false], [true], false, true]);
  void definirPausa;
  await a.p.$executeRaw`DELETE FROM instagram_outbox WHERE id IN (${`${pa.pre}-ob`}, ${`${pb.pre}-ob`})`;
  await pa.limpar();
  await pb.limpar();
});
