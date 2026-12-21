/**
 * 6.8/2 com banco, pelo app inteiro (buildApp, login por cookie). IA (api.anthropic.com) simulada por um fetch trocado
 * no teste; o WhatsApp é um gateway falso passado ao executor da fila. Nenhuma chamada real sai.
 * Cobre: chave desligada, papéis, isolamento, portão (descadastro, SAIR pendente, janela, protegido; número oficial pelo portão normal),
 * geração pelo caminho real (6.2, 6.3 e 6.4), aprovação dupla concorrente (Promise.all) que põe na fila uma vez,
 * sender AI só com aprovação, descadastro concorrente com a aprovação (trava do contato), cancelamento da fila pelo
 * descadastro e a reconferência no despacho (supressão sem a chave de supressões, SAIR pendente, janela, protegido).
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/aiWhatsappReply.routes.db.test.ts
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
const MODELO = "modelo-teste-682";
const H = 3600_000;
const CHAVES = ["AI_WHATSAPP_SUGGEST_ENABLED", "AI_CLIENT_ENABLED", "AI_CONTEXT_ENABLED", "AI_BUDGET_ENABLED", "AI_KNOWLEDGE_CONTEXT_ENABLED", "AI_SUGGESTIONS_REVIEW_ENABLED"] as const;
const OUTRAS: Record<string, string> = {
  ANTHROPIC_API_KEY: "sk-teste-nao-real",
  AI_MODEL: MODELO,
  AI_MODEL_PRICES_JSON: JSON.stringify({ [MODELO]: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } }),
  APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
};
const DESLIGADAS = ["WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_OPTOUT_DIRECT_ENABLED", "WHATSAPP_SENDS_DISABLED", "CHAT_CURSOR_ENABLED", "WHATSAPP_CHAT_IDENTITY_ENABLED"];
const TODAS = [...CHAVES, ...Object.keys(OUTRAS), ...DESLIGADAS];
const guardado = Object.fromEntries(TODAS.map((k) => [k, process.env[k]]));
const ligar = (extra: Record<string, string | undefined> = {}) => {
  for (const k of CHAVES) process.env[k] = "1";
  for (const [k, v] of Object.entries(OUTRAS)) process.env[k] = v;
  for (const k of DESLIGADAS) delete process.env[k];
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};

const fetchReal = globalThis.fetch;
const chamadas = { ia: [] as string[] };
let respostaIa = "Oi! A consulta custa R$ 200. Agende em https://loja.com.br/agenda";
const json = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api.anthropic.com/")) {
    chamadas.ia.push(String(init?.body ?? ""));
    return json(200, { content: [{ type: "text", text: respostaIa }], usage: { input_tokens: 120, output_tokens: 30 } });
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
let seq = 0;

after(async () => {
  globalThis.fetch = fetchReal;
  for (const k of TODAS) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; }
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${like})`;
  await p.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ai_suggestions WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM ai_usage WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM knowledge_items WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM inbound_items WHERE client_id LIKE ${like} OR organization_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE channel_account_id LIKE ${like}`;
  await p.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${like}`;
  await p.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions DISABLE TRIGGER contact_suppressions_no_delete`);
    await tx.$executeRaw`DELETE FROM contact_suppressions WHERE organization_id LIKE ${like}`;
    await tx.$executeRawUnsafe(`ALTER TABLE contact_suppressions ENABLE TRIGGER contact_suppressions_no_delete`);
  });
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
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

type Cena = { cli: { id: string; organizationId: string }; conv: string; lead: string; fone: string; conta: string; chip: string };

async function preparar() {
  const p = await db();
  if (!(await p.organization.findUnique({ where: { id: SYS } }))) {
    await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
    sysCriada = true;
  }
  if (budgetAntes === undefined) budgetAntes = (await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: "ai.budget" } } }))?.value ?? null;
  if (runAntes === undefined) runAntes = (await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: "ai.run" } } }))?.value ?? null;
  await p.appSetting.deleteMany({ where: { organizationId: SYS, key: "ai.run" } });
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND key = 'sends.all'`;
  const { setAiBudget } = await import("../modules/ai/budget.store.js");
  await setAiBudget(p, { globalUsd: 1_000_000 }, { userId: "teste-6.8.2", motivo: "teste 6.8/2" });
  return p;
}

/** Cliente com base e teto, número ativo, chip conectado, lead, conversa com mensagem do contato há 1 h. */
async function montar(p: P, org: { id: string }, o: { fone?: string; base?: boolean; cliente?: { id: string; organizationId: string } } = {}): Promise<Cena> {
  const { setAiClientCap } = await import("../modules/ai/budget.store.js");
  const cli = o.cliente ?? await (async () => {
    const c: any = await f!.cliente(org); // eslint-disable-line @typescript-eslint/no-explicit-any
    await setAiClientCap(p, c.id, 100, { userId: "teste-6.8.2", motivo: "teste 6.8/2" });
    if (o.base !== false) {
      await p.knowledgeItem.create({ data: { organizationId: org.id, clientId: c.id, kind: "PRECOS", title: "Preços", content: "Consulta: R$ 200. Agenda em https://loja.com.br/agenda" } });
    }
    return { id: c.id as string, organizationId: org.id };
  })();
  const n = ++seq;
  // termina em 1: nunca cai nos finais protegidos
  const fone = o.fone ?? `55119${String(6100000 + n)}1`;
  const conta = `${f!.prefixo}-ca-${n}`;
  await p.$executeRaw`
    INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${`68${Date.now()}${n}`}, ${cli.id}, ${org.id}, 'CLIENT', 'nenhum', 'evogo')`;
  const chip: any = await f!.chip(cli, { status: "CONNECTED", organizationId: org.id, channelAccountId: conta, phone: "5511955550000" }); // eslint-disable-line @typescript-eslint/no-explicit-any
  const lead: any = await f!.lead(cli, { phone: `+${fone}` }); // eslint-disable-line @typescript-eslint/no-explicit-any
  const conv: any = await f!.conversa(cli, { // eslint-disable-line @typescript-eslint/no-explicit-any
    phone: fone, contactPhone: fone, contactName: "Maria Souza", chipKey: chip.instanceKey, numberId: conta, leadId: lead.id,
    lastInboundAt: new Date(Date.now() - H),
  });
  await f!.mensagemChat(conv, { sender: "AGENT", text: "Olá! Como posso ajudar?", status: "SENT", createdAt: new Date(Date.now() - 2 * H) });
  await f!.mensagemChat(conv, { sender: "CONTACT", text: "Quanto custa a consulta? Meu fone é 11 98765-4321", createdAt: new Date(Date.now() - H) });
  return { cli, conv: conv.id, lead: lead.id, fone, conta, chip: chip.instanceKey };
}

async function suprimir(p: P | Prisma.TransactionClient, c: Cena) {
  const { recordSuppression } = await import("../modules/channels/suppressions.js");
  const { contactKey } = await import("../utils/phone.js");
  await recordSuppression(p, {
    channel: "whatsapp", scope: "client", clientId: c.cli.id, organizationId: c.cli.organizationId,
    contactKey: contactKey(c.fone)!, origin: "manual", sourceItemId: null,
  });
}

async function sairPendente(p: P, c: Cena) {
  await p.$executeRaw`
    INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate, created_at, updated_at)
    VALUES ('whatsapp', ${c.conta}, ${`ext-${c.conta}`}, ${c.fone}, ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'message',
      ${`message:W682${Date.now()}${++seq}`}, 'recebido', now(), true, now(), now())`;
}

const mensagensIa = async (p: P, c: Cena) => (await p.$queryRaw<Array<{ n: number }>>`
  SELECT count(*)::int AS n FROM chat_messages WHERE conversation_id = ${c.conv} AND sender = 'AI'`)[0].n;
const filaIa = async (p: P, c: Cena) => p.whatsAppOutbox.findMany({ where: { clientId: c.cli.id, sourceType: "AI_REPLY" }, orderBy: { createdAt: "asc" } });

