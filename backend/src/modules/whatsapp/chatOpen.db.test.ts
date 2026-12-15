/**
 * openChat: a conversa do cliente A nunca nasce com chip do cliente B (1.3-c).
 * Usuário irrestrito (ADMIN da agência). Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

const f = novaFabrica();
let n = 0;

after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  await f.limpar();
  await prisma.$disconnect();
});

// Cada caso começa sem chip conectado deste arquivo.
beforeEach(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  await prisma.whatsAppInstance.deleteMany({ where: { instanceKey: { startsWith: f.prefixo } } });
});

async function cenario() {
  const { prisma } = await import("../../services/db.js");
  const alheios = await prisma.whatsAppInstance.count({
    where: { status: "CONNECTED", clientId: null, NOT: { instanceKey: { startsWith: f.prefixo } } },
  });
  assert.equal(alheios, 0, "banco de teste com chip compartilhado conectado de fora deste teste");
  const org = await f.organizacao();
  const a = await f.cliente(org);
  const b = await f.cliente(org);
  return { prisma, a, b };
}

async function compartilhado(organizationId: string) {
  const { prisma } = await import("../../services/db.js");
  const k = `${f.prefixo}-chip-0`;
  return prisma.whatsAppInstance.create({ data: { id: k, instanceKey: k, clientId: null, organizationId, name: k, status: "CONNECTED" } });
}

async function abrir(clientId: string, extra: Record<string, unknown> = {}) {
  const { openChat } = await import("./whatsapp.controller.js");
  let status = 200;
  let json: any;
  const res: any = {
    status(c: number) { status = c; return res; },
    json(j: unknown) { json = j; return res; },
  };
  const phone = `+5511${String(910000000 + ++n)}`;
  const { prisma } = await import("../../services/db.js");
  const client = await prisma.client.findUniqueOrThrow({ where: { id: clientId } });
  await openChat({ body: { clientId, phone, ...extra }, user: { id: "agencia", organizationId: client.organizationId, access: null } } as any, res);
  return { status, json };
}

test("só o chip de B conectado: conversa de A dá 409 e não é criada", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, a, b } = await cenario();
  await f.chip(b, { status: "CONNECTED" });
  const r = await abrir(a.id);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "NO_CONNECTED_INSTANCE");
  assert.equal(await prisma.chatConversation.count({ where: { clientId: a.id } }), 0);
});

test("instanceKey do chip de B numa conversa de A dá 409", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma, a, b } = await cenario();
  await f.chip(a, { status: "CONNECTED" });
  const chipB = await f.chip(b, { status: "CONNECTED" });
  const r = await abrir(a.id, { instanceKey: chipB.instanceKey });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "NO_CONNECTED_INSTANCE");
  assert.equal(await prisma.chatConversation.count({ where: { clientId: a.id } }), 0);
});

test("chip de A e compartilhado com id menor: nasce com o chip de A", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { a } = await cenario();
  const comum = await compartilhado(a.organizationId);
  const chipA = await f.chip(a, { status: "CONNECTED" });
  assert.ok(comum.id < chipA.id);
  const r = await abrir(a.id);
  assert.equal(r.status, 201);
  assert.equal(r.json.conversation.chipKey, chipA.instanceKey);
});

test("só o compartilhado conectado: nasce com ele", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { a, b } = await cenario();
  await f.chip(b, { status: "CONNECTED" });
  const comum = await compartilhado(a.organizationId);
  const r = await abrir(a.id);
  assert.equal(r.status, 201);
  assert.equal(r.json.conversation.chipKey, comum.instanceKey);
});

test("conversa existente do mesmo telefone volta sem trocar o chip", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { a } = await cenario();
  const conv = await f.conversa(a, { chipKey: "chip-antigo" });
  await f.chip(a, { status: "CONNECTED" });
  const { openChat } = await import("./whatsapp.controller.js");
  let json: any;
  const res: any = { status() { return res; }, json(j: unknown) { json = j; return res; } };
  await openChat({ body: { clientId: a.id, phone: conv.phone }, user: { id: "agencia", organizationId: a.organizationId, access: null } } as any, res);
  assert.equal(json.conversation.id, conv.id);
  assert.equal(json.conversation.chipKey, "chip-antigo");
});
