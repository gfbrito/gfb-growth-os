/**
 * 6.8/3 ponta a ponta com banco, pelo app inteiro (buildApp, login por cookie): gerar, aprovar e despachar a resposta da
 * IA dentro e fora da janela de 24 h. IA (api.anthropic.com) simulada por fetch trocado; WhatsApp: gateway falso do chip
 * (texto) e sendTemplate falso da Cloud API (modelo), passados ao executor real da fila. Nenhuma chamada real sai.
 * Cobre: dentro da janela sai texto; fora dela, só dentro do modelo aprovado (nunca texto livre); sem modelo, a sugestão
 * fica "fora da janela: precisa de modelo" e não é despachada; chave desligada igual à 6.8/2; e entre aprovar e despachar:
 * SAIR (antes do claim e na fronteira, sob a trava do contato), descadastro com cancelamento da fila, janela que fecha
 * e modelo pausado ou reprovado.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/routes/aiWhatsappModelo.db.test.ts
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
const MODELO_IA = "modelo-teste-683";
const H = 3600_000;
const TPL = "resposta_ia";
// Texto fixo depois da variável: a Meta reprova modelo que começa ou termina em variável.
const COMPONENTES = [{ type: "BODY", text: "Olá! Retomando a sua mensagem: {{1}} Qualquer dúvida, é só responder." }];
const CORPO = (t: string) => `Olá! Retomando a sua mensagem: ${t} Qualquer dúvida, é só responder.`;
const CHAVES = ["AI_WHATSAPP_SUGGEST_ENABLED", "AI_CLIENT_ENABLED", "AI_CONTEXT_ENABLED", "AI_BUDGET_ENABLED", "AI_KNOWLEDGE_CONTEXT_ENABLED", "AI_SUGGESTIONS_REVIEW_ENABLED",
  "AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED", "WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED"] as const;
const OUTRAS: Record<string, string> = {
  ANTHROPIC_API_KEY: "sk-teste-nao-real",
  AI_MODEL: MODELO_IA,
  AI_MODEL_PRICES_JSON: JSON.stringify({ [MODELO_IA]: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } }),
  APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  APP_ENCRYPTION_KEY_ID: "t683",
  AI_WHATSAPP_OUTSIDE_WINDOW_TEMPLATE: TPL,
};
const DESLIGADAS = ["WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_OPTOUT_DIRECT_ENABLED", "WHATSAPP_SENDS_DISABLED", "CHAT_CURSOR_ENABLED", "WHATSAPP_CHAT_IDENTITY_ENABLED",
  "SEND_SWITCHES_ENABLED", "WHATSAPP_TEMPLATES_ENABLED", "OUTBOX_RESERVE_AFTER_CLAIM"];
/**
 * B2 da 1ª revisão: declaração dos telefones (phoneNumberId:telefone). Desde a 2ª revisão ela é IGNORADA (vale o
 * telefone verificado na Meta); o teste a preenche sempre com um telefone comum para provar que não autoriza nada.
 */
const NUMEROS = "AI_WHATSAPP_OUTSIDE_WINDOW_NUMBERS";
/** Graph falsa: Phone Number ID → corpo do GET ?fields=display_phone_number ("fora" = rede fora do ar). */
const graph = new Map<string, unknown>();
const TODAS = [...CHAVES, ...Object.keys(OUTRAS), ...DESLIGADAS, NUMEROS];
const guardado = Object.fromEntries(TODAS.map((k) => [k, process.env[k]]));
const ligar = (extra: Record<string, string | undefined> = {}) => {
  for (const k of CHAVES) process.env[k] = "1";
  for (const [k, v] of Object.entries(OUTRAS)) process.env[k] = v;
  for (const k of DESLIGADAS) delete process.env[k];
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};

