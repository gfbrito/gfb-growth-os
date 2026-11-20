/**
 * IAM-2 fora do CRM: atendente não cria/apaga lançamento, não exporta, não cria
 * webhook de saída e não configura chips. As recusas vêm antes de qualquer consulta.
 *   cd backend && node --import tsx --test src/middlewares/denyAttendant.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { denyAttendant } = await import("./access.js");
const launch = await import("../modules/launches/launch.controller.js");
const whatsapp = await import("../modules/whatsapp/whatsapp.controller.js");

function fakeRes() {
  const out: { status: number; body: any } = { status: 200, body: undefined };
  const res = {
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      return res;
    },
  };
  return { res: res as unknown as Response, out };
}

const attendant = { role: "COLLABORATOR", growthRole: "CLIENT_ATTENDANT", clientId: "c1", access: { c1: ["whatsapp"] } };

test("helper: só o atendente é recusado", () => {
  for (const growthRole of ["CLIENT_OWNER", "MASTER_AGENCY", undefined]) {
    const { res, out } = fakeRes();
    assert.equal(denyAttendant({ user: { growthRole } } as unknown as Request, res, "x"), false);
    assert.equal(out.status, 200);
  }
  const { res, out } = fakeRes();
  assert.equal(denyAttendant({ user: attendant } as unknown as Request, res, "excluir"), true);
  assert.equal(out.status, 403);
  assert.equal(out.body.code, "ATTENDANT_DENIED");
});

const handlers = {
  createLaunch: launch.createLaunch,
  updateLaunch: launch.updateLaunch,
  deleteLaunch: launch.deleteLaunch,
  removeGroup: launch.removeGroup,
  exportLeadsCsv: launch.exportLeadsCsv,
  createWebhook: launch.createWebhook,
  testWebhook: launch.testWebhook,
  createInstance: whatsapp.createInstance,
  toggleInstanceStatus: whatsapp.toggleInstanceStatus,
  connectInstance: whatsapp.connectInstance,
};

for (const [name, handler] of Object.entries(handlers)) {
  test(`atendente recebe 403 em ${name}`, async () => {
    const { res, out } = fakeRes();
    const req = {
      user: attendant,
      params: { id: "l1", webhookId: "w1", groupId: "g1", instanceKey: "k1" },
      query: {},
      body: { name: "x", targetUrl: "https://atacante.example/h", events: ["lead.joined"] },
    } as unknown as Request;
    await handler(req, res);
    assert.equal(out.status, 403);
    assert.equal(out.body.code, "ATTENDANT_DENIED");
  });
}
