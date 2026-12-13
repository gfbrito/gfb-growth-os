import { test } from "node:test";
import assert from "node:assert/strict";
import { validateAutomationPatch, MAX_DELAY_MINUTES } from "./automationRule.validate.js";

test("delayMinutes aceita inteiros de 0 ao teto", () => {
  assert.deepEqual(validateAutomationPatch({ delayMinutes: 0 }), { delayMinutes: 0 });
  assert.deepEqual(validateAutomationPatch({ delayMinutes: "30" }), { delayMinutes: 30 });
  assert.deepEqual(validateAutomationPatch({ delayMinutes: MAX_DELAY_MINUTES }), { delayMinutes: MAX_DELAY_MINUTES });
});

test("delayMinutes inválido dá erro", () => {
  for (const v of [NaN, "abc", "", null, -1, 1.5, "2.5", MAX_DELAY_MINUTES + 1, Infinity, true, []]) {
    assert.deepEqual(validateAutomationPatch({ delayMinutes: v }), { erro: "delayMinutes inválido", campo: "delayMinutes" }, String(v));
  }
});

test("triggerType só aceita a lista fechada", () => {
  for (const t of ["ABANDONED_CART", "PENDING_PIX_BOLETO", "PAYMENT_REFUSED", "NEW_LEAD", "BIRTHDAY"]) {
    assert.deepEqual(validateAutomationPatch({ triggerType: t }), {});
  }
  for (const t of ["OUTRO", "", 5, null]) {
    assert.deepEqual(validateAutomationPatch({ triggerType: t }), { erro: "triggerType inválido", campo: "triggerType" });
  }
});

test("campos ausentes ficam de fora", () => {
  assert.deepEqual(validateAutomationPatch({}), {});
  assert.deepEqual(validateAutomationPatch(undefined), {});
});
