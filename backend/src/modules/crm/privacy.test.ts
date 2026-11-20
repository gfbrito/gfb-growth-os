/**
 *   cd backend && node --import tsx --test src/modules/crm/privacy.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { maskCpf, canMessageLead } = await import("./privacy.service.js");

test("maskCpf: só os 6 dígitos do meio", () => {
  assert.equal(maskCpf("123.456.789-00"), "***.456.789-**");
  assert.equal(maskCpf("12345678900"), "***.456.789-**");
  assert.equal(maskCpf("123"), "***");
  assert.equal(maskCpf(null), null);
});

test("canMessageLead: opt-out e telefone inválido bloqueiam", () => {
  assert.deepEqual(canMessageLead({ phone: "+5511987654321", whatsappOptOut: false }), { ok: true });
  assert.equal(canMessageLead({ phone: "+5511987654321", whatsappOptOut: true }).ok, false);
  assert.equal(canMessageLead({ phone: "", whatsappOptOut: null }).ok, false);
  assert.equal(canMessageLead(null).ok, false);
});
