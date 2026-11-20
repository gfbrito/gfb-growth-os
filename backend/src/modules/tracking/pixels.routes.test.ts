/**
 * Cadastro de pixel do site (ClientPixel): validação pura do corpo.
 *   cd backend && node --import tsx --test src/modules/tracking/pixels.routes.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { parsePixelInput } = await import("./pixels.routes.js");

test("cadastro de pixel: dataset numérico, token obrigatório na criação, vazio mantém no PATCH", () => {
  const tok = "EAAG" + "x".repeat(40);
  assert.deepEqual(parsePixelInput({ pixelId: " 1234567890 ", capiToken: tok }, false), { ok: true, data: { pixelId: "1234567890", capiToken: tok } });
  assert.equal(parsePixelInput({ pixelId: "abc", capiToken: tok }, false).ok, false);
  assert.equal(parsePixelInput({ pixelId: "1234567890" }, false).ok, false);
  assert.deepEqual(parsePixelInput({ capiToken: "" }, true), { ok: true, data: {} });
  assert.deepEqual(parsePixelInput({ testCode: "" }, true), { ok: true, data: { testCode: null } });
  assert.equal(parsePixelInput({ testCode: "TEST 1" }, true).ok, false);
  assert.equal(parsePixelInput({ isActive: "sim" }, true).ok, false);
  assert.deepEqual(parsePixelInput({ isActive: false }, true), { ok: true, data: { isActive: false } });
  assert.deepEqual(parsePixelInput({ firePageView: false }, true), { ok: true, data: { firePageView: false } });
  assert.equal(parsePixelInput({ firePageView: "não" }, true).ok, false);
});
