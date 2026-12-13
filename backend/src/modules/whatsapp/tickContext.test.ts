/**
 * TickContext: erro ao carregar o gateway não entra no cache do ciclo.
 *   cd backend && node --import tsx --test src/modules/whatsapp/tickContext.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { TickContext } = await import("./tickContext.js");
type Gw = import("./gateway.js").WhatsAppGateway;
const gw = { provider: "evolution" } as unknown as Gw;

test("1ª carga lança, 2ª devolve: a linha seguinte do ciclo usa o gateway", async () => {
  let calls = 0;
  const ctx = new TickContext(async () => {
    if (++calls === 1) throw new Error("banco fora");
    return gw;
  });
  assert.deepEqual(await ctx.gateway("o1"), { ok: false });
  assert.deepEqual(await ctx.gateway("o1"), { ok: true, gateway: gw });
  assert.deepEqual(await ctx.gateway("o1"), { ok: true, gateway: gw });
  assert.equal(calls, 2); // o sucesso fica no cache
});

test("sem configuração de verdade: ok com gateway null, guardado no cache", async () => {
  let calls = 0;
  const ctx = new TickContext(async () => (calls++, null));
  assert.deepEqual(await ctx.gateway("o1"), { ok: true, gateway: null });
  assert.deepEqual(await ctx.gateway("o1"), { ok: true, gateway: null });
  assert.equal(calls, 1);
});
