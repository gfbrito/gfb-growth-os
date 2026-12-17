/**
 * 2.1c (absorve a 2.4): situação, notas internas e tempo da primeira resposta (CONVERSATION_SITUATION_ENABLED).
 * Sem ALLOW_DB_TESTS=1 pula.
 *   cd backend && ALLOW_DB_TESTS=1 node --import tsx --test src/modules/inbox/situacao.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = novaFabrica();
const ENV = ["CONVERSATION_SITUATION_ENABLED", "CONVERSATION_ASSIGN_ENABLED", "CHAT_CURSOR_ENABLED", "INBOX_SSE_ENABLED", "WHATSAPP_INBOUND_CYCLE_ENABLED", "WHATSAPP_CHAT_IDENTITY_ENABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const contas: string[] = [];
let n = 0;

afterEach(() => {
  for (const k of ENV) {
    if (guardado[k] === undefined) delete process.env[k];
    else process.env[k] = guardado[k];
  }
});

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  const pre = `${f.prefixo}%`;
  await prisma.$executeRaw`DELETE FROM inbound_items WHERE external_account_id = ANY(${contas})`;
  await prisma.$executeRaw`DELETE FROM whatsapp_outbox WHERE client_id LIKE ${pre}`;
  await prisma.$executeRaw`DELETE FROM chat_conversation_notes WHERE client_id LIKE ${pre}`;
  await prisma.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${pre})`;
  await prisma.$executeRaw`DELETE FROM chat_conversations WHERE client_id LIKE ${pre}`;
  await prisma.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
  await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${pre}`;
  await prisma.appSetting.deleteMany({ where: { organizationId: { startsWith: f.prefixo } } });
  await f.limpar();
  await prisma.$disconnect();
});

type Pessoa = { id: string; organizationId: string; role: string; access: Record<string, string[]> | null; clientId?: string };

function quem(u: { id: string }, organizationId: string, role: string, access: Record<string, string[]> | null = null): Pessoa {
  const clientId = access ? Object.keys(access)[0] : undefined;
  return { id: u.id, organizationId, role, access, ...(clientId ? { clientId } : {}) };
}

function resposta() {
  const out: { status: number; json: any } = { status: 200, json: undefined };
  const res: any = {
    status(c: number) { out.status = c; return res; },
    json(j: unknown) { out.json = j; return res; },
  };
  return { out, res };
}

type Acao = "situacao" | "listar" | "nota";
async function chamar(acao: Acao, convId: string, user: Pessoa, body: Record<string, unknown> = {}) {
  const m = await import("./situacao.js");
  const { out, res } = resposta();
  const fn = { situacao: m.mudarSituacao, listar: m.listarNotas, nota: m.criarNota }[acao];
  await fn({ params: { id: convId }, body, query: {}, user } as any, res);
  return out;
}

async function metrica(user: Pessoa, query: Record<string, string>) {
  const { tempoResposta } = await import("./situacao.js");
  const { out, res } = resposta();
  await tempoResposta({ params: {}, body: {}, query, user } as any, res);
  return out;
}

async function assumir(convId: string, user: Pessoa) {
  const { assumirConversa } = await import("./responsavel.js");
  const { out, res } = resposta();
  await assumirConversa({ params: { id: convId }, body: {}, user } as any, res);
  return out;
}

async function enviar(convId: string, user: Pessoa, text = "Oi") {
  const { sendChatMessage } = await import("../whatsapp/whatsapp.controller.js");
  const { out, res } = resposta();
  await sendChatMessage({ body: { conversationId: convId, text }, user } as any, res);
  return out;
}

/** Organização, cliente, conta do número, chip ligado à conta, gateway e usuários. */
async function cenario() {
  const { prisma } = await import("../../services/db.js");
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const ext = `78${Date.now()}${++n}`;
  contas.push(ext);
  const conta = `${f.prefixo}-ca-${n}`;
  await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${conta}, 'whatsapp', ${ext}, ${cli.id}, ${org.id}, 'CLIENT', 'nenhum', 'evogo')`;
  const chip = await f.chip(cli, { status: "CONNECTED", organizationId: org.id, channelAccountId: conta });
  await prisma.appSetting.create({
    data: { organizationId: org.id, key: "whatsapp.gateway", value: { provider: "evolution", url: "http://127.0.0.1:1", token: "t-teste" } },
  });
  const conv = await f.conversa(cli, { chipKey: chip.instanceKey });
  const ana = await f.usuario({ role: "COLLABORATOR", clientIds: [cli.id], modules: ["whatsapp"] });
  const bia = await f.usuario({ role: "COLLABORATOR", clientIds: [cli.id], modules: ["whatsapp"] });
  const semWa = await f.usuario({ role: "COLLABORATOR", clientIds: [cli.id], modules: ["crm"] });
  const admin = await f.usuario({ role: "ADMIN", clientIds: [], organizationId: org.id });
  const cli2 = await f.cliente(org);
  const deOutroCliente = await f.usuario({ role: "COLLABORATOR", clientIds: [cli2.id], modules: ["whatsapp"] });
  const org2 = await f.organizacao();
  const adminOutraOrg = await f.usuario({ role: "ADMIN", clientIds: [], organizationId: org2.id });
  const acc = { [cli.id]: ["whatsapp"] };
  return {
    prisma, org, cli, cli2, conv, conta, ext, chip,
    ana: quem(ana, org.id, "COLLABORATOR", acc),
    bia: quem(bia, org.id, "COLLABORATOR", acc),
    semWa: quem(semWa, org.id, "COLLABORATOR", { [cli.id]: ["crm"] }),
    admin: quem(admin, org.id, "ADMIN", null),
    deOutroCliente: quem(deOutroCliente, org.id, "COLLABORATOR", { [cli2.id]: ["whatsapp"] }),
    adminOutraOrg: quem(adminOutraOrg, org2.id, "ADMIN", null),
    nomeAna: ana.name as string,
  };
}
type Cen = Awaited<ReturnType<typeof cenario>>;

async function itemEntrada(c: Pick<Cen, "prisma" | "conta" | "ext" | "cli" | "org">, at: Date, kind = "message", sender = "5511977776666"): Promise<string> {
  const pid = `3EB1${Date.now()}${++n}`;
  const [r] = await c.prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, provider_at)
    VALUES ('whatsapp', ${c.conta}, ${c.ext}, ${sender}, ${c.cli.id}, ${c.org.id}, 'CLIENT', ${kind},
      ${`${kind}:${pid}`}, 'recebido', ${at})
    RETURNING id`;
  return r.id.toString();
}

