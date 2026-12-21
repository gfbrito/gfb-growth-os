/**
 * JSON malformado no corpo: o log leva só o tipo do erro (entity.parse.failed), nunca a mensagem do JSON.parse, que
 * cita um trecho do corpo (código de uso único, código da Meta, senha). Pilha real (buildApp), sem banco.
 *   cd backend && node --import tsx --test src/app.corpoMalformado.test.ts
 */
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
const { buildApp } = await import("./app.js");
const { logger } = await import("./utils/logger.js");

const original = process.env.WHATSAPP_CONNECTION_START_ENABLED;
after(() => {
  if (original === undefined) delete process.env.WHATSAPP_CONNECTION_START_ENABLED;
  else process.env.WHATSAPP_CONNECTION_START_ENABLED = original;
});

test("corpo malformado: 400 e o log não tem o corpo, só entity.parse.failed", async () => {
  process.env.WHATSAPP_CONNECTION_START_ENABLED = "1";
  const textos: string[] = [];
  const niveis = ["info", "warn", "error", "debug", "fatal", "trace"] as const;
  const embrulhar = (l: any) => {
    for (const n of niveis) {
      const orig = l[n];
      l[n] = function (...args: unknown[]) { textos.push(JSON.stringify(args)); return orig.apply(l, args); };
    }
    return l;
  };
  const origChild = logger.child;
  (logger as any).child = function (...args: unknown[]) { return embrulhar((origChild as any).apply(logger, args)); };
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const segredo = "SegredoDoCorpoXyZ0123456789abcdefghijklmnopq";
    for (const path of ["/api/whatsapp/connection/complete", "/api/auth/login"]) {
      for (const corpo of [`{"codigo":${segredo}"}`, `{"codigo":"${segredo}",}`, `${segredo}`]) {
        const r = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: corpo });
        assert.equal(r.status, 400, `${path} ${corpo}`);
      }
    }
    const tudo = textos.join("\n");
    assert.ok(tudo.includes("entity.parse.failed"), "o log da recusa foi capturado");
    for (const pedaco of [segredo.slice(0, 8), "SegredoDo", "XyZ0123", "456789abc"]) assert.equal(tudo.includes(pedaco), false, `trecho do corpo no log: ${pedaco}`);
  } finally {
    (logger as any).child = origChild;
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  }
});