const fetchReal = globalThis.fetch;
const chamadasIa: string[] = [];
const RESPOSTA = "A consulta custa R$ 200. Agende em https://loja.com.br/agenda";
const json = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api.anthropic.com/")) {
    chamadasIa.push(String(init?.body ?? ""));
    return json(200, { content: [{ type: "text", text: RESPOSTA }], usage: { input_tokens: 120, output_tokens: 30 } });
  }
  const g = /^https:\/\/graph\.facebook\.com\/v\d+\.\d+\/(\d+)\?fields=display_phone_number$/.exec(url);
  if (g) {
    const corpo = graph.get(g[1]);
    if (corpo === "fora" || corpo === undefined) throw new Error("Graph fora do ar");
    return json(200, corpo);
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
  await p.$executeRaw`DELETE FROM whatsapp_templates WHERE client_id LIKE ${like}`;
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
const chamar = async (url: string, cookie: string | null, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

type Cena = { cli: { id: string; organizationId: string }; conv: string; fone: string; conta: string; chip: string; externo: string };

/** Declaração antiga (ignorada desde a 2ª revisão): o teste a mantém comum para provar que ela não autoriza. */
function declarar(externo: string, telefone: string | null) {
  const outros = String(process.env[NUMEROS] ?? "").split(",").filter((x) => x && !x.startsWith(`${externo}:`));
  process.env[NUMEROS] = [...outros, ...(telefone ? [`${externo}:${telefone}`] : [])].join(",");
}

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
  await setAiBudget(p, { globalUsd: 1_000_000 }, { userId: "teste-6.8.3", motivo: "teste 6.8/3" });
  return p;
}

async function novoCliente(p: P, org: { id: string }) {
  const { setAiClientCap } = await import("../modules/ai/budget.store.js");
  const c: any = await f!.cliente(org); // eslint-disable-line @typescript-eslint/no-explicit-any
  await setAiClientCap(p, c.id, 100, { userId: "teste-6.8.3", motivo: "teste 6.8/3" });
  await p.knowledgeItem.create({ data: { organizationId: org.id, clientId: c.id, kind: "PRECOS", title: "Preços", content: "Consulta: R$ 200. Agenda em https://loja.com.br/agenda" } });
  return { id: c.id as string, organizationId: org.id };
}

/**
 * Conversa com mensagem do contato (janela aberta há 1 h, ou fechada há 25 h). `oficial`: o número da conversa é uma
 * conta da Cloud API conectada; `modelo`: com o modelo configurado sincronizado nela (situação na Meta à escolha).
 */
async function montar(
  p: P, cli: { id: string; organizationId: string },
  o: { fechada?: boolean; oficial?: boolean; modelo?: string | null; fone?: string; semChip?: boolean; emissor?: string | null; graphCorpo?: unknown } = {},
): Promise<Cena> {
  const n = ++seq;
  const fone = o.fone ?? `55119${String(6300000 + n)}1`;
  const conta = `${f!.prefixo}-ca-${n}`;
  const externo = `1000683${n}`;
  await p.$executeRaw`
    INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${externo}, ${cli.id}, ${cli.organizationId}, 'CLIENT', 'nenhum', 'evogo')`;
  // `semChip`: conta oficial sem instância de chip (como a entrada da Cloud grava: chip da conversa = Phone Number ID).
  const chip: any = o.semChip ? { instanceKey: externo } // eslint-disable-line @typescript-eslint/no-explicit-any
    : await f!.chip(cli, { status: "CONNECTED", organizationId: cli.organizationId, channelAccountId: conta, phone: "5511955550000" });
  declarar(externo, "5511955550000");
  // Telefone de verdade na Meta: `emissor` (padrão comum), null = Graph fora do ar, `graphCorpo` = resposta crua.
  const em = o.emissor === undefined ? "5511955550000" : o.emissor;
  graph.set(externo, o.graphCorpo !== undefined ? o.graphCorpo : em === null ? "fora" : { id: externo, display_phone_number: `+${em}` });
  const conv: any = await f!.conversa(cli, { // eslint-disable-line @typescript-eslint/no-explicit-any
    phone: fone, contactPhone: fone, contactName: "Maria Souza", chipKey: chip.instanceKey, numberId: conta,
    lastInboundAt: new Date(Date.now() - (o.fechada ? 25 : 1) * H),
  });
  await f!.mensagemChat(conv, { sender: "CONTACT", text: "Quanto custa a consulta?", createdAt: new Date(Date.now() - (o.fechada ? 25 : 1) * H) });
  if (o.oficial !== false) {
    const wa = await p.whatsAppCloudAccount.create({ data: { id: `${conta}-wa`, channelAccountId: conta, status: "CONNECTED", accessToken: `EAA${randomBytes(8).toString("hex")}` } });
    if (o.modelo !== null) {
      const { deriveParameterSpec } = await import("../modules/channels/templateParams.js");
      await p.whatsAppTemplate.create({
        data: {
          organizationId: cli.organizationId, clientId: cli.id, whatsappCloudAccountId: wa.id, name: TPL, language: "pt_BR", category: "UTILITY",
          status: o.modelo ?? "APPROVED", components: COMPONENTES, parameterSpec: deriveParameterSpec(COMPONENTES) as unknown as Prisma.InputJsonValue,
          contentHash: `h${n}`, syncedAt: new Date(),
        },
      });
    }
  }
  return { cli, conv: conv.id, fone, conta, chip: chip.instanceKey, externo };
}

const janela = (p: P, c: Cena, fechada: boolean) =>
  p.chatConversation.update({ where: { id: c.conv }, data: { lastInboundAt: new Date(Date.now() - (fechada ? 25 : 1) * H) } });
const modeloSituacao = (p: P, c: Cena, status: string) =>
  p.$executeRaw`UPDATE whatsapp_templates SET status = ${status} WHERE client_id = ${c.cli.id} AND whatsapp_cloud_account_id IN (SELECT id FROM whatsapp_cloud_accounts WHERE channel_account_id = ${c.conta})`;

async function suprimir(p: P | Prisma.TransactionClient, c: Cena) {
  const { recordSuppression } = await import("../modules/channels/suppressions.js");
  const { contactKey } = await import("../utils/phone.js");
  await recordSuppression(p, {
    channel: "whatsapp", scope: "client", clientId: c.cli.id, organizationId: c.cli.organizationId,
    contactKey: contactKey(c.fone)!, origin: "manual", sourceItemId: null,
  });
}
/** SAIR digitado pelo contato e ainda não resolvido (o portão da 6.8/1 o vê como SAIR pendente). */
async function sair(p: P, c: Cena) {
  await p.$executeRaw`
    INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, provider_at, optout_candidate, created_at, updated_at)
    VALUES ('whatsapp', ${c.conta}, ${`ext-${c.conta}`}, ${c.fone}, ${c.cli.id}, ${c.cli.organizationId}, 'CLIENT', 'message',
      ${`message:W683${Date.now()}${++seq}`}, 'recebido', now(), true, now(), now())`;
}

const filaIa = async (p: P, c: Cena) => p.whatsAppOutbox.findMany({ where: { clientId: c.cli.id, sourceType: "AI_REPLY", recipient: c.fone } });
const mensagemIa = async (p: P, c: Cena) => p.chatMessage.findFirst({ where: { conversationId: c.conv, sender: "AI" } });

type Enviados = { texto: Array<{ to: string; text: string }>; modelo: Array<{ to: string; templateName: string; components: unknown }> };
const novosEnviados = (): Enviados => ({ texto: [], modelo: [] });

/**
 * Despacha a linha pelo executor real (processOutboxRow), com o gateway do chip e a Cloud API falsos que só anotam.
 * `reconferir`: embrulha a reconferência real de antes do claim (para fazer algo acontecer entre ela e a fronteira).
 * `agora`: a hora com que o executor começa a linha (B1 da revisão: uma hora anterior à atual é o executor que esperou
 * entre o começo da linha e a fronteira; a janela e o aluguel não podem ser conferidos com ela).
 */
async function despachar(linhaId: string, env: Enviados, reconferir?: (real: () => Promise<string | null>) => Promise<string | null>, agora?: Date) {
  const p = await db();
  const ex = await import("../modules/whatsapp/outbox.executor.js");
  const { reconferirRespostaIaAntesDoClaim } = await import("../modules/ai/whatsappReply.store.js");
  const row = await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: linhaId } });
  const gw = { sendText: async (_k: string, to: string, text: string) => (env.texto.push({ to, text }), { providerMessageId: `wamid-${++seq}` }) };
  const client = await p.client.findUniqueOrThrow({ where: { id: row.clientId }, select: { organizationId: true } });
  const ctx = {
    client: async () => ({ organizationId: client.organizationId, paused: false }),
    gateway: async () => ({ ok: true, gateway: gw }),
    chip: async () => ({ ok: true, chip: null }),
  } as never;
  const deps = ex.defaultOutboxDeps();
  deps.sendAllowed = (async () => ({ ok: true })) as never;
  deps.gate.reserveSlot = (async () => ({ ok: true, nextSendAt: new Date() })) as never;
  deps.gate.recordInstanceResult = (async () => ({ quarantined: false })) as never;
  deps.gate.releaseSlot = (async () => undefined) as never;
  deps.utilityTemplate = {
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    sendTemplate: async (_acc, inp) => {
      env.modelo.push({ to: inp.to, templateName: inp.templateName, components: inp.components });
      return { ok: true, httpStatus: 200, providerMessageId: `wamid.${++seq}`, waId: inp.to, messageStatus: "accepted" };
    },
  };
  if (reconferir) deps.reconferirIa = (r, n) => reconferir(() => reconferirRespostaIaAntesDoClaim(r, n, p));
  return ex.processOutboxRow(row as never, ctx, agora ?? new Date(), deps);
}

