/**
 * HUB.20: com HUB_BASELINE_ENABLED desligada (ou HUB_DISABLED=1), as rotas respondem 404 na pilha real, antes do login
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

const guardado = { on: process.env.HUB_BASELINE_ENABLED, off: process.env.HUB_DISABLED };
after(() => {
  for (const [k, v] of [["HUB_BASELINE_ENABLED", guardado.on], ["HUB_DISABLED", guardado.off]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const ROTAS: Array<[string, string]> = [
  ["POST", "/api/hub/episodes"],
  ["GET", "/api/hub/episodes/weekly"],
  ["POST", "/api/hub/episodes/weekly"],
];

async function chamar(rotas = ROTAS): Promise<Array<{ status: number; code?: string }>> {
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const out = [];
    for (const [method, path] of rotas) {
      const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
      out.push({ status: r.status, code: ((await r.json().catch(() => ({}))) as { code?: string }).code });
    }
    return out;
  } finally {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  }
}

test("chave desligada ou freio do hub: 404 NOT_FOUND em todas as rotas, sem login", async () => {
  delete process.env.HUB_DISABLED;
  delete process.env.HUB_BASELINE_ENABLED;
  for (const r of await chamar()) assert.deepEqual(r, { status: 404, code: "NOT_FOUND" });
  process.env.HUB_BASELINE_ENABLED = "true";
  for (const r of await chamar()) assert.deepEqual(r, { status: 404, code: "NOT_FOUND" });
  process.env.HUB_BASELINE_ENABLED = "1";
  process.env.HUB_DISABLED = "1";
  for (const r of await chamar()) assert.deepEqual(r, { status: 404, code: "NOT_FOUND" });
});

test("chave ligada: sem token passa pelo login (401)", async () => {
  delete process.env.HUB_DISABLED;
  process.env.HUB_BASELINE_ENABLED = "1";
  for (const r of await chamar()) assert.equal(r.status, 401);
});
