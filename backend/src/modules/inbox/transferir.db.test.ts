/**
 * 2.1b: transferir a conversa e bloquear o envio por quem não é o responsável. Sem ALLOW_DB_TESTS=1 pula.
 *   cd backend && ALLOW_DB_TESTS=1 node --import tsx --test src/modules/inbox/transferir.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = novaFabrica();
const ENV = ["CONVERSATION_ASSIGN_ENABLED", "CONVERSATION_SEND_LOCK_ENABLED", "CHAT_CURSOR_ENABLED", "INBOX_SSE_ENABLED"] as const;
const guardado = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of ENV) {
    if (guardado[k] === undefined) delete process.env[k];
    else process.env[k] = guardado[k];
  }
});

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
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

async function chamar(acao: "assumir" | "soltar" | "transferir", convId: string, user: Pessoa, body: Record<string, unknown> = {}) {
  const { assumirConversa, soltarConversa, transferirConversa } = await import("./responsavel.js");
  const { out, res } = resposta();
  const req = { params: { id: convId }, body, user } as any;
  await ({ assumir: assumirConversa, soltar: soltarConversa, transferir: transferirConversa })[acao](req, res);
  return out;
}

async function enviar(convId: string, user: Pessoa, text = "Oi") {
  const { sendChatMessage } = await import("../whatsapp/whatsapp.controller.js");
  const { out, res } = resposta();
  await sendChatMessage({ body: { conversationId: convId, text }, user } as any, res);
  return out;
}

async function cenario() {
  const { prisma } = await import("../../services/db.js");
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const chip = await f.chip(cli);
  const conv = await f.conversa(cli, { chipKey: chip.instanceKey });
  await prisma.appSetting.create({
    data: { organizationId: org.id, key: "whatsapp.gateway", value: { provider: "evolution", url: "http://127.0.0.1:1", token: "t-teste" } },
  });
  const ana = await f.usuario({ role: "COLLABORATOR", clientIds: [cli.id], modules: ["whatsapp"] });
  const bia = await f.usuario({ role: "COLLABORATOR", clientIds: [cli.id], modules: ["whatsapp"] });
  const admin = await f.usuario({ role: "ADMIN", clientIds: [], organizationId: org.id });
  const acc = { [cli.id]: ["whatsapp"] };
  return {
    prisma, org, cli, conv,
    ana: quem(ana, org.id, "COLLABORATOR", acc),
    bia: quem(bia, org.id, "COLLABORATOR", acc),
    admin: quem(admin, org.id, "ADMIN", null),
    nomeAna: ana.name as string,
    nomeBia: bia.name as string,
  };
}

async function estado(convId: string) {
  const { prisma } = await import("../../services/db.js");
  return prisma.chatConversation.findUniqueOrThrow({ where: { id: convId }, select: { assignedUserId: true, assignedAt: true, updatedAt: true } });
}

async function mensagens(convId: string) {
  const { prisma } = await import("../../services/db.js");
  return prisma.chatMessage.count({ where: { conversationId: convId } });
}

test("chave desligada: transferir responde 404 e nada grava", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  delete process.env.CONVERSATION_ASSIGN_ENABLED;
  const { conv, admin, ana } = await cenario();
  const r = await chamar("transferir", conv.id, admin, { toUserId: ana.id, expectedAssignedUserId: null });
  assert.equal(r.status, 404);
  assert.equal((await estado(conv.id)).assignedUserId, null);
});

test("responsável transfere; outro atendente 403; ADMIN transfere; mesmo destino é 200 sem regravar", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { conv, ana, bia, admin } = await cenario();
  assert.equal((await chamar("assumir", conv.id, ana)).status, 200);

  const proibido = await chamar("transferir", conv.id, bia, { toUserId: bia.id, expectedAssignedUserId: ana.id });
  assert.equal(proibido.status, 403);
  assert.equal(proibido.json.code, "TRANSFERIR_PROIBIDO");
  assert.equal((await estado(conv.id)).assignedUserId, ana.id);

  const r = await chamar("transferir", conv.id, ana, { toUserId: bia.id, expectedAssignedUserId: ana.id });
  assert.equal(r.status, 200);
  assert.equal(r.json.conversation.assignedUserId, bia.id);
  const e = await estado(conv.id);
  assert.equal(e.assignedUserId, bia.id);

  const igual = await chamar("transferir", conv.id, admin, { toUserId: bia.id, expectedAssignedUserId: bia.id });
  assert.equal(igual.status, 200);
  assert.equal((await estado(conv.id)).assignedAt?.getTime(), e.assignedAt!.getTime());

  assert.equal((await chamar("transferir", conv.id, admin, { toUserId: admin.id, expectedAssignedUserId: bia.id })).status, 200);
  assert.equal((await estado(conv.id)).assignedUserId, admin.id);
});

test("conversa livre: atendente não transfere (403); ADMIN entrega para alguém", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { conv, ana, bia, admin } = await cenario();
  assert.equal((await chamar("transferir", conv.id, ana, { toUserId: bia.id, expectedAssignedUserId: null })).status, 403);
  assert.equal((await chamar("transferir", conv.id, admin, { toUserId: bia.id, expectedAssignedUserId: null })).status, 200);
  assert.equal((await estado(conv.id)).assignedUserId, bia.id);
});

test("pedido sem expectedAssignedUserId é 400", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { conv, admin, ana } = await cenario();
  const r = await chamar("transferir", conv.id, admin, { toUserId: ana.id });
  assert.equal(r.status, 400);
  assert.equal(r.json.code, "PEDIDO_INVALIDO");
});

test("responsável visto mudou: 409 CONVERSA_MUDOU com quem está agora, nada grava", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { conv, ana, bia, admin, nomeBia } = await cenario();
  await chamar("assumir", conv.id, bia);
  const r = await chamar("transferir", conv.id, admin, { toUserId: ana.id, expectedAssignedUserId: null });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "CONVERSA_MUDOU");
  assert.deepEqual(r.json.assignedUser, { id: bia.id, name: nomeBia });
  assert.equal((await estado(conv.id)).assignedUserId, bia.id);
});

test("destino sem acesso ao cliente, sem whatsapp, de outra organização, inativo ou inexistente: 404 sem vazar", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { org, conv, ana } = await cenario();
  await chamar("assumir", conv.id, ana);
  const outroCli = await f.cliente(org);
  const semCliente = await f.usuario({ role: "COLLABORATOR", clientIds: [outroCli.id], modules: ["whatsapp"] });
  const semModulo = await f.usuario({ role: "COLLABORATOR", clientIds: [conv.clientId], modules: ["crm"] });
  const outraOrg = await f.organizacao();
  const dono = await f.usuario({ role: "OWNER", clientIds: [], organizationId: outraOrg.id });
  const inativo = await f.usuario({ role: "ADMIN", clientIds: [], organizationId: org.id, extra: { isActive: false } });
  for (const destino of [semCliente.id, semModulo.id, dono.id, inativo.id, "nao-existe"]) {
    const r = await chamar("transferir", conv.id, ana, { toUserId: destino, expectedAssignedUserId: ana.id });
    assert.equal(r.status, 404, destino);
    assert.equal(r.json.code, "DESTINO_NAO_ENCONTRADO");
    assert.deepEqual(Object.keys(r.json).sort(), ["code", "error"]);
  }
  assert.equal((await estado(conv.id)).assignedUserId, ana.id);
});

test("conversa de outra organização: 404 como se não existisse", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { conv, ana } = await cenario();
  await chamar("assumir", conv.id, ana);
  const outraOrg = await f.organizacao();
  const intruso = await f.usuario({ role: "OWNER", clientIds: [], organizationId: outraOrg.id });
  const r = await chamar("transferir", conv.id, quem(intruso, outraOrg.id, "OWNER"), { toUserId: intruso.id, expectedAssignedUserId: ana.id });
  assert.equal(r.status, 404);
  assert.equal(r.json.code, "NOT_FOUND");
  assert.equal((await estado(conv.id)).assignedUserId, ana.id);
});

test("corrida transferir × soltar: um só vence e o estado bate com quem venceu", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  for (const cursor of ["0", "1"]) {
    process.env.CHAT_CURSOR_ENABLED = cursor;
    for (let rodada = 0; rodada < 5; rodada++) {
      const { conv, ana, bia, admin } = await cenario();
      await chamar("assumir", conv.id, ana);
      const [t, s] = await Promise.all([
        chamar("transferir", conv.id, admin, { toUserId: bia.id, expectedAssignedUserId: ana.id }),
        chamar("soltar", conv.id, ana),
      ]);
      const final = (await estado(conv.id)).assignedUserId;
      const msg = `cursor=${cursor} rodada ${rodada}: transferir ${t.status}, soltar ${s.status}, final ${final}`;
      if (t.status === 200) {
        // transferiu primeiro: Ana já não é a responsável e não solta a conversa de Bia
        assert.equal(s.status, 403, msg);
        assert.equal(final, bia.id, msg);
      } else {
        // soltou primeiro: a transferência vê que o responsável mudou
        assert.equal(t.status, 409, msg);
        assert.equal(t.json.code, "CONVERSA_MUDOU", msg);
        assert.equal(s.status, 200, msg);
        assert.equal(final, null, msg);
      }
    }
  }
});

test("envio bloqueado: com a chave, quem não é o responsável (ADMIN inclusive) recebe 403 e nada grava", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  process.env.CONVERSATION_SEND_LOCK_ENABLED = "1";
  const { conv, ana, bia, admin, nomeAna } = await cenario();
  // Livre: envia como hoje
  assert.equal((await enviar(conv.id, bia)).status, 202);
  await chamar("assumir", conv.id, ana);
  const antes = await mensagens(conv.id);
  for (const u of [bia, admin]) {
    const r = await enviar(conv.id, u);
    assert.equal(r.status, 403);
    assert.equal(r.json.code, "ENVIO_BLOQUEADO_RESPONSAVEL");
    assert.deepEqual(r.json.assignedUser, { id: ana.id, name: nomeAna });
    assert.ok(r.json.error.includes(nomeAna));
  }
  assert.equal(await mensagens(conv.id), antes);
  // O responsável envia
  assert.equal((await enviar(conv.id, ana)).status, 202);
  // Transferida para Bia: agora Bia envia e Ana não
  await chamar("transferir", conv.id, ana, { toUserId: bia.id, expectedAssignedUserId: ana.id });
  assert.equal((await enviar(conv.id, bia)).status, 202);
  assert.equal((await enviar(conv.id, ana)).status, 403);
});

test("envio: chave de bloqueio desligada (ou sem CONVERSATION_ASSIGN_ENABLED) envia igual a hoje", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  delete process.env.CONVERSATION_SEND_LOCK_ENABLED;
  const { conv, ana, bia } = await cenario();
  await chamar("assumir", conv.id, ana);
  assert.equal((await enviar(conv.id, bia)).status, 202);
  process.env.CONVERSATION_SEND_LOCK_ENABLED = "1";
  delete process.env.CONVERSATION_ASSIGN_ENABLED;
  assert.equal((await enviar(conv.id, bia)).status, 202);
});

test("envio bloqueado não mostra nome de responsável de outra organização", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  process.env.CONVERSATION_SEND_LOCK_ENABLED = "1";
  const { prisma, conv, bia } = await cenario();
  const outraOrg = await f.organizacao();
  const estranho = await f.usuario({ role: "OWNER", clientIds: [], organizationId: outraOrg.id });
  await prisma.chatConversation.update({ where: { id: conv.id }, data: { assignedUserId: estranho.id, assignedAt: new Date() } });
  const r = await enviar(conv.id, bia);
  assert.equal(r.status, 403);
  assert.equal(r.json.assignedUser, null);
  const corpo = JSON.stringify(r.json);
  assert.equal(corpo.includes(estranho.id), false);
  assert.equal(corpo.includes(estranho.name as string), false);
});

test("corrida envio × transferir: a mensagem só grava se quem envia era o responsável naquele instante", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  process.env.CONVERSATION_SEND_LOCK_ENABLED = "1";
  for (const cursor of ["0", "1"]) {
    process.env.CHAT_CURSOR_ENABLED = cursor;
    for (let rodada = 0; rodada < 5; rodada++) {
      const { conv, ana, bia } = await cenario();
      await chamar("assumir", conv.id, ana);
      const [e, t] = await Promise.all([
        enviar(conv.id, ana),
        chamar("transferir", conv.id, ana, { toUserId: bia.id, expectedAssignedUserId: ana.id }),
      ]);
      const msg = `cursor=${cursor} rodada ${rodada}: envio ${e.status}, transferir ${t.status}`;
      assert.equal(t.status, 200, msg);
      assert.ok(e.status === 202 || e.status === 403, msg);
      assert.equal(await mensagens(conv.id), e.status === 202 ? 1 : 0, msg);
      assert.equal((await estado(conv.id)).assignedUserId, bia.id, msg);
    }
  }
});

test("cursor e SSE: transferir marca updated_at e publica conversation.updated só com ids", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  process.env.CHAT_CURSOR_ENABLED = "1";
  process.env.INBOX_SSE_ENABLED = "1";
  const { subscribe } = await import("./bus.js");
  const { conv, cli, org, ana, bia } = await cenario();
  await chamar("assumir", conv.id, ana);
  const t1 = (await estado(conv.id)).updatedAt;
  await new Promise((r) => setTimeout(r, 5));
  const vistos: any[] = [];
  const parar = subscribe((ev) => { if (ev.clientId === cli.id) vistos.push(ev); });
  try {
    await chamar("transferir", conv.id, ana, { toUserId: bia.id, expectedAssignedUserId: ana.id });
    await chamar("transferir", conv.id, bia, { toUserId: bia.id, expectedAssignedUserId: bia.id }); // igual: sem evento
  } finally {
    parar();
  }
  const t2 = (await estado(conv.id)).updatedAt;
  assert.ok(t1 && t2 && t2.getTime() > t1.getTime());
  assert.equal(vistos.length, 1);
  assert.equal(vistos[0].type, "conversation.updated");
  assert.equal(vistos[0].organizationId, org.id);
  assert.deepEqual(Object.keys(vistos[0].data).sort(), ["assignedUserId", "conversationId"]);
  assert.equal(vistos[0].data.assignedUserId, bia.id);
});