async function marcos(convId: string) {
  const { prisma } = await import("../../services/db.js");
  return prisma.chatConversation.findUniqueOrThrow({ where: { id: convId }, select: { situation: true, firstInboundAt: true, firstResponseAt: true, updatedAt: true } });
}

test("chave desligada: rotas 404, nada grava, entrada e envio não marcam nada", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  delete process.env.CONVERSATION_SITUATION_ENABLED;
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  const c = await cenario();
  assert.equal((await chamar("situacao", c.conv.id, c.ana, { situation: "RESOLVED" })).status, 404);
  assert.equal((await chamar("nota", c.conv.id, c.ana, { text: "x" })).status, 404);
  assert.equal((await chamar("listar", c.conv.id, c.ana)).status, 404);
  assert.equal((await metrica(c.ana, { clientId: c.cli.id })).status, 404);
  assert.equal(await c.prisma.chatConversationNote.count({ where: { clientId: c.cli.id } }), 0);

  const { processarEntrada } = await import("../whatsapp/entradaMensagem.js");
  const r = await processarEntrada({ id: await itemEntrada(c, new Date(Date.now() - 60_000)) });
  assert.equal(r.resultado, "feito");
  assert.equal((await enviar(r.conversationId!, c.ana)).status, 202);
  const m = await marcos(r.conversationId!);
  assert.deepEqual([m.situation, m.firstInboundAt, m.firstResponseAt], [null, null, null]);
});

