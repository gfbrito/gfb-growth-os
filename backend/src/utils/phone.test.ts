/**
 *   cd backend && node --import tsx --test src/utils/phone.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { contactKey, normalizePhoneDigits, normalizePhoneE164, phoneVariants } from "./phone.js";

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
  const v = phoneVariants("+5511987654321");
  for (const x of ["+5511987654321", "+11987654321", "5511987654321", "11987654321"]) assert.ok(v.includes(x), x);
  assert.deepEqual(phoneVariants(""), []);
});

test("contactKey: celular BR de 12 dígitos ganha o 9; fixo, estrangeiro e inválido", () => {
  assert.equal(contactKey("551199998888"), "5511999998888");
  assert.equal(contactKey("+55 11 99999-8888"), "5511999998888");
  assert.equal(contactKey("1199998888"), "5511999998888");
  assert.equal(contactKey("5511999998888"), "5511999998888"); // 13 dígitos: já tem o 9
  assert.equal(contactKey("551133334444"), "551133334444"); // fixo (local começa em 3)
  assert.equal(contactKey("551155554444"), "551155554444"); // fixo (local começa em 5)
  assert.equal(contactKey("+1 (415) 555-0100"), "14155550100");
  assert.equal(contactKey("1234"), null);
  assert.equal(contactKey(""), null);
  assert.equal(contactKey(undefined), null);
});

test("normalizePhoneDigits e E164 não inserem o 9 (hash da Meta)", () => {
  assert.equal(normalizePhoneDigits("551199998888"), "551199998888");
  assert.equal(normalizePhoneE164("11 9999-8888"), "+551199998888");
});

test("phoneVariants: com e sem +, com e sem 55, com e sem o 9", () => {
  const sem9 = phoneVariants("551199998888");
  for (const x of ["551199998888", "+551199998888", "1199998888", "+1199998888", "5511999998888", "+5511999998888", "11999998888", "+11999998888"]) {
    assert.ok(sem9.includes(x), x);
  }
  const com9 = phoneVariants("+55 11 99999-8888");
  for (const x of ["+551199998888", "5511999998888", "11999998888"]) assert.ok(com9.includes(x), x);
  assert.deepEqual(phoneVariants("11 99999-8888").sort(), phoneVariants("+55 11 99999-8888").sort());
  const fixo = phoneVariants("551133334444");
  assert.ok(!fixo.some((x) => x.includes("5511933334444") || x.includes("11933334444")));
  // celular com 9 + [1-5] é fixo de outra pessoa se perder o 9
  for (const n of ["5511955554444", "+5511933334444"]) {
    assert.ok(!phoneVariants(n).some((x) => x.replace(/\D/g, "").endsWith("1155554444") || x.replace(/\D/g, "").endsWith("1133334444")), n);
  }
  // estrangeiro com + ou 00 não vira número brasileiro
  assert.deepEqual(phoneVariants("+4930123456").sort(), ["+4930123456", "4930123456"]);
  assert.ok(!phoneVariants("+14155550100").some((x) => x.includes("5514155550100")));
  assert.ok(!phoneVariants("0049 30123456").some((x) => x.includes("554930123456")));
  assert.ok(phoneVariants("64996246234").includes("+5564996246234"));
  assert.deepEqual(phoneVariants("123"), []);
});
