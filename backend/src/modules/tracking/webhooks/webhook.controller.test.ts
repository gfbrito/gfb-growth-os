/**
 * Testes unitários (puros) do parse de valor do webhook Kiwify por pixel.
 *   cd backend && node --import tsx --test src/modules/tracking/webhooks/webhook.controller.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { parseAmountCents } = await import("./webhook.controller.js");

test("parseAmountCents: números e textos numéricos viram centavos", () => {
  assert.equal(parseAmountCents(97), 9700n);
  assert.equal(parseAmountCents("147.9"), 14790n);
  assert.equal(parseAmountCents(0.1 + 0.2), 30n);
  assert.equal(parseAmountCents(undefined), 0n);
  assert.equal(parseAmountCents(""), 0n);
});

test("parseAmountCents: valor inválido devolve null em vez de lançar (BigInt(NaN))", () => {
  assert.equal(parseAmountCents("abc"), null);
  assert.equal(parseAmountCents(NaN), null);
  assert.equal(parseAmountCents(Infinity), null);
  assert.equal(parseAmountCents(-5), null);
  assert.equal(parseAmountCents({}), null);
  assert.equal(parseAmountCents([1, 2]), null);
  assert.equal(parseAmountCents(1e20), null);
});