/** Espera até alguma sessão parar numa trava consultiva (conta voltas, sem medir tempo). */
async function esperarAlguemNaTrava(p: P) {
  for (let i = 0; i < 5000; i++) {
    const [r] = await p.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
    if (r.n > 0) return;
    await new Promise((res) => setImmediate(res));
  }
  throw new Error("ninguém ficou esperando a trava do contato");
}

/** Despacha a linha da fila pelo executor real, com um gateway falso que só anota. */
async function despachar(linhaId: string, enviados: Array<{ to: string; text: string }>) {
  const p = await db();
  const { processOutboxRow, defaultOutboxDeps } = await import("../modules/whatsapp/outbox.executor.js");
  const row = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: linhaId } });
  const gw = { sendText: async (_k: string, to: string, text: string) => (enviados.push({ to, text }), { providerMessageId: `wamid-${++seq}` }) };
  const client = await p.client.findUniqueOrThrow({ where: { id: row.clientId }, select: { organizationId: true } });
  const ctx = {
    client: async () => ({ organizationId: client.organizationId, paused: false }),
    gateway: async () => ({ ok: true, gateway: gw }),
    chip: async () => ({ ok: true, chip: null }),
  } as never;
  const deps = defaultOutboxDeps();
  deps.gate.reserveSlot = (async () => ({ ok: true, nextSendAt: new Date() })) as never;
  deps.gate.recordInstanceResult = (async () => ({ quarantined: false })) as never;
  return processOutboxRow(row as never, ctx, new Date(), deps);
}

/** Ids que o executor leria agora (findDueOutboxRows). */
async function devidas(): Promise<string[]> {
  const { findDueOutboxRows } = await import("../modules/whatsapp/outbox.executor.js");
  return (await findDueOutboxRows(new Date(), 500)).map((r: { id: string }) => r.id);
}

