/**
 * 1C.3: com WHATSAPP_CONNECTION_START_ENABLED desligada, as rotas do código de conexão respondem 404 na pilha real,
 * antes do login (sem banco). Ligada, passam pelo login (401 sem sessão).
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

const original = process.env.WHATSAPP_CONNECTION_START_ENABLED;
after(() => {
  if (original === undefined) delete process.env.WHATSAPP_CONNECTION_START_ENABLED;
  else process.env.WHATSAPP_CONNECTION_START_ENABLED = original;
});

const ROTAS: Array<[string, string]> = [
  ["POST", "/api/whatsapp/connection/start"],
  ["POST", "/api/whatsapp/connection/complete"],
  ["GET", "/api/whatsapp/connection/start"],
  ["OPTIONS", "/api/whatsapp/connection/complete"],
];

async function chamar(): Promise<Array<{ status: number; code?: string }>> {
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const out = [];
    for (const [method, path] of ROTAS) {
      const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
      out.push({ status: r.status, code: ((await r.json().catch(() => ({}))) as { code?: string }).code });
    }
    return out;
  } finally {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  }
}

test("chave desligada: 404 NOT_FOUND em tudo, sem login, inclusive preflight", async () => {
  delete process.env.WHATSAPP_CONNECTION_START_ENABLED;
  for (const r of await chamar()) assert.deepEqual(r, { status: 404, code: "NOT_FOUND" });
  process.env.WHATSAPP_CONNECTION_START_ENABLED = "0";
  for (const r of await chamar()) assert.deepEqual(r, { status: 404, code: "NOT_FOUND" });
});

test("chave ligada: sem sessão passa pelo login (401)", async () => {
  process.env.WHATSAPP_CONNECTION_START_ENABLED = "1";
  const [start, complete] = await chamar();
  assert.equal(start.status, 401);
  assert.equal(complete.status, 401);
});
