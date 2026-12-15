/**
 * 1.7-c: conversa pela chave (clientId, numberId, contactKey), corrida, adoção, datas e lista.
 * Também prova que com WHATSAPP_CHAT_IDENTITY_ENABLED desligada nada muda no que é gravado.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const FLAG = "WHATSAPP_CHAT_IDENTITY_ENABLED";
const antes = process.env[FLAG];

const f = novaFabrica();
let n = 0;

afterEach(() => { if (antes === undefined) delete process.env[FLAG]; else process.env[FLAG] = antes; });
after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  await prisma.appSetting.deleteMany({ where: { organizationId: { startsWith: f.prefixo } } });
  await prisma.chatMessage.deleteMany({ where: { clientId: { startsWith: f.prefixo } } });
  await prisma.$executeRaw`DELETE FROM chat_messages WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE client_id LIKE ${`${f.prefixo}%`})`;
  await prisma.chatConversation.deleteMany({ where: { clientId: { startsWith: f.prefixo } } });
  await prisma.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
  await prisma.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${f.prefixo}%`}`;
  await f.limpar();
  await prisma.$disconnect();
});

async function cenario(comConta = true) {
  const { prisma } = await import("../../services/db.js");
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  let conta: string | null = null;
  if (comConta) {
    conta = `${f.prefixo}-ca-${++n}`;
    await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
      VALUES (${conta}, 'whatsapp', ${conta}, ${cli.id}, ${org.id}, 'CLIENT', 'nenhum', 'evogo')`;
  }
  const chip = await f.chip(cli, { status: "CONNECTED", organizationId: org.id, ...(conta ? { channelAccountId: conta } : {}) });
  return { prisma, org, cli, chip, conta };
}

function resposta() {
  const r: any = { statusCode: 200, body: undefined };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (j: unknown) => { r.body = j; return r; };
  return r;
}

async function abrir(cli: any, phone: string) {
  const { openChat } = await import("./whatsapp.controller.js");
  const res = resposta();
  await openChat({ body: { clientId: cli.id, phone }, user: { id: "agencia", organizationId: cli.organizationId, access: null } } as any, res);
  return res;
}

const tel = () => `+55119${String(30000000 + ++n).padStart(8, "0")}`;
const dados = (chipKey: string) => ({
  phone: "+5511900000000", contactName: "C", contactPhone: "+5511900000000", chipKey,
  stage: "Atendimento", lastMessage: "Conversa iniciada", lastMessageTime: "10:00", tags: ["Lead"], at: new Date(),
});

test("acharOuCriarConversa: 10 criações simultâneas da mesma chave = 1 conversa", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, chip, conta } = await cenario();
  const { acharOuCriarConversa } = await import("./chatIdentity.js");
  const chave = { clientId: cli.id, numberId: conta!, contactKey: "5511988887777" };
  const rs = await Promise.all(Array.from({ length: 10 }, () => acharOuCriarConversa(prisma, chave, dados(chip.instanceKey))));
  assert.equal(new Set(rs.map((r) => r.id)).size, 1);
  assert.equal(rs.filter((r) => r.criada).length, 1);
  assert.equal(await prisma.chatConversation.count({ where: { clientId: cli.id } }), 1);
  const c = await prisma.chatConversation.findFirstOrThrow({ where: { clientId: cli.id } });
  assert.equal(c.numberId, conta);
  assert.equal(c.contactKey, "5511988887777");
  assert.ok(c.lastMessageAt);
  assert.equal(c.temperature, "WARM");
  assert.deepEqual(c.tags, ["Lead"]);
});

test("acharOuCriarConversa adota a conversa antiga do contato sem número", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli, chip, conta } = await cenario();
  const { acharOuCriarConversa } = await import("./chatIdentity.js");
  const antiga = await f.conversa(cli, { contactKey: "5511977776666", chipKey: chip.instanceKey });
  const chave = { clientId: cli.id, numberId: conta!, contactKey: "5511977776666" };
  const [a, b] = await Promise.all([acharOuCriarConversa(prisma, chave, dados(chip.instanceKey)), acharOuCriarConversa(prisma, chave, dados(chip.instanceKey))]);
  assert.equal(a.id, antiga.id);
  assert.equal(b.id, antiga.id);
  assert.equal(await prisma.chatConversation.count({ where: { clientId: cli.id } }), 1);
  assert.equal((await prisma.chatConversation.findUniqueOrThrow({ where: { id: antiga.id } })).numberId, conta);
});

test("chave ligada: duas aberturas simultâneas pela tela = 1 conversa com chave e data", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env[FLAG] = "1";
  const { prisma, cli, conta } = await cenario();
  const phone = "+55 11 8765-4321"; // celular de 12 dígitos: a chave ganha o 9
  const [a, b] = await Promise.all([abrir(cli, phone), abrir(cli, phone)]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 201]);
  assert.equal(a.body.conversation.id, b.body.conversation.id);
  assert.equal(await prisma.chatConversation.count({ where: { clientId: cli.id } }), 1);
  const c = await prisma.chatConversation.findFirstOrThrow({ where: { clientId: cli.id } });
  assert.equal(c.contactKey, "5511987654321");
  assert.equal(c.numberId, conta);
  assert.ok(c.lastMessageAt);
  assert.match(c.id, /^chat_[0-9a-f-]{36}$/);
});

test("chave ligada, chip sem conta de canal: grava contactKey e data, numberId vazio", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env[FLAG] = "1";
  const { prisma, cli } = await cenario(false);
  const r = await abrir(cli, tel());
  assert.equal(r.statusCode, 201);
  const c = await prisma.chatConversation.findUniqueOrThrow({ where: { id: r.body.conversation.id } });
  assert.ok(c.contactKey);
  assert.equal(c.numberId, null);
  assert.ok(c.lastMessageAt);
});

test("chave ligada: conversa antiga achada pelo telefone ganha a contactKey", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env[FLAG] = "1";
  const { prisma, cli } = await cenario();
  const antiga = await f.conversa(cli);
  const r = await abrir(cli, antiga.phone);
  assert.equal(r.body.conversation.id, antiga.id);
  assert.equal((await prisma.chatConversation.findUniqueOrThrow({ where: { id: antiga.id } })).contactKey, antiga.phone);
});

test("chave desligada: abrir e enviar gravam as mesmas colunas de hoje", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  delete process.env[FLAG];
  const { prisma, org, cli } = await cenario();
  const r = await abrir(cli, tel());
  assert.equal(r.statusCode, 201);
  assert.match(r.body.conversation.id, /^chat_\d+$/);
  const antiga = await f.conversa(cli);
  await abrir(cli, antiga.phone);
  await prisma.appSetting.create({ data: { organizationId: org.id, key: "whatsapp.gateway", value: { provider: "evolution", url: "http://127.0.0.1:1", token: "t" } } });
  const { sendChatMessage } = await import("./whatsapp.controller.js");
  await sendChatMessage({ body: { conversationId: r.body.conversation.id, text: "Oi" }, user: { id: "agencia", organizationId: org.id, access: null } } as any, resposta());
  for (const id of [r.body.conversation.id, antiga.id]) {
    const c = await prisma.chatConversation.findUniqueOrThrow({ where: { id } });
    assert.deepEqual({ contactKey: c.contactKey, numberId: c.numberId, lastMessageAt: c.lastMessageAt, lastInboundAt: c.lastInboundAt },
      { contactKey: null, numberId: null, lastMessageAt: null, lastInboundAt: null });
  }
  const m = await prisma.chatMessage.findFirstOrThrow({ where: { conversationId: r.body.conversation.id } });
  assert.deepEqual(
    { clientId: m.clientId, numberId: m.numberId, direction: m.direction, kind: m.kind, origin: m.origin, messageAt: m.messageAt, deliveryStatus: m.deliveryStatus },
    { clientId: null, numberId: null, direction: null, kind: null, origin: null, messageAt: null, deliveryStatus: null },
  );
  assert.equal(m.status, "QUEUED");
});

test("chave ligada: envio grava lastMessageAt; entrada grava lastInboundAt pela hora do provedor e só anda para frente", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env[FLAG] = "1";
  const { prisma, org, cli, chip } = await cenario();
  const conv = await f.conversa(cli, { chipKey: chip.instanceKey });
  const { sendChatMessage } = await import("./whatsapp.controller.js");
  await sendChatMessage({ body: { conversationId: conv.id, text: "Oi" }, user: { id: "agencia", organizationId: org.id, access: null } } as any, resposta());
  const m = await prisma.chatMessage.findFirstOrThrow({ where: { conversationId: conv.id } });
  assert.equal((await prisma.chatConversation.findUniqueOrThrow({ where: { id: conv.id } })).lastMessageAt?.getTime(), m.createdAt.getTime());

  const { marcarEntrada } = await import("./chatIdentity.js");
  const provedor = new Date(Date.now() + 60_000);
  await marcarEntrada(prisma, conv.id, provedor);
  await marcarEntrada(prisma, conv.id, new Date(Date.now() - 3600_000)); // reenvio atrasado não volta a data
  const c = await prisma.chatConversation.findUniqueOrThrow({ where: { id: conv.id } });
  assert.equal(c.lastInboundAt?.getTime(), provedor.getTime());
  assert.equal(c.lastMessageAt?.getTime(), provedor.getTime());
});

test("lista: chave ligada ordena por lastMessageAt (sem data no fim) e devolve nextCursor; desligada, por id", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { cli } = await cenario();
  const velha = await f.conversa(cli, { id: `${f.prefixo}-z-velha`, lastMessageAt: new Date("2026-01-01T00:00:00Z") });
  const nova = await f.conversa(cli, { id: `${f.prefixo}-a-nova`, lastMessageAt: new Date("2026-12-01T00:00:00Z") });
  const semData = await f.conversa(cli, { id: `${f.prefixo}-m-sem` });
  const { listChats } = await import("./whatsapp.controller.js");
  const listar = async () => {
    const res = resposta();
    await listChats({ query: { clientId: cli.id }, user: { id: "agencia", organizationId: cli.organizationId, access: null } } as any, res);
    return res.body;
  };
  process.env[FLAG] = "1";
  const ligada = await listar();
  assert.deepEqual(ligada.conversations.map((c: any) => c.id), [nova.id, velha.id, semData.id]);
  assert.equal(ligada.nextCursor, null);
  delete process.env[FLAG];
  const desligada = await listar();
  assert.deepEqual(desligada.conversations.map((c: any) => c.id), [velha.id, semData.id, nova.id]);
  assert.equal("nextCursor" in desligada, false);
});

test("1.8-c chave ligada: mensagem enviada pela tela grava direction, numberId, kind, origin e clientId; status como antes", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env[FLAG] = "1";
  const { prisma, org, cli, chip, conta } = await cenario();
  const conv = await f.conversa(cli, { chipKey: chip.instanceKey, numberId: conta, contactKey: `${f.prefixo}-k` });
  const semGateway = await f.conversa(cli, { chipKey: chip.instanceKey });
  const { sendChatMessage } = await import("./whatsapp.controller.js");
  const user = { id: "agencia", organizationId: org.id, access: null };
  await sendChatMessage({ body: { conversationId: semGateway.id, text: "Oi" }, user } as any, resposta());
  await prisma.appSetting.create({ data: { organizationId: org.id, key: "whatsapp.gateway", value: { provider: "evolution", url: "http://127.0.0.1:1", token: "t" } } });
  await sendChatMessage({ body: { conversationId: conv.id, text: "Oi" }, user } as any, resposta());
  const m = await prisma.chatMessage.findFirstOrThrow({ where: { conversationId: conv.id } });
  assert.deepEqual(
    { clientId: m.clientId, numberId: m.numberId, direction: m.direction, kind: m.kind, origin: m.origin, status: m.status, sender: m.sender },
    { clientId: cli.id, numberId: conta, direction: "OUT", kind: "text", origin: "PANEL", status: "QUEUED", sender: "AGENT" },
  );
  const s = await prisma.chatMessage.findFirstOrThrow({ where: { conversationId: semGateway.id } });
  assert.deepEqual(
    { numberId: s.numberId, direction: s.direction, origin: s.origin, status: s.status },
    { numberId: null, direction: "OUT", origin: "PANEL", status: "NOT_SENT" },
  );
});

test("adoção só pelo mesmo chip: a conversa antiga do chip A não é adotada pelo número B", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, org, cli, chip: chipA, conta: contaA } = await cenario();
  const contaB = `${f.prefixo}-ca-${++n}`;
  await prisma.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${contaB}, 'whatsapp', ${contaB}, ${cli.id}, ${org.id}, 'CLIENT', 'nenhum', 'evogo')`;
  const chipB = await f.chip(cli, { status: "CONNECTED", organizationId: org.id, channelAccountId: contaB });
  const { acharOuCriarConversa } = await import("./chatIdentity.js");
  const antiga = await f.conversa(cli, { contactKey: "5511966665555", chipKey: chipA.instanceKey });
  const b = await acharOuCriarConversa(prisma, { clientId: cli.id, numberId: contaB, contactKey: "5511966665555" }, dados(chipB.instanceKey));
  assert.equal(b.criada, true);
  assert.notEqual(b.id, antiga.id);
  assert.equal((await prisma.chatConversation.findUniqueOrThrow({ where: { id: antiga.id } })).numberId, null);
  const a = await acharOuCriarConversa(prisma, { clientId: cli.id, numberId: contaA!, contactKey: "5511966665555" }, dados(chipA.instanceKey));
  assert.deepEqual({ id: a.id, adotada: a.adotada }, { id: antiga.id, adotada: true });
  assert.equal(await prisma.chatConversation.count({ where: { clientId: cli.id } }), 2);
});

test("lista com a chave ligada: 450 conversas (com data e sem) em páginas de 200, nada pula nem repete; cursor inexistente = 400", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, cli } = await cenario();
  const base = Date.parse("2026-06-01T00:00:00Z");
  const linhas = Array.from({ length: 450 }, (_, i) => ({
    id: `${f.prefixo}-pg-${String(i).padStart(4, "0")}`,
    clientId: cli.id, phone: `5511${String(800000000 + i)}`, contactName: "C", contactPhone: "C", chipKey: "k", stage: "LEAD",
    // 1/3 sem data; datas repetidas de propósito (empate resolvido pelo id)
    lastMessageAt: i % 3 === 0 ? null : new Date(base + Math.floor(i / 7) * 60_000),
  }));
  await prisma.chatConversation.createMany({ data: linhas });
  const { listChats } = await import("./whatsapp.controller.js");
  const listar = async (cursor?: string) => {
    const res = resposta();
    await listChats({ query: { clientId: cli.id, ...(cursor !== undefined ? { cursor } : {}) }, user: { id: "agencia", organizationId: cli.organizationId, access: null } } as any, res);
    return res;
  };
  process.env[FLAG] = "1";
  const vistos: string[] = [];
  let cursor: string | undefined;
  let paginas = 0;
  do {
    const r = await listar(cursor);
    assert.equal(r.statusCode, 200);
    vistos.push(...r.body.conversations.map((c: any) => c.id));
    cursor = r.body.nextCursor ?? undefined;
    paginas++;
  } while (cursor && paginas < 10);
  assert.equal(paginas, 3);
  assert.equal(vistos.length, 450);
  assert.equal(new Set(vistos).size, 450);
  const esperado = [...linhas].sort((x, y) => {
    if ((x.lastMessageAt === null) !== (y.lastMessageAt === null)) return x.lastMessageAt === null ? 1 : -1;
    const dt = (y.lastMessageAt?.getTime() ?? 0) - (x.lastMessageAt?.getTime() ?? 0);
    return dt !== 0 ? dt : (x.id < y.id ? 1 : -1);
  }).map((x) => x.id);
  assert.deepEqual(vistos, esperado);

  for (const ruim of [Buffer.from("nao-existe").toString("base64url"), "%%%"]) {
    const r = await listar(ruim);
    assert.equal(r.statusCode, 400);
    assert.equal(r.body.error, "Cursor inválido");
  }
});
