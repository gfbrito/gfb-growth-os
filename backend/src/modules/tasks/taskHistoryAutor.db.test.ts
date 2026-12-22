/**
 * GT.2: task_history.author_id anulável. Evento sem autor (sistema/antigo) é lido pela rota
 * GET /api/tasks/:id/history sem erro; evento com autor devolve o id; apagar o usuário zera o id.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const skip = process.env.ALLOW_DB_TESTS !== "1" || !process.env.DATABASE_URL?.includes("_test");

test("histórico com autor nulo é lido pela rota; com autor traz o id; excluir o usuário zera o id", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { apiRoutes } = await import("../../routes/api.routes.js");
  const { requireApiAuth } = await import("../../middlewares/auth.js");
  const f = novaFabrica();
  const cli = await f.cliente();
  const u = await f.usuario({ role: "OWNER", clientIds: [], organizationId: cli.organizationId });
  const autor = await f.usuario({ role: "GESTOR", clientIds: [], organizationId: cli.organizationId });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: u.id, name: "U", role: "OWNER", growthRole: "MASTER_AGENCY", organizationId: cli.organizationId, access: null } as any;
    next();
  });
  app.use(requireApiAuth, apiRoutes);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const t = await prisma.task.create({ data: { id: `${f.prefixo}-th`, title: "Histórico GT.2", clientId: cli.id, organizationId: cli.organizationId } });
    const base = { taskId: t.id, type: "UPDATED", authorName: "Sistema" };
    await prisma.taskHistoryEvent.create({ data: { ...base, id: `${f.prefixo}-h1`, authorId: null, createdAt: new Date("2030-01-01T10:00:00Z") } });
    await prisma.taskHistoryEvent.create({ data: { ...base, id: `${f.prefixo}-h2`, authorId: autor.id, authorName: "Autor", createdAt: new Date("2030-01-02T10:00:00Z") } });
    // escritor atual (sem authorId) continua válido
    await prisma.taskHistoryEvent.create({ data: { ...base, id: `${f.prefixo}-h3`, createdAt: new Date("2030-01-03T10:00:00Z") } });

    const ler = async () => {
      const r = await fetch(`${url}/api/tasks/${t.id}/history`);
      assert.equal(r.status, 200);
      return ((await r.json()) as { events: { id: string; authorId: string | null; authorName: string }[] }).events;
    };
    let ev = await ler();
    const porId = (id: string) => ev.find((e) => e.id === `${f.prefixo}-${id}`)!;
    assert.equal(ev.length, 3);
    assert.equal(porId("h1").authorId, null);
    assert.equal(porId("h1").authorName, "Sistema");
    assert.equal(porId("h2").authorId, autor.id);
    assert.equal(porId("h3").authorId, null);

    // FK ON DELETE SET NULL: o histórico sobrevive à exclusão do usuário
    await prisma.user.delete({ where: { id: autor.id } });
    ev = await ler();
    assert.equal(porId("h2").authorId, null);
    assert.equal(porId("h2").authorName, "Autor");
  } finally {
    server.close();
    await prisma.taskHistoryEvent.deleteMany({ where: { id: { startsWith: f.prefixo } } });
    await f.limpar();
    await prisma.$disconnect();
  }
});
