/**
 * Fábrica de dados contra o banco de teste: cria o conjunto completo, confere e limpa.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "./dbGuard.js";
import { novaFabrica } from "./factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

async function contar(prefixo: string) {
  const { prisma } = await import("../services/db.js");
  const p = { startsWith: prefixo };
  const r = await Promise.all([
    prisma.organization.count({ where: { id: p } }),
    prisma.client.count({ where: { id: p } }),
    prisma.user.count({ where: { id: p } }),
    prisma.organizationMember.count({ where: { id: p } }),
    prisma.clientMember.count({ where: { id: p } }),
    prisma.whatsAppInstance.count({ where: { id: p } }),
    prisma.chatConversation.count({ where: { id: p } }),
    prisma.chatMessage.count({ where: { id: p } }),
    prisma.whatsAppOutbox.count({ where: { id: p } }),
    prisma.lead.count({ where: { id: p } }),
  ]);
  return r;
}

const fabricas: Array<ReturnType<typeof novaFabrica>> = [];
after(async () => {
  if (!enabled) return;
  for (const f of fabricas) await f.limpar();
  const { prisma } = await import("../services/db.js");
  await prisma.$disconnect();
});

async function conjunto(f: ReturnType<typeof novaFabrica>) {
  const org = await f.organizacao();
  const cli = await f.cliente(org);
  const usr = await f.usuario({ role: "CLIENT", clientIds: [cli.id], modules: ["crm"] });
  const chip = await f.chip(cli);
  const conv = await f.conversa(cli, { chipKey: chip.instanceKey });
  const msg = await f.mensagemChat(conv);
  const fila = await f.linhaFila(cli);
  const lead = await f.lead(cli);
  return { org, cli, usr, chip, conv, msg, fila, lead };
}

test("cria o conjunto completo, confere no banco e limpar() zera tudo", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../services/db.js");
  const f = novaFabrica();
  fabricas.push(f);
  const d = await conjunto(f);

  assert.deepEqual(await contar(f.prefixo), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  const membro = await prisma.clientMember.findFirst({ where: { userId: d.usr.id } });
  assert.deepEqual(membro?.modules, ["crm"]);
  const salva = await prisma.whatsAppOutbox.findUnique({ where: { id: d.fila.id } });
  assert.equal(salva?.status, "PENDING");

  const conta = await f.limpar();
  assert.equal(conta.users, 1);
  assert.equal(conta.whatsapp_outbox, 1);
  assert.deepEqual(await contar(f.prefixo), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test("duas fábricas no mesmo teste não se enxergam", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const a = novaFabrica();
  const b = novaFabrica();
  fabricas.push(a, b);
  assert.notEqual(a.prefixo, b.prefixo);
  await conjunto(a);
  await conjunto(b);

  await a.limpar();
  assert.deepEqual(await contar(a.prefixo), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(await contar(b.prefixo), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  await b.limpar();
  assert.deepEqual(await contar(b.prefixo), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});
