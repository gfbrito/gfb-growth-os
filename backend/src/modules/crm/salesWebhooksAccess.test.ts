/**
 * Webhooks de venda: só OWNER/ADMIN leem a URL com o segredo ou mexem nos tokens.
 *   cd backend && node --import tsx --test src/modules/crm/salesWebhooksAccess.test.ts
 * As recusas acontecem antes de qualquer consulta ao banco.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { getSalesWebhooks, regenerateSalesWebhookSecret, updateSalesWebhookTokens } = await import("./crm.controller.js");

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

const restricted = [
  { role: "CLIENT", growthRole: "CLIENT_OWNER", clientId: "c1", access: { c1: ["crm"] } },
  { role: "COLLABORATOR", growthRole: "CLIENT_ATTENDANT", clientId: "c1", access: { c1: ["crm"] } },
  { role: "GESTOR", growthRole: "MASTER_AGENCY", clientId: "c1", access: { c1: ["crm"] } },
  { role: "GESTOR", growthRole: "MASTER_AGENCY", access: null },
];

for (const user of restricted) {
  test(`${user.role}${user.access ? " restrito" : ""} não recebe a URL com o segredo nem configura tokens`, async () => {
    for (const handler of [getSalesWebhooks, regenerateSalesWebhookSecret, updateSalesWebhookTokens]) {
      const { res, out } = fakeRes();
      await handler({ user, query: { clientId: "c1" }, body: { clientId: "c1", kiwify: "abc" } } as unknown as Request, res);
      assert.equal(out.status, 403);
      assert.equal(out.body.code, "FULL_ACCESS_REQUIRED");
      assert.ok(!JSON.stringify(out.body).includes("key="));
    }
  });
}