/** Ids que o executor leria agora (findDueOutboxRows). */
async function devidas(): Promise<string[]> {
  const { findDueOutboxRows } = await import("../modules/whatsapp/outbox.executor.js");
  return (await findDueOutboxRows(new Date(), 500)).map((r: { id: string }) => r.id);
}

async function pessoas(org: { id: string }, n: number) {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const u = await f!.usuario({ role: "OWNER", clientIds: [], organizationId: org.id, extra: { passwordHash: await bcrypt.hash(SENHA, 4) } });
    out.push(u.email as string);
  }
  return out;
}

function api(url: string, cookie: string) {
  const estado = (c: Cena) => chamar(url, cookie, "GET", `/api/ai/whatsapp-replies?clientId=${c.cli.id}&conversationId=${c.conv}`);
  const gerar = (c: Cena) => chamar(url, cookie, "POST", "/api/ai/whatsapp-replies", { clientId: c.cli.id, conversationId: c.conv });
  const aprovar = (id: string, versao: string) => chamar(url, cookie, "POST", `/api/ai/suggestions/${id}/approve`, { versao });
  /** Gera (201) e devolve a pendente com a versão. */
  const pendente = async (c: Cena) => {
    const g = await gerar(c);
    assert.equal(g.status, 201, JSON.stringify(g.json));
    const e = await estado(c);
    return { id: g.json.sugestao.id as string, versao: e.json.sugestoes[0].versao as string };
  };
  return { estado, gerar, aprovar, pendente };
}

