import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

test("lançamentos, conversões e entradas isolam OWNER e ADMIN por organização", { skip: !process.env.DATABASE_URL?.includes("_test") }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  await import("../../app.js");
  const { prisma } = await import("../../services/db.js");
  const { apiRoutes } = await import("../../routes/api.routes.js");
  const f = novaFabrica();
  const a = await f.cliente(), b = await f.cliente();
  const launch = await prisma.launch.create({ data: { id: `${f.prefixo}-launch`, clientId: a.id, name: "A", slug: `${f.prefixo}-launch`, groupNamePattern: "Grupo {n}", createdAt: new Date() } });
  const own = await prisma.launch.create({ data: { id: `${f.prefixo}-own`, clientId: b.id, name: "B", slug: `${f.prefixo}-own`, groupNamePattern: "Grupo {n}", createdAt: new Date() } });
  const rule = await prisma.conversionRule.create({ data: { clientId: a.id, name: "A", stage: "NEW", metaEvent: "Lead", allowedSender: "BOTH" } });
  const ownRule = await prisma.conversionRule.create({ data: { clientId: b.id, name: "B", stage: "NEW", metaEvent: "Lead", allowedSender: "BOTH" } });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: "test", name: "Test", role: String(req.headers["x-role"]), growthRole: "MASTER_AGENCY", organizationId: b.organizationId, access: null } as any; next(); });
  app.use(apiRoutes);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>(r => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (path: string, role: string, method = "GET", body?: object) => fetch(url + path, { method, headers: { "x-role": role, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const clickCodes: string[] = [];
  try {
    for (const role of ["OWNER", "ADMIN"]) {
      for (const path of [`/api/launches?clientId=${a.id}`, `/api/launches/${launch.id}`, `/api/launches/${launch.id}/groups`, `/api/launches/groups?launchId=${launch.id}`, `/api/crm/conversions/review-queue?clientId=${a.id}`, `/api/crm/conversions/audit-logs?clientId=${a.id}`]) assert.equal((await request(path, role)).status, 404, path);
      assert.equal((await request("/api/launches", role, "POST", { clientId: a.id, name: "X" })).status, 404);
      assert.equal((await request("/api/crm/conversions/settings", role, "PATCH", { clientId: a.id })).status, 404);
      assert.equal((await request(`/api/crm/conversions/rules/${rule.id}`, role, "PATCH", { name: "Invasão" })).status, 404);
      assert.equal((await request(`/api/crm/conversions/rules/${ownRule.id}`, role, "PATCH", { name: "Própria" })).status, 200);
      for (const path of ["/api/whatsapp/inbound-webhook", "/api/whatsapp/click-redirect"]) assert.equal((await request(path, role, "POST", { clientId: a.id, phone: "+5511999999999", phoneDestination: "+5511999999999" })).status, 404, path);
      assert.equal((await request(`/api/launches/${own.id}/groups`, role)).status, 200);
      assert.equal((await request(`/api/crm/conversions/review-queue?clientId=${b.id}`, role)).status, 200);
      const click = await request("/api/whatsapp/click-redirect", role, "POST", { clientId: b.id, phoneDestination: "+5511999999999" });
      assert.equal(click.status, 200); clickCodes.push((await click.json() as { code: string }).code);
      assert.equal((await request("/api/whatsapp/inbound-webhook", role, "POST", { clientId: b.id, phone: "+5511888888888", messageText: "Olá" })).status, 200);
    }
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    await prisma.conversionRule.deleteMany({ where: { id: { in: [rule.id, ownRule.id] } } });
    await prisma.websiteClickIntent.deleteMany({ where: { key: { in: clickCodes } } });
    await prisma.launch.deleteMany({ where: { id: { in: [launch.id, own.id] } } });
    await f.limpar(); await prisma.$disconnect();
  }
});
