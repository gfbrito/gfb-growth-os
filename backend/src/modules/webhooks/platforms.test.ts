/**
 * T1 (contrato do webhook): leitura dos payloads e validação sem valor/id inventado.
 *   cd backend && node --import tsx --test src/modules/webhooks/platforms.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseKiwify, parseHotmart, parseEduzz, validateSaleEvent, parsePlatformDate } from "./platforms.js";

test("Kiwify: pedido aprovado em centavos, líquido, UTMs e capiIdx", () => {
  const ev = parseKiwify({
    order_id: "K1",
    order_status: "paid",
    approved_date: "2026-11-20 22:30:00",
    payment_method: "pix",
    Customer: { full_name: "Ana", email: "ana@x.com", mobile: "11999998888", CPF: "12345678900" },
    Product: { product_name: "Curso" },
    Commissions: { charge_amount: "19700", my_commission: 17500, currency: "BRL" },
    TrackingParameters: { utm_campaign: "camp", s2: "idx1" },
  });
  assert.equal(ev.kind, "ORDER");
  assert.equal(ev.status, "CONFIRMED");
  assert.equal(ev.grossCents, 19700n);
  assert.equal(ev.netCents, 17500n);
  assert.equal(ev.externalOrderId, "K1");
  assert.equal(ev.capiIdx, "idx1");
  assert.equal(ev.utms.utm_campaign, "camp");
  // 22:30 em Brasília = 01:30 UTC do dia seguinte
  assert.equal(ev.approvedAt, "2026-11-21T01:30:00.000Z");
  assert.deepEqual(validateSaleEvent(ev), { ok: true });
});

test("Kiwify: sem valor → 422; sem id → 400; nunca R$ 997", () => {
  const semValor = parseKiwify({ order_id: "K2", order_status: "paid" });
  assert.equal(semValor.grossCents, null);
  assert.deepEqual(validateSaleEvent(semValor), { ok: false, status: 422, error: "Pedido sem valor válido." });
  const semId = parseKiwify({ order_status: "paid", Commissions: { charge_amount: 100 } });
  assert.equal(validateSaleEvent(semId).ok, false);
  if (!validateSaleEvent(semId).ok) assert.equal((validateSaleEvent(semId) as any).status, 400);
  // valor decimal em campo de centavos é recusado (antes derrubava BigInt)
  assert.equal(parseKiwify({ order_id: "K3", order_status: "paid", Commissions: { charge_amount: "97.00" } }).grossCents, null);
});

test("Kiwify: status desconhecido é ignorado (null), reembolso sem valor é válido", () => {
  assert.equal(parseKiwify({ order_id: "K4", order_status: "authorized" }).status, null);
  const refund = parseKiwify({ order_id: "K4", order_status: "refunded" });
  assert.equal(refund.status, "REFUNDED");
  assert.deepEqual(validateSaleEvent(refund), { ok: true });
  assert.equal(parseKiwify({ order_id: "K4", order_status: "chargedback" }).status, "CHARGEBACK");
  assert.equal(parseKiwify({ order_id: "K4", order_status: "waiting_payment", Commissions: { charge_amount: 100 } }).status, "PENDING");
});

test("Kiwify: carrinho abandonado", () => {
  const ev = parseKiwify({ id: "c1", status: "abandoned", name: "Bia", email: "bia@x.com", product_name: "Curso", checkout_link: "https://pay" });
  assert.equal(ev.kind, "ABANDONED");
  assert.equal(ev.customer.email, "bia@x.com");
  assert.deepEqual(validateSaleEvent(ev), { ok: true });
  assert.equal(validateSaleEvent(parseKiwify({ status: "abandoned" })).ok, false);
});

test("Hotmart: bruto em reais, moeda, líquido do produtor, src/sck", () => {
  const ev = parseHotmart({
    event: "PURCHASE_APPROVED",
    data: {
      buyer: { name: "Caio", email: "c@x.com", checkout_phone: "5511988887777" },
      product: { name: "Mentoria" },
      purchase: { transaction: "HP1", approved_date: 1763600000000, price: { value: 49.9, currency_value: "USD" }, origin: { src: "fb", sck: "camp2" } },
      commissions: [{ source: "MARKETPLACE", value: 5 }, { source: "PRODUCER", value: 40.1 }],
    },
  });
  assert.equal(ev.status, "CONFIRMED");
  assert.equal(ev.grossCents, 4990n);
  assert.equal(ev.netCents, 4010n);
  assert.equal(ev.currency, "USD");
  assert.equal(ev.utms.utm_source, "fb");
  assert.equal(ev.utms.utm_campaign, "camp2");
  assert.equal(ev.approvedAt, new Date(1763600000000).toISOString());
  assert.equal(validateSaleEvent(parseHotmart({ event: "PURCHASE_APPROVED", data: { purchase: { transaction: "x" } } })).ok, false);
  assert.equal(parseHotmart({ event: "PURCHASE_REFUNDED", data: { purchase: { transaction: "HP1" } } }).status, "REFUNDED");
  assert.equal(parseHotmart({ event: "PURCHASE_CHARGEBACK", data: {} }).status, "CHARGEBACK");
  assert.equal(parseHotmart({ event: "PURCHASE_CANCELED", data: {} }).status, "CANCELED");
  assert.equal(parseHotmart({ event: "PURCHASE_BILLET_PRINTED", data: {} }).status, "PENDING");
  assert.equal(parseHotmart({ event: "PURCHASE_OUT_OF_SHOPPING_CART", data: {} }).kind, "ABANDONED");
  assert.equal(parseHotmart({ event: "SUBSCRIPTION_CANCELLATION", data: {} }).status, null);
});

test("Eduzz: bruto em trans_value, líquido em val_liquid; sem valor → 422", () => {
  const ev = parseEduzz({ trans_cod: "E1", trans_status: "3", trans_value: "197.00", val_liquid: "170,50", cus_email: "e@x.com", utm_source: "ig" });
  assert.equal(ev.status, "CONFIRMED");
  assert.equal(ev.grossCents, 19700n);
  assert.equal(ev.netCents, 17050n);
  assert.equal(ev.utms.utm_source, "ig");
  assert.equal(validateSaleEvent(parseEduzz({ trans_cod: "E2", trans_status: 3 })).ok, false);
  assert.equal(parseEduzz({ trans_cod: "E1", trans_status: "7" }).status, "REFUNDED");
  assert.equal(parseEduzz({ trans_cod: "E1", trans_status: "4" }).status, "CANCELED");
  assert.equal(parseEduzz({ trans_cod: "E1", trans_status: "99" }).status, null);
});

test("parsePlatformDate", () => {
  assert.equal(parsePlatformDate("2026-01-02T03:04:05Z"), "2026-01-02T03:04:05.000Z");
  assert.equal(parsePlatformDate("lixo"), null);
  assert.equal(parsePlatformDate(undefined), null);
});