test("situação: muda, repetir não regrava, inválida 400", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  const c = await cenario();
  const r1 = await chamar("situacao", c.conv.id, c.ana, { situation: "PENDING" });
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.json.conversation, { id: c.conv.id, situation: "PENDING" });
  assert.equal((await marcos(c.conv.id)).situation, "PENDING");
  for (const cursor of ["0", "1"]) {
    process.env.CHAT_CURSOR_ENABLED = cursor;
    const antes = (await marcos(c.conv.id)).updatedAt?.getTime() ?? null;
    assert.equal((await chamar("situacao", c.conv.id, c.ana, { situation: "PENDING" })).status, 200);
    assert.equal((await marcos(c.conv.id)).updatedAt?.getTime() ?? null, antes, `cursor=${cursor}: regravou`);
  }
  const bad = await chamar("situacao", c.conv.id, c.ana, { situation: "FECHADA" });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.code, "PEDIDO_INVALIDO");
  assert.equal((await chamar("situacao", c.conv.id, c.ana, { situation: "RESOLVED" })).status, 200);
  assert.equal((await marcos(c.conv.id)).situation, "RESOLVED");
});

test("situação respeita o responsável: outro atendente 403, responsável e ADMIN mudam; responsável desligado não trava", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const c = await cenario();
  assert.equal((await assumir(c.conv.id, c.ana)).status, 200);
  const r = await chamar("situacao", c.conv.id, c.bia, { situation: "RESOLVED" });
  assert.equal(r.status, 403);
  assert.equal(r.json.code, "SITUACAO_PROIBIDA");
  assert.equal((await marcos(c.conv.id)).situation, null);
  assert.equal((await chamar("situacao", c.conv.id, c.ana, { situation: "PENDING" })).status, 200);
  assert.equal((await chamar("situacao", c.conv.id, c.admin, { situation: "RESOLVED" })).status, 200);
  assert.equal((await marcos(c.conv.id)).situation, "RESOLVED");
  delete process.env.CONVERSATION_ASSIGN_ENABLED;
  assert.equal((await chamar("situacao", c.conv.id, c.bia, { situation: "OPEN" })).status, 200);
});

test("isolamento: outra organização, restrito de outro cliente e sem módulo whatsapp recebem 404", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  const c = await cenario();
  assert.equal((await chamar("nota", c.conv.id, c.ana, { text: "só da equipe" })).status, 201);
  for (const u of [c.adminOutraOrg, c.deOutroCliente, c.semWa]) {
    assert.equal((await chamar("situacao", c.conv.id, u, { situation: "RESOLVED" })).status, 404);
    assert.equal((await chamar("nota", c.conv.id, u, { text: "intrusa" })).status, 404);
    const l = await chamar("listar", c.conv.id, u);
    assert.equal(l.status, 404);
    assert.equal(l.json.notes, undefined);
    assert.equal((await metrica(u, { clientId: c.cli.id })).status, 404);
  }
  assert.equal((await marcos(c.conv.id)).situation, null);
  assert.equal(await c.prisma.chatConversationNote.count({ where: { conversationId: c.conv.id } }), 1);
});

