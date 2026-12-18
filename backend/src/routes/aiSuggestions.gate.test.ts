/**
 * 6.11: com a chave desligada, as quatro rotas respondem 404 na pilha real do Express, antes de login,
 * guard de recurso e trava de módulo (sem banco). Ligada, a mesma rota passa pelo login (401 sem token).
 */
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
const { buildApp } = await import("../app.js");

const original = process.env.AI_SUGGESTIONS_REVIEW_ENABLED;
after(() => {
  if (original === undefined) delete process.env.AI_SUGGESTIONS_REVIEW_ENABLED;
  else process.env.AI_SUGGESTIONS_REVIEW_ENABLED = original;
});

const ROTAS: Array<[string, string]> = [
  ["GET", "/api/ai/suggestions?clientId=c1"],
  ["PATCH", "/api/ai/suggestions/s1"],
  ["POST", "/api/ai/suggestions/s1/approve"],
  ["POST", "/api/ai/suggestions/s1/reject"],
];

async function chamar(extra: { corpo?: string; origin?: boolean } = {}): Promise<Array<{ status: number; code?: string }>> {
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const out = [];
    for (const [method, path] of ROTAS) {
      const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(extra.origin ? { origin: "http://localhost:3000" } : {}) }, body: method === "GET" ? undefined : extra.corpo ?? "{}" });
      out.push({ status: r.status, code: ((await r.json().catch(() => ({}))) as { code?: string }).code });
    }
    return out;
  } finally {
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    });
  }
}

test("chave desligada: 404 NOT_FOUND nas quatro rotas, sem passar pelo login", async () => {
  delete process.env.AI_SUGGESTIONS_REVIEW_ENABLED;
  for (const r of await chamar()) assert.deepEqual(r, { status: 404, code: "NOT_FOUND" });
  process.env.AI_SUGGESTIONS_REVIEW_ENABLED = "0";
  for (const r of await chamar()) assert.equal(r.status, 404);
});

test("chave desligada: corpo JSON inválido, corpo enorme, formulário e preflight também recebem 404", async () => {
  delete process.env.AI_SUGGESTIONS_REVIEW_ENABLED;
  for (const r of await chamar({ corpo: "{isso nao e json" })) assert.equal(r.status, 404);
  for (const r of await chamar({ corpo: JSON.stringify({ x: "a".repeat(2_000_000) }) })) assert.equal(r.status, 404);
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const pre = await fetch(base + "/api/ai/suggestions/s1/approve", { method: "OPTIONS", headers: { origin: "http://localhost:3000", "access-control-request-method": "POST" } });
    assert.equal(pre.status, 404);
    const form = await fetch(base + "/api/ai/suggestions/s1/reject", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "a=1" });
    assert.equal(form.status, 404);
  } finally {
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    });
  }
});

test("chave ligada: a rota passa pelo login (401 sem token)", async () => {
  process.env.AI_SUGGESTIONS_REVIEW_ENABLED = "1";
  for (const r of await chamar()) assert.equal(r.status, 401);
});
