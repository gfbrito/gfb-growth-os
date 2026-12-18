/**
 * 6.7 com banco, pelo app inteiro (buildApp, login por cookie). IA (api.anthropic.com) e Graph (graph.facebook.com)
 * simuladas por um fetch trocado no teste; nenhuma chamada real sai. Cobre: chave desligada, papéis, isolamento por
 * organização e por cliente liberado, NO_KNOWLEDGE, geração pelo caminho real (6.2, 6.3 e 6.4), lista da 6.11 com o
 * comentário, aprovação dupla concorrente (Promise.all) que publica uma vez, erro da Graph sem reenvio, comentário já
 * respondido (aviso e confirmação), comentário apagado e edição validada.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/aiCommentReply.routes.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import type { Prisma } from "@prisma/client";
import { assertTestDatabase } from "../test/dbGuard.js";
import { novaFabrica } from "../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SENHA = "Senha-de-teste-123";
const SYS = "_system";
const IG = "17841400000888";
const MODELO = "modelo-teste-67";
const CHAVES = ["AI_COMMENT_REPLY_ENABLED", "AI_CLIENT_ENABLED", "AI_CONTEXT_ENABLED", "AI_BUDGET_ENABLED", "AI_KNOWLEDGE_CONTEXT_ENABLED", "AI_SUGGESTIONS_REVIEW_ENABLED"] as const;
const OUTRAS: Record<string, string> = {
  ANTHROPIC_API_KEY: "sk-teste-nao-real",
  AI_MODEL: MODELO,
  AI_MODEL_PRICES_JSON: JSON.stringify({ [MODELO]: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } }),
  APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
};
const TODAS = [...CHAVES, ...Object.keys(OUTRAS)];
const guardado = Object.fromEntries(TODAS.map((k) => [k, process.env[k]]));
const ligar = (extra: Record<string, string | undefined> = {}) => {
  for (const k of CHAVES) process.env[k] = "1";
  for (const [k, v] of Object.entries(OUTRAS)) process.env[k] = v;
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};
let seq = 17895000000000000n + BigInt(Math.floor(Math.random() * 1e9)) * 1000n;
const novoId = () => String(++seq);

// Fetch simulado: IA e Graph respondem daqui; o resto (o próprio servidor de teste) segue o fetch real.
const fetchReal = globalThis.fetch;
const chamadas = { ia: [] as string[], graph: [] as Array<{ url: string; corpo: string }> };
let respostaIa = "A consulta custa R$ 200. Agende em loja.com.br/agenda";
let respostaGraph: () => { status: number; corpo: unknown } = () => ({ status: 200, corpo: { id: `1799${Date.now()}` } });
const json = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api.anthropic.com/")) {
    chamadas.ia.push(String(init?.body ?? ""));
    return json(200, { content: [{ type: "text", text: respostaIa }], usage: { input_tokens: 120, output_tokens: 30 } });
  }
  if (url.startsWith("https://graph.facebook.com/")) {
    chamadas.graph.push({ url, corpo: String(init?.body ?? "") });
    // Atraso curto para as duas aprovações simultâneas se sobreporem de verdade.
    await new Promise((r) => setTimeout(r, 30));
    const r = respostaGraph();
    return json(r.status, r.corpo);
  }
  if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return fetchReal(input, init);
  throw new Error(`rede fora do teste: ${url}`);
}) as typeof fetch;

type P = (typeof import("../services/db.js"))["prisma"];
async function db(): Promise<P> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../services/db.js")).prisma;
}
let sysCriada = false;
let budgetAntes: unknown;
let runAntes: unknown;

after(async () => {
  globalThis.fetch = fetchReal;
  for (const k of TODAS) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; }
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ai_usage WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM organic_comments WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM organic_stores WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM knowledge_items WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND (key LIKE ${`ai.budget.client:${like}`} OR key LIKE ${`ai.paused.client:${like}`} OR key LIKE ${`ai.possivel:${like}`} OR key LIKE ${`ai.alerta.naocabe:${like}`} OR key LIKE ${`ai.alerta%${like}`} OR (key LIKE 'ai.reserva:%' AND value->>'clientId' LIKE ${like}))`;
  for (const [key, v] of [["ai.budget", budgetAntes], ["ai.run", runAntes]] as const) {
    if (v === null) await p.appSetting.deleteMany({ where: { organizationId: SYS, key } });
    else if (v !== undefined) await p.appSetting.update({ where: { organizationId_key: { organizationId: SYS, key } }, data: { value: v as Prisma.InputJsonValue } });
  }
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

async function comServidor(fn: (url: string) => Promise<void>): Promise<void> {
  const { buildApp } = await import("../app.js");
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try { await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }); }
}
async function logar(url: string, email: string): Promise<string> {
  const r = await fetch(`${url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: SENHA }) });
  assert.equal(r.status, 200, `login ${email}`);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}
async function pessoa(role: string, o: { clientIds?: string[]; organizationId?: string; modules?: string[] }) {
  return f!.usuario({ role, clientIds: o.clientIds ?? [], modules: o.modules, organizationId: o.organizationId, extra: { passwordHash: await bcrypt.hash(SENHA, 4) } });
}
const chamar = async (url: string, cookie: string | null, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
};

async function preparar() {
  const p = await db();
  if (!(await p.organization.findUnique({ where: { id: SYS } }))) {
    await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
    sysCriada = true;
  }
  // Guarda o estado de antes só na primeira preparação (a segunda já veria o valor gravado pelo teste anterior).
  if (budgetAntes === undefined) budgetAntes = (await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: "ai.budget" } } }))?.value ?? null;
  if (runAntes === undefined) runAntes = (await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: "ai.run" } } }))?.value ?? null;
  await p.appSetting.deleteMany({ where: { organizationId: SYS, key: "ai.run" } });
  const { setAiBudget, setAiClientCap } = await import("../modules/ai/budget.store.js");
  const quem = { userId: "teste-6.7", motivo: "teste 6.7" };
  await setAiBudget(p, { globalUsd: 1_000_000 }, quem);
  const novoCliente = async (org: { id: string }, base: boolean) => {
    const cli: any = await f!.cliente(org, { selectedInstagramAccounts: [{ id: IG, username: "loja" }], metaToken: "EAAtokendoteste67" });
    await p.organicStore.create({ data: { clientId: cli.id, igUserId: IG, data: {} } });
    await setAiClientCap(p, cli.id, 100, quem);
    if (base) await p.knowledgeItem.create({ data: { organizationId: org.id, clientId: cli.id, kind: "PRECOS", title: "Preços", content: "Consulta: R$ 200. Agenda em https://loja.com.br/agenda" } });
    return cli;
  };
  const org = await f!.organizacao();
  const cliA = await novoCliente(org, true);
  const cliSemBase = await novoCliente(org, false);
  const cliB = await novoCliente(await f!.organizacao(), true);
  return { p, org, cliA, cliSemBase, cliB };
}

const comentario = async (p: P, clientId: string, extra: Partial<Prisma.OrganicCommentUncheckedCreateInput> = {}) =>
  p.organicComment.create({ data: { clientId, igUserId: IG, id: novoId(), mediaId: "1790000000002", text: "Quanto custa? Me chama no 11 98765-4321", username: "pessoa.publico", postedAt: new Date(), category: "pergunta", ...extra } });

test("6.7 pelo app real: chave, papéis, isolamento, geração, aprovação única, erro da Graph, já respondido, apagado", { skip }, async () => {
  const { p, org, cliA, cliSemBase, cliB } = await preparar();
  const dono = await pessoa("OWNER", { organizationId: org.id });
  const gestor = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["organic", "automacoes"] });
  const gestorSemOrganico = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["automacoes"] });
  const colab = await pessoa("COLLABORATOR", { organizationId: org.id });
  const donoB = await pessoa("OWNER", { organizationId: cliB.organizationId });
  const c1 = await comentario(p, cliA.id);
  const cB = await comentario(p, cliB.id);

  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    const cG = await logar(url, gestor.email as string);
    const cGs = await logar(url, gestorSemOrganico.email as string);
    const cC = await logar(url, colab.email as string);
    const cB2 = await logar(url, donoB.email as string);
    const gerar = (c: string | null, clientId: string, commentId: string) => chamar(url, c, "POST", "/api/ai/comment-replies", { clientId, ig: IG, commentId });
    const estado = (c: string | null, clientId: string, commentId: string) => chamar(url, c, "GET", `/api/ai/comment-replies?clientId=${clientId}&ig=${IG}&commentId=${commentId}`);
    const lista = (c: string, clientId: string) => chamar(url, c, "GET", `/api/ai/suggestions?clientId=${clientId}`);
    const aprovar = (c: string, id: string, versao: string, extra: object = {}) => chamar(url, c, "POST", `/api/ai/suggestions/${id}/approve`, { versao, ...extra });

    // Chave desligada: 404 antes do login, nada chamado.
    ligar({ AI_COMMENT_REPLY_ENABLED: undefined });
    assert.equal((await gerar(cD, cliA.id, c1.id)).status, 404);
    assert.equal((await gerar(null, cliA.id, c1.id)).status, 404);
    assert.equal((await estado(cD, cliA.id, c1.id)).status, 404);
    ligar();
    // Login e papéis.
    assert.equal((await gerar(null, cliA.id, c1.id)).status, 401);
    assert.equal((await gerar(cC, cliA.id, c1.id)).status, 403, "colaborador");
    assert.equal((await gerar(cGs, cliA.id, c1.id)).status, 403, "gestor sem o módulo do Orgânico");
    // Isolamento: outra organização e cliente fora do gestor.
    assert.equal((await gerar(cB2, cliA.id, c1.id)).status, 404);
    assert.equal((await gerar(cD, cliB.id, cB.id)).status, 404);
    assert.ok([403, 404].includes((await gerar(cG, cliSemBase.id, c1.id)).status), "cliente que o gestor não tem");
    assert.equal((await gerar(cD, cliA.id, cB.id)).json.code, "NOT_FOUND", "comentário de outro cliente pelo id");
    assert.equal((await gerar(cD, cliA.id, "abc")).json.code, "INVALID_BODY");
    // Pré-requisito faltando: recusa com a lista.
    ligar({ AI_KNOWLEDGE_CONTEXT_ENABLED: undefined });
    const nr = await gerar(cD, cliA.id, c1.id);
    assert.deepEqual([nr.status, nr.json.code, nr.json.faltando], [409, "NOT_READY", ["AI_KNOWLEDGE_CONTEXT_ENABLED"]]);
    ligar();
    // Sem base: NO_KNOWLEDGE, estado visível, IA não chamada.
    const cs = await comentario(p, cliSemBase.id);
    const nk = await gerar(cD, cliSemBase.id, cs.id);
    assert.deepEqual([nk.status, nk.json.code], [409, "NO_KNOWLEDGE"]);
    assert.equal((await estado(cD, cliSemBase.id, cs.id)).json.semBase, true);
    assert.equal(chamadas.ia.length, 0);

    // Geração pelo caminho real (cliente 6.2 com teto 6.3 e montador 6.4).
    const g = await gerar(cG, cliA.id, c1.id);
    assert.equal(g.status, 201, JSON.stringify(g.json));
    assert.equal(chamadas.ia.length, 1);
    const pedido = JSON.parse(chamadas.ia[0]);
    assert.equal(pedido.model, MODELO);
    assert.ok(!("tools" in pedido), "sem ferramentas");
    const msg = pedido.messages[0].content as string;
    assert.ok(msg.includes("<comentario>") && !msg.includes("pessoa.publico") && !msg.includes("98765"));
    const uso = await p.aiUsage.findFirstOrThrow({ where: { clientId: cliA.id } });
    assert.ok(Number(uso.costUsd) > 0, "custo pela 6.3");
    assert.equal((await gerar(cD, cliA.id, c1.id)).json.code, "PENDING_EXISTS");
    const est = await estado(cD, cliA.id, c1.id);
    assert.deepEqual([est.json.semBase, est.json.sugestoes.length, est.json.sugestoes[0].estado], [false, 1, "PENDING"]);

    // Lista da 6.11 traz o comentário; com a chave desligada o tipo some.
    const l = await lista(cD, cliA.id);
    const item = l.json.sugestoes.find((s: any) => s.id === g.json.sugestao.id);
    assert.deepEqual([item.tipo, item.comentario.id, item.comentario.jaRespondido, item.comentario.apagado], ["INSTAGRAM_COMMENT_REPLY", c1.id, false, false]);
    ligar({ AI_COMMENT_REPLY_ENABLED: undefined });
    assert.ok(!(await lista(cD, cliA.id)).json.sugestoes.some((s: any) => s.id === item.id));
    assert.equal((await aprovar(cD, item.id, item.versao)).json.code, "DISABLED");
    ligar();
    assert.equal(chamadas.graph.length, 0);

    // Edição: link fora da base recusado; texto válido grava.
    const ed1 = await chamar(url, cD, "PATCH", `/api/ai/suggestions/${item.id}`, { texto: "Veja em outraloja.com", versao: item.versao });
    assert.deepEqual([ed1.status, ed1.json.code], [400, "INVALID_FORMAT"]);
    const ed2 = await chamar(url, cD, "PATCH", `/api/ai/suggestions/${item.id}`, { texto: "Oi! A consulta custa R$ 200. Agende em loja.com.br/agenda", versao: item.versao });
    assert.equal(ed2.status, 200, JSON.stringify(ed2.json));

    // Aprovação dupla concorrente (dono e gestor): publica uma vez só.
    const duas = await Promise.all([aprovar(cD, item.id, ed2.json.versao), aprovar(cG, item.id, ed2.json.versao)]);
    assert.deepEqual(duas.map((r) => r.status).sort(), [200, 409], JSON.stringify(duas.map((r) => r.json)));
    const ok = duas.find((r) => r.status === 200)!;
    assert.deepEqual([ok.json.status, ok.json.envio.estado], ["EDITED", "SENT"]);
    assert.equal(duas.find((r) => r.status === 409)!.json.code, "NOT_PENDING");
    assert.equal(chamadas.graph.length, 1);
    assert.ok(chamadas.graph[0].url.includes(`/${c1.id}/replies`));
    assert.ok(new URLSearchParams(chamadas.graph[0].corpo).get("message")?.startsWith("Oi! A consulta"));
    const s1 = await p.aiSuggestion.findUniqueOrThrow({ where: { id: item.id } });
    assert.deepEqual([s1.status, s1.sendStatus, s1.sentReplyId === ok.json.envio.respostaId], ["EDITED", "SENT", true]);
    assert.equal((await p.organicComment.findUniqueOrThrow({ where: { clientId_igUserId_id: { clientId: cliA.id, igUserId: IG, id: c1.id } } })).answeredSource, "painel");
    // Clicar de novo depois: nada sai.
    assert.equal((await aprovar(cD, item.id, ed2.json.versao)).json.code, "NOT_PENDING");
    assert.equal(chamadas.graph.length, 1);

    // Erro da Graph: aparece como erro, FAILED, sem reenvio.
    const c2 = await comentario(p, cliA.id);
    const g2 = await gerar(cD, cliA.id, c2.id);
    const v2 = (await lista(cD, cliA.id)).json.sugestoes.find((s: any) => s.id === g2.json.sugestao.id).versao;
    respostaGraph = () => ({ status: 400, corpo: { error: { message: "Invalid parameter", code: 100 } } });
    const falhou = await aprovar(cD, g2.json.sugestao.id, v2);
    assert.deepEqual([falhou.status, falhou.json.code, falhou.json.envio.estado], [502, "META_ERRO", "FAILED"]);
    assert.equal(chamadas.graph.length, 2, "uma tentativa só");
    const s2 = await p.aiSuggestion.findUniqueOrThrow({ where: { id: g2.json.sugestao.id } });
    assert.deepEqual([s2.status, s2.sendStatus, s2.sendError], ["APPROVED", "FAILED", "Invalid parameter"]);
    assert.equal((await aprovar(cD, g2.json.sugestao.id, v2)).json.code, "NOT_PENDING");
    assert.equal(chamadas.graph.length, 2);
    assert.equal((await estado(cD, cliA.id, c2.id)).json.sugestoes[0].erroEnvio, "Invalid parameter");
    respostaGraph = () => ({ status: 200, corpo: { id: `1799${Date.now()}` } });

    // Já respondido pela página: avisa antes; com a confirmação, publica.
    const c3 = await comentario(p, cliA.id, { replyStatus: "ANSWERED", answeredSource: "meta", answeredAt: new Date() });
    const g3 = await gerar(cD, cliA.id, c3.id);
    const it3 = (await lista(cD, cliA.id)).json.sugestoes.find((s: any) => s.id === g3.json.sugestao.id);
    assert.deepEqual([it3.comentario.jaRespondido, it3.comentario.respondidoPor], [true, "meta"]);
    const aviso = await aprovar(cD, it3.id, it3.versao);
    assert.deepEqual([aviso.status, aviso.json.code, aviso.json.respondidoPor], [409, "ALREADY_ANSWERED", "meta"]);
    assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: it3.id } })).status, "PENDING");
    assert.equal(chamadas.graph.length, 2);
    const conf = await aprovar(cD, it3.id, it3.versao, { confirmarJaRespondido: true });
    assert.deepEqual([conf.status, conf.json.envio?.estado], [200, "SENT"]);
    assert.equal(chamadas.graph.length, 3);

    // Comentário apagado depois da sugestão: não responde.
    const c4 = await comentario(p, cliA.id);
    const g4 = await gerar(cD, cliA.id, c4.id);
    const it4 = (await lista(cD, cliA.id)).json.sugestoes.find((s: any) => s.id === g4.json.sugestao.id);
    await p.organicComment.update({ where: { clientId_igUserId_id: { clientId: cliA.id, igUserId: IG, id: c4.id } }, data: { deletedAt: new Date() } });
    const apag = await aprovar(cD, it4.id, it4.versao);
    assert.deepEqual([apag.status, apag.json.code], [409, "COMMENT_GONE"]);
    assert.equal(chamadas.graph.length, 3);
    assert.equal((await gerar(cD, cliA.id, c4.id)).json.code, "COMMENT_GONE");
    // Rejeitar continua pelo fluxo da 6.11.
    assert.equal((await chamar(url, cD, "POST", `/api/ai/suggestions/${it4.id}/reject`, {})).status, 200);

    // Outra organização não vê nem aprova.
    assert.ok([403, 404].includes((await aprovar(cB2, it4.id, it4.versao)).status));
    assert.ok([403, 404].includes((await lista(cB2, cliA.id)).status));
  });
});

test("correções da revisão: módulos no cliente da sugestão (R2), Graph sem confirmação fica incerta (R3), cliente cancelado (R4)", { skip }, async () => {
  const { p, org, cliA, cliSemBase: cliB } = await preparar();
  // B também precisa de base para gerar.
  await p.knowledgeItem.create({ data: { organizationId: org.id, clientId: cliB.id, kind: "PRECOS", title: "Preços", content: "Consulta: R$ 200. Agenda em https://loja.com.br/agenda" } });
  const dono = await pessoa("OWNER", { organizationId: org.id });
  // Gestor misto: Automações só em A; Orgânico (inteiro) só em B.
  const misto = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["automacoes"] });
  await p.clientMember.create({ data: { id: `${f!.prefixo}-cm-misto-b`, clientId: cliB.id, userId: misto.id, modules: ["organic"] } });
  // Gestor com Automações e só a aba Visão geral do Orgânico em A.
  const soVisao = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["automacoes", "organic:visao_geral"] });
  // Gestor com Automações e a aba Comentários em A: pode tudo do comentário.
  const comAba = await pessoa("GESTOR", { clientIds: [cliA.id], modules: ["automacoes", "organic:comentarios"] });

  await comServidor(async (url) => {
    ligar();
    const cD = await logar(url, dono.email as string);
    const cM = await logar(url, misto.email as string);
    const cV = await logar(url, soVisao.email as string);
    const cA = await logar(url, comAba.email as string);
    const gerar = (c: string, clientId: string, commentId: string) => chamar(url, c, "POST", "/api/ai/comment-replies", { clientId, ig: IG, commentId });
    const lista = (c: string, clientId: string) => chamar(url, c, "GET", `/api/ai/suggestions?clientId=${clientId}`);
    const pendente = async (clientId: string, id: string) => (await lista(cD, clientId)).json.sugestoes.find((s: any) => s.id === id);
    const graphAntes = () => chamadas.graph.length;

    // R2: sugestão de B aprovada com o cliente A no pedido é recusada no cliente real (B). O clientResourceGuard já
    // respondia 404 (resolve o cliente pela sugestão); o `pode` da revisão repete a regra dentro da transação.
    const cb = await comentario(p, cliB.id);
    const gb = await gerar(cD, cliB.id, cb.id);
    assert.equal(gb.status, 201, JSON.stringify(gb.json));
    const sb = await pendente(cliB.id, gb.json.sugestao.id);
    const n0 = graphAntes();
    for (const corpo of [{ versao: sb.versao, clientId: cliA.id }, { versao: sb.versao }]) {
      const r = await chamar(url, cM, "POST", `/api/ai/suggestions/${sb.id}/approve`, corpo);
      assert.ok([403, 404].includes(r.status), JSON.stringify({ corpo, r: r.json }));
    }
    const ed = await chamar(url, cM, "PATCH", `/api/ai/suggestions/${sb.id}`, { texto: "Oi", versao: sb.versao, clientId: cliA.id });
    assert.ok([403, 404].includes(ed.status));
    assert.ok([403, 404].includes((await chamar(url, cM, "POST", `/api/ai/suggestions/${sb.id}/reject`, { clientId: cliA.id })).status));
    assert.equal(graphAntes(), n0, "nada publicado");
    assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: sb.id } })).status, "PENDING");

    // R2: Automações sem a aba Comentários: não gera, não vê o comentário na lista, não aprova.
    const ca = await comentario(p, cliA.id);
    assert.deepEqual([(await gerar(cV, cliA.id, ca.id)).status, (await gerar(cV, cliA.id, ca.id)).json.code], [403, "TAB_DENIED"]);
    const ga = await gerar(cA, cliA.id, ca.id);
    assert.equal(ga.status, 201, "com a aba Comentários gera");
    const sa = await pendente(cliA.id, ga.json.sugestao.id);
    assert.ok(!(await lista(cV, cliA.id)).json.sugestoes.some((s: any) => s.id === sa.id), "sem a aba, a sugestão de comentário some da lista");
    const nV = graphAntes();
    const apV = await chamar(url, cV, "POST", `/api/ai/suggestions/${sa.id}/approve`, { versao: sa.versao });
    assert.deepEqual([apV.status, apV.json.code], [403, "MODULE_DENIED"], "sem a aba Comentários não aprova (antes da revisão, publicava)");
    assert.equal((await chamar(url, cV, "PATCH", `/api/ai/suggestions/${sa.id}`, { texto: "Oi", versao: sa.versao })).status, 403);
    assert.equal((await chamar(url, cV, "POST", `/api/ai/suggestions/${sa.id}/reject`, {})).status, 403);
    assert.equal(graphAntes(), nV);
    assert.ok((await lista(cA, cliA.id)).json.sugestoes.some((s: any) => s.id === sa.id));

    // R3: HTTP 200 sem id e 200 com corpo ilegível ficam SENDING (incerto), sem reenvio, e bloqueiam nova sugestão.
    for (const [nome, resposta] of [["200 sem id", { status: 200, corpo: {} }], ["200 com corpo ilegível", { status: 200, corpo: "nao-json" }]] as const) {
      const c = await comentario(p, cliA.id);
      const g = await gerar(cD, cliA.id, c.id);
      const s = await pendente(cliA.id, g.json.sugestao.id);
      respostaGraph = () => resposta as { status: number; corpo: unknown };
      const n = graphAntes();
      const r = await chamar(url, cA, "POST", `/api/ai/suggestions/${s.id}/approve`, { versao: s.versao });
      respostaGraph = () => ({ status: 200, corpo: { id: `1799${Date.now()}` } });
      assert.deepEqual([r.status, r.json.code, r.json.envio?.estado], [504, "ENVIO_INCERTO", "SENDING"], nome);
      assert.ok(!/não publicada/.test(r.json.error), `${nome}: incerto não afirma que não saiu`);
      assert.equal(graphAntes(), n + 1, `${nome}: uma tentativa`);
      const linha = await p.aiSuggestion.findUniqueOrThrow({ where: { id: s.id } });
      assert.deepEqual([linha.status, linha.sendStatus], ["APPROVED", "SENDING"], nome);
      assert.equal((await gerar(cD, cliA.id, c.id)).json.code, "SENDING", `${nome}: nova sugestão bloqueada`);
    }

    // R4: sugestão pendente e cliente cancelado depois (PUT genérico mantém o token): não aprova nem publica.
    const cc = await comentario(p, cliA.id);
    const gc = await gerar(cD, cliA.id, cc.id);
    const sc = await pendente(cliA.id, gc.json.sugestao.id);
    await p.client.update({ where: { id: cliA.id }, data: { status: "CANCELADO" } });
    const n4 = graphAntes();
    const r4 = await chamar(url, cD, "POST", `/api/ai/suggestions/${sc.id}/approve`, { versao: sc.versao });
    assert.deepEqual([r4.status, r4.json.code], [409, "CANCELADO"]);
    assert.equal(graphAntes(), n4);
    assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: sc.id } })).status, "PENDING");
  });
});
