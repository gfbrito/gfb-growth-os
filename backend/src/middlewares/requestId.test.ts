/**
 * Testes unitários (puros) do X-Request-Id: aceitação, geração e cabeçalho de resposta.
 *   cd backend && node --import tsx --test src/middlewares/requestId.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { resolveRequestId, requestIdMiddleware } = await import("./requestId.js");

test("aceita X-Request-Id válido (alfanumérico e hífen, até 64 caracteres)", () => {
  assert.equal(resolveRequestId("a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"), "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6");
  assert.equal(resolveRequestId("req-42-ABC"), "req-42-ABC");
  assert.equal(resolveRequestId("x".repeat(64)), "x".repeat(64));
});

test("recusa valores inválidos e gera um id novo", () => {
  const invalidos = [
    "x".repeat(65),
    "com espaco",
    "com_underline",
    "quebra\nlinha",
    "log;injection",
    "acento-é",
    "",
    undefined,
    ["dois", "valores"],
  ];
  for (const v of invalidos) {
    const id = resolveRequestId(v as string | string[] | undefined);
    assert.match(id, /^[0-9a-f]{16}$/, `deveria gerar id para ${JSON.stringify(v)}`);
  }
});

test("ids gerados são distintos entre requisições", () => {
  assert.notEqual(resolveRequestId(undefined), resolveRequestId(undefined));
});

test("middleware define req.reqId, req.log e o header de resposta", () => {
  const headers: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => (headers[k] = v) } as any;
  const req = { headers: { "x-request-id": "edge-123" } } as any;
  let called = false;
  requestIdMiddleware(req, res, () => (called = true));
  assert.equal(called, true);
  assert.equal(req.reqId, "edge-123");
  assert.equal(headers["X-Request-Id"], "edge-123");
  assert.equal(typeof req.log?.info, "function");
});

test("middleware sem header gera id e o devolve na resposta", () => {
  const headers: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => (headers[k] = v) } as any;
  const req = { headers: {} } as any;
  requestIdMiddleware(req, res, () => {});
  assert.match(req.reqId, /^[0-9a-f]{16}$/);
  assert.equal(headers["X-Request-Id"], req.reqId);
});
