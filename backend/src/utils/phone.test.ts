/**
 *   cd backend && node --import tsx --test src/utils/phone.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizePhoneDigits, normalizePhoneE164, phoneVariants } from "./phone.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { normalizePhone: leadsMetaNormalize } = await import("../modules/traffic/traffic.leadsMeta.js");

const CASES: Array<[string, string | null]> = [
  ["(11) 98765-4321", "5511987654321"],
  ["11 3333-4444", "551133334444"],
  ["+55 11 98765-4321", "5511987654321"],
  ["5511987654321", "5511987654321"],
  ["011 98765-4321", "5511987654321"],
  ["0055 11 98765-4321", "5511987654321"],
  ["+1 (415) 555-0100", "14155550100"],
  ["(55) 99999-8888", "5555999998888"], // DDD 55 (Santa Maria/RS): não é DDI
  ["1234", null],
  ["", null],
];

test("normalizePhoneDigits: tabela (inclui DDD 55 e estrangeiro)", () => {
  for (const [raw, want] of CASES) assert.equal(normalizePhoneDigits(raw), want, raw);
  assert.equal(normalizePhoneDigits(undefined), null);
});

test("mesma regra do funil de tráfego (um normalizador só)", () => {
  for (const [raw] of CASES) assert.equal(normalizePhoneDigits(raw), leadsMetaNormalize(raw), raw);
});

test("normalizePhoneE164 e variantes antigas sem DDI", () => {
  assert.equal(normalizePhoneE164("(11) 98765-4321"), "+5511987654321");
  assert.equal(normalizePhoneE164("abc"), "");
  assert.deepEqual(phoneVariants("+5511987654321"), ["+5511987654321", "+11987654321"]);
  assert.deepEqual(phoneVariants(""), []);
});
