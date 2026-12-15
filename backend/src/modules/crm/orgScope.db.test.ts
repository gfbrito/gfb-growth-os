import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

test("OWNER e ADMIN isolam clientes, pixels e CRM entre organizações", { skip: process.env.ALLOW_DB_TESTS !== "1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  await import("../../app.js"); // Instala a mesma serialização de BigInt usada pela aplicação.
  const { prisma } = await import("../../services/db.js");
  const { clientRoutes } = await import("../clients/clients.routes.js");
  const { pixelRoutes } = await import("../tracking/pixels.routes.js");
  const crm = await import("./crm.controller.js");
  const dash = await import("../dashboard/dashboard.controller.js");
  const notes = await import("../dashboard/reports.notes.js");
  const wa = await import("../whatsapp/whatsapp.admin.controller.js");
  const hooks = await import("../webhooks/webhook.controller.js");
  const broadcasts = await import("./crm.broadcasts.js");
  const f = novaFabrica();
  const a = await f.cliente(), b = await f.cliente();
  const lead = await prisma.lead.create({ data: { clientId: a.id, name: "Org A", email: `${f.prefixo}@example.test`, phone: "+5511999999999", lastSeen: new Date() } });
  const ownLead = await prisma.lead.create({ data: { clientId: b.id, name: "Org B", email: `${f.prefixo}b@example.test`, phone: "+5511888888888", lastSeen: new Date() } });
  const recovery = await prisma.recoveryItem.create({ data: { id: `${f.prefixo}-recovery`, clientId: a.id, customerName: "A", customerPhone: "1", customerEmail: "a@x.test", productName: "Produto", amountCents: 100n, type: "PENDING", platform: "MANUAL", createdAt: new Date() } });
  const rule = await prisma.automationRule.create({ data: { id: `${f.prefixo}-rule`, clientId: a.id, title: "A", triggerType: "TEST", templateMessage: "Oi" } });
  const notification = await prisma.operationalNotification.create({ data: { id: `${f.prefixo}-notification`, clientId: a.id, title: "A", message: "A", severity: "INFO", createdAt: new Date() } });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: "test", name: "Test", role: String(req.headers["x-role"] || "OWNER"), organizationId: req.headers["x-no-org"] ? null : b.organizationId, clientId: b.id, access: ["GESTOR", "CLIENT"].includes(String(req.headers["x-role"])) ? { [b.id]: ["crm"] } : null } as any; next(); });
  app.get("/dashboard", dash.getAgencyDashboard); app.get("/dashboard/:clientId", dash.getClientDashboard); app.get("/export", dash.exportExecutiveReport);
  app.get("/wa", wa.getWhatsAppStatus); app.get("/gateway", wa.getGatewaySettings); app.put("/gateway", wa.putGatewaySettings); app.put("/pause/:clientId", wa.setClientSendsPaused);
  app.get("/timeline/:id", hooks.getLeadTimeline); app.post("/simulate", hooks.simulateWebhook); app.get("/broadcast/:clientId", broadcasts.listBroadcasts);
  app.get("/notes/:clientId/:mes", notes.getReportNote); app.put("/notes/:clientId/:mes", notes.putReportNote);
  app.use(pixelRoutes); app.use(clientRoutes);
  app.get("/crm/leads", crm.listLeads); app.post("/crm/leads", crm.createLead); app.patch("/crm/leads/:id", crm.updateLead);
  for (const [path, handler] of [["sales", crm.listSales], ["products", crm.listProducts], ["recovery", crm.listRecovery], ["automations", crm.listAutomations], ["birthday", crm.checkBirthdayLeads], ["subscriptions", crm.listSubscriptions], ["notifications", crm.listNotifications], ["webhooks", crm.getSalesWebhooks]] as const) app.get(`/crm/${path}`, handler);
  app.patch("/crm/recovery/:id", crm.updateRecoveryStatus); app.patch("/crm/automations/:id", crm.updateAutomation); app.patch("/crm/notifications/:id", crm.markNotificationRead);
  app.get("/crm/settings", crm.getCrmSettings); app.put("/crm/settings", crm.updateCrmSettings);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>(r => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (path: string, role: string, method = "GET", body?: object) => fetch(url + path, { method, headers: { "x-role": role, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    for (const path of ["/dashboard", `/dashboard/${b.id}`, "/export", "/wa", "/gateway", `/timeline/${ownLead.id}`, `/broadcast/${b.id}`, `/notes/${b.id}/2026-01`]) assert.equal((await fetch(url + path, { headers: { "x-no-org": "1" } })).status, 401, path);
    for (const role of ["OWNER", "ADMIN"]) {
      for (const path of [`/dashboard/${a.id}`, `/wa?clientId=${a.id}`, `/timeline/${lead.id}`, `/notes/${a.id}/2026-01`, `/broadcast/${a.id}`]) assert.equal((await request(path, role)).status, 404, path);
      assert.equal((await request(`/simulate?clientId=${a.id}`, role, "POST", { amountCents: 100 })).status, 404);
      assert.equal((await request(`/pause/${a.id}`, role, "PUT", { paused: true })).status, 404);
      assert.equal((await request(`/notes/${a.id}/2026-01`, role, "PUT", { texto: "x" })).status, 404);
      for (const path of ["/dashboard", `/dashboard/${b.id}`, `/wa?clientId=${b.id}`, `/timeline/${ownLead.id}`, `/notes/${b.id}/2026-01`]) assert.equal((await request(path, role)).status, 200, path);
      for (const path of [`/api/clients/${a.id}`, `/api/clients/${a.id}/pixels`, `/crm/leads?clientId=${a.id}`, `/crm/settings?clientId=${a.id}`]) assert.equal((await request(path, role)).status, 404, path);
      for (const path of ["sales", "products", "recovery", "automations", "birthday", "subscriptions", "notifications", "webhooks"]) {
        assert.equal((await request(`/crm/${path}?clientId=${a.id}`, role)).status, 404, path);
        assert.equal((await request(`/crm/${path}?clientId=${b.id}`, role)).status, 200, path);
        const all = await request(`/crm/${path}`, role);
        assert.equal(all.status, path === "webhooks" ? 404 : 200, path);
        assert.ok(!(await all.text()).includes(a.id), path);
      }
      for (const [path, body] of [[`/crm/recovery/${recovery.id}`, { status: "DONE" }], [`/crm/automations/${rule.id}`, { isActive: false }], [`/crm/notifications/${notification.id}`, {}]] as const) assert.equal((await request(path, role, "PATCH", body)).status, 404, path);
      assert.equal((await request(`/crm/leads/${lead.id}`, role, "PATCH", { name: "invadido" })).status, 404);
      assert.equal((await request("/crm/leads", role, "POST", { clientId: a.id, name: "X", email: "x@example.test", phone: "+5511987654321" })).status, 404);
      assert.equal((await request(`/api/clients/${b.id}`, role)).status, 200);
      assert.equal((await request(`/api/clients/${b.id}/pixels`, role)).status, 200);
      assert.equal((await request(`/crm/settings?clientId=${b.id}`, role)).status, 200);
      const response = await request("/crm/leads", role); assert.equal(response.status, 200);
      const payload = await response.json() as { leads: Array<{id: string}> };
      assert.deepEqual(payload.leads.map(l => l.id), [ownLead.id]);
      assert.equal((await request(`/crm/leads/${ownLead.id}`, role, "PATCH", { name: "Próprio" })).status, 200);
    }
    for (const role of ["GESTOR", "CLIENT"]) {
      assert.equal((await request(`/dashboard/${b.id}`, role)).status, 200);
      assert.equal((await request(`/timeline/${ownLead.id}`, role)).status, 200);
      assert.equal((await request(`/timeline/${lead.id}`, role)).status, 404);
    }
    assert.equal((await fetch(url + `/wa?clientId=${a.id}`, { headers: { "x-role": "SUPER_ADMIN", "x-no-org": "1" } })).status, 200);
    assert.equal((await request(`/wa?clientId=${a.id}`, "SUPER_ADMIN")).status, 200);
    assert.equal((await request(`/pause/${a.id}`, "SUPER_ADMIN", "PUT", { paused: false })).status, 200);
    assert.equal((await request(`/timeline/${lead.id}`, "SUPER_ADMIN")).status, 200);
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    await prisma.recoveryItem.deleteMany({ where: { id: recovery.id } });
    await prisma.automationRule.deleteMany({ where: { id: rule.id } });
    await prisma.operationalNotification.deleteMany({ where: { id: notification.id } });
    await prisma.lead.deleteMany({ where: { id: { in: [lead.id, ownLead.id] } } });
    await f.limpar(); await prisma.$disconnect();
  }
});