test("6.8/2 pelo app real: chave, papéis, isolamento, portão, geração, aprovação única e envio pela fila", { skip }, async () => {
  ligar();
  const p = await preparar();
  const org = await f!.organizacao();
  const a = await montar(p, org);
  const semBase = await montar(p, org, { base: false });
  const orgB = await f!.organizacao();
  const b = await montar(p, orgB);
  const dono = await pessoa("OWNER", { organizationId: org.id });
  // Limite de 10 pedidos de geração por minuto por pessoa: o bloco do portão usa outra pessoa da agência.
  const dono2 = await pessoa("ADMIN", { organizationId: org.id });
  const gestor = await pessoa("GESTOR", { clientIds: [a.cli.id], modules: ["whatsapp", "automacoes"] });
  const gestorSemWa = await pessoa("GESTOR", { clientIds: [a.cli.id], modules: ["automacoes"] });
  const colab = await pessoa("COLLABORATOR", { organizationId: org.id });
  const cliente = await pessoa("CLIENT", { clientIds: [a.cli.id], modules: ["whatsapp"] });
  const donoB = await pessoa("OWNER", { organizationId: orgB.id });

  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    const cD2 = await logar(url, dono2.email as string);
    const cG = await logar(url, gestor.email as string);
    const cGs = await logar(url, gestorSemWa.email as string);
    const cC = await logar(url, colab.email as string);
    const cCli = await logar(url, cliente.email as string);
    const cB = await logar(url, donoB.email as string);
    const gerar = (c: string | null, cena: Cena, conv = cena.conv) => chamar(url, c, "POST", "/api/ai/whatsapp-replies", { clientId: cena.cli.id, conversationId: conv });
    const estado = (c: string | null, cena: Cena) => chamar(url, c, "GET", `/api/ai/whatsapp-replies?clientId=${cena.cli.id}&conversationId=${cena.conv}`);
    const lista = (c: string, cena: Cena) => chamar(url, c, "GET", `/api/ai/suggestions?clientId=${cena.cli.id}`);
    const aprovar = (c: string, id: string, versao: string) => chamar(url, c, "POST", `/api/ai/suggestions/${id}/approve`, { versao });

    // Chave desligada: 404 antes do login, nada chamado.
    ligar({ AI_WHATSAPP_SUGGEST_ENABLED: undefined });
    assert.equal((await gerar(cD, a)).status, 404);
    assert.equal((await gerar(null, a)).status, 404);
    assert.equal((await estado(cD, a)).status, 404);
    ligar();
    // Login e papéis: só a agência.
    assert.equal((await gerar(null, a)).status, 401);
    assert.equal((await gerar(cC, a)).status, 403, "colaborador");
    assert.equal((await gerar(cCli, a)).status, 403, "cliente");
    assert.equal((await gerar(cGs, a)).status, 403, "gestor sem o módulo whatsapp");
    // Isolamento: outra organização, conversa de outro cliente, id inválido.
    assert.equal((await gerar(cB, a)).status, 404);
    assert.equal((await gerar(cD, b)).status, 404);
    assert.equal((await gerar(cD, a, b.conv)).json.code, "NOT_FOUND", "conversa de outra organização pelo id");
    assert.equal((await gerar(cD, a, semBase.conv)).json.code, "NOT_FOUND", "conversa de outro cliente pelo id");
    assert.equal((await gerar(cD, a, "x y")).json.code, "INVALID_BODY");
    // Chaves da IA faltando: recusa com o motivo.
    ligar({ AI_KNOWLEDGE_CONTEXT_ENABLED: undefined });
    const nr = await gerar(cD, a);
    assert.deepEqual([nr.status, nr.json.code], [409, "NOT_READY"]);
    assert.ok(typeof nr.json.error === "string" && nr.json.error.length > 0);
    ligar();
    // Sem base: recusa e o estado diz por quê.
    const nk = await gerar(cD, semBase);
    assert.deepEqual([nk.status, nk.json.code], [409, "NO_KNOWLEDGE"]);
    const eNk = await estado(cD, semBase);
    assert.deepEqual([eNk.json.podeSugerir, eNk.json.code], [false, "NO_KNOWLEDGE"]);
    assert.equal(chamadas.ia.length, 0);

    // Portão antes da IA: descadastro, SAIR pendente, janela e protegido. Nada vai à IA.
    const desc = await montar(p, org, { cliente: a.cli });
    await suprimir(p, desc);
    assert.deepEqual([(await gerar(cD2, desc)).json.code, (await estado(cD2, desc)).json.code], ["DESCADASTRADO", "DESCADASTRADO"]);
    const sair = await montar(p, org, { cliente: a.cli });
    await sairPendente(p, sair);
    assert.equal((await gerar(cD2, sair)).json.code, "SAIR_PENDENTE");
    const janela = await montar(p, org, { cliente: a.cli });
    await p.chatConversation.update({ where: { id: janela.conv }, data: { lastInboundAt: new Date(Date.now() - 25 * H) } });
    const fj = await gerar(cD2, janela);
    assert.deepEqual([fj.status, fj.json.code, fj.json.soModelo], [409, "FORA_DA_JANELA", true]);
    assert.match(fj.json.error, /24 h|24 horas|janela/i);
    const prot = await montar(p, org, { cliente: a.cli, fone: "5564992933763" });
    assert.equal((await gerar(cD2, prot)).json.code, "NUMERO_PROTEGIDO");
    const oficial = await montar(p, org, { cliente: a.cli });
    await p.whatsAppCloudAccount.create({ data: { channelAccountId: oficial.conta } });
    // Número oficial (FIX-cloud-sair no main): sem recusa própria, passa pelo portão normal; descadastrado, recusa como no chip.
    assert.equal((await estado(cD2, oficial)).json.podeSugerir, true);
    await suprimir(p, oficial);
    assert.equal((await gerar(cD2, oficial)).json.code, "DESCADASTRADO");
    assert.equal(chamadas.ia.length, 0, "o portão decide antes de chamar a IA");

    // Geração pelo caminho real (6.2, 6.3, 6.4): conversa como dado, mascarada.
    const g = await gerar(cG, a);
    assert.equal(g.status, 201, JSON.stringify(g.json));
    assert.equal(chamadas.ia.length, 1);
    const pedido = JSON.parse(chamadas.ia[0]);
    assert.equal(pedido.model, MODELO);
    assert.ok(!("tools" in pedido));
    const msg = pedido.messages[0].content as string;
    assert.ok(msg.includes("<conversa>") && msg.includes('<mensagem de="contato">'));
    assert.ok(!msg.includes("98765") && !msg.includes("Souza") && !msg.includes(a.conv), "mascarada e sem id");
    assert.ok(Number((await p.aiUsage.findFirstOrThrow({ where: { clientId: a.cli.id } })).costUsd) > 0, "custo pela 6.3");
    const sug = await p.aiSuggestion.findUniqueOrThrow({ where: { id: g.json.sugestao.id } });
    assert.deepEqual([sug.type, sug.status, sug.conversationId, sug.leadId], ["WHATSAPP_REPLY", "PENDING", a.conv, a.lead]);
    assert.ok(!/Quanto custa|98765/.test(sug.inputSummary), "input_summary sem texto da conversa");
    // Uma pendente por conversa.
    assert.equal((await gerar(cD, a)).json.code, "PENDING_EXISTS");
    assert.equal(chamadas.ia.length, 1);
    const est = await estado(cD, a);
    assert.equal(est.json.podeSugerir, true);
    assert.deepEqual([est.json.sugestoes.length, est.json.sugestoes[0].estado, est.json.sugestoes[0].envio], [1, "PENDING", null]);
    // Nada foi enviado nem gravado como mensagem sem aprovação.
    assert.equal(await mensagensIa(p, a), 0);
    assert.equal((await filaIa(p, a)).length, 0);

    // Lista da 6.11 traz a conversa; sem a chave, o tipo some e aprovar recusa.
    const item = (await lista(cD, a)).json.sugestoes.find((s: any) => s.id === g.json.sugestao.id); // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.deepEqual([item.tipo, item.conversa.id, item.conversa.nome, item.versao], ["WHATSAPP_REPLY", a.conv, "Maria Souza", est.json.sugestoes[0].versao]);
    assert.ok(!(await lista(cGs, a)).json.sugestoes?.some((s: any) => s.id === item.id), "gestor sem whatsapp não vê"); // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.ok([403, 404].includes((await aprovar(cGs, item.id, item.versao)).status), "gestor sem whatsapp não aprova");
    ligar({ AI_WHATSAPP_SUGGEST_ENABLED: undefined });
    assert.ok(!(await lista(cD, a)).json.sugestoes.some((s: any) => s.id === item.id)); // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.equal((await aprovar(cD, item.id, item.versao)).status, 409);
    ligar();
    assert.equal(await mensagensIa(p, a), 0);

    // Edição: link fora da base recusado; texto válido grava.
    const ed1 = await chamar(url, cD, "PATCH", `/api/ai/suggestions/${item.id}`, { texto: "Veja em https://outraloja.com", versao: item.versao });
    assert.deepEqual([ed1.status, ed1.json.code], [400, "INVALID_FORMAT"]);
    const textoFinal = "Olá, Maria! A consulta custa R$ 200. Agende em https://loja.com.br/agenda";
    const ed2 = await chamar(url, cD, "PATCH", `/api/ai/suggestions/${item.id}`, { texto: textoFinal, versao: item.versao });
    assert.equal(ed2.status, 200, JSON.stringify(ed2.json));

    // Aprovação dupla concorrente (dono e gestor): uma mensagem, uma linha na fila.
    const duas = await Promise.all([aprovar(cD, item.id, ed2.json.versao), aprovar(cG, item.id, ed2.json.versao)]);
    assert.deepEqual(duas.map((r) => r.status).sort(), [200, 409], JSON.stringify(duas.map((r) => r.json)));
    assert.equal(duas.find((r) => r.status === 409)!.json.code, "NOT_PENDING");
    const ok = duas.find((r) => r.status === 200)!;
    assert.deepEqual([ok.json.status, ok.json.fila.estado], ["EDITED", "enviando"]);
    assert.equal(await mensagensIa(p, a), 1);
    const fila = await filaIa(p, a);
    assert.equal(fila.length, 1);
    assert.deepEqual([fila[0].recipientKind, fila[0].sourceId, fila[0].text, fila[0].status], ["CONTACT", `ia:${item.id}`, textoFinal, "PENDING"]);
    assert.ok(fila[0].expiresAt.getTime() - Date.now() <= 15 * 60_000, "validade curta");
    const [m] = await p.$queryRaw<Array<{ text: string; ai_suggestion_id: string; approved_by_user_id: string; outbox_id: string }>>`
      SELECT text, ai_suggestion_id, approved_by_user_id, outbox_id FROM chat_messages WHERE conversation_id = ${a.conv} AND sender = 'AI'`;
    const aprovador = (await p.aiSuggestion.findUniqueOrThrow({ where: { id: item.id } })).reviewedById;
    assert.deepEqual(m, { text: textoFinal, ai_suggestion_id: item.id, approved_by_user_id: aprovador, outbox_id: fila[0].id });
    // Clicar de novo: nada.
    assert.equal((await aprovar(cD, item.id, ed2.json.versao)).json.code, "NOT_PENDING");
    assert.equal((await filaIa(p, a)).length, 1);
    // Com o envio em curso, não gera outra.
    assert.equal((await gerar(cD, a)).json.code, "SENDING");

    // Despacho real: sai uma vez, com o texto aprovado; o estado mostra enviada.
    const enviados: Array<{ to: string; text: string }> = [];
    assert.equal(await despachar(fila[0].id, enviados), "SENT");
    assert.deepEqual(enviados, [{ to: a.fone, text: textoFinal }]);
    assert.ok(!(await devidas()).includes(fila[0].id), "linha enviada não volta a ser lida pela fila");
    const est2 = await estado(cD, a);
    assert.deepEqual([est2.json.sugestoes[0].estado, est2.json.sugestoes[0].envio.estado], ["EDITED", "enviada"]);
    assert.equal((await p.chatMessage.findFirstOrThrow({ where: { conversationId: a.conv, sender: "AI" } })).status, "SENT");

    // Portão recusa na aprovação: nada gravado, a sugestão segue pendente, motivo em texto.
    respostaIa = "Oi! Atendemos de seg a sex. Agende em https://loja.com.br/agenda";
    const a2 = await montar(p, org, { cliente: a.cli });
    const g2 = await gerar(cD, a2);
    assert.equal(g2.status, 201, JSON.stringify(g2.json));
    const v2 = (await estado(cD, a2)).json.sugestoes[0].versao;
    await p.chatConversation.update({ where: { id: a2.conv }, data: { lastInboundAt: new Date(Date.now() - 25 * H) } });
    const rj = await aprovar(cD, g2.json.sugestao.id, v2);
    assert.deepEqual([rj.status, rj.json.code], [409, "FORA_DA_JANELA"]);
    assert.match(rj.json.error, /Nada foi enviado e a sugestão continua pendente/);
    assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: g2.json.sugestao.id } })).status, "PENDING");
    assert.equal(await mensagensIa(p, a2), 0);
    // Rejeitar continua pelo fluxo da 6.11.
    assert.equal((await chamar(url, cD, "POST", `/api/ai/suggestions/${g2.json.sugestao.id}/reject`, {})).status, 200);
    assert.equal(await mensagensIa(p, a2), 0);

    // Outra organização não vê nem aprova.
    assert.ok([403, 404].includes((await lista(cB, a)).status));
  });
});

