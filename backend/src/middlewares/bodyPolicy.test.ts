/**
 * Testes unitários (puros) da política de corpo: formulário recusado em /api.
 *   cd backend && node --import tsx --test src/middlewares/bodyPolicy.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { rejectFormBodies } from "./bodyPolicy.js";

function run(path: string, contentType?: string) {
  const req = { path, headers: contentType ? { "content-type": contentType } : {} } as unknown as Request;
  let status = 0;
  let passed = false;
  const res = {
    status(c: number) {
      status = c;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  rejectFormBodies(req, res, () => {
    passed = true;
  });
  return passed ? "next" : status;
}

test("formulário em /api é recusado com 415", () => {
  assert.equal(run("/api/admin/users", "application/x-www-form-urlencoded"), 415);
  assert.equal(run("/api/crm/leads", "multipart/form-data; boundary=x"), 415);
  assert.equal(run("/api/admin/users", "Application/X-WWW-Form-Urlencoded; charset=utf-8"), 415);
});

test("JSON, sem corpo e webhooks de venda passam", () => {
  assert.equal(run("/api/admin/users", "application/json"), "next");
  assert.equal(run("/api/auth/logout"), "next");
  assert.equal(run("/api/webhooks/eduzz", "application/x-www-form-urlencoded"), "next");
  assert.equal(run("/api/webhooks/hotmart", "application/x-www-form-urlencoded"), "next");
  // fora de /api (SPA) não é com este middleware
  assert.equal(run("/login", "application/x-www-form-urlencoded"), "next");
});