test("notas: criar e listar, autor da organização, nunca vão ao contato nem ao log", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  const c = await cenario();
  const { logger } = await import("../../utils/logger.js");
  const SEGREDO = `cliente pediu desconto ${f.prefixo}`;
  const capturado: string[] = [];
  const orig = { info: logger.info, warn: logger.warn, error: logger.error, debug: logger.debug };
  for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
    (logger as any)[k] = (...args: unknown[]) => { capturado.push(JSON.stringify(args)); };
  }
  let r;
  try {
    r = await chamar("nota", c.conv.id, c.ana, { text: `  ${SEGREDO}  ` });
  } finally {
    Object.assign(logger, orig);
  }
  assert.equal(r.status, 201);
  assert.equal(r.json.note.text, SEGREDO);
  assert.deepEqual(r.json.note.author, { id: c.ana.id, name: c.nomeAna });
  assert.ok(capturado.length >= 1, "criar nota não gerou log");
  assert.ok(capturado.every((l) => !l.includes(SEGREDO) && !l.includes("desconto")), "texto da nota foi para o log");

  assert.equal((await chamar("nota", c.conv.id, c.bia, { text: "segunda" })).status, 201);
  assert.equal((await chamar("nota", c.conv.id, c.bia, { text: "   " })).status, 400);
  const l = await chamar("listar", c.conv.id, c.admin);
  assert.equal(l.status, 200);
  assert.deepEqual(l.json.notes.map((x: any) => x.text), [SEGREDO, "segunda"]);

  const linha = await c.prisma.chatConversationNote.findFirstOrThrow({ where: { id: r.json.note.id } });
  assert.deepEqual([linha.clientId, linha.organizationId, linha.conversationId, linha.authorId], [c.cli.id, c.org.id, c.conv.id, c.ana.id]);
  // Nada para o contato: nem fila, nem mensagem
  assert.equal(await c.prisma.whatsAppOutbox.count({ where: { clientId: c.cli.id } }), 0);
  assert.equal(await c.prisma.chatMessage.count({ where: { conversationId: c.conv.id } }), 0);
});

test("marcos: entrada INBOUND marca a primeira entrada e reabre; envio pelo painel marca a primeira resposta uma vez", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  const c = await cenario();
  const { processarEntrada } = await import("../whatsapp/entradaMensagem.js");
  const t1 = new Date(Date.now() - 10 * 60_000);
  const r = await processarEntrada({ id: await itemEntrada(c, t1) });
  const conv = r.conversationId!;
  let m = await marcos(conv);
  assert.equal(m.firstInboundAt?.getTime(), t1.getTime());
  assert.equal(m.situation, "OPEN");
  assert.equal(m.firstResponseAt, null);

  // Entrada atrasada mais antiga puxa o marco para trás; mais nova não mexe
  const t0 = new Date(t1.getTime() - 60_000);
  await processarEntrada({ id: await itemEntrada(c, t0) });
  await processarEntrada({ id: await itemEntrada(c, new Date(t1.getTime() + 60_000)) });
  assert.equal((await marcos(conv)).firstInboundAt?.getTime(), t0.getTime());

  assert.equal((await enviar(conv, c.ana)).status, 202);
  m = await marcos(conv);
  assert.ok(m.firstResponseAt && m.firstResponseAt.getTime() >= t0.getTime());
  const primeira = m.firstResponseAt!.getTime();
  assert.equal((await enviar(conv, c.bia, "de novo")).status, 202);
  assert.equal((await marcos(conv)).firstResponseAt?.getTime(), primeira, "segunda resposta regravou");

  // Resolvida reabre com mensagem nova; Aguardando fica
  await c.prisma.chatConversation.update({ where: { id: conv }, data: { situation: "RESOLVED" } });
  await processarEntrada({ id: await itemEntrada(c, new Date()) });
  assert.equal((await marcos(conv)).situation, "OPEN");
  await c.prisma.chatConversation.update({ where: { id: conv }, data: { situation: "PENDING" } });
  await processarEntrada({ id: await itemEntrada(c, new Date()) });
  assert.equal((await marcos(conv)).situation, "PENDING");
});

