/**
 * Conversões do WhatsApp (puro): trilho, valor citado na mensagem e ciclo do event_id.
 *   cd backend && node --import tsx --test src/modules/conversions/conversionRules.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { chooseRail } = await import("./conversionRouter.service.js");
const { extractMoneyFromText } = await import("./ruleEngine.service.js");
const { cycleFromConversionEventId } = await import("../capi/capi.outbox.js");

const waba = { wabaAccountId: "1", wabaDatasetId: "2" };
const noWaba = { wabaAccountId: null, wabaDatasetId: null };

test("chooseRail: ctwa com WABA, fallback web sem WABA, sem identificador", () => {
  assert.equal(chooseRail({ ctwaClid: "c", fbc: null, fbp: null, clickTrackingCode: null }, waba), "BUSINESS_MESSAGING");
  assert.equal(chooseRail({ ctwaClid: "c", fbc: "fb.1", fbp: null, clickTrackingCode: null }, noWaba), "WEB_REUSED");
  assert.equal(chooseRail({ ctwaClid: "c", fbc: null, fbp: null, clickTrackingCode: null }, noWaba), "BUSINESS_MESSAGING");
  assert.equal(chooseRail({ ctwaClid: null, fbc: null, fbp: "fb.1.x", clickTrackingCode: null }, waba), "WEB_REUSED");
  assert.equal(chooseRail({ ctwaClid: null, fbc: null, fbp: null, clickTrackingCode: null }, waba), "UNTRACKED");
});

test("extractMoneyFromText: parser BRL único (BUG-11)", () => {
  assert.equal(extractMoneyFromText("Fechado, 1.500 reais"), 150000n);
  assert.equal(extractMoneyFromText("ficou R$ 150.00"), 15000n);
  assert.equal(extractMoneyFromText("R$ 1.500,00 no pix"), 150000n);
  assert.equal(extractMoneyFromText("R$150"), 15000n);
  assert.equal(extractMoneyFromText("250 reais."), 25000n);
  assert.equal(extractMoneyFromText("valeu, obrigado"), null);
  assert.equal(extractMoneyFromText("R$ 0,00"), null);
});

test("cycleFromConversionEventId", () => {
  assert.equal(cycleFromConversionEventId("wa_lead_1_rule_x_3"), 3);
  assert.equal(cycleFromConversionEventId("pur_kiwify_1a"), null);
});