test("6.8/2 descadastro: concorrente com a aprovação, cancelamento da fila e reconferência no despacho", { skip }, async () => {
  ligar();
  const p = await preparar();
  const org = await f!.organizacao();
  const base = await montar(p, org);
  const dono = await pessoa("OWNER", { organizationId: org.id });
  const { contactHash } = await import("../modules/channels/suppressions.js");
  const { contactKey } = await import("../utils/phone.js");
  const { travarClienteEContato: travar } = await import("../modules/whatsapp/travaContato.js"); // FIX-travas: cliente, depois contato
  const { cancelarFilaDoContato, MOTIVO_FILA_DESCADASTRO } = await import("../modules/whatsapp/descadastroFila.js");
  const { reconferirRespostaIa } = await import("../modules/ai/whatsappReply.store.js");

  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    const gerarPendente = async (c: Cena) => {
      const g = await chamar(url, cD, "POST", "/api/ai/whatsapp-replies", { clientId: c.cli.id, conversationId: c.conv });
      assert.equal(g.status, 201, JSON.stringify(g.json));
      const e = await chamar(url, cD, "GET", `/api/ai/whatsapp-replies?clientId=${c.cli.id}&conversationId=${c.conv}`);
      return { id: g.json.sugestao.id as string, versao: e.json.sugestoes[0].versao as string };
    };
    const aprovar = (id: string, versao: string) => chamar(url, cD, "POST", `/api/ai/suggestions/${id}/approve`, { versao });

    // 1) Promise.all: o descadastro segura a trava do contato; a aprovação espera e vê o descadastro.
    const c1 = await montar(p, org, { cliente: base.cli });
    const s1 = await gerarPendente(c1);
    let soltar!: () => void;
    const solto = new Promise<void>((r) => { soltar = r; });
    let travou!: () => void;
    const travado = new Promise<void>((r) => { travou = r; });
    const descadastro = p.$transaction(async (tx) => {
      await travar(tx, c1.cli.id, contactHash("whatsapp", contactKey(c1.fone)!));
      await suprimir(tx, c1);
      travou();
      await solto;
    }, { timeout: 60_000, maxWait: 60_000 });
    await travado;
    const aprovacao = aprovar(s1.id, s1.versao);
    await esperarAlguemNaTrava(p);
    soltar();
    const [, r1] = await Promise.all([descadastro, aprovacao]);
    assert.deepEqual([r1.status, r1.json.code], [409, "DESCADASTRADO"]);
    assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: s1.id } })).status, "PENDING");
    assert.equal(await mensagensIa(p, c1), 0);
    assert.equal((await filaIa(p, c1)).length, 0);

    // 2) Aprovada e na fila; o descadastro chega depois: cancelarFilaDoContato (FONTES_CANCELADAS) pula a linha da IA
    //    e a mensagem da conversa mostra o mesmo motivo. O despacho não manda.
    const c2 = await montar(p, org, { cliente: base.cli });
    const s2 = await gerarPendente(c2);
    assert.equal((await aprovar(s2.id, s2.versao)).status, 200);
    const [linha2] = (await filaIa(p, c2)).filter((l) => l.sourceId === `ia:${s2.id}`);
    assert.equal(linha2.status, "PENDING");
    const canc = await p.$transaction(async (tx) => cancelarFilaDoContato(tx, {
      escopo: "client", clientId: c2.cli.id, organizationId: c2.cli.organizationId, telefone: c2.fone, chave: contactKey(c2.fone)!,
    }, new Date()));
    assert.ok(canc.fila >= 1);
    const l2 = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: linha2.id } });
    assert.deepEqual([l2.status, l2.statusReason], ["SKIPPED", MOTIVO_FILA_DESCADASTRO]);
    const m2 = await p.chatMessage.findFirstOrThrow({ where: { conversationId: c2.conv, sender: "AI" } });
    assert.deepEqual([m2.status, m2.statusReason], ["SKIPPED", MOTIVO_FILA_DESCADASTRO]);
    assert.ok(!(await devidas()).includes(linha2.id), "linha cancelada não é lida pela fila");

    // 3) Reconferência no despacho, cada motivo com a linha já na fila. A supressão vale com
    //    WHATSAPP_SUPPRESSIONS_ENABLED desligada (a fila comum só lê a supressão com a chave).
    const casos: Array<[string, (c: Cena) => Promise<void>, RegExp]> = [
      ["supressão sem a chave", async (c) => { await suprimir(p, c); }, /descadastr|não receber/i],
      ["SAIR pendente", async (c) => { await sairPendente(p, c); }, /SAIR|sair/],
      ["janela fechada", async (c) => { await p.chatConversation.update({ where: { id: c.conv }, data: { lastInboundAt: new Date(Date.now() - 25 * H) } }); }, /janela|24/i],
      ["número protegido", async (c) => { await p.chatConversation.update({ where: { id: c.conv }, data: { contactPhone: "5564992933763" } }); }, /protegid/i],
    ];
    for (const [nome, estragar, motivo] of casos) {
      const c = await montar(p, org, { cliente: base.cli });
      const s = await gerarPendente(c);
      assert.equal((await aprovar(s.id, s.versao)).status, 200, nome);
      const [linha] = (await filaIa(p, c)).filter((l) => l.sourceId === `ia:${s.id}`);
      assert.equal(await reconferirRespostaIa(linha, new Date(), p), null, `${nome}: antes, pode`);
      await estragar(c);
      assert.equal(process.env.WHATSAPP_SUPPRESSIONS_ENABLED, undefined);
      const enviados: Array<{ to: string; text: string }> = [];
      assert.equal(await despachar(linha.id, enviados), "SKIPPED", nome);
      assert.equal(enviados.length, 0, nome);
      const l = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: linha.id } });
      assert.match(String(l.statusReason), motivo, `${nome}: ${l.statusReason}`);
      const m = await p.chatMessage.findFirstOrThrow({ where: { conversationId: c.conv, sender: "AI" } });
      assert.equal(m.status, "SKIPPED", nome);
      const e = await chamar(url, cD, "GET", `/api/ai/whatsapp-replies?clientId=${c.cli.id}&conversationId=${c.conv}`);
      assert.equal(e.json.sugestoes[0].envio.estado, "falhou", nome);
    }

    // 4) Linha AI_REPLY de sugestão não aprovada (gravada à mão) não sai.
    const c4 = await montar(p, org, { cliente: base.cli });
    const s4 = await gerarPendente(c4);
    const falsa = await f!.linhaFila(c4.cli, { sourceType: "AI_REPLY", sourceId: `ia:${s4.id}`, recipient: c4.fone, instanceKey: c4.chip, text: "texto de fora" });
    const env4: Array<{ to: string; text: string }> = [];
    assert.equal(await despachar((falsa as any).id, env4), "SKIPPED"); // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.equal(env4.length, 0);
  });
});

// Correções pós-revisão (B1, N1, N2, B2): cada teste falha sem a correção correspondente.
async function cenaRevisao() {
  ligar();
  const p = await preparar();
  const org = await f!.organizacao();
  const base = await montar(p, org);
  const dono = await pessoa("OWNER", { organizationId: org.id });
  return { p, org, base, dono };
}
/** Executor real com gateway falso que anota; `reserva` roda na vaga do chip (para agir com a linha já em SENDING). */
async function executar(p: P, org: { id: string }, linhaId: string, enviados: string[], reserva?: () => Promise<void>) {
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const row = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: linhaId } });
  const gw = { sendText: async (_k: string, _to: string, text: string) => (enviados.push(text), { providerMessageId: `wamid-${++seq}` }) };
  const ctx = { client: async () => ({ organizationId: org.id, paused: false }), gateway: async () => ({ ok: true, gateway: gw }), chip: async () => ({ ok: true, chip: null }) } as never;
  const deps = ex.defaultOutboxDeps();
  deps.gate.reserveSlot = (async () => { if (reserva) await reserva(); return { ok: true, nextSendAt: new Date() }; }) as never;
  deps.gate.recordInstanceResult = (async () => ({ quarantined: false })) as never;
  deps.gate.releaseSlot = (async () => undefined) as never;
  return ex.processOutboxRow(row as never, ctx, new Date(), deps);
}
/** Descadastro como o do SAIR: trava do contato, supressão e cancelamento da fila na mesma transação. */
async function cancelarSobTrava(p: P, org: { id: string }, c: Cena) {
  const { contactKey } = await import("../utils/phone.js");
  const { contactHash } = await import("../modules/channels/suppressions.js");
  const { travarClienteEContato: travar } = await import("../modules/whatsapp/travaContato.js"); // FIX-travas: cliente, depois contato
  const { cancelarFilaDoContato } = await import("../modules/whatsapp/descadastroFila.js");
  return p.$transaction(async (tx) => {
    const k = contactKey(c.fone)!;
    await travar(tx, c.cli.id, contactHash("whatsapp", k));
    await suprimir(tx, c);
    return cancelarFilaDoContato(tx, { escopo: "client", clientId: c.cli.id, organizationId: org.id, telefone: c.fone, chave: k }, new Date());
  });
}
async function aprovada(p: P, url: string, cD: string, c: Cena) {
  const g = await chamar(url, cD, "POST", "/api/ai/whatsapp-replies", { clientId: c.cli.id, conversationId: c.conv });
  assert.equal(g.status, 201, JSON.stringify(g.json));
  const e = await chamar(url, cD, "GET", `/api/ai/whatsapp-replies?clientId=${c.cli.id}&conversationId=${c.conv}`);
  assert.equal((await chamar(url, cD, "POST", `/api/ai/suggestions/${g.json.sugestao.id}/approve`, { versao: e.json.sugestoes[0].versao })).status, 200);
  return (await filaIa(p, c)).find((l) => l.sourceId === `ia:${g.json.sugestao.id}`)!;
}
const MARCA = "despachando: conferido sob a trava do contato";