test("6.8/3 ponta a ponta: dentro da janela sai texto; fora, só dentro do modelo aprovado; sem modelo, fica marcada; chave desligada igual à 6.8/2", { skip }, async () => {
  ligar();
  const p = await preparar();
  const org = await f!.organizacao();
  const cli = await novoCliente(p, org);
  const emails = await pessoas(org, 4);
  await comServidor(async (url) => {
    const [a, b, c, d] = await Promise.all(emails.map((e) => logar(url, e)));
    const A = api(url, a);
    const B = api(url, b);
    const C = api(url, c);
    const D = api(url, d);

    // 1) Dentro da janela, número oficial com modelo: gerar, aprovar e despachar como texto, pelo chip (6.8/2).
    const dentro = await montar(p, cli);
    const e1 = await A.estado(dentro);
    assert.deepEqual([e1.json.podeSugerir, e1.json.viaModelo], [true, undefined]);
    const s1 = await A.pendente(dentro);
    const ap1 = await A.aprovar(s1.id, s1.versao);
    assert.equal(ap1.status, 200, JSON.stringify(ap1.json));
    assert.deepEqual([ap1.json.fila.estado, ap1.json.fila.modelo], ["enviando", undefined]);
    const [l1] = await filaIa(p, dentro);
    assert.deepEqual([l1.mediaType, l1.instanceKey, l1.text], [null, dentro.chip, RESPOSTA]);
    const env1 = novosEnviados();
    assert.equal(await despachar(l1.id, env1), "SENT");
    assert.deepEqual(env1, { texto: [{ to: dentro.fone, text: RESPOSTA }], modelo: [] });

    // 2) Fora da janela, com modelo adequado: gerar (o estado avisa o modelo), aprovar e despachar dentro do modelo.
    //    Nunca texto livre: o chip não é chamado.
    const fora = await montar(p, cli, { fechada: true });
    const e2 = await A.estado(fora);
    assert.deepEqual([e2.json.podeSugerir, e2.json.viaModelo], [true, { nome: TPL, idioma: "pt_BR" }]);
    const s2 = await A.pendente(fora);
    const ap2 = await A.aprovar(s2.id, s2.versao);
    assert.equal(ap2.status, 200, JSON.stringify(ap2.json));
    assert.deepEqual([ap2.json.fila.estado, ap2.json.fila.modelo], ["enviando", TPL]);
    const [l2] = await filaIa(p, fora);
    assert.deepEqual([l2.mediaType, l2.instanceKey, l2.channelAccountId, l2.recipientKind, l2.sourceId], ["TEMPLATE", null, fora.conta, "CONTACT", `ia:${s2.id}`]);
    assert.ok(l2.expiresAt.getTime() - Date.now() <= 15 * 60_000, "validade curta");
    assert.deepEqual(JSON.parse(l2.text), {
      v: 1, templateName: TPL, languageCode: "pt_BR", components: [{ type: "body", parameters: [{ type: "text", text: RESPOSTA }] }],
    });
    const m2 = await mensagemIa(p, fora);
    assert.deepEqual([m2?.text, m2?.status, m2?.aiSuggestionId, m2?.outboxId], [CORPO(RESPOSTA), "QUEUED", s2.id, l2.id]);
    const env2 = novosEnviados();
    assert.equal(await despachar(l2.id, env2), "SENT");
    assert.deepEqual(env2, { texto: [], modelo: [{ to: fora.fone, templateName: TPL, components: [{ type: "body", parameters: [{ type: "text", text: RESPOSTA }] }] }] });
    assert.equal((await mensagemIa(p, fora))?.status, "SENT");
    assert.equal((await A.estado(fora)).json.sugestoes[0].envio.estado, "enviada");
    assert.ok(!(await devidas()).includes(l2.id), "linha enviada não volta a ser lida pela fila");

    // 3) Fora da janela sem modelo adequado (não oficial, sem modelo, pausado, reprovado): não gera, nada vai à IA.
    const antes = chamadasIa.length;
    for (const [nome, o] of [["chip sem conta oficial", { oficial: false }], ["sem modelo", { modelo: null }], ["pausado", { modelo: "PAUSED" }], ["reprovado", { modelo: "REJECTED" }]] as const) {
      const cn = await montar(p, cli, { fechada: true, ...o });
      const g = await B.gerar(cn);
      assert.deepEqual([g.status, g.json.code], [409, "FORA_DA_JANELA"], nome);
      assert.match(g.json.error, /precisa de modelo/, nome);
      const e = await B.estado(cn);
      assert.deepEqual([e.json.podeSugerir, e.json.code], [false, "FORA_DA_JANELA"], nome);
    }
    assert.equal(chamadasIa.length, antes);
    // 3763 e 8640 continuam fora da IA, com modelo e tudo.
    const prot = await montar(p, cli, { fechada: true, fone: "5564992933763" });
    assert.equal((await B.gerar(prot)).json.code, "NUMERO_PROTEGIDO");
    const prot2 = await montar(p, cli, { fone: "5511912348640" });
    assert.equal((await B.gerar(prot2)).json.code, "NUMERO_PROTEGIDO");
    // B2 das revisões: o emissor protegido também, pelo telefone de verdade (Meta) da conta oficial sem chip (finais 3763
    // e 8640), dentro e fora da janela, mesmo com a declaração antiga dizendo um telefone comum.
    for (const emissor of ["5564992933763", "5511912348640"]) {
      for (const fechada of [true, false]) {
        const ce = await montar(p, cli, { fechada, semChip: true, emissor });
        const g = await D.gerar(ce);
        assert.deepEqual([g.status, g.json.code], [409, "NUMERO_PROTEGIDO"], `${emissor} ${fechada}`);
      }
    }
    // Número não verificado (falha fechada): Graph fora do ar, formato inválido (o final protegido escondido por texto),
    // outro id na resposta. O modelo não serve: "precisa de modelo".
    for (const [nome, o] of [
      ["Graph fora do ar", { emissor: null }],
      ["formato inválido", { graphCorpo: { display_phone_number: "+55 64 99293-3763 ramal 1" } }],
      ["formato longo", { graphCorpo: { display_phone_number: "1".repeat(40) } }],
      ["outro id", { graphCorpo: { id: "999999999", display_phone_number: "+5511955550000" } }],
    ] as const) {
      const cn = await montar(p, cli, { fechada: true, semChip: true, ...o });
      const cur = graph.get(cn.externo);
      if (cur && typeof cur === "object" && !("id" in cur)) graph.set(cn.externo, { id: cn.externo, ...cur });
      const gn = await D.gerar(cn);
      assert.deepEqual([gn.status, gn.json.code], [409, "FORA_DA_JANELA"], nome);
      assert.match(gn.json.error, /precisa de modelo/, nome);
    }
    assert.equal(chamadasIa.length, antes);

    // 4) Gerada dentro da janela; a janela fecha antes da aprovação e o modelo está pausado: "fora da janela: precisa de
    //    modelo", nada vai para a fila e a sugestão continua pendente (B3 da revisão). Com o modelo de volta, a mesma
    //    sugestão é aprovada e sai dentro do modelo, sem gerar outra.
    const semModelo = await montar(p, cli, { modelo: "PAUSED" });
    const s4 = await B.pendente(semModelo);
    await janela(p, semModelo, true);
    const geradas = chamadasIa.length;
    const ap4 = await B.aprovar(s4.id, s4.versao);
    assert.deepEqual([ap4.status, ap4.json.code], [409, "FORA_DA_JANELA"], JSON.stringify(ap4.json));
    assert.match(ap4.json.error, /^Fora da janela de 24 horas: precisa de modelo aprovado/);
    assert.match(ap4.json.error, /PAUSED/);
    assert.match(ap4.json.error, /continua pendente/);
    assert.equal((await p.aiSuggestion.findUniqueOrThrow({ where: { id: s4.id } })).status, "PENDING");
    assert.equal((await filaIa(p, semModelo)).length, 0, "não é despachada");
    assert.equal(await mensagemIa(p, semModelo), null);
    const e4 = await B.estado(semModelo);
    assert.deepEqual([e4.json.sugestoes[0].estado, e4.json.podeSugerir, e4.json.motivo], ["PENDING", false, (await import("../modules/ai/whatsappModelo.js")).TEXTO_SEM_MODELO]);
    await modeloSituacao(p, semModelo, "APPROVED");
    const ap4r = await B.aprovar(s4.id, s4.versao);
    assert.equal(ap4r.status, 200, JSON.stringify(ap4r.json));
    assert.deepEqual([ap4r.json.fila.estado, ap4r.json.fila.modelo], ["enviando", TPL]);
    assert.equal(chamadasIa.length, geradas, "a mesma sugestão, sem gerar outra");
    const [l4] = await filaIa(p, semModelo);
    const env4 = novosEnviados();
    assert.equal(await despachar(l4.id, env4), "SENT");
    assert.deepEqual(env4, { texto: [], modelo: [{ to: semModelo.fone, templateName: TPL, components: [{ type: "body", parameters: [{ type: "text", text: RESPOSTA }] }] }] });
    // ...e com modelo adequado, a mesma situação sai dentro do modelo.
    const comModelo = await montar(p, cli);
    const s4b = await B.pendente(comModelo);
    await janela(p, comModelo, true);
    const ap4b = await B.aprovar(s4b.id, s4b.versao);
    assert.deepEqual([ap4b.json.fila.estado, ap4b.json.fila.modelo], ["enviando", TPL]);
    assert.equal((await filaIa(p, comModelo))[0].mediaType, "TEMPLATE");

    // 5) Chave desligada: igual à 6.8/2, mesmo com modelo adequado.
    ligar({ AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED: undefined });
    const off = await montar(p, cli, { fechada: true });
    const g5 = await C.gerar(off);
    assert.deepEqual([g5.status, g5.json.code, g5.json.soModelo], [409, "FORA_DA_JANELA", true]);
    assert.match(g5.json.error, /só modelo aprovado/);
    const e5 = await C.estado(off);
    assert.deepEqual([e5.json.podeSugerir, e5.json.viaModelo], [false, undefined]);
    const off2 = await montar(p, cli);
    const s5 = await C.pendente(off2);
    await janela(p, off2, true);
    const ap5 = await C.aprovar(s5.id, s5.versao);
    assert.deepEqual([ap5.status, ap5.json.code], [409, "FORA_DA_JANELA"]);
    assert.match(ap5.json.error, /continua pendente/);
    assert.equal(await mensagemIa(p, off2), null);
    // A linha de modelo aprovada com a chave ligada não sai com ela desligada.
    const env5 = novosEnviados();
    const [l4b] = await filaIa(p, comModelo);
    assert.equal(await despachar(l4b.id, env5), "SKIPPED");
    assert.match((await p.whatsAppOutbox.findUniqueOrThrow({ where: { id: l4b.id } })).statusReason ?? "", /desligada/);
    assert.deepEqual(env5, novosEnviados());
    ligar();
  });
});

