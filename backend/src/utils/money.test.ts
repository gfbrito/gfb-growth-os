/**
 *   cd backend && node --import tsx --test src/utils/money.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBRL, reaisToCents, centsToBigInt, normalizeCurrency } from "./money.js";

test("parseBRL: formatos brasileiros e internacionais", () => {
  assert.equal(parseBRL("R$ 1.500,00"), 1500);
  assert.equal(parseBRL("1.500"), 1500);
  assert.equal(parseBRL("1.500 "), 1500);
  assert.equal(parseBRL("150.00"), 150);
  assert.equal(parseBRL("150,5"), 150.5);
  assert.equal(parseBRL("1,500.00"), 1500);
  assert.equal(parseBRL("1.234.567,89"), 1234567.89);
  assert.equal(parseBRL("97"), 97);
  assert.equal(parseBRL(97.5), 97.5);
});

test("parseBRL: inválidos viram null", () => {
  for (const v of ["", "abc", "-10", "1.50.0", "12.3456", null, undefined, {}, NaN, -1]) assert.equal(parseBRL(v as any), null, String(v));
});

test("reaisToCents / centsToBigInt", () => {
  assert.equal(reaisToCents("97.00"), 9700n);
  assert.equal(reaisToCents(147), 14700n);
  assert.equal(reaisToCents(0.1 + 0.2), 30n);
  assert.equal(reaisToCents(undefined), null);
  assert.equal(reaisToCents("1e20"), null);
  assert.equal(centsToBigInt(9700), 9700n);
  assert.equal(centsToBigInt("9700"), 9700n);
  assert.equal(centsToBigInt("97.00"), null);
  assert.equal(centsToBigInt(97.5), null);
  assert.equal(centsToBigInt(-1), null);
  assert.equal(normalizeCurrency("usd"), "USD");
  assert.equal(normalizeCurrency(undefined), "BRL");
});