/** Sessões deste banco paradas em trava atrás de `raiz`, direta ou indiretamente (pg_blocking_pids, filtrado por pid). */
async function bloqueadosPor(p: P, raiz: number): Promise<number> {
  const [r] = await p.$queryRaw<Array<{ n: number }>>`
    WITH RECURSIVE b(pid) AS (
      SELECT a.pid FROM pg_stat_activity a WHERE a.datname = current_database() AND ${raiz}::int = ANY(pg_blocking_pids(a.pid))
      UNION
      SELECT a.pid FROM pg_stat_activity a JOIN b ON b.pid = ANY(pg_blocking_pids(a.pid)) WHERE a.datname = current_database()
    ) SELECT count(*)::int AS n FROM b`;
  return r.n;
}
async function esperarBloqueados(p: P, raiz: number, n: number, ou?: () => boolean): Promise<void> {
  for (let i = 0; i < 3000; i++) {
    if (ou?.() || (await bloqueadosPor(p, raiz)) >= n) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`esperava ${n} sessões paradas atrás do pid ${raiz}`);
}
const pidDe = async (tx: { $queryRaw: P["$queryRaw"] }) => (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid;
/** Avisos de conflito e retentativa do logger global (exclusão LGPD) durante fn. */
async function comAvisosLgpd<T>(fn: (avisos: string[]) => Promise<T>): Promise<T> {
  const { logger } = await import("../utils/logger.js");
  const avisos: string[] = [];
  const warnReal = logger.warn.bind(logger);
  (logger as { warn: unknown }).warn = (o: unknown, ...r: unknown[]) => {
    const x = o as { lgpd?: string };
    if (x && x.lgpd) avisos.push(String(x.lgpd));
    return (warnReal as (...a: unknown[]) => void)(o, ...r);
  };
  try { return await fn(avisos); } finally { (logger as { warn: unknown }).warn = warnReal; }
}

test("6.8/2 B1: hold do lote (runLote + holdOutboxRest reais) não devolve a resposta da IA incerta para reenvio", { skip }, async () => {
  const { p, org, base, dono } = await cenaRevisao();
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { runLote, PRAZO_LINHA_MS } = await import("../modules/whatsapp/outboxLote.js");
  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    // A resposta foi aceita pelo WhatsApp, mas o resultado não foi gravado (SENDING, aluguel vencido, já marcada).
    // No lote seguinte, outra linha do mesmo chip estoura o prazo e o hold do lote segura as demais.
    const c1 = await montar(p, org, { cliente: base.cli });
    const l1 = await aprovada(p, url, cD, c1);
    await p.whatsAppOutbox.update({ where: { id: l1.id }, data: { status: "SENDING", attempts: 1, nextAttemptAt: new Date(Date.now() - 60_000), statusReason: MARCA } });
    const outra = await f!.linhaFila(c1.cli, { instanceKey: c1.chip, nextAttemptAt: new Date(Date.now() - 120_000) }) as { id: string };
    const linhas = await p.whatsAppOutbox.findMany({ where: { id: { in: [outra.id, l1.id] } }, orderBy: { nextAttemptAt: "asc" } });
    assert.deepEqual(linhas.map((l) => l.id), [outra.id, l1.id]);
    const enviados: string[] = [];
    let soltarLenta!: (v: string) => void;
    const lenta = new Promise<string>((r) => { soltarLenta = r; });
    const stats = await runLote(linhas as never[], {
      process: (r: { id: string }) => (r.id === outra.id ? lenta : executar(p, org, r.id, enviados)),
      holdRest: ex.holdOutboxRest,
      stop: () => false,
      // o prazo da linha estoura na hora; o do hold nunca (o hold real termina)
      deadline: (ms: number) => (ms === PRAZO_LINHA_MS ? Promise.resolve() : new Promise<void>(() => undefined)),
    } as never);
    soltarLenta("HOLD");
    assert.equal((stats as Record<string, number>).CHIP_LENTO, 1, JSON.stringify(stats));
    const depoisDoHold = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: l1.id } });
    assert.equal(depoisDoHold.status, "SENDING", "o hold do lote não devolve a resposta da IA para RETRY");
    // Mesmo que algum caminho deixe a linha em RETRY com a tentativa gasta, ela não sai de novo.
    await p.whatsAppOutbox.update({ where: { id: l1.id }, data: { status: "RETRY", attempts: 1, nextAttemptAt: new Date(Date.now() - 1000) } });
    assert.equal(await executar(p, org, l1.id, enviados), "FAILED");
    assert.match(String((await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: l1.id } })).statusReason), /^envio incerto:/);
    assert.deepEqual(enviados, [], "nada reenviado");
  });
});

test("6.8/2 N1: consentimento relido depois da vaga, logo antes do gateway; descadastro cancela AI_REPLY em SENDING antes da fronteira", { skip }, async () => {
  const { p, org, base, dono } = await cenaRevisao();
  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    process.env.OUTBOX_RESERVE_AFTER_CLAIM = "1";
    try {
      // (a) Supressão gravada depois da reconferência, com a linha já em SENDING: a fronteira cancela sem gateway.
      const c2 = await montar(p, org, { cliente: base.cli });
      const l2 = await aprovada(p, url, cD, c2);
      const enviados2: string[] = [];
      let statusNaVaga = "";
      const r2 = await executar(p, org, l2.id, enviados2, async () => {
        statusNaVaga = (await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: l2.id } })).status;
        await suprimir(p, c2);
      });
      assert.equal(statusNaVaga, "SENDING");
      assert.deepEqual(enviados2, [], "o gateway não foi chamado");
      assert.equal(r2, "CANCELED");
      assert.equal((await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: l2.id } })).status, "CANCELED");
      assert.equal((await p.chatMessage.findFirstOrThrow({ where: { conversationId: c2.conv, sender: "AI" } })).status, "CANCELED");

      // (b) Descadastro completo (cancelamento da fila) com a linha em SENDING antes da fronteira.
      const c3 = await montar(p, org, { cliente: base.cli });
      const l3 = await aprovada(p, url, cD, c3);
      const enviados3: string[] = [];
      let cancelou = -1;
      const r3 = await executar(p, org, l3.id, enviados3, async () => { cancelou = (await cancelarSobTrava(p, org, c3)).fila; });
      assert.equal(cancelou, 1, "cancelarFilaDoContato pega a AI_REPLY em SENDING sem a marca");
      assert.deepEqual(enviados3, []);
      assert.equal(r3, "CANCELED");
      assert.equal((await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: l3.id } })).status, "SKIPPED");
    } finally {
      delete process.env.OUTBOX_RESERVE_AFTER_CLAIM;
    }
    // (c) Com a marca (envio já começou), o cancelamento não mexe.
    const c4 = await montar(p, org, { cliente: base.cli });
    const l4 = await aprovada(p, url, cD, c4);
    await p.whatsAppOutbox.update({ where: { id: l4.id }, data: { status: "SENDING", attempts: 1, statusReason: MARCA } });
    assert.equal((await cancelarSobTrava(p, org, c4)).fila, 0);
    assert.equal((await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: l4.id } })).status, "SENDING");
  });
});

