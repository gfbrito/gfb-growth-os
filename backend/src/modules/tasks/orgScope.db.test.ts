import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

test("rotas reais isolam tarefas, rotinas, relatórios e mídia entre organizações", { skip: !process.env.DATABASE_URL?.includes("_test") }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { apiRoutes } = await import("../../routes/api.routes.js");
  const { requireApiAuth } = await import("../../middlewares/auth.js");
  const f = novaFabrica();
  const a = await f.cliente(), b = await f.cliente();
  const ua = await f.usuario({ role: "OWNER", clientIds: [], organizationId: a.organizationId });
  const ub = await f.usuario({ role: "OWNER", clientIds: [], organizationId: b.organizationId });
  const task = await prisma.task.create({ data: { id: `${f.prefixo}-task`, title: "A", clientId: a.id, createdByUserId: ua.id } });
  const internal = await prisma.task.create({ data: { id: `${f.prefixo}-internal`, title: "Interna A", createdByUserId: ua.id } });
  const own = await prisma.task.create({ data: { id: `${f.prefixo}-own`, title: "Interna B", createdByUserId: ub.id, status: "AWAITING_APPROVAL", checklists: [{ id: "item", title: "Item", done: false }] } });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { if (req.headers["x-role"]) req.user = { id: ub.id, name: "B", role: String(req.headers["x-role"]), growthRole: "MASTER_AGENCY", organizationId: b.organizationId, access: null } as any; next(); });
  app.use(requireApiAuth, apiRoutes);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (path: string, role = "OWNER", method = "GET", body?: object) => fetch(url + path, { method, headers: { "x-role": role, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    assert.equal((await fetch(url + "/api/tasks")).status, 401);
    for (const role of ["OWNER", "ADMIN"]) {
      for (const id of [task.id, internal.id]) {
        for (const path of [`/api/tasks/${id}`, `/api/tasks/${id}/comments`, `/api/tasks/${id}/history`]) assert.equal((await request(path, role)).status, 404, path);
        for (const [suffix, method, body] of [
          ["comments", "POST", { body: "invadido" }],
          ["approve", "POST", {}],
          ["request-changes", "POST", { comment: "invadido" }],
          ["checklist/inexistente", "PATCH", { completed: true }],
        ] as const) assert.equal((await request(`/api/tasks/${id}/${suffix}`, role, method, body)).status, 404, suffix);
        assert.equal((await request(`/api/tasks/${id}`, role, "PATCH", { title: "invadida" })).status, 404);
        assert.equal((await request(`/api/tasks/${id}`, role, "DELETE")).status, 404);
      }
      assert.equal((await request(`/api/tasks/${own.id}/comments`, role)).status, 200);
      assert.equal((await request(`/api/tasks/${own.id}/history`, role)).status, 200);
      assert.equal((await request("/api/task-routines", role)).status, 200);
      assert.equal((await request("/api/agency/task-routines", role)).status, 200);
      const list = await (await request("/api/tasks", role)).json() as { tasks: { id: string }[] };
      assert(list.tasks.some((t) => t.id === own.id));
      assert(!list.tasks.some((t) => t.id === task.id || t.id === internal.id));
      assert.equal((await request(`/api/clients/${a.id}/task-routines`, role)).status, 404);
      assert.equal((await request(`/api/clients/${a.id}/task-routines/nonexistent`, role, "PUT", { enabled: false })).status, 404);
      assert.equal((await request(`/api/reports/${a.id}/config`, role)).status, 404);
      assert.equal((await request(`/api/media/files?clientId=${a.id}`, role)).status, 404);
      assert.equal((await request(`/api/reports/${b.id}/config`, role)).status, 200);
      assert.equal((await request(`/api/media/files?clientId=${b.id}`, role)).status, 200);
    }
    assert.equal((await request("/api/task-routines", "SUPER_ADMIN")).status, 200);
    assert.equal((await request("/api/agency/task-routines", "SUPER_ADMIN")).status, 200);
    assert.equal((await request(`/api/tasks/${own.id}/comments`, "OWNER", "POST", { body: "Comentário próprio" })).status, 201);
    assert.equal((await request(`/api/tasks/${own.id}/checklist/item`, "OWNER", "PATCH", {})).status, 200);
    assert.equal((await request(`/api/tasks/${own.id}/request-changes`, "OWNER", "POST", { comment: "Ajustar" })).status, 200);
    await prisma.task.update({ where: { id: own.id }, data: { status: "AWAITING_APPROVAL" } });
    assert.equal((await request(`/api/tasks/${own.id}/approve`, "OWNER", "POST", {})).status, 200);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await prisma.task.deleteMany({ where: { id: { in: [task.id, internal.id, own.id] } } });
    await f.limpar(); await prisma.$disconnect();
  }
});