test("D18 provisória: conversa só com histórico ou origem desconhecida não ganha marco; envio sem entrada não marca", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  const c = await cenario();
  const antiga = new Date("2025-01-10T12:00:00Z");
  await c.prisma.chatMessage.createMany({
    data: [
      { id: `${f.prefixo}-h1`, conversationId: c.conv.id, sender: "CONTACT", text: "", status: "RECEIVED", direction: "IN", origin: "HISTORY", messageAt: antiga },
      { id: `${f.prefixo}-h2`, conversationId: c.conv.id, sender: "CONTACT", text: "", status: "RECEIVED", origin: null, createdAt: antiga },
    ],
  });
  assert.equal((await enviar(c.conv.id, c.ana)).status, 202);
  const m = await marcos(c.conv.id);
  assert.deepEqual([m.firstInboundAt, m.firstResponseAt], [null, null]);
  assert.equal((await metrica(c.ana, { clientId: c.cli.id })).json.conversas, 0);
});

test("eco do celular conta como primeira resposta", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  const c = await cenario();
  const { processarEntrada } = await import("../whatsapp/entradaMensagem.js");
  const t1 = new Date(Date.now() - 20 * 60_000);
  const r = await processarEntrada({ id: await itemEntrada(c, t1) });
  // Eco com mais de 5 min: não espera a fila, grava como PHONE
  const t2 = new Date(t1.getTime() + 90_000);
  const id = await itemEntrada(c, t2, "echo");
  await c.prisma.$executeRaw`UPDATE inbound_items SET created_at = now() - interval '10 minutes' WHERE id = ${BigInt(id)}`;
  const e = await processarEntrada({ id });
  assert.equal(e.eco, "celular");
  const m = await marcos(r.conversationId!);
  assert.equal(m.firstResponseAt?.getTime(), t2.getTime());
});

test("métrica: mediana e p90 só do cliente pedido, só com marcos gravados; período e cliente validados", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  const c = await cenario();
  const agora = Date.now();
  const seg = [60, 120, 600];
  for (const [i, s] of seg.entries()) {
    const ini = new Date(agora - 3600_000 - i * 1000);
    await f.conversa(c.cli, { firstInboundAt: ini, firstResponseAt: new Date(ini.getTime() + s * 1000) });
  }
  await f.conversa(c.cli, { firstInboundAt: new Date(agora - 60_000) }); // sem resposta
  await f.conversa(c.cli, { firstInboundAt: new Date(agora - 40 * 86400_000), firstResponseAt: new Date(agora - 40 * 86400_000 + 5000) }); // fora dos 30 dias
  await f.conversa(c.cli2, { firstInboundAt: new Date(agora - 3600_000), firstResponseAt: new Date(agora - 3600_000 + 9_999_000) }); // outro cliente
  const r = await metrica(c.ana, { clientId: c.cli.id });
  assert.equal(r.status, 200);
  assert.deepEqual(
    { conversas: r.json.conversas, respondidas: r.json.respondidas, semResposta: r.json.semResposta, mediana: r.json.medianaSegundos, dias: r.json.dias },
    { conversas: 4, respondidas: 3, semResposta: 1, mediana: 120, dias: 30 },
  );
  assert.equal(r.json.p90Segundos, Math.round(120 + 0.8 * (600 - 120)));
  assert.equal((await metrica(c.ana, { clientId: c.cli.id, dias: "60" })).json.conversas, 5);
  assert.equal((await metrica(c.ana, { clientId: c.cli.id, dias: "0" })).status, 400);
  assert.equal((await metrica(c.ana, { clientId: c.cli.id, dias: "91" })).status, 400);
  assert.equal((await metrica(c.ana, {})).status, 400);
  assert.equal((await metrica(c.ana, { clientId: c.cli2.id })).status, 404);
  assert.equal((await metrica(c.admin, { clientId: c.cli2.id })).json.conversas, 1);
});

// ---------------------------------------------------------------------------
// Ajustes da revisão
// ---------------------------------------------------------------------------