test("6.8/2 N2: com o cursor da caixa ligado, o descadastro marca a mensagem e a caixa a recebe pelo /changes (sem escrever na conversa)", { skip }, async () => {
  const { p, org, base, dono } = await cenaRevisao();
  const { lerMudancas, decodificar } = await import("../modules/inbox/chatCursor.js");
  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    const c5 = await montar(p, org, { cliente: base.cli });
    const l5 = await aprovada(p, url, cD, c5);
    await p.$executeRaw`UPDATE chat_messages SET updated_at = NULL, client_id = NULL WHERE outbox_id = ${l5.id}`;
    await p.$executeRaw`UPDATE chat_conversations SET updated_at = NULL WHERE id = ${c5.conv}`;
    process.env.CHAT_CURSOR_ENABLED = "1";
    try {
      const antes = await lerMudancas(c5.cli.id, null, 100); // a caixa aberta pega o cursor
      assert.equal((await cancelarSobTrava(p, org, c5)).fila, 1);
      const depois = await lerMudancas(c5.cli.id, decodificar(antes.cursor, c5.cli.id), 100);
      const vista = depois.messages.find((m) => (m as { conversationId: string }).conversationId === c5.conv) as { status: string; statusReason: string } | undefined;
      assert.ok(vista, "a caixa recebe a mensagem cancelada pelo cursor");
      assert.equal(vista!.status, "SKIPPED");
    } finally {
      delete process.env.CHAT_CURSOR_ENABLED;
    }
    const [m5] = await p.$queryRaw<Array<{ status: string; updated_at: Date | null; client_id: string | null }>>`SELECT status, updated_at, client_id FROM chat_messages WHERE outbox_id = ${l5.id}`;
    assert.equal(m5.status, "SKIPPED");
    assert.ok(m5.updated_at, "mensagem marcada para o cursor");
    assert.equal(m5.client_id, c5.cli.id, "client_id preenchido para o índice do cursor");
    const [cv5] = await p.$queryRaw<Array<{ updated_at: Date | null }>>`SELECT updated_at FROM chat_conversations WHERE id = ${c5.conv}`;
    assert.equal(cv5.updated_at, null, "a conversa não é escrita (R1: sem trava de conversa no cancelamento)");
  });
});


test("6.8/2 B2: geração concorrendo com a exclusão do titular (privacy.service real), ordem cliente, lead, conversa", { skip }, async () => {
  const { p, org, base } = await cenaRevisao();
  const { gerarSugestaoWhatsapp } = await import("../modules/ai/whatsappReply.store.js");
  const { readWhatsappReplyConfig } = await import("../modules/ai/whatsappReply.js");
  const { eraseSubject } = await import("../modules/crm/privacy.service.js");
  const runFalso = async () => ({ text: "Oi! A consulta custa R$ 200.", model: MODELO, costUsd: "0.0001", usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } });
  // Avisos da própria geração (log injetado): a retentativa da gravação aparece aqui como whatsapp_reply_conflito.
  const avisosGer: string[] = [];
  const logGer = (nivel: string, f: Record<string, unknown>) => { if (nivel !== "info") avisosGer.push(String(f.ai)); };
  const depsGerar = (extra: Record<string, unknown> = {}) => ({ run: runFalso as never, key: Buffer.from(OUTRAS.APP_ENCRYPTION_KEY, "base64"), config: readWhatsappReplyConfig(), log: logGer, ...extra });

  // (1) A exclusão já travou o lead e está parada (uma mensagem da conversa presa por outra transação); a geração
  // espera o lead sem segurar a conversa; solta a mensagem, a exclusão apaga a conversa e a geração recusa sem deadlock.
  const g2 = await montar(p, org, { cliente: base.cli });
  let soltarMsg!: () => void;
  const msgSolta = new Promise<void>((r) => { soltarMsg = r; });
  let presa!: () => void;
  const msgPresa = new Promise<void>((r) => { presa = r; });
  let pidSegura = 0;
  const segura = p.$transaction(async (tx) => {
    pidSegura = await pidDe(tx);
    await tx.$queryRaw`SELECT id FROM chat_messages WHERE conversation_id = ${g2.conv} FOR UPDATE`;
    presa();
    await msgSolta;
  }, { timeout: 60_000, maxWait: 60_000 });
  await msgPresa;
  const exc2 = eraseSubject(g2.cli.id, g2.lead, p);
  await esperarBloqueados(p, pidSegura, 1); // a exclusão, atrás da mensagem presa
  const ger2 = gerarSugestaoWhatsapp(p, depsGerar() as never, { organizationId: org.id, clientId: g2.cli.id, conversationId: g2.conv });
  await esperarBloqueados(p, pidSegura, 2); // a geração, atrás da exclusão (lead)
  soltarMsg();
  const [, re2, rg2] = await Promise.all([segura, exc2, ger2]);
  assert.ok(re2, "exclusão concluída");
  assert.ok(!rg2.ok && rg2.code === "NOT_FOUND", JSON.stringify(rg2));
  assert.equal(await p.aiSuggestion.count({ where: { conversationId: g2.conv } }), 0);
  // (2) A ordem que travava antes: a geração segura a conversa e ainda vai gravar (o INSERT espera outra transação
  // que reservou a pendente da mesma conversa); a exclusão começa, trava o lead e espera a conversa; a reserva some e a
  // gravação precisa do lead. Com a ordem antiga (conversa antes do lead) isso é um deadlock (uma das duas é abortada);
  // com a nova, a geração já tem o lead, a exclusão espera, e as duas terminam sem conflito nem retentativa.
  await comAvisosLgpd(async (avisos) => {
    const g3 = await montar(p, org, { cliente: base.cli });
    let soltarReserva!: () => void;
    const reservaSolta = new Promise<void>((r) => { soltarReserva = r; });
    let reservou!: () => void;
    const reservada = new Promise<void>((r) => { reservou = r; });
    let pidReserva = 0;
    const reserva = p.$transaction(async (tx) => {
      pidReserva = await pidDe(tx);
      await tx.aiSuggestion.create({ data: { organizationId: org.id, clientId: g3.cli.id, conversationId: g3.conv, type: "WHATSAPP_REPLY", inputSummary: "reserva", output: "reserva", model: MODELO, inputTokens: 0, outputTokens: 0, costUsd: "0", status: "PENDING" } });
      reservou();
      await reservaSolta;
      throw new Error("desfaz a reserva");
    }, { timeout: 60_000, maxWait: 60_000 }).catch((e: Error) => e.message);
    // reserva que falha antes de reservar aparece aqui, em vez de deixar o teste parado
    assert.equal(await Promise.race([reservada.then(() => "reservou"), reserva]), "reservou");
    const ger3 = gerarSugestaoWhatsapp(p, depsGerar() as never, { organizationId: org.id, clientId: g3.cli.id, conversationId: g3.conv });
    await esperarBloqueados(p, pidReserva, 1); // a geração, atrás da reserva (índice da pendente)
    const exc3 = eraseSubject(g3.cli.id, g3.lead, p);
    await esperarBloqueados(p, pidReserva, 2); // a exclusão, atrás da geração (lead)
    soltarReserva();
    const [desfeita, rg3, re3] = await Promise.all([reserva, ger3, exc3]);
    assert.equal(desfeita, "desfaz a reserva");
    assert.ok(rg3.ok, `a sugestão paga é gravada: ${JSON.stringify(rg3)}`);
    assert.ok(re3, "exclusão concluída");
    assert.deepEqual(avisos, [], "a exclusão não teve deadlock nem retentativa");
    assert.deepEqual(avisosGer, [], "a geração não teve conflito nem retentativa (log injetado)");
    assert.equal(await p.aiSuggestion.count({ where: { conversationId: g3.conv } }), 0, "a sugestão sai com o titular");
  });
  // (3) A geração já travou cliente, lead e conversa; a exclusão espera o lead; a geração termina e a exclusão leva tudo.
  const g1 = await montar(p, org, { cliente: base.cli });
  let soltarGeracao!: () => void;
  const geracaoSolta = new Promise<void>((r) => { soltarGeracao = r; });
  let travou!: () => void;
  const geracaoTravada = new Promise<void>((r) => { travou = r; });
  let pidGer = 0;
  const ger1 = gerarSugestaoWhatsapp(p, depsGerar({ aposTravas: async (tx: P) => { pidGer = await pidDe(tx); travou(); await geracaoSolta; } }) as never,
    { organizationId: org.id, clientId: g1.cli.id, conversationId: g1.conv });
  await geracaoTravada;
  const exc1 = eraseSubject(g1.cli.id, g1.lead, p);
  await esperarBloqueados(p, pidGer, 1);
  soltarGeracao();
  const [rg1, re1] = await Promise.all([ger1, exc1]);
  assert.ok(rg1.ok, JSON.stringify(rg1));
  assert.ok(re1, "exclusão concluída");
  assert.equal(await p.chatConversation.count({ where: { id: g1.conv } }), 0);
  assert.equal(await p.aiSuggestion.count({ where: { conversationId: g1.conv } }), 0, "a sugestão sai com o titular");

  // (4) Conflito de serialização ou deadlock na gravação: refaz só a gravação, sem chamar a IA de novo (a resposta paga
  // não se perde); esgotadas as tentativas, recusa com CONFLITO.
  const g4 = await montar(p, org, { cliente: base.cli });
  let chamadasIa = 0;
  let falhas = 1;
  const r4 = await gerarSugestaoWhatsapp(p, depsGerar({
    run: (async () => { chamadasIa++; return runFalso(); }) as never,
    aposTravas: async () => { if (falhas-- > 0) throw Object.assign(new Error("serialização"), { code: "P2034" }); },
  }) as never, { organizationId: org.id, clientId: g4.cli.id, conversationId: g4.conv });
  assert.ok(r4.ok, JSON.stringify(r4));
  assert.equal(chamadasIa, 1, "a IA não é chamada de novo");
  assert.deepEqual(avisosGer, ["whatsapp_reply_conflito"], "o log injetado vê a retentativa");
  assert.equal(await p.aiSuggestion.count({ where: { conversationId: g4.conv, status: "PENDING" } }), 1);
  const g5 = await montar(p, org, { cliente: base.cli });
  const r5 = await gerarSugestaoWhatsapp(p, depsGerar({
    aposTravas: async () => { throw Object.assign(new Error("deadlock"), { code: "P2034" }); },
  }) as never, { organizationId: org.id, clientId: g5.cli.id, conversationId: g5.conv });
  assert.ok(!r5.ok && r5.code === "CONFLITO", JSON.stringify(r5));
  assert.equal(await p.aiSuggestion.count({ where: { conversationId: g5.conv } }), 0);
});

