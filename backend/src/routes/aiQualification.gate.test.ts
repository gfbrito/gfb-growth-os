/**
 * 6.5/2: com AI_LEAD_QUALIFY_UI_ENABLED desligada, as rotas da qualificação respondem 404 na pilha real, antes do login
 * (sem banco). Ligada, passam pelo login (401 sem token).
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

const original = process.env.AI_LEAD_QUALIFY_UI_ENABLED;
after(() => {
  if (original === undefined) delete process.env.AI_LEAD_QUALIFY_UI_ENABLED;
  else process.env.AI_LEAD_QUALIFY_UI_ENABLED = original;
});

const ROTAS: Array<[string, string]> = [
  ["POST", "/api/ai/qualification/batches"],
  ["GET", "/api/ai/qualification/batches/00000000-0000-0000-0000-000000000000?clientId=c1"],
];

async function chamar(): Promise<Array<{ status: number; code?: string }>> {
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const out = [];
    for (const [method, path] of ROTAS) {
      const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
      out.push({ status: r.status, code: ((await r.json().catch(() => ({}))) as { code?: string }).code });
    }
    return out;
  } finally {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  }
}

test("chave desligada: 404 NOT_FOUND nas duas rotas, sem login", async () => {
  delete process.env.AI_LEAD_QUALIFY_UI_ENABLED;
  for (const r of await chamar()) assert.deepEqual(r, { status: 404, code: "NOT_FOUND" });
  process.env.AI_LEAD_QUALIFY_UI_ENABLED = "0";
  for (const r of await chamar()) assert.deepEqual(r, { status: 404, code: "NOT_FOUND" });
});

test("chave ligada: sem token passa pelo login (401)", async () => {
  process.env.AI_LEAD_QUALIFY_UI_ENABLED = "1";
  for (const r of await chamar()) assert.equal(r.status, 401);
});
