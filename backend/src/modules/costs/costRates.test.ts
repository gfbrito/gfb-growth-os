import { test } from "node:test";
import assert from "node:assert/strict";
import { rateAt, type CostRate } from "./costRates.js";

const base = { provider: "meta_whatsapp", category: "marketing", country: "BR", currency: "BRL", readAt: "2000-01-01", sourceUrl: "https://exemplo.invalid/t" };
const rates: CostRate[] = [
  { ...base, amount: "0.111111", validFrom: "2000-02-01" },
  { ...base, amount: "0.222222", validFrom: "2000-06-01" },
  { ...base, currency: "USD", amount: "0.333333", validFrom: "2000-01-01" },
  { ...base, country: "MX", amount: "0.444444", validFrom: "2000-01-01" },
];
const q = (at: string, extra: Partial<{ country: string; currency: string }> = {}) => ({ provider: "meta_whatsapp", category: "marketing", country: "BR", currency: "BRL", at, ...extra });

test("antes da primeira vigência dá null", () => {
  assert.equal(rateAt(rates, q("2000-01-31")), null);
  assert.equal(rateAt([], q("2000-01-31")), null);
});
test("no dia da vigência nova vale a nova; na véspera vale a antiga", () => {
  assert.equal(rateAt(rates, q("2000-06-01"))?.amount, "0.222222");
  assert.equal(rateAt(rates, q("2000-05-31"))?.amount, "0.111111");
  assert.equal(rateAt(rates, q("2000-02-01"))?.amount, "0.111111");
});
test("ordem da lista não muda o resultado", () => {
  assert.equal(rateAt([...rates].reverse(), q("2000-12-31"))?.amount, "0.222222");
});
test("outra moeda, país ou categoria não mistura", () => {
  assert.equal(rateAt(rates, q("2000-12-31", { currency: "USD" }))?.amount, "0.333333");
  assert.equal(rateAt(rates, q("2000-12-31", { country: "MX" }))?.amount, "0.444444");
  assert.equal(rateAt(rates, q("2000-12-31", { country: "AR" })), null);
  assert.equal(rateAt(rates, { ...q("2000-12-31"), category: "utility" }), null);
});