test("6.8/2 R1: descadastro com o cursor ligado × exclusão do titular (eraseSubject e eraseSubjectByKey), sem aborto", { skip }, async () => {
  const { p, org, base, dono } = await cenaRevisao();
  const { contactKey } = await import("../utils/phone.js");
  const { contactHash } = await import("../modules/channels/suppressions.js");
  const { travarClienteEContato: travar } = await import("../modules/whatsapp/travaContato.js"); // FIX-travas: cliente, depois contato
  const { cancelarFilaDoContato } = await import("../modules/whatsapp/descadastroFila.js");
  const { eraseSubject, eraseSubjectByKey } = await import("../modules/crm/privacy.service.js");
  const { TRAVA_NS } = await import("../modules/inbox/chatCursor.js");
  const apagar: Array<[string, (c: Cena) => Promise<unknown>]> = [
    ["eraseSubject", (c) => eraseSubject(c.cli.id, c.lead, p)],
    ["eraseSubjectByKey", (c) => eraseSubjectByKey(c.cli.id, { channel: "whatsapp", key: c.fone }, p)],
  ];
  process.env.CHAT_CURSOR_ENABLED = "1";
  try {
    await comServidor(async (url) => {
      const cD = await logar(url, dono.email as string);
      for (const [nome, apagarTitular] of apagar) {
        // (a) A intercalação da revisão: o descadastro (D) já cancelou a fila e marcou a mensagem e está parado antes do
        // commit; a exclusão (E) trava a conversa e espera a mensagem. D não volta à conversa: termina, e E segue.
        // (b) A intercalação que fechava o ciclo com o código anterior: um leitor do cursor segura a trava exclusiva do
        // cliente; D começa o cancelamento; E trava a conversa; o leitor solta. Antes, D já tinha marcado a mensagem,
        // esperava o cursor e depois a conversa presa por E (D → C → M): deadlock. Agora D espera o cursor antes de
        // qualquer trava de linha do cancelamento, e nenhuma das duas é abortada.
        for (const caso of ["a", "b"] as const) {
          await comAvisosLgpd(async (avisos) => {
            const c = await montar(p, org, { cliente: base.cli });
            const l = await aprovada(p, url, cD, c);
            let soltarLeitor!: () => void;
            const leitorSolto = new Promise<void>((r) => { soltarLeitor = r; });
            let leitorPegou!: () => void;
            const leitorComTrava = new Promise<void>((r) => { leitorPegou = r; });
            let pidLeitor = 0;
            const leitor = caso === "b"
              ? p.$transaction(async (tx) => {
                pidLeitor = await pidDe(tx);
                await tx.$queryRaw`SELECT pg_advisory_xact_lock(${TRAVA_NS}::int, hashtext(${c.cli.id}))::text`;
                leitorPegou();
                await leitorSolto;
              }, { timeout: 60_000, maxWait: 60_000 })
              : (leitorPegou(), Promise.resolve());
            await leitorComTrava;
            let soltarD!: () => void;
            const dSolto = new Promise<void>((r) => { soltarD = r; });
            let dCancelou!: () => void;
            const dPronto = new Promise<void>((r) => { dCancelou = r; });
            let pidD = 0;
            const d = p.$transaction(async (tx) => {
              pidD = await pidDe(tx);
              const k = contactKey(c.fone)!;
              await travar(tx, c.cli.id, contactHash("whatsapp", k));
              await suprimir(tx, c);
              if (caso === "b") dCancelou();
              const r = await cancelarFilaDoContato(tx, { escopo: "client", clientId: c.cli.id, organizationId: org.id, telefone: c.fone, chave: k }, new Date());
              if (caso === "a") { dCancelou(); await dSolto; }
              return r;
            }, { timeout: 60_000, maxWait: 60_000 });
            await dPronto;
            if (caso === "b") await esperarBloqueados(p, pidLeitor, 1); // D, atrás do leitor
            let eTerminou = false;
            const e = apagarTitular(c).then((r) => { eTerminou = true; return r; });
            if (caso === "a") {
              await esperarBloqueados(p, pidD, 1); // E, atrás da mensagem que D segura
              soltarD();
            } else {
              // E termina sozinho ou para atrás de D (que está atrás do leitor); nos dois casos, solta o leitor
              await esperarBloqueados(p, pidLeitor, 2, () => eTerminou);
              soltarLeitor();
            }
            const [rd, re] = await Promise.all([d, e, leitor]);
            assert.ok(re, `${nome} (${caso}): exclusão concluída`);
            assert.deepEqual(avisos, [], `${nome} (${caso}): a exclusão não foi abortada nem refeita`);
            if (caso === "a") assert.equal(rd.fila, 1, `${nome} (a): a linha da IA foi cancelada antes da exclusão`);
            const [sup] = await p.$queryRaw<Array<{ n: number }>>`
              SELECT count(*)::int AS n FROM contact_suppressions WHERE client_id = ${c.cli.id} AND contact_hash = ${contactHash("whatsapp", contactKey(c.fone)!)}`;
            assert.equal(sup.n, 1, `${nome} (${caso}): o descadastro foi gravado (não abortado)`);
            assert.equal(await p.whatsAppOutbox.count({ where: { id: l.id } }), 0, `${nome} (${caso}): a fila do titular saiu`);
            assert.equal(await p.chatConversation.count({ where: { id: c.conv } }), 0, `${nome} (${caso}): a conversa saiu`);
          });
        }
      }
    });
  } finally {
    delete process.env.CHAT_CURSOR_ENABLED;
  }
});

