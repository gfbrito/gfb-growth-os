/**
 *   cd backend && node --import tsx --test src/modules/crm/adsLeadLink.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { decideAdsLeadSale, capiStatusFromFunnel } = await import("./adsLeadLink.js");

test("VENDA com valor cria/atualiza o pedido; sem valor espera", () => {
  assert.equal(decideAdsLeadSale({ from: "QUALIFICADO", to: "VENDA", correcao: false, value: 1500 }), "CREATE_OR_UPDATE");
  assert.equal(decideAdsLeadSale({ from: "QUALIFICADO", to: "VENDA", correcao: false, value: null }), "NONE");
  assert.equal(decideAdsLeadSale({ from: "VENDA", to: "VENDA", correcao: true, value: 2000 }), "CREATE_OR_UPDATE");
  assert.equal(decideAdsLeadSale({ from: "VENDA", to: "VENDA", correcao: true, value: 0 }), "NONE");
});

test("sair de VENDA estorna; outras etapas não mexem", () => {
  assert.equal(decideAdsLeadSale({ from: "VENDA", to: "QUALIFICADO", correcao: false, value: null }), "REFUND");
  assert.equal(decideAdsLeadSale({ from: "NOVO", to: "CONTATO", correcao: false, value: null }), "NONE");
});

test("capiStatus espelha o evento do funil", () => {
  assert.equal(capiStatusFromFunnel("PENDENTE"), "PENDING");
  assert.equal(capiStatusFromFunnel("ENVIADO"), "SENT");
  assert.equal(capiStatusFromFunnel("NAO_ENVIA"), "NOT_SENT");
});
