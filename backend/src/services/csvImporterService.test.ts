/**
 * T7 (importação CSV): valor sem inventar, produto padrão neutro, data BR e chave estável de reimportação.
 *   cd backend && node --import tsx --test src/services/csvImporterService.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { csvImporterService, parseCsvDate, csvOrderKey } = await import("./csvImporterService.js");

test("mapRow: '97.00' é R$ 97 (antes virava R$ 9.700) e 'R$ 1.997,00' é R$ 1.997", () => {
  assert.equal(csvImporterService.mapRow({ Valor: "97.00", Email: "a@x.com" }).amount, 97);
  assert.equal(csvImporterService.mapRow({ Valor: "R$ 1.997,00", Email: "a@x.com" }).amount, 1997);
});

test("mapRow: sem valor, valor zero ou inválido → amount indefinido (sem pedido de R$ 97)", () => {
  assert.equal(csvImporterService.mapRow({ Email: "a@x.com", Produto: "Curso" }).amount, undefined);
  assert.equal(csvImporterService.mapRow({ Valor: "0", Email: "a@x.com" }).amount, undefined);
  assert.equal(csvImporterService.mapRow({ Valor: "abc", Email: "a@x.com" }).amount, undefined);
});

test("parseCsvDate: dd/mm/aaaa em Brasília, ISO e inválida", () => {
  assert.equal(parseCsvDate("20/11/2026 22:00"), "2026-11-21T01:00:00.000Z");
  assert.equal(parseCsvDate("05/01/2026"), "2026-01-05T15:00:00.000Z");
  assert.equal(parseCsvDate("2026-01-05T10:00:00Z"), "2026-01-05T10:00:00.000Z");
  assert.equal(parseCsvDate("ontem"), null);
  assert.equal(csvImporterService.mapRow({ Email: "a@x.com" }).date, undefined);
});

test("csvOrderKey: mesma linha → mesma chave (reimportação não duplica); linha diferente → outra", () => {
  const a = csvOrderKey("A@x.com", "Curso", 9700n, "2026-01-05T15:00:00.000Z");
  assert.equal(a, csvOrderKey("a@x.com", "curso", 9700n, "2026-01-05T15:00:00.000Z"));
  assert.notEqual(a, csvOrderKey("a@x.com", "Curso", 9800n, "2026-01-05T15:00:00.000Z"));
  assert.match(a, /^csv_[0-9a-f]{32}$/);
});
