/**
 * Envio de chat com clientRequestId: repetição não cria outra linha na fila nem outra mensagem.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = novaFabrica();
after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  await prisma.appSetting.deleteMany({ where: { organizationId: { startsWith: f.prefixo } } });
  await f.limpar();
  await prisma.$disconnect();
});

async function cenario(comGateway = true) {
  const { prisma } = await import("../../services/db.js");
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const usr = await f.usuario({ role: "ADMIN", clientIds: [cli.id] });
  const chip = await f.chip(cli);
  const conv = await f.conversa(cli, { chipKey: chip.instanceKey });
  if (comGateway) {
    await prisma.appSetting.create({
      data: { organizationId: org.id, key: "whatsapp.gateway", value: { provider: "evolution", url: "http://127.0.0.1:1", token: "t-teste" } },
    });
  }
  return { prisma, cli, usr, conv };
}

async function enviar(user: { id: string; clientId?: string }, body: Record<string, unknown>) {
  const { sendChatMessage } = await import("./whatsapp.controller.js");
  let status = 200;
  let json: any;
  const res: any = {
    status(c: number) { status = c; return res; },
    json(j: unknown) { json = j; return res; },
  };
  const { prisma } = await import("../../services/db.js");
  const conv = await prisma.chatConversation.findUniqueOrThrow({ where: { id: String(body.conversationId) } });
  const client = await prisma.client.findUniqueOrThrow({ where: { id: conv.clientId } });
  await sendChatMessage({ body, user: { ...user, organizationId: client.organizationId } } as any, res);
  return { status, json };
}

async function contar(prisma: any, convId: string, cliId: string) {
  return {
    fila: await prisma.whatsAppOutbox.count({ where: { clientId: cliId, sourceType: "CHAT" } }),
    msgs: await prisma.chatMessage.count({ where: { conversationId: convId } }),
  };
}

test("dois POST iguais com o mesmo clientRequestId: 1 linha, 1 mensagem, mesmo id", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, usr, conv } = await cenario();
  const body = { conversationId: conv.id, text: "Oi", clientRequestId: "req-aaaa-0001" };
  const a = await enviar(usr, body);
  const b = await enviar(usr, body);
  assert.equal(a.status, 202);
  assert.equal(b.status, 200);
  assert.equal(b.json.success, true);
  assert.equal(b.json.message.id, a.json.message.id);
  assert.deepEqual(await contar(prisma, conv.id, cli.id), { fila: 1, msgs: 1 });
});

test("duas chamadas simultâneas: 1 linha na fila e 1 mensagem", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, usr, conv } = await cenario();
  const body = { conversationId: conv.id, text: "Oi", clientRequestId: "req-bbbb-0002" };
  const [a, b] = await Promise.all([enviar(usr, body), enviar(usr, body)]);
  assert.equal(a.json.message.id, b.json.message.id);
  assert.deepEqual(await contar(prisma, conv.id, cli.id), { fila: 1, msgs: 1 });
});

test("ids diferentes geram 2 linhas", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, usr, conv } = await cenario();
  await enviar(usr, { conversationId: conv.id, text: "Oi", clientRequestId: "req-cccc-0003" });
  await enviar(usr, { conversationId: conv.id, text: "Oi", clientRequestId: "req-cccc-0004" });
  assert.deepEqual(await contar(prisma, conv.id, cli.id), { fila: 2, msgs: 2 });
});

test("sem clientRequestId: 2 linhas, como antes", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, usr, conv } = await cenario();
  await enviar(usr, { conversationId: conv.id, text: "Oi" });
  await enviar(usr, { conversationId: conv.id, text: "Oi" });
  assert.deepEqual(await contar(prisma, conv.id, cli.id), { fila: 2, msgs: 2 });
});

test("mesmo clientRequestId de outro usuário não colide", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, usr, conv } = await cenario();
  const outro = await f.usuario({ role: "ADMIN", clientIds: [cli.id] });
  const body = { conversationId: conv.id, text: "Oi", clientRequestId: "req-dddd-0005" };
  await enviar(usr, body);
  await enviar(outro, body);
  assert.deepEqual(await contar(prisma, conv.id, cli.id), { fila: 2, msgs: 2 });
});

test("clientRequestId inválido responde 400", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, usr, conv } = await cenario();
  for (const ruim of ["curto", "x".repeat(65), "tem espaço aqui", 12345678]) {
    const r = await enviar(usr, { conversationId: conv.id, text: "Oi", clientRequestId: ruim });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "Pedido inválido: clientRequestId");
  }
  assert.deepEqual(await contar(prisma, conv.id, cli.id), { fila: 0, msgs: 0 });
});

test("sem gateway não há linha na fila: a repetição cria outra mensagem NOT_SENT", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, usr, conv } = await cenario(false);
  const body = { conversationId: conv.id, text: "Oi", clientRequestId: "req-eeee-0006" };
  const a = await enviar(usr, body);
  const b = await enviar(usr, body);
  assert.equal(a.json.message.status, "NOT_SENT");
  assert.notEqual(a.json.message.id, b.json.message.id);
  assert.deepEqual(await contar(prisma, conv.id, cli.id), { fila: 0, msgs: 2 });
});

test("envio do chat grava prioridade apenas com a chave ligada", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const previous = process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
  try {
    const { prisma, cli, usr, conv } = await cenario();
    delete process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
    await enviar(usr, { conversationId: conv.id, text: "Oi" });
    assert.equal((await prisma.whatsAppOutbox.findFirstOrThrow({ where: { clientId: cli.id } })).priority, null);
    process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = "1";
    await enviar(usr, { conversationId: conv.id, text: "Olá" });
    assert.equal(await prisma.whatsAppOutbox.count({ where: { clientId: cli.id, priority: 0 } }), 1);
  } finally {
    if (previous === undefined) delete process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED; else process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = previous;
  }
});
