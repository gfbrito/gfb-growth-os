/**
 * 2.1a: assumir e soltar a conversa (CONVERSATION_ASSIGN_ENABLED). Sem ALLOW_DB_TESTS=1 pula.
 *   cd backend && ALLOW_DB_TESTS=1 node --import tsx --test src/modules/inbox/responsavel.db.test.ts
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = novaFabrica();
const ENV = ["CONVERSATION_ASSIGN_ENABLED", "CHAT_CURSOR_ENABLED", "INBOX_SSE_ENABLED"] as const;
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
  await f.limpar();
  await prisma.$disconnect();
});

type Pessoa = { id: string; organizationId: string; role: string; access: Record<string, string[]> | null };

function quem(u: { id: string }, organizationId: string, role: string, access: Record<string, string[]> | null = null): Pessoa {
  return { id: u.id, organizationId, role, access };
}

async function chamar(acao: "assumir" | "soltar", convId: string, user: Pessoa) {
  const { assumirConversa, soltarConversa } = await import("./responsavel.js");
  let status = 200;
  let json: any;
  const res: any = {
    status(c: number) { status = c; return res; },
    json(j: unknown) { json = j; return res; },
  };
  const req = { params: { id: convId }, body: {}, user } as any;
  await (acao === "assumir" ? assumirConversa : soltarConversa)(req, res);
  return { status, json };
}

async function cenario() {
  const { prisma } = await import("../../services/db.js");
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const conv = await f.conversa(cli);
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
  };
}

async function estado(convId: string) {
  const { prisma } = await import("../../services/db.js");
  return prisma.chatConversation.findUniqueOrThrow({ where: { id: convId }, select: { assignedUserId: true, assignedAt: true, updatedAt: true } });
}

test("chave desligada: assumir e soltar respondem 404 e nada grava", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  delete process.env.CONVERSATION_ASSIGN_ENABLED;
  const { conv, ana } = await cenario();
  assert.equal((await chamar("assumir", conv.id, ana)).status, 404);
  assert.equal((await chamar("soltar", conv.id, ana)).status, 404);
  assert.equal((await estado(conv.id)).assignedUserId, null);
});

test("livre: assume; repetir pelo mesmo é 200 sem regravar; outro recebe 409 com o nome", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { conv, ana, bia, nomeAna } = await cenario();
  const r1 = await chamar("assumir", conv.id, ana);
  assert.equal(r1.status, 200);
  assert.equal(r1.json.conversation.assignedUserId, ana.id);
  const e1 = await estado(conv.id);
  assert.equal(e1.assignedUserId, ana.id);
  assert.ok(e1.assignedAt);

  const r2 = await chamar("assumir", conv.id, ana);
  assert.equal(r2.status, 200);
  assert.equal((await estado(conv.id)).assignedAt?.getTime(), e1.assignedAt!.getTime());

  const r3 = await chamar("assumir", conv.id, bia);
  assert.equal(r3.status, 409);
  assert.equal(r3.json.code, "CONVERSA_COM_OUTRO");
  assert.deepEqual(r3.json.assignedUser, { id: ana.id, name: nomeAna });
  assert.ok(r3.json.error.includes(nomeAna));
  assert.equal((await estado(conv.id)).assignedUserId, ana.id);
});

test("corrida: dois assumindo ao mesmo tempo, um ganha e o outro recebe 409", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  for (const cursor of ["0", "1"]) {
    process.env.CHAT_CURSOR_ENABLED = cursor;
    for (let rodada = 0; rodada < 5; rodada++) {
      const { conv, ana, bia } = await cenario();
      const [ra, rb] = await Promise.all([chamar("assumir", conv.id, ana), chamar("assumir", conv.id, bia)]);
      const status = [ra.status, rb.status].sort();
      assert.deepEqual(status, [200, 409], `cursor=${cursor} rodada ${rodada}`);
      const vencedor = ra.status === 200 ? ana.id : bia.id;
      assert.equal((await estado(conv.id)).assignedUserId, vencedor);
      const perdedor = ra.status === 409 ? ra : rb;
      assert.equal(perdedor.json.assignedUser.id, vencedor);
    }
  }
});

test("outra organização: assumir e soltar dão 404 e nada muda", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { conv, ana } = await cenario();
  assert.equal((await chamar("assumir", conv.id, ana)).status, 200);
  const outraOrg = await f.organizacao();
  const outroCli = await f.cliente(outraOrg);
  const intruso = await f.usuario({ role: "OWNER", clientIds: [], organizationId: outraOrg.id });
  const restritoFora = await f.usuario({ role: "COLLABORATOR", clientIds: [outroCli.id], modules: ["whatsapp"] });
  for (const u of [quem(intruso, outraOrg.id, "OWNER", null), quem(restritoFora, outraOrg.id, "COLLABORATOR", { [outroCli.id]: ["whatsapp"] })]) {
    const a = await chamar("assumir", conv.id, u);
    assert.equal(a.status, 404);
    assert.equal(JSON.stringify(a.json).includes(ana.id), false);
    assert.equal((await chamar("soltar", conv.id, u)).status, 404);
  }
  assert.equal((await estado(conv.id)).assignedUserId, ana.id);
});

test("restrito sem o cliente, ou sem o módulo whatsapp nele, recebe 404", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { org, conv } = await cenario();
  const outroCli = await f.cliente(org);
  const semCliente = await f.usuario({ role: "COLLABORATOR", clientIds: [outroCli.id], modules: ["whatsapp"] });
  assert.equal((await chamar("assumir", conv.id, quem(semCliente, org.id, "COLLABORATOR", { [outroCli.id]: ["whatsapp"] }))).status, 404);
  const semModulo = await f.usuario({ role: "COLLABORATOR", clientIds: [conv.clientId], modules: ["crm"] });
  assert.equal((await chamar("assumir", conv.id, quem(semModulo, org.id, "COLLABORATOR", { [conv.clientId]: ["crm"] }))).status, 404);
  assert.equal((await estado(conv.id)).assignedUserId, null);
});

test("409 não mostra nome de responsável de outra organização", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { prisma, conv, bia } = await cenario();
  const outraOrg = await f.organizacao();
  const estranho = await f.usuario({ role: "OWNER", clientIds: [], organizationId: outraOrg.id });
  await prisma.chatConversation.update({ where: { id: conv.id }, data: { assignedUserId: estranho.id, assignedAt: new Date() } });
  const r = await chamar("assumir", conv.id, bia);
  assert.equal(r.status, 409);
  assert.equal(r.json.assignedUser, null);
  const corpo = JSON.stringify(r.json);
  assert.equal(corpo.includes(estranho.id), false);
  assert.equal(corpo.includes(estranho.name as string), false);
});

test("soltar: outro atendente 403; o responsável solta; ADMIN solta de outro; livre é 200", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { conv, ana, bia, admin } = await cenario();
  await chamar("assumir", conv.id, ana);
  const proibido = await chamar("soltar", conv.id, bia);
  assert.equal(proibido.status, 403);
  assert.equal(proibido.json.code, "SOLTAR_PROIBIDO");
  assert.equal((await estado(conv.id)).assignedUserId, ana.id);

  const r = await chamar("soltar", conv.id, ana);
  assert.equal(r.status, 200);
  assert.equal(r.json.conversation.assignedUserId, null);
  const e = await estado(conv.id);
  assert.equal(e.assignedUserId, null);
  assert.equal(e.assignedAt, null);

  await chamar("assumir", conv.id, bia);
  assert.equal((await chamar("soltar", conv.id, admin)).status, 200);
  assert.equal((await estado(conv.id)).assignedUserId, null);
  assert.equal((await chamar("soltar", conv.id, bia)).status, 200);
  // Depois de soltar, outro assume
  assert.equal((await chamar("assumir", conv.id, ana)).status, 200);
});

test("usuário apagado: a conversa fica livre (FK SET NULL)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  const { prisma, conv, ana, bia } = await cenario();
  await chamar("assumir", conv.id, ana);
  await prisma.user.delete({ where: { id: ana.id } });
  assert.equal((await estado(conv.id)).assignedUserId, null);
  assert.equal((await chamar("assumir", conv.id, bia)).status, 200);
});

test("cursor ligado: assumir e soltar marcam updated_at", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  process.env.CHAT_CURSOR_ENABLED = "1";
  const { conv, ana } = await cenario();
  assert.equal((await estado(conv.id)).updatedAt, null);
  await chamar("assumir", conv.id, ana);
  const t1 = (await estado(conv.id)).updatedAt;
  assert.ok(t1);
  await new Promise((r) => setTimeout(r, 5));
  await chamar("soltar", conv.id, ana);
  const t2 = (await estado(conv.id)).updatedAt;
  assert.ok(t2 && t2.getTime() > t1!.getTime());
});

test("SSE: conversation.updated só com ids, uma vez por mudança", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  process.env.INBOX_SSE_ENABLED = "1";
  const { subscribe } = await import("./bus.js");
  const { conv, org, cli, ana } = await cenario();
  const vistos: any[] = [];
  const parar = subscribe((ev) => { if (ev.clientId === cli.id) vistos.push(ev); });
  try {
    await chamar("assumir", conv.id, ana);
    await chamar("assumir", conv.id, ana); // já é dela: sem evento
    await chamar("soltar", conv.id, ana);
  } finally {
    parar();
  }
  assert.equal(vistos.length, 2);
  for (const ev of vistos) {
    assert.equal(ev.type, "conversation.updated");
    assert.equal(ev.organizationId, org.id);
    assert.deepEqual(Object.keys(ev.data).sort(), ["assignedUserId", "conversationId"]);
  }
  assert.equal(vistos[0].data.assignedUserId, ana.id);
  assert.equal(vistos[1].data.assignedUserId, null);
});
