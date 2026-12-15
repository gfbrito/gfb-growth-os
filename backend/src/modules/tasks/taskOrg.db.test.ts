import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

test("tarefa interna: sistema e quem saiu continuam visíveis; de outra organização some", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { internalTaskWhere } = await import("./taskOrg.js");
  const f = novaFabrica();
  const ids: string[] = [];
  try {
    const orgA = await f.organizacao();
    const orgB = await f.organizacao();
    const membroA = await f.usuario({ role: "OWNER", clientIds: [], organizationId: orgA.id });
    const membroB = await f.usuario({ role: "OWNER", clientIds: [], organizationId: orgB.id });
    const saiu = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: orgA.id });
    await prisma.organizationMember.deleteMany({ where: { userId: saiu.id } });
    const nova = async (titulo: string, dados: Record<string, string | null>) => {
      const t = await prisma.task.create({ data: { title: titulo, clientId: null, ...dados } as any });
      ids.push(t.id);
      return t.id;
    };
    const sistema = await nova("sistema", { createdByUserId: null, assignedUserId: null });
    const deA = await nova("de A", { createdByUserId: membroA.id, assignedUserId: null });
    const deQuemSaiu = await nova("de quem saiu", { createdByUserId: saiu.id, assignedUserId: null });
    const deB = await nova("de B", { createdByUserId: membroB.id, assignedUserId: null });
    const deBparaA = await nova("de B para A", { createdByUserId: membroB.id, assignedUserId: membroA.id });

    const visiveisA = new Set((await prisma.task.findMany({ where: { AND: [{ id: { in: ids } }, await internalTaskWhere(orgA.id)] }, select: { id: true } })).map((t) => t.id));
    assert.ok(visiveisA.has(sistema), "tarefa de sistema some para A");
    assert.ok(visiveisA.has(deA));
    assert.ok(visiveisA.has(deQuemSaiu), "tarefa de quem saiu some para A");
    assert.ok(visiveisA.has(deBparaA), "tarefa atribuída a membro de A some");
    assert.ok(!visiveisA.has(deB), "tarefa só de B aparece para A");

    const visiveisB = new Set((await prisma.task.findMany({ where: { AND: [{ id: { in: ids } }, await internalTaskWhere(orgB.id)] }, select: { id: true } })).map((t) => t.id));
    assert.ok(visiveisB.has(deB));
    assert.ok(!visiveisB.has(deA), "tarefa só de A aparece para B");
  } finally {
    await prisma.task.deleteMany({ where: { id: { in: ids } } });
    await f.limpar();
    await prisma.$disconnect();
  }
});