test("reabrir ao receber: avança o cursor e publica conversation.updated só com ids e situação", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.CHAT_CURSOR_ENABLED = "1";
  process.env.INBOX_SSE_ENABLED = "1";
  const c = await cenario();
  const { processarEntrada } = await import("../whatsapp/entradaMensagem.js");
  const { subscribe } = await import("./bus.js");
  const r = await processarEntrada({ id: await itemEntrada(c, new Date(Date.now() - 60_000)) });
  const conv = r.conversationId!;
  await c.prisma.chatConversation.update({ where: { id: conv }, data: { situation: "RESOLVED", updatedAt: new Date("2020-01-01T00:00:00Z") } });
  const eventos: any[] = [];
  const sair = subscribe((ev) => { if (ev.type === "conversation.updated") eventos.push(ev); });
  try {
    await processarEntrada({ id: await itemEntrada(c, new Date()) });
    const m = await marcos(conv);
    assert.equal(m.situation, "OPEN");
    assert.ok(m.updatedAt && m.updatedAt.getTime() > new Date("2020-01-02").getTime(), "cursor não avançou");
    assert.equal(eventos.length, 1);
    assert.deepEqual(eventos[0].data, { conversationId: conv, situation: "OPEN" });
    assert.equal(eventos[0].clientId, c.cli.id);
    assert.equal(eventos[0].organizationId, c.org.id);
    // Já aberta: nada muda, nenhum evento, cursor parado
    const antes = (await marcos(conv)).updatedAt!.getTime();
    await processarEntrada({ id: await itemEntrada(c, new Date()) });
    assert.equal(eventos.length, 1);
    assert.equal((await marcos(conv)).updatedAt!.getTime(), antes);
  } finally {
    sair();
  }
});

test("envios simultâneos gravam first_response_at uma vez só", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  for (const cursor of ["0", "1"]) {
    process.env.CHAT_CURSOR_ENABLED = cursor;
    const c = await cenario();
    const { processarEntrada } = await import("../whatsapp/entradaMensagem.js");
    const r = await processarEntrada({ id: await itemEntrada(c, new Date(Date.now() - 60_000)) });
    const conv = r.conversationId!;
    const envios = await Promise.all([enviar(conv, c.ana, "a"), enviar(conv, c.bia, "b"), enviar(conv, c.admin, "c"), enviar(conv, c.ana, "d")]);
    assert.ok(envios.every((e) => e.status === 202), JSON.stringify(envios.map((e) => e.status)));
    const msgs = await c.prisma.chatMessage.findMany({ where: { conversationId: conv, sender: "AGENT" }, select: { createdAt: true } });
    assert.equal(msgs.length, 4);
    const m = await marcos(conv);
    assert.ok(m.firstResponseAt, `cursor=${cursor}: sem resposta marcada`);
    assert.ok(msgs.some((x) => x.createdAt.getTime() === m.firstResponseAt!.getTime()), `cursor=${cursor}: marco não é de um dos envios`);
    assert.equal((await enviar(conv, c.bia, "depois")).status, 202);
    assert.equal((await marcos(conv)).firstResponseAt?.getTime(), m.firstResponseAt!.getTime(), `cursor=${cursor}: regravou`);
  }
});