test("6.8/3 entre aprovar e despachar: SAIR, descadastro, janela que fecha e modelo pausado ou reprovado; nada sai", { skip }, async () => {
  ligar();
  const p = await preparar();
  const org = await f!.organizacao();
  const cli = await novoCliente(p, org);
  const emails = await pessoas(org, 2);
  const { contactHash } = await import("../modules/channels/suppressions.js");
  const { contactKey } = await import("../utils/phone.js");
  const { travarClienteEContato } = await import("../modules/whatsapp/travaContato.js");
  const { cancelarFilaDoContato, MOTIVO_FILA_DESCADASTRO } = await import("../modules/whatsapp/descadastroFila.js");
  await comServidor(async (url) => {
    const [a, b] = await Promise.all(emails.map((e) => logar(url, e)));
    const A = api(url, a);
    const B = api(url, b);
    /** Fora da janela, aprovada e na fila como modelo. */
    const naFilaPorModelo = async (X: ReturnType<typeof api>) => {
      const c = await montar(p, cli, { fechada: true });
      const s = await X.pendente(c);
      const ap = await X.aprovar(s.id, s.versao);
      assert.equal(ap.json.fila?.modelo, TPL, JSON.stringify(ap.json));
      const [l] = await filaIa(p, c);
      return { c, s, l };
    };
    /** Dentro da janela, aprovada e na fila como texto. */
    const naFilaPorTexto = async (X: ReturnType<typeof api>) => {
      const c = await montar(p, cli);
      const s = await X.pendente(c);
      assert.equal((await X.aprovar(s.id, s.versao)).status, 200);
      const [l] = await filaIa(p, c);
      assert.equal(l.mediaType, null);
      return { c, s, l };
    };
    const linha = (id: string) => p.whatsAppOutbox.findUniqueOrThrow({ where: { id } });

    // 1) SAIR chega depois de aprovar, antes do despacho: a reconferência de antes do claim recusa; nada sai.
    {
      const { c, l } = await naFilaPorModelo(A);
      await sair(p, c);
      const env = novosEnviados();
      assert.equal(await despachar(l.id, env), "SKIPPED");
      assert.deepEqual(env, novosEnviados());
      const r = await linha(l.id);
      assert.deepEqual([r.status, r.attempts], ["SKIPPED", 0]);
      assert.match(r.statusReason ?? "", /pediu para sair/);
      assert.equal((await mensagemIa(p, c))?.status, "SKIPPED");
    }
    // 2) SAIR chega depois da reconferência de antes do claim (ainda antes do claim; a linha passa a SENDING em seguida)
    //    e antes da fronteira: a fronteira, sob a trava do contato, vê o pedido e cancela; nada sai.
    {
      const { c, l } = await naFilaPorModelo(A);
      const env = novosEnviados();
      const r0 = await despachar(l.id, env, async (real) => {
        const m = await real();
        assert.equal(m, null, "antes do SAIR, pode");
        await sair(p, c);
        return m;
      });
      assert.equal(r0, "CANCELED");
      assert.deepEqual(env, novosEnviados());
      const r = await linha(l.id);
      assert.equal(r.status, "CANCELED");
      assert.match(r.statusReason ?? "", /pediu para sair/);
      const m = await mensagemIa(p, c);
      assert.deepEqual([m?.status, m?.statusReason], ["CANCELED", r.statusReason]);
    }
    // 3) Descadastro concorrente na fronteira (Promise.all): o descadastro segura a trava do contato; a fronteira espera,
    //    vê a supressão e cancela. Sem medir tempo: espera pela trava em pg_locks.
    {
      const { c, l } = await naFilaPorModelo(A);
      let soltar!: () => void;
      const solto = new Promise<void>((r) => { soltar = r; });
      let segurando!: () => void;
      const segura = new Promise<void>((r) => { segurando = r; });
      const env = novosEnviados();
      let descadastro!: Promise<void>;
      let pidDescadastro = -1;
      const envio = despachar(l.id, env, async (real) => {
        const m = await real();
        descadastro = p.$transaction(async (tx) => {
          pidDescadastro = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0].pid;
          await travarClienteEContato(tx, c.cli.id, contactHash("whatsapp", contactKey(c.fone)!));
          await suprimir(tx, c);
          segurando();
          await solto;
        }, { timeout: 60_000, maxWait: 60_000 });
        await segura;
        return m;
      });
      await segura;
      for (let i = 0; ; i++) {
        // Só a espera por uma trava consultiva que é do descadastro (mesma chave, segurada pelo processo dele).
        const [r] = await p.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM pg_locks w
          JOIN pg_locks g ON g.locktype = 'advisory' AND g.granted AND g.pid = ${pidDescadastro}
            AND g.classid = w.classid AND g.objid = w.objid AND g.objsubid = w.objsubid
          WHERE w.locktype = 'advisory' AND NOT w.granted AND w.pid <> ${pidDescadastro}`;
        if (r.n > 0) break;
        if (i > 5000) throw new Error("a fronteira não esperou a trava do contato");
        await new Promise((res) => setImmediate(res));
      }
      soltar();
      const [resultado] = await Promise.all([envio, descadastro]);
      assert.equal(resultado, "CANCELED");
      assert.deepEqual(env, novosEnviados());
      assert.match((await linha(l.id)).statusReason ?? "", /não receber/);
    }
    // 4) Descadastro com a linha de modelo ainda na fila: cancelarFilaDoContato a pula (é AI_REPLY); o despacho não manda.
    {
      const { c, l } = await naFilaPorModelo(B);
      const canc = await p.$transaction(async (tx) => {
        const k = contactKey(c.fone)!;
        await travarClienteEContato(tx, c.cli.id, contactHash("whatsapp", k));
        await suprimir(tx, c);
        return cancelarFilaDoContato(tx, { escopo: "client", clientId: c.cli.id, organizationId: c.cli.organizationId, telefone: c.fone, chave: k }, new Date());
      });
      assert.ok(canc.fila >= 1);
      const r = await linha(l.id);
      assert.deepEqual([r.status, r.statusReason], ["SKIPPED", MOTIVO_FILA_DESCADASTRO]);
      assert.ok(!(await devidas()).includes(l.id), "linha cancelada não é lida pela fila");
    }
    // 5) Janela fecha entre aprovar e despachar (linha de texto): não sai como texto livre; fica "precisa de modelo".
    {
      const { c, l } = await naFilaPorTexto(B);
      await janela(p, c, true);
      const env = novosEnviados();
      assert.equal(await despachar(l.id, env), "SKIPPED");
      assert.deepEqual(env, novosEnviados());
      assert.equal((await linha(l.id)).statusReason, "não enviado: fora da janela: precisa de modelo");
      assert.equal((await B.estado(c)).json.sugestoes[0].envio.estado, "precisaModelo");
    }
    // 6) A janela fecha depois da reconferência e antes da fronteira: a fronteira cancela; nada sai.
    {
      const { c, l } = await naFilaPorTexto(B);
      const env = novosEnviados();
      const r0 = await despachar(l.id, env, async (real) => {
        const m = await real();
        await janela(p, c, true);
        return m;
      });
      assert.equal(r0, "CANCELED");
      assert.deepEqual(env, novosEnviados());
      assert.equal((await linha(l.id)).statusReason, "não enviado: fora da janela: precisa de modelo");
    }
    // 7) Chave desligada e janela que fecha antes do despacho: o motivo é o da 6.8/2 (sem a marca nova), nada sai.
    {
      const { c, l } = await naFilaPorTexto(B);
      ligar({ AI_WHATSAPP_OUTSIDE_WINDOW_ENABLED: undefined });
      await janela(p, c, true);
      const env = novosEnviados();
      assert.equal(await despachar(l.id, env), "SKIPPED");
      assert.deepEqual(env, novosEnviados());
      assert.match((await linha(l.id)).statusReason ?? "", /só modelo aprovado/);
      ligar();
    }
    // 8) Modelo pausado ou reprovado depois de aprovar: não sai (a fila de modelo confere antes do claim).
    for (const situacao of ["PAUSED", "REJECTED"]) {
      const { c, l } = await naFilaPorModelo(A);
      await modeloSituacao(p, c, situacao);
      const env = novosEnviados();
      assert.equal(await despachar(l.id, env), "NOT_SENT", situacao);
      assert.deepEqual(env, novosEnviados());
      assert.match((await linha(l.id)).statusReason ?? "", new RegExp(`não aprovado.*${situacao}`));
      assert.equal((await mensagemIa(p, c))?.status, "NOT_SENT");
    }
    // 9) Modelo pausado entre a reconferência e a fronteira: a fronteira confere o modelo de novo e cancela.
    {
      const { c, l } = await naFilaPorModelo(B);
      const env = novosEnviados();
      const r0 = await despachar(l.id, env, async (real) => {
        const m = await real();
        await modeloSituacao(p, c, "PAUSED");
        return m;
      });
      assert.equal(r0, "CANCELED");
      assert.deepEqual(env, novosEnviados());
      assert.match((await linha(l.id)).statusReason ?? "", /não aprovado.*PAUSED/);
    }
    // 10) B1 da revisão: a janela fecha pela passagem do tempo entre o começo da linha e a fronteira, sem nenhuma coluna
    //     mudar. A última mensagem do contato fica 23 h 50 min 30 s atrás (fechada pela margem de 10 min); o executor
    //     começa a linha com a hora de 1 min atrás (aberta para ela) e a reconferência de antes do claim deixa passar.
    //     A fronteira confere com a hora atual, lida sob as travas: cancela; nada sai como texto livre.
    {
      const { c, l } = await naFilaPorTexto(B);
      await p.chatConversation.update({ where: { id: c.conv }, data: { lastInboundAt: new Date(Date.now() - (23 * 60 + 50) * 60_000 - 30_000) } });
      const env = novosEnviados();
      let antesDoClaim: string | null | undefined;
      const r0 = await despachar(l.id, env, async (real) => (antesDoClaim = await real()), new Date(Date.now() - 60_000));
      assert.equal(antesDoClaim, null, "com a hora do começo da linha, a janela ainda estava aberta");
      assert.equal(r0, "CANCELED");
      assert.deepEqual(env, novosEnviados());
      const r = await linha(l.id);
      assert.deepEqual([r.status, r.attempts, r.statusReason], ["CANCELED", 1, "não enviado: fora da janela: precisa de modelo"]);
      assert.equal((await mensagemIa(p, c))?.status, "CANCELED");
    }
    // 11) B1 da revisão: o aluguel da linha venceu antes da fronteira (o executor começou a linha 5 min atrás; o aluguel é
    //     de 2 min). Texto e modelo: a fronteira não marca, cancela sem envio.
    {
      const { ALUGUEL_VENCIDO } = await import("../modules/ai/whatsappReply.store.js");
      for (const nf of [naFilaPorTexto, naFilaPorModelo]) {
        const { l } = await nf(B);
        const env = novosEnviados();
        assert.equal(await despachar(l.id, env, undefined, new Date(Date.now() - 5 * 60_000)), "CANCELED", nf.name);
        assert.deepEqual(env, novosEnviados(), nf.name);
        const r = await linha(l.id);
        assert.deepEqual([r.status, r.statusReason], ["CANCELED", `não enviado: ${ALUGUEL_VENCIDO}`], nf.name);
      }
    }
    // 12) B2 das revisões: a verificação do número vence (cache esquecido) e, no despacho, a Meta diz que o telefone da
    //     conta é protegido (3763 ou 8640), ou está fora do ar. A conta não tem chip e a declaração antiga diz um telefone
    //     comum. O despacho do modelo recusa antes do claim; nada sai.
    {
      const { esquecerEmissores } = await import("../modules/ai/whatsappEmissor.js");
      for (const emissor of ["5564992933763", "5511912348640", null]) {
        const c = await montar(p, cli, { fechada: true, semChip: true });
        const s = await A.pendente(c);
        assert.equal((await A.aprovar(s.id, s.versao)).json.fila?.modelo, TPL);
        const [l] = await filaIa(p, c);
        graph.set(c.externo, emissor === null ? "fora" : { id: c.externo, display_phone_number: `+${emissor}` });
        esquecerEmissores();
        const env = novosEnviados();
        assert.equal(await despachar(l.id, env), "SKIPPED", String(emissor));
        assert.deepEqual(env, novosEnviados(), String(emissor));
        assert.match((await linha(l.id)).statusReason ?? "", emissor === null ? /não verificado/ : /protegido/, String(emissor));
      }
    }
  });
});