test("6.8/2 R1b: duas mensagens da IA do mesmo contato em duas conversas, cancelamento × eraseSubject, sem aborto", { skip }, async () => {
  const { p, org, base, dono } = await cenaRevisao();
  const { contactKey } = await import("../utils/phone.js");
  const { contactHash } = await import("../modules/channels/suppressions.js");
  const { travarClienteEContato: travar } = await import("../modules/whatsapp/travaContato.js"); // FIX-travas: cliente, depois contato
  const { cancelarFilaDoContato } = await import("../modules/whatsapp/descadastroFila.js");
  const { eraseSubject } = await import("../modules/crm/privacy.service.js");
  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    await comAvisosLgpd(async (avisos) => {
      // Mesmo contato, duas conversas (A criada antes, B depois), cada uma com a resposta da IA aprovada e QUEUED.
      const a = await montar(p, org, { cliente: base.cli });
      const b = await montar(p, org, { cliente: base.cli, fone: a.fone });
      const la = await aprovada(p, url, cD, a);
      const lb = await aprovada(p, url, cD, b);
      // Ids escolhidos para a ordem física (conversa A primeiro) ser o inverso da ordem por id: a de A é a maior.
      const m2 = `${a.conv}-zz-ia`;
      const m1 = `${b.conv}-aa-ia`.replace(/^/, "0");
      await p.$executeRaw`UPDATE chat_messages SET id = ${m2} WHERE outbox_id = ${la.id}`;
      await p.$executeRaw`UPDATE chat_messages SET id = ${m1} WHERE outbox_id = ${lb.id}`;
      assert.ok(m1 < m2);
      // X segura a menor (m1). D (descadastro) trava em ordem de id: para em m1. E (exclusão) entra depois.
      // Antes, o DELETE de E pegava m2 (conversa A, primeira na varredura) e parava em m1; solto X, D pegava m1 e
      // esperava m2: deadlock. Agora E também trava em ordem de id e espera atrás de D.
      let soltarX!: () => void;
      const xSolto = new Promise<void>((r) => { soltarX = r; });
      let xPegou!: () => void;
      const xComTrava = new Promise<void>((r) => { xPegou = r; });
      let pidX = 0;
      const x = p.$transaction(async (tx) => {
        pidX = await pidDe(tx);
        await tx.$queryRaw`SELECT id FROM chat_messages WHERE id = ${m1} FOR UPDATE`;
        xPegou();
        await xSolto;
      }, { timeout: 60_000, maxWait: 60_000 });
      await xComTrava;
      const k = contactKey(a.fone)!;
      const d = p.$transaction(async (tx) => {
        await travar(tx, a.cli.id, contactHash("whatsapp", k));
        await suprimir(tx, a);
        return cancelarFilaDoContato(tx, { escopo: "client", clientId: a.cli.id, organizationId: org.id, telefone: a.fone, chave: k }, new Date());
      }, { timeout: 60_000, maxWait: 60_000 });
      await esperarBloqueados(p, pidX, 1); // D, atrás de X em m1
      const e = eraseSubject(a.cli.id, a.lead, p);
      await esperarBloqueados(p, pidX, 2); // E, atrás de X (ou de D)
      soltarX();
      const [, rd, re] = await Promise.all([x, d, e]);
      assert.equal(rd.fila, 2, "o descadastro cancelou as duas respostas da IA");
      assert.ok(re, "exclusão concluída");
      assert.deepEqual(avisos, [], "a exclusão não foi abortada nem refeita");
      const [sup] = await p.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM contact_suppressions WHERE client_id = ${a.cli.id} AND contact_hash = ${contactHash("whatsapp", k)}`;
      assert.equal(sup.n, 1, "o descadastro foi gravado (não abortado)");
      assert.equal(await p.chatMessage.count({ where: { id: { in: [m1, m2] } } }), 0, "as duas mensagens saíram com o titular");
    });
  });
});

test("6.8/2 rev5: descadastro de organização (sem barreira do cliente) × offboarding, duas mensagens da IA, sem aborto", { skip }, async () => {
  const { p, org, base, dono } = await cenaRevisao();
  const { contactKey } = await import("../utils/phone.js");
  const { contactHash, recordSuppression } = await import("../modules/channels/suppressions.js");
  const { travar } = await import("../modules/whatsapp/descadastroConfirmacao.js");
  const { cancelarFilaDoContato } = await import("../modules/whatsapp/descadastroFila.js");
  const { eraseClientData } = await import("../modules/crm/privacy.service.js");
  await comServidor(async (url) => {
    const cD = await logar(url, dono.email as string);
    await comAvisosLgpd(async (avisos) => {
      // Mesmo contato, duas conversas do mesmo cliente (A criada antes), cada uma com a resposta da IA aprovada e QUEUED.
      const a = await montar(p, org, { cliente: base.cli });
      const b = await montar(p, org, { cliente: base.cli, fone: a.fone });
      const la = await aprovada(p, url, cD, a);
      const lb = await aprovada(p, url, cD, b);
      // Ordem física (A primeiro) inversa da ordem por id: a mensagem de A é a maior.
      const m2 = `${a.conv}-zz-ia`;
      const m1 = `0${b.conv}-aa-ia`;
      await p.$executeRaw`UPDATE chat_messages SET id = ${m2} WHERE outbox_id = ${la.id}`;
      await p.$executeRaw`UPDATE chat_messages SET id = ${m1} WHERE outbox_id = ${lb.id}`;
      assert.ok(m1 < m2);
      // X segura M1. D (descadastro MASTER: só a trava org:, supressão sem cliente) para em M1 na ordem por id.
      // O (offboarding: cliente FOR UPDATE, conversas, mensagens) entra depois. Com o DELETE em lote sem ordem, O
      // pegava M2 e esperava M1; solto X, D pegava M1 e esperava M2: deadlock. Agora O trava em ordem de id.
      let soltarX!: () => void;
      const xSolto = new Promise<void>((r) => { soltarX = r; });
      let xPegou!: () => void;
      const xComTrava = new Promise<void>((r) => { xPegou = r; });
      let pidX = 0;
      const x = p.$transaction(async (tx) => {
        pidX = await pidDe(tx);
        await tx.$queryRaw`SELECT id FROM chat_messages WHERE id = ${m1} FOR UPDATE`;
        xPegou();
        await xSolto;
      }, { timeout: 60_000, maxWait: 60_000 });
      await xComTrava;
      const k = contactKey(a.fone)!;
      const hash = contactHash("whatsapp", k);
      const d = p.$transaction(async (tx) => {
        await travar(tx, `org:${org.id}`, hash);
        await recordSuppression(tx, {
          channel: "whatsapp", scope: "organization", clientId: null, organizationId: org.id,
          contactKey: k, origin: "manual", sourceItemId: null,
        });
        return cancelarFilaDoContato(tx, { escopo: "organization", clientId: null, organizationId: org.id, telefone: a.fone, chave: k }, new Date());
      }, { timeout: 60_000, maxWait: 60_000 });
      await esperarBloqueados(p, pidX, 1); // D, atrás de X em M1
      const o = eraseClientData(a.cli.id, p);
      await esperarBloqueados(p, pidX, 2); // O, atrás de X (ou de D)
      soltarX();
      const [, rd, ro] = await Promise.all([x, d, o]);
      assert.equal(rd.fila, 2, "o descadastro de organização cancelou as duas respostas da IA");
      assert.ok(ro, "offboarding concluído");
      assert.deepEqual(avisos, [], "o offboarding não foi abortado nem refeito");
      const [sup] = await p.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM contact_suppressions WHERE organization_id = ${org.id} AND client_id IS NULL AND contact_hash = ${hash}`;
      assert.equal(sup.n, 1, "o descadastro foi gravado (não abortado)");
      assert.equal(await p.chatMessage.count({ where: { id: { in: [m1, m2] } } }), 0, "as duas mensagens saíram no offboarding");
    });
  });
});
