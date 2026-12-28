/**
 * FIX-sending-incerto com banco (Graph sempre simulada): consulta antes de publicar, um reenvio só (inclusive com dois
 * cliques ao mesmo tempo), dúvida nunca reenvia, marcação manual, WhatsApp sem reenvio e rotas com chave desligada.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/ai/envioResolver.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { DepsResolver, ListarRespostas, RespostaListada } from "./envioResolver.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const IG = "17841400000888";
const TEXTO = "A consulta custa R$ 200.";
const ENV = ["AI_COMMENT_REPLY_ENABLED", "AI_SEND_RESOLVE_ENABLED", "AI_SUGGESTIONS_REVIEW_ENABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let seq = 17990000000000000n + BigInt(Math.floor(Math.random() * 1e9)) * 1000n;
const novoId = () => String(++seq);

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const mod = () => import("./envioResolver.js");

after(async () => {
  for (const k of ENV) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; }
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM organic_comments WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM organic_stores WHERE client_id LIKE ${like}`;
  await f.limpar().catch(() => {});
  await p.$disconnect();
});

const AGORA = () => new Date();
const HA = (min: number) => new Date(Date.now() - min * 60_000);
const pode = () => true;

async function preparar(o: { aprovadaHa?: number } = {}) {
  process.env.AI_COMMENT_REPLY_ENABLED = "1";
  const p = await db();
  const org = await f!.organizacao();
  const cli = await f!.cliente(org, { selectedInstagramAccounts: [{ id: IG, username: "loja" }], metaToken: "EAAtokenteste" });
  await p.organicStore.create({ data: { clientId: cli.id, igUserId: IG, data: {} } });
  const user = await f!.usuario({ role: "OWNER", clientIds: [], organizationId: org.id });
  const c = await p.organicComment.create({
    data: { clientId: cli.id, igUserId: IG, id: novoId(), mediaId: "1790000000001", text: "Quanto custa?", username: "ana", postedAt: HA(60), category: "pergunta" },
  });
  const s = await p.aiSuggestion.create({ data: {
    organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: c.id, type: "INSTAGRAM_COMMENT_REPLY", inputSummary: "{}", output: TEXTO, model: "m",
    inputTokens: 0, outputTokens: 0, costUsd: 0, status: "APPROVED", reviewedById: user.id, reviewedAt: HA(o.aprovadaHa ?? 60), sendStatus: "SENDING",
  } });
  const escopo = { organizationId: org.id };
  const ler = () => p.aiSuggestion.findUniqueOrThrow({ where: { id: s.id } });
  const acoes = async () => (await p.$queryRaw<Array<{ acao: string }>>`
    SELECT after->>'acao' AS acao FROM governance_events WHERE target = ${`ia_envio:${s.id}`} ORDER BY id`).map((x) => x.acao);
  return { p, org, cli, user, c, s, escopo, ler, acoes };
}

function graph(respostas: RespostaListada[] | Error) {
  const posts: string[] = [];
  let consultas = 0;
  const listar: ListarRespostas = async () => { consultas++; if (respostas instanceof Error) throw respostas; return respostas; };
  const deps: DepsResolver = { listar, enviar: async (_c, _id, texto) => { posts.push(texto); return { id: "18000000000000001" }; } };
  return { deps, posts, consultas: () => consultas };
}
const daPagina = (texto = TEXTO): RespostaListada => ({ id: "18000000000000009", texto, autorId: IG, autorNome: "loja", em: HA(59) });

test("resposta já no Instagram: marca enviada com o id, sem publicar", { skip }, async () => {
  const x = await preparar();
  const g = graph([daPagina()]);
  const { tentarDeNovo } = await mod();
  const r = await tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, g.deps);
  assert.equal(r.ok && r.valor.resultado, "enviada");
  assert.equal(g.posts.length, 0);
  const s = await x.ler();
  assert.deepEqual([s.sendStatus, s.sentReplyId, s.sendError], ["SENT", "18000000000000009", null]);
  assert.equal((await x.p.organicComment.findFirstOrThrow({ where: { clientId: x.cli.id, id: x.c.id } })).replyStatus, "ANSWERED");
  assert.deepEqual(await x.acoes(), ["achada"]);
  const de = await tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, g.deps);
  assert.equal(!de.ok && de.code, "JA_RESOLVIDO");
});

test("resposta publicada e depois apagada (base local): marca enviada sem consultar nem publicar", { skip }, async () => {
  const x = await preparar();
  await x.p.organicComment.create({ data: {
    clientId: x.cli.id, igUserId: IG, id: "18000000000000555" + String(Math.floor(Math.random() * 1e6)), mediaId: "1790000000001", parentId: x.c.id, text: TEXTO,
    username: "loja", userId: IG, postedAt: HA(59), category: "outro", fromProfile: true, deletedAt: HA(30),
  } });
  const g = graph([]);
  const r = await (await mod()).tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, g.deps);
  assert.equal(r.ok && r.valor.resultado, "enviada");
  assert.deepEqual([g.posts.length, g.consultas()], [0, 0]);
});

test("com certeza não existe: dois cliques ao mesmo tempo publicam uma vez só", { skip }, async () => {
  const x = await preparar();
  const g = graph([]);
  const posts: string[] = [];
  // Os dois consultam antes de qualquer um publicar.
  let prontos = 0; let soltar!: () => void;
  const juntos = new Promise<void>((r) => { soltar = r; });
  const deps: DepsResolver = {
    listar: async () => { if (++prontos === 2) soltar(); await juntos; return []; },
    enviar: async (_c, _id, texto) => { posts.push(texto); await new Promise((r) => setTimeout(r, 100)); return { id: "18000000000000002" }; },
  };
  void g;
  const { tentarDeNovo } = await mod();
  const rs = await Promise.all([1, 2].map(() => tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, deps)));
  assert.deepEqual(posts, [TEXTO], JSON.stringify(rs));
  assert.equal(rs.filter((r) => r.ok && r.valor.resultado === "reenviada").length, 1, JSON.stringify(rs));
  const s = await x.ler();
  assert.deepEqual([s.sendStatus, s.sentReplyId], ["SENT", "18000000000000002"]);
  assert.equal((await x.acoes()).filter((a) => a === "reenvio").length, 1);
});

test("reenvio sem confirmação: fica incerto e nunca há segundo reenvio", { skip }, async () => {
  const x = await preparar();
  let posts = 0;
  const deps: DepsResolver = { listar: async () => [], enviar: async () => { posts++; throw new Error("socket fechado"); } };
  const { tentarDeNovo, marcarConferido, listarSemConfirmacao, ESPERA_MS } = await mod();
  const r = await tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, deps);
  assert.equal(r.ok && r.valor.resultado, "incerto", JSON.stringify(r));
  // Logo depois do reenvio nada é decidido.
  for (const q of [await tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, deps), await marcarConferido(x.p, x.escopo, x.s.id, x.user.id, pode, false)]) {
    assert.equal(!q.ok && q.code, "AGUARDE", JSON.stringify(q));
  }
  const [item] = await listarSemConfirmacao(x.p, x.escopo, x.cli.id, pode, AGORA());
  assert.deepEqual([item.id, item.liberado, item.jaReenviada], [x.s.id, false, true]);
  const depois = await tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, { ...deps, agora: () => new Date(Date.now() + ESPERA_MS + 1000) });
  assert.equal(depois.ok && depois.valor.resultado, "incerto");
  assert.equal(posts, 1);
  const s = await x.ler();
  assert.equal(s.sendStatus, "SENDING");
  assert.match(s.sendError!, /^incerto: conferir manualmente/);
});

test("não dá para saber (permissão, limite, erro, autor desconhecido): anota e não publica", { skip }, async () => {
  const erros = [Object.assign(new Error("x"), { kind: "permission" }), Object.assign(new Error("x"), { kind: "rate_limit" }), new Error("rede")];
  for (const caso of [...erros, [{ ...daPagina(), autorId: null, autorNome: null }]]) {
    const x = await preparar();
    const g = graph(caso);
    const r = await (await mod()).tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, g.deps);
    assert.equal(r.ok && r.valor.resultado, "incerto", JSON.stringify(r));
    assert.equal(g.posts.length, 0);
    assert.equal((await x.ler()).sendStatus, "SENDING");
    assert.deepEqual(await x.acoes(), ["incerto"]);
  }
});

test("envio recente: aguarde; publicação desligada ou cliente cancelado: não publica; sem acesso e outra organização", { skip }, async () => {
  const novo = await preparar({ aprovadaHa: 2 });
  const { tentarDeNovo, marcarConferido } = await mod();
  const g = graph([]);
  const r = await tentarDeNovo(novo.p, novo.escopo, novo.s.id, novo.user.id, pode, g.deps);
  assert.equal(!r.ok && r.code, "AGUARDE");
  assert.equal(g.consultas(), 0);

  const x = await preparar();
  delete process.env.AI_COMMENT_REPLY_ENABLED;
  const d = await tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, g.deps);
  assert.equal(d.ok && d.valor.resultado, "naoReenviada");
  process.env.AI_COMMENT_REPLY_ENABLED = "1";
  await x.p.client.update({ where: { id: x.cli.id }, data: { status: "CANCELADO" } });
  const c = await tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, g.deps);
  assert.equal(c.ok && c.valor.resultado, "naoReenviada");
  assert.equal(g.posts.length, 0);

  const semAcesso = await tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, () => false, g.deps);
  assert.equal(!semAcesso.ok && semAcesso.status, 403);
  const outra = await marcarConferido(x.p, { organizationId: novo.org.id }, x.s.id, x.user.id, pode, true);
  assert.equal(!outra.ok && outra.status, 404);
  assert.equal((await x.ler()).sendStatus, "SENDING");
});

test("marcação manual do comentário: enviado vira SENT sem id da Graph; não enviado vira FAILED", { skip }, async () => {
  const { marcarConferido, ID_CONFERIDO } = await mod();
  const a = await preparar();
  const ra = await marcarConferido(a.p, a.escopo, a.s.id, a.user.id, pode, true);
  assert.equal(ra.ok && ra.valor.resultado, "enviada");
  assert.deepEqual([(await a.ler()).sendStatus, (await a.ler()).sentReplyId], ["SENT", ID_CONFERIDO]);
  const b = await preparar();
  const rb = await marcarConferido(b.p, b.escopo, b.s.id, b.user.id, pode, false);
  assert.equal(rb.ok && rb.valor.resultado, "naoEnviada");
  assert.equal((await b.ler()).sendStatus, "FAILED");
  assert.deepEqual(await b.acoes(), ["conferido_nao_enviado"]);
});

for (const confirmou of [true, false]) test(`envio original parado na fila: o resolvedor reenvia (confirmado: ${confirmou}) e o original liberado não publica`, { skip }, async () => {
  const x = await preparar({ aprovadaHa: 16 });
  process.env.AI_SEND_RESOLVE_ENABLED = "1";
  const posts: string[] = [];
  let soltar!: () => void; let parou!: () => void;
  const fila = new Promise<void>((r) => { soltar = r; });
  const parado = new Promise<void>((r) => { parou = r; });
  const { enviarRespostaAprovada } = await import("./commentReply.store.js");
  const original = enviarRespostaAprovada(x.p, { id: x.s.id, clientId: x.cli.id, igUserId: IG, commentId: x.c.id, texto: TEXTO, usuarioId: x.user.id }, {
    enviar: async (_c, _i, _t, antes) => { parou(); await fila; await antes?.(); posts.push("original"); return { id: "18000000000000010" }; },
  });
  await parado;
  const r = await (await mod()).tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, {
    listar: async () => [], enviar: async (_c, _i, _t, antes) => { await antes?.(); posts.push("reenvio"); if (!confirmou) throw new Error("tempo esgotado"); return { id: "18000000000000011" }; },
  });
  assert.equal(r.ok && r.valor.resultado, confirmou ? "reenviada" : "incerto", JSON.stringify(r));
  soltar();
  const o = await original;
  assert.equal(!o.ok && o.code, "ENVIO_INCERTO", JSON.stringify(o));
  assert.deepEqual(posts, ["reenvio"]);
  assert.equal((await x.ler()).sentReplyId, confirmou ? "18000000000000011" : null);
  delete process.env.AI_SEND_RESOLVE_ENABLED;
});

test("original que já começou o POST segura o resolvedor; chave desligada = envio como antes", { skip }, async () => {
  const { enviarRespostaAprovada } = await import("./commentReply.store.js");
  const { tentarDeNovo } = await mod();
  const x = await preparar({ aprovadaHa: 40 });
  process.env.AI_SEND_RESOLVE_ENABLED = "1";
  const alvo = { id: x.s.id, clientId: x.cli.id, igUserId: IG, commentId: x.c.id, texto: TEXTO, usuarioId: x.user.id };
  await enviarRespostaAprovada(x.p, alvo, { enviar: async (_c, _i, _t, antes) => { await antes?.(); throw new Error("tempo esgotado"); } });
  const g = graph([]);
  const r = await tentarDeNovo(x.p, x.escopo, x.s.id, x.user.id, pode, g.deps);
  assert.equal(!r.ok && r.code, "AGUARDE", JSON.stringify(r));
  assert.equal(g.posts.length, 0);
  delete process.env.AI_SEND_RESOLVE_ENABLED;

  const y = await preparar();
  const args: number[] = [];
  const e = await enviarRespostaAprovada(y.p, { ...alvo, id: y.s.id, clientId: y.cli.id, commentId: y.c.id, usuarioId: y.user.id }, {
    enviar: async (...a) => { args.push(a.length); return { id: "18000000000000012" }; },
  });
  assert.equal(e.ok, true);
  assert.deepEqual(args, [3]);
  assert.deepEqual(await y.acoes(), []);
});

test("Meta registrou resposta no comentário depois da aprovação: incerto, sem publicar (também sob a trava)", { skip }, async () => {
  const { tentarDeNovo } = await mod();
  const marcar = (x: Awaited<ReturnType<typeof preparar>>) => x.p.organicComment.updateMany({
    where: { clientId: x.cli.id, id: x.c.id }, data: { replyStatus: "ANSWERED", answeredSource: "meta", answeredAt: HA(30) },
  });
  const antes = await preparar();
  await marcar(antes);
  const g = graph([]);
  const r = await tentarDeNovo(antes.p, antes.escopo, antes.s.id, antes.user.id, pode, g.deps);
  assert.equal(r.ok && r.valor.resultado, "incerto", JSON.stringify(r));
  assert.match((await antes.ler()).sendError!, /a Meta registrou resposta depois da aprovação/);

  // A sincronização grava enquanto a consulta acontece: a conferência sob a trava pega.
  const meio = await preparar();
  let posts = 0;
  const q = await tentarDeNovo(meio.p, meio.escopo, meio.s.id, meio.user.id, pode, {
    listar: async () => { await marcar(meio); return []; }, enviar: async () => { posts++; return { id: "18000000000000013" }; },
  });
  assert.equal(q.ok && q.valor.resultado, "incerto", JSON.stringify(q));
  assert.deepEqual([g.posts.length, posts], [0, 0]);
  assert.ok(!(await meio.acoes()).includes("reenvio"));
});

test("WhatsApp: envio incerto aparece, só se marca (uma vez) e nunca é reenviado", { skip }, async () => {
  const p = await db();
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const user = await f!.usuario({ role: "OWNER", clientIds: [], organizationId: org.id });
  const conv: any = await f!.conversa(cli, { contactName: "Maria" }); // eslint-disable-line @typescript-eslint/no-explicit-any
  const { listarSemConfirmacao, marcarConferido, tentarDeNovo } = await mod();
  const escopo = { organizationId: org.id };
  for (const [n, enviado] of [true, false].entries()) {
    const s = await p.aiSuggestion.create({ data: {
      organizationId: org.id, clientId: cli.id, conversationId: conv.id, type: "WHATSAPP_REPLY", inputSummary: "{}", output: TEXTO, model: "m",
      inputTokens: 0, outputTokens: 0, costUsd: 0, status: "APPROVED", reviewedById: user.id, reviewedAt: new Date(),
    } });
    const fila = await p.whatsAppOutbox.create({ data: {
      id: `${f!.prefixo}-ob-${n}`, clientId: cli.id, sourceType: "AI_REPLY", sourceId: `ia:${s.id}`, recipient: "5511961000001", recipientKind: "CONTACT",
      text: TEXTO, status: "FAILED", statusReason: "envio incerto: o WhatsApp não confirmou o envio.", attempts: 1, expiresAt: new Date(),
    } });
    const msg: any = await f!.mensagemChat(conv, { sender: "AI", text: TEXTO, status: "FAILED", outboxId: fila.id, aiSuggestionId: s.id, approvedByUserId: user.id }); // eslint-disable-line @typescript-eslint/no-explicit-any
    const lista = await listarSemConfirmacao(p, escopo, cli.id, pode, new Date());
    assert.deepEqual(lista.map((i) => [i.id, i.podeTentar, i.conversa?.nome]), [[s.id, false, "Maria"]]);
    const t = await tentarDeNovo(p, escopo, s.id, user.id, pode);
    assert.equal(!t.ok && t.code, "SEM_REENVIO");
    const rs = await Promise.all([1, 2].map(() => marcarConferido(p, escopo, s.id, user.id, pode, enviado)));
    assert.equal(rs.filter((r) => r.ok).length, 1, JSON.stringify(rs));
    const depois = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: fila.id } });
    assert.deepEqual([depois.status, depois.attempts], [enviado ? "SENT" : "FAILED", 1]);
    assert.equal((await p.chatMessage.findUniqueOrThrow({ where: { id: msg.id } })).status, enviado ? "SENT" : "FAILED");
    assert.deepEqual(await listarSemConfirmacao(p, escopo, cli.id, pode, new Date()), []);
  }
});

test("Graph: lista todas as páginas; lista cortada ou resposta sem dados lança", { skip }, async () => {
  const x = await preparar();
  const { listCommentReplies } = await import("../organic/organic.graph.js");
  const real = globalThis.fetch;
  const urls: string[] = [];
  const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
  try {
    globalThis.fetch = (async (u: URL | string) => {
      urls.push(String(u));
      return urls.length === 1
        ? json({ data: [{ id: "1", text: "a", from: { id: "9", username: "u" }, timestamp: "2026-12-28T10:00:00+0000" }], paging: { next: "https://graph.facebook.com/v1/x?after=1&access_token=t" } })
        : json({ data: [{ id: "2", text: "b" }] });
    }) as typeof fetch;
    const r = await listCommentReplies(x.cli.id, x.c.id);
    assert.deepEqual(r.map((i) => [i.id, i.texto, i.autorId, i.autorNome]), [["1", "a", "9", "u"], ["2", "b", null, null]]);
    urls.length = 0;
    await assert.rejects(listCommentReplies(x.cli.id, x.c.id, 1), /grande demais/);
    globalThis.fetch = (async () => json({})) as typeof fetch;
    await assert.rejects(listCommentReplies(x.cli.id, x.c.id), /sem a lista/);
  } finally {
    globalThis.fetch = real;
  }
});

test("rotas: chave desligada = 404 como hoje; papéis; corpo inválido", { skip }, async () => {
  const x = await preparar();
  await import("../../app.js");
  const { aiSendResolveRoutes } = await import("../../routes/aiSendResolve.routes.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers["x-role"] || "OWNER");
    req.user = { id: x.user.id, name: role, role, growthRole: "MASTER_AGENCY", organizationId: x.org.id, clientId: null, access: role === "CLIENT" ? {} : null } as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    next();
  });
  app.use(aiSendResolveRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai/suggestions`;
  const req = async (method: string, path: string, role = "OWNER", body?: object) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", "x-role": role }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const tres: Array<[string, string, object?]> = [["GET", `/unconfirmed?clientId=${x.cli.id}`], ["POST", `/${x.s.id}/retry-send`, {}], ["POST", `/${x.s.id}/checked`, { enviado: true }]];
  try {
    for (const [revisao, resolver] of [["1", undefined], [undefined, "1"], [undefined, undefined]]) {
      for (const [k, v] of [["AI_SUGGESTIONS_REVIEW_ENABLED", revisao], ["AI_SEND_RESOLVE_ENABLED", resolver]] as const) {
        if (v) process.env[k] = v; else delete process.env[k];
      }
      for (const [m, path, body] of tres) assert.equal((await req(m, path, "OWNER", body)).status, 404, `${m} ${path}`);
    }
    assert.equal((await x.ler()).sendStatus, "SENDING");
    assert.deepEqual(await x.acoes(), []);
    process.env.AI_SUGGESTIONS_REVIEW_ENABLED = "1";
    process.env.AI_SEND_RESOLVE_ENABLED = "1";
    for (const [m, path, body] of tres) assert.equal((await req(m, path, "CLIENT", body)).status, 403, `${m} ${path}`);
    const lista = await req("GET", `/unconfirmed?clientId=${x.cli.id}`);
    assert.deepEqual([lista.status, lista.json.envios.map((i: { id: string }) => i.id)], [200, [x.s.id]]);
    assert.equal((await req("POST", `/${x.s.id}/checked`, "OWNER", {})).status, 400);
    const ok = await req("POST", `/${x.s.id}/checked`, "OWNER", { enviado: false });
    assert.deepEqual([ok.status, ok.json.resultado], [200, "naoEnviada"]);
  } finally {
    server.close();
  }
});

test("Graph: a barreira roda colada no POST e, se lançar, nada sai", { skip }, async () => {
  const x = await preparar();
  const { replyToComment } = await import("../organic/organic.graph.js");
  const real = globalThis.fetch;
  const ordem: string[] = [];
  try {
    globalThis.fetch = (async () => { ordem.push("fetch"); return new Response(JSON.stringify({ id: "1" }), { status: 200 }); }) as typeof fetch;
    await replyToComment(x.cli.id, x.c.id, "oi", { singleAttempt: true, antesDoEnvio: async () => { ordem.push("posse"); } });
    await assert.rejects(replyToComment(x.cli.id, x.c.id, "oi", { singleAttempt: true, antesDoEnvio: async () => { throw new Error("assumido"); } }), /assumido/);
    assert.deepEqual(ordem, ["posse", "fetch"]);
  } finally {
    globalThis.fetch = real;
  }
});