test("POST de situação concorrente: um muda, os outros veem igual; a linha fica coerente", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  for (const cursor of ["0", "1"]) {
    process.env.CHAT_CURSOR_ENABLED = cursor;
    const c = await cenario();
    const { logger } = await import("../../utils/logger.js");
    const mudancas: unknown[] = [];
    const orig = logger.info;
    (logger as any).info = (obj: any, ...rest: unknown[]) => {
      if (obj?.evento === "conversa.situacao") mudancas.push(obj);
      return (orig as any).call(logger, obj, ...rest);
    };
    let rs;
    try {
      rs = await Promise.all([c.ana, c.bia, c.admin, c.ana, c.bia].map((u) => chamar("situacao", c.conv.id, u, { situation: "RESOLVED" })));
    } finally {
      (logger as any).info = orig;
    }
    assert.ok(rs.every((r) => r.status === 200), `cursor=${cursor}`);
    assert.equal(mudancas.length, 1, `cursor=${cursor}: mais de uma gravação da mesma situação`);
    assert.equal((await marcos(c.conv.id)).situation, "RESOLVED");
    // Situações diferentes ao mesmo tempo: todas respondem e a final é uma delas
    const alvo = ["OPEN", "PENDING", "RESOLVED", "PENDING"];
    const rs2 = await Promise.all(alvo.map((s, i) => chamar("situacao", c.conv.id, [c.ana, c.bia, c.admin, c.ana][i], { situation: s })));
    assert.ok(rs2.every((r) => r.status === 200));
    assert.ok(alvo.includes((await marcos(c.conv.id)).situation!));
  }
});

test("eco de envio da fila (automação) não conta como resposta", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  const c = await cenario();
  const { processarEntrada } = await import("../whatsapp/entradaMensagem.js");
  const r = await processarEntrada({ id: await itemEntrada(c, new Date(Date.now() - 20 * 60_000)) });
  const pid = `3EBAUTO${Date.now()}${++n}`;
  await c.prisma.whatsAppOutbox.create({
    data: {
      clientId: c.cli.id, sourceType: "AUTOMATION", sourceId: `${f.prefixo}-auto-${n}`, recipient: "5511977776666",
      recipientKind: "CONTACT", text: "resposta automática", expiresAt: new Date(Date.now() + 3600_000), status: "SENT", providerMessageId: pid,
    } as any,
  });
  const [it] = await c.prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO inbound_items (channel, channel_account_id, external_account_id, sender_external_id, client_id,
      organization_id, scope, kind, dedupe_key, state, provider_at, created_at)
    VALUES ('whatsapp', ${c.conta}, ${c.ext}, '5511977776666', ${c.cli.id}, ${c.org.id}, 'CLIENT', 'echo',
      ${`echo:${pid}`}, 'recebido', now(), now() - interval '10 minutes')
    RETURNING id`;
  const e = await processarEntrada({ id: it.id.toString() });
  assert.equal(e.eco, "fila");
  const m = await marcos(r.conversationId!);
  assert.ok(m.firstInboundAt);
  assert.equal(m.firstResponseAt, null, "eco da automação contou como resposta humana");
});

test("LGPD com nota em voo: o apagamento espera a nota, apaga a nota e a conversa sem cair na FK", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  const c = await cenario();
  const { eraseSubjectByKey } = await import("../crm/privacy.service.js");
  let liberar!: () => void;
  const portao = new Promise<void>((ok) => { liberar = ok; });
  let inseriu!: () => void;
  const inserida = new Promise<void>((ok) => { inseriu = ok; });
  const emVoo = c.prisma.$transaction(async (tx) => {
    await tx.chatConversationNote.create({ data: { id: `${f.prefixo}-voo`, clientId: c.cli.id, organizationId: c.org.id, conversationId: c.conv.id, text: "em voo" } });
    inseriu();
    await portao;
  }, { timeout: 30_000 });
  await inserida;
  const apagando = eraseSubjectByKey(c.cli.id, { channel: "whatsapp", key: `+${c.conv.phone}` });
  await new Promise((ok) => setTimeout(ok, 400));
  liberar();
  await emVoo;
  const cont = await apagando;
  assert.equal(cont.chatNotes, 1);
  assert.equal(cont.chats, 1);
  assert.equal(await c.prisma.chatConversation.count({ where: { id: c.conv.id } }), 0);
  assert.equal(await c.prisma.chatConversationNote.count({ where: { conversationId: c.conv.id } }), 0);
  // Nota pedida depois do apagamento: 404, nada grava
  assert.equal((await chamar("nota", c.conv.id, c.ana, { text: "tarde" })).status, 404);
});
