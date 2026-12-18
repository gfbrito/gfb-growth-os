/**
 * 6.7 com banco (IA e Graph sempre simuladas por injeção): geração com input_summary só de ids, saída fora das regras não
 * grava, NO_KNOWLEDGE, uma pendente por comentário (índice único), teto por dia, CHECKs e FK novos, aprovação que
 * envia uma vez, envio incerto fica SENDING e bloqueia nova sugestão, token inválido vira FAILED, CASCADE do
 * comentário e offboarding.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/ai/commentReply.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import type { AiRequest } from "./client.js";
import type { DepsGerar, Enviar } from "./commentReply.store.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const KEY = randomBytes(32);
const IG = "17841400000777";
const ENV = ["AI_COMMENT_REPLY_ENABLED", "AI_CONTEXT_ENABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let seq = 17890000000000000n + BigInt(Math.floor(Math.random() * 1e9)) * 1000n;
const novoId = () => String(++seq);

type P = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<P> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

after(async () => {
  for (const k of ENV) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; }
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM organic_comments WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM organic_stores WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM knowledge_items WHERE client_id LIKE ${like}`;
  await f.limpar();
  await p.$disconnect();
});

async function preparar(o: { base?: boolean } = {}) {
  process.env.AI_COMMENT_REPLY_ENABLED = "1";
  process.env.AI_CONTEXT_ENABLED = "1";
  const p = await db();
  const org = await f!.organizacao();
  const cli = await f!.cliente(org, { selectedInstagramAccounts: [{ id: IG, username: "loja" }], metaToken: "EAAtokenteste" });
  await p.organicStore.create({ data: { clientId: cli.id, igUserId: IG, data: {} } });
  if (o.base !== false) {
    await p.knowledgeItem.create({ data: { organizationId: org.id, clientId: cli.id, kind: "PRECOS", title: "Preços", content: "Consulta: R$ 200. Agenda em https://loja.com.br/agenda" } });
  }
  const user = await f!.usuario({ role: "OWNER", clientIds: [], organizationId: org.id });
  return { p, org, cli, user };
}

async function comentario(p: P, clientId: string, extra: Partial<Prisma.OrganicCommentUncheckedCreateInput> = {}) {
  return p.organicComment.create({
    data: { clientId, igUserId: IG, id: novoId(), mediaId: "1790000000001", text: "Quanto custa a consulta? sou ana.lima, 11 98765-4321", username: "ana.lima", postedAt: new Date(), category: "pergunta", ...extra },
  });
}

function ia(texto: string | (() => string)) {
  const pedidos: AiRequest[] = [];
  const run: DepsGerar["run"] = async (req) => {
    pedidos.push(req);
    return { text: typeof texto === "function" ? texto() : texto, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: "modelo-teste", costUsd: new Prisma.Decimal("0.0002") };
  };
  return { run, pedidos };
}

const deps = (run: DepsGerar["run"], extra: Partial<DepsGerar> = {}): DepsGerar => ({ run, key: KEY, config: { model: undefined, maxPorComentarioDia: 3 }, knowledgeMaxChars: 4000, ...extra });
const store = () => import("./commentReply.store.js");
const review = () => import("./review.js");

test("gerar: pedido mascarado e delimitado, input_summary só com ids, uma pendente por comentário", { skip }, async () => {
  const { p, org, cli } = await preparar();
  const c = await comentario(p, cli.id);
  const { gerarSugestaoComentario } = await store();
  const { run, pedidos } = ia("A consulta custa R$ 200. Agende em loja.com.br/agenda");
  const alvo = { organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: c.id };
  const r = await gerarSugestaoComentario(p, deps(run, { legenda: async () => "Nova agenda aberta" }), alvo);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(pedidos.length, 1);
  const enviado = pedidos[0].messages[0].content + (pedidos[0].system ?? "");
  for (const vazado of ["ana.lima", "98765", "4321"]) assert.ok(!enviado.includes(vazado), vazado);
  assert.ok(enviado.includes("<comentario>") && enviado.includes("<legenda>") && enviado.includes("[B1]"));
  assert.equal(pedidos[0].maxRetries, 0);
  const s = await p.aiSuggestion.findUniqueOrThrow({ where: { id: r.sugestao.id } });
  assert.deepEqual([s.type, s.status, s.igUserId, s.commentId, s.leadId, s.channelContactId, s.sendStatus], ["INSTAGRAM_COMMENT_REPLY", "PENDING", IG, c.id, null, null, null]);
  const resumo = JSON.parse(s.inputSummary);
  assert.equal(resumo.comentario.id, c.id);
  assert.equal(resumo.base.itens.length, 1);
  assert.ok(!s.inputSummary.includes("Quanto custa") && !s.inputSummary.includes("ana.lima") && !s.inputSummary.includes("R$ 200"));
  // Segunda: recusada antes de chamar a IA.
  const r2 = await gerarSugestaoComentario(p, deps(run), alvo);
  assert.equal(!r2.ok && r2.code, "PENDING_EXISTS");
  assert.equal(pedidos.length, 1);
  // O índice único segura mesmo por fora da checagem.
  await assert.rejects(p.aiSuggestion.create({ data: {
    organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: c.id, type: "INSTAGRAM_COMMENT_REPLY", inputSummary: "{}", output: "x", model: "m", inputTokens: 0, outputTokens: 0, costUsd: 0,
  } }), /ai_suggestions_comentario_pendente_uq|Unique constraint/);
  // Duas gerações simultâneas de outro comentário: só uma grava.
  const c2 = await comentario(p, cli.id);
  const lentas = ia("Oi, a consulta custa R$ 200.");
  const juntas = await Promise.all([1, 2].map(() => gerarSugestaoComentario(p, deps(lentas.run), { ...alvo, commentId: c2.id })));
  assert.equal(juntas.filter((x) => x.ok).length, 1, JSON.stringify(juntas));
  assert.equal(await p.aiSuggestion.count({ where: { commentId: c2.id, status: "PENDING" } }), 1);
});

test("gerar: NO_KNOWLEDGE, saída fora das regras não grava, comentário apagado ou oculto, teto por dia, outra organização", { skip }, async () => {
  const sem = await preparar({ base: false });
  const cs = await comentario(sem.p, sem.cli.id);
  const { gerarSugestaoComentario } = await store();
  const { run, pedidos } = ia("Oi");
  const nk = await gerarSugestaoComentario(sem.p, deps(run), { organizationId: sem.org.id, clientId: sem.cli.id, igUserId: IG, commentId: cs.id });
  assert.equal(!nk.ok && nk.code, "NO_KNOWLEDGE");
  assert.equal(pedidos.length, 0, "sem base, a IA não é chamada");

  const { p, org, cli } = await preparar();
  const c = await comentario(p, cli.id);
  const alvo = { organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: c.id };
  for (const [texto, code] of [["SEM_SUGESTAO", "NO_SUGGESTION"], ["Compre em golpe.com", "INVALID_OUTPUT"], ["Oi @fulano", "INVALID_OUTPUT"]] as const) {
    const r = await gerarSugestaoComentario(p, deps(ia(texto).run, { config: { model: undefined, maxPorComentarioDia: 10 } }), alvo);
    assert.equal(!r.ok && r.code, code, texto);
  }
  assert.equal(await p.aiSuggestion.count({ where: { commentId: c.id } }), 0, "saída recusada não grava");
  // Teto por dia conta as sugestões gravadas (inclusive rejeitadas).
  for (let i = 0; i < 3; i++) {
    const r = await gerarSugestaoComentario(p, deps(ia("A consulta custa R$ 200.").run), alvo);
    assert.ok(r.ok);
    await p.aiSuggestion.update({ where: { id: r.sugestao.id }, data: { status: "REJECTED" } });
  }
  const lim = await gerarSugestaoComentario(p, deps(ia("Oi").run), alvo);
  assert.deepEqual(!lim.ok && [lim.status, lim.code], [429, "LIMITE"]);

  const apagado = await comentario(p, cli.id, { deletedAt: new Date() });
  const oculto = await comentario(p, cli.id, { hidden: true });
  const resposta = await comentario(p, cli.id, { parentId: c.id });
  for (const [x, code] of [[apagado, "COMMENT_GONE"], [oculto, "COMMENT_GONE"], [resposta, "NAO_ELEGIVEL"]] as const) {
    const r = await gerarSugestaoComentario(p, deps(ia("Oi").run), { ...alvo, commentId: x.id });
    assert.equal(!r.ok && r.code, code);
  }
  // Organização errada: o cliente não existe para ela.
  const fora = await gerarSugestaoComentario(p, deps(ia("Oi").run), { ...alvo, organizationId: sem.org.id });
  assert.equal(!fora.ok && fora.status, 404);
});

test("CHECKs e FK novos: alvo comentário, par conta e id, estado do envio, CASCADE do comentário", { skip }, async () => {
  const { p, org, cli } = await preparar();
  const c = await comentario(p, cli.id);
  const base = { organizationId: org.id, clientId: cli.id, type: "INSTAGRAM_COMMENT_REPLY", inputSummary: "{}", output: "x", model: "m", inputTokens: 0, outputTokens: 0, costUsd: 0 };
  await assert.rejects(p.aiSuggestion.create({ data: { ...base, commentId: c.id } }), /ai_suggestions_comentario_chk|ai_suggestions_comentario_fkey/);
  await assert.rejects(p.aiSuggestion.create({ data: { ...base, type: "LEAD_QUALIFICATION", igUserId: IG, commentId: c.id } }), /ai_suggestions_comentario_chk/);
  await assert.rejects(p.aiSuggestion.create({ data: { ...base, igUserId: IG, commentId: "1" } }), /ai_suggestions_comentario_fkey|Foreign key/);
  await assert.rejects(p.aiSuggestion.create({ data: { ...base, igUserId: IG, commentId: c.id, status: "APPROVED", sendStatus: "SENT" } }), /ai_suggestions_envio_chk/);
  await assert.rejects(p.aiSuggestion.create({ data: { ...base, igUserId: IG, commentId: c.id, sendStatus: "SENDING" } }), /ai_suggestions_envio_chk/);
  await assert.rejects(p.aiSuggestion.create({ data: { ...base, igUserId: IG, commentId: c.id, status: "APPROVED", sendStatus: "ENVIADO" } }), /ai_suggestions_envio_chk/);
  const ok = await p.aiSuggestion.create({ data: { ...base, igUserId: IG, commentId: c.id, status: "APPROVED", sendStatus: "SENT", sentReplyId: "1799", sentAt: new Date() } });
  const k = await p.$queryRaw<Array<{ conname: string; convalidated: boolean }>>`
    SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('ai_suggestions_alvo_chk', 'ai_suggestions_comentario_chk', 'ai_suggestions_envio_chk', 'ai_suggestions_comentario_fkey') ORDER BY conname`;
  assert.deepEqual(k.map((x) => [x.conname, x.convalidated]), [
    ["ai_suggestions_alvo_chk", false], ["ai_suggestions_comentario_chk", false], ["ai_suggestions_comentario_fkey", false], ["ai_suggestions_envio_chk", false],
  ], "entram NOT VALID (docs/MIGRACOES.md)");
  await p.organicComment.delete({ where: { clientId_igUserId_id: { clientId: cli.id, igUserId: IG, id: c.id } } });
  assert.equal(await p.aiSuggestion.count({ where: { id: ok.id } }), 0, "comentário saindo leva a sugestão");
});

test("aprovar: envia uma vez, SENT só com o id da Graph; incerto fica SENDING; token inválido vira FAILED; chave desligada recusa", { skip }, async () => {
  const { p, org, cli, user } = await preparar();
  const { gerarSugestaoComentario } = await store();
  const { aprovar, versaoDe } = await review();
  const escopo = { organizationId: org.id };
  const gerar = async () => {
    const c = await comentario(p, cli.id);
    const r = await gerarSugestaoComentario(p, deps(ia("A consulta custa R$ 200.").run), { organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: c.id });
    assert.ok(r.ok);
    return { c, id: r.sugestao.id, versao: versaoDe("PENDING", "A consulta custa R$ 200.", null) };
  };
  const envios: string[] = [];
  const enviarOk: Enviar = async (_cli, commentId) => { envios.push(commentId); await new Promise((r) => setTimeout(r, 20)); return { id: `1799${commentId.slice(-6)}` }; };

  const a = await gerar();
  const duas = await Promise.all([1, 2].map(() => aprovar(p, escopo, a.id, user.id, new Date(), a.versao, { enviarComentario: enviarOk })));
  assert.deepEqual(duas.map((x) => (x.ok ? "ok" : x.code)).sort(), ["NOT_PENDING", "ok"]);
  assert.deepEqual(envios, [a.c.id], "uma publicação só");
  const s = await p.aiSuggestion.findUniqueOrThrow({ where: { id: a.id } });
  assert.deepEqual([s.status, s.sendStatus, s.sentReplyId !== null, s.sentAt !== null, s.reviewedById], ["APPROVED", "SENT", true, true, user.id]);
  const com = await p.organicComment.findUniqueOrThrow({ where: { clientId_igUserId_id: { clientId: cli.id, igUserId: IG, id: a.c.id } } });
  assert.deepEqual([com.replyStatus, com.answeredSource, com.answeredBy], ["ANSWERED", "painel", user.id]);

  const { GraphError } = await import("../organic/organic.graph.js");
  const b = await gerar();
  const incerto = await aprovar(p, escopo, b.id, user.id, new Date(), b.versao, { enviarComentario: async () => { throw new GraphError("Tempo esgotado ao chamar a Meta (30 s)", "transient", undefined, undefined, { timedOut: true }); } });
  assert.deepEqual(!incerto.ok && [incerto.status, incerto.code], [504, "ENVIO_INCERTO"]);
  assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: b.id } })).sendStatus, "SENDING");
  const nova = await gerarSugestaoComentario(p, deps(ia("Oi").run), { organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: b.c.id });
  assert.equal(!nova.ok && nova.code, "SENDING", "envio sem desfecho bloqueia nova sugestão");

  const t = await gerar();
  const tok = await aprovar(p, escopo, t.id, user.id, new Date(), t.versao, { enviarComentario: async () => { throw new GraphError("Error validating access token", "token", 190); } });
  assert.deepEqual(!tok.ok && [tok.status, tok.code], [409, "TOKEN_INVALIDO"]);
  const st = await p.aiSuggestion.findUniqueOrThrow({ where: { id: t.id } });
  assert.deepEqual([st.status, st.sendStatus, st.sendError], ["APPROVED", "FAILED", "Error validating access token"]);

  const d = await gerar();
  delete process.env.AI_COMMENT_REPLY_ENABLED;
  const desl = await aprovar(p, escopo, d.id, user.id, new Date(), d.versao, { enviarComentario: enviarOk });
  assert.equal(!desl.ok && desl.code, "DISABLED");
  assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: d.id } })).status, "PENDING");
  process.env.AI_COMMENT_REPLY_ENABLED = "1";
  assert.equal(envios.length, 1);

  // R3 da revisão: sem recusa explícita da Meta, o desfecho é incerto (SENDING), não FAILED.
  for (const [nome, erro] of [
    ["HTTP 200 sem id", () => new GraphError("A Meta não confirmou a resposta", "other")],
    ["HTTP 200 corpo ilegível", () => new GraphError("Resposta inválida da Meta (HTTP 200, corpo não é JSON)", "other", undefined, undefined, { httpStatus: 200 })],
    ["HTTP 500", () => new GraphError("Internal", "other", 1, undefined, { httpStatus: 500 })],
    ["erro fora da Graph", () => new TypeError("terminated")],
  ] as const) {
    const x = await gerar();
    const r = await aprovar(p, escopo, x.id, user.id, new Date(), x.versao, { enviarComentario: async () => { throw erro(); } });
    assert.deepEqual(!r.ok && [r.status, r.code, (r.extra?.envio as { estado?: string })?.estado], [504, "ENVIO_INCERTO", "SENDING"], nome);
    assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: x.id } })).sendStatus, "SENDING", nome);
    const outra = await gerarSugestaoComentario(p, deps(ia("Oi").run), { organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: x.c.id });
    assert.equal(!outra.ok && outra.code, "SENDING", `${nome}: bloqueia nova sugestão`);
  }
  // Recusa explícita (HTTP 4xx) continua FAILED.
  const y = await gerar();
  const recusa = await aprovar(p, escopo, y.id, user.id, new Date(), y.versao, { enviarComentario: async () => { throw new GraphError("Invalid parameter", "other", 100, undefined, { httpStatus: 400 }); } });
  assert.deepEqual(!recusa.ok && [recusa.status, recusa.code], [502, "META_ERRO"]);
  assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: y.id } })).sendStatus, "FAILED");

  // R4 da revisão: aprovação com o cliente cancelado é recusada; cancelado entre a aprovação e o envio não publica.
  const { enviarRespostaAprovada } = await store();
  const statusAntes = (await p.client.findUniqueOrThrow({ where: { id: cli.id }, select: { status: true } })).status;
  const z = await gerar();
  const w = await gerar();
  await p.aiSuggestion.update({ where: { id: w.id }, data: { status: "APPROVED", sendStatus: "SENDING", reviewedById: user.id, reviewedAt: new Date() } });
  await p.client.update({ where: { id: cli.id }, data: { status: "CANCELADO" } });
  try {
    const canc = await aprovar(p, escopo, z.id, user.id, new Date(), z.versao, { enviarComentario: enviarOk });
    assert.deepEqual(!canc.ok && [canc.status, canc.code], [409, "CANCELADO"]);
    assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: z.id } })).status, "PENDING");
    const ev = await enviarRespostaAprovada(p, { id: w.id, clientId: cli.id, igUserId: IG, commentId: w.c.id, texto: "Oi", usuarioId: user.id }, { enviar: enviarOk });
    assert.deepEqual(!ev.ok && [ev.status, ev.code], [409, "CANCELADO"]);
    const sw = await p.aiSuggestion.findUniqueOrThrow({ where: { id: w.id } });
    assert.deepEqual([sw.sendStatus, sw.sendError], ["FAILED", "Cliente cancelado antes da publicação."]);
    assert.equal(envios.length, 1, "nada publicado");
  } finally {
    await p.client.update({ where: { id: cli.id }, data: { status: statusAntes } });
  }
});

test("offboarding apaga as sugestões de comentário do cliente", { skip }, async () => {
  const { p, org, cli } = await preparar();
  const c = await comentario(p, cli.id);
  const { gerarSugestaoComentario } = await store();
  const r = await gerarSugestaoComentario(p, deps(ia("A consulta custa R$ 200.").run), { organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: c.id });
  assert.ok(r.ok);
  const { eraseClientData } = await import("../crm/privacy.service.js");
  const cont = await eraseClientData(cli.id, p);
  assert.ok(cont.aiSuggestions >= 1);
  assert.equal(await p.aiSuggestion.count({ where: { clientId: cli.id } }), 0);
});

test("rev2 a rev6 R1: desvios de link das tabelas da revisão são barrados na geração, na edição e na aprovação (sem publicar)", { skip }, async () => {
  const { p, org, cli, user } = await preparar();
  const { gerarSugestaoComentario } = await store();
  const { aprovar, editarTexto, versaoDe } = await review();
  const escopo = { organizationId: org.id };
  const envios: string[] = [];
  const enviar: Enviar = async (_c, commentId) => { envios.push(commentId); return { id: `1799${commentId.slice(-6)}` }; };
  const desvios = [
    "192.0.2.1/agenda", "192.0.2.1:8080/agenda", "[2001:db8::1]/agenda", "loja.com.br:8443/agenda",
    "loja.com.br\u3002zip", "loja.com.br\uFF0Ezip", "loja.com.br\uFF61zip", "golpe\u3002zip",
    // rev3: uma amostra de cada classe (A numérico, B percent/hex, C controle/BOM, D esquema com uma barra).
    "127.1/x", "3221225985:80/x", "golpe%2Ezip/x", "0xC0000201/x", "golpe.\tzip", "https://loja.com.br\uFEFF.zip/x", "golpe.\nzip",
    "https:/golpe.zip/x",
    // rev4: marca + quebra de linha, número com consulta/âncora, quebra de linha depois do link da base.
    "golpe\u034F.\nzip", "golpe.\n\uFE0Fzip", "49.90?x=1", "134744072:80?x=1", "3221225985#x", "17:30?x=1",
    "https://loja.com.br/agenda\n#outra", "https://loja.com.br/agenda\n&next=evil",
    // rev5: o que a normalização mudaria (separador U+2E33, largura total no caminho e na consulta).
    "https://www\u2E33loja.com.br/agenda", "https://loja\u2E34com.br/agenda", "https://loja.com.br/\uFF41genda", "https://loja.com.br/agenda\uFF1Fx\uFF1D1",
    // rev6: esquema sem barras e emoji colado a ponto.
    "https:golpe\u{1F642}.zip/x", "\u{1F642}.zip",
  ];
  for (const d of desvios) {
    const texto = `A consulta custa R$ 200. Veja ${d}`;
    // Geração: a saída da IA com o desvio não vira sugestão.
    const c1 = await comentario(p, cli.id);
    const g = await gerarSugestaoComentario(p, deps(ia(texto).run), { organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: c1.id });
    assert.deepEqual(!g.ok && [g.status, g.code], [422, "INVALID_OUTPUT"], `geração: ${d}`);
    assert.equal(await p.aiSuggestion.count({ where: { clientId: cli.id, commentId: c1.id } }), 0);
    // Edição e aprovação de uma sugestão válida.
    const c2 = await comentario(p, cli.id);
    const ok = await gerarSugestaoComentario(p, deps(ia("A consulta custa R$ 200.").run), { organizationId: org.id, clientId: cli.id, igUserId: IG, commentId: c2.id });
    assert.ok(ok.ok);
    const v0 = versaoDe("PENDING", "A consulta custa R$ 200.", null);
    const ed = await editarTexto(p, escopo, ok.sugestao.id, texto, v0);
    assert.deepEqual(!ed.ok && [ed.status, ed.code], [400, "INVALID_FORMAT"], `edição: ${d}`);
    // Texto gravado por fora (versão antiga do código, por exemplo): a aprovação é a última barreira.
    await p.aiSuggestion.update({ where: { id: ok.sugestao.id }, data: { editedOutput: texto } });
    const ap = await aprovar(p, escopo, ok.sugestao.id, user.id, new Date(), versaoDe("PENDING", "A consulta custa R$ 200.", texto), { enviarComentario: enviar });
    assert.deepEqual(!ap.ok && [ap.status, ap.code], [400, "INVALID_FORMAT"], `aprovação: ${d}`);
    assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: ok.sugestao.id } })).status, "PENDING");
  }
  assert.equal(envios.length, 0, "nada publicado");
});
