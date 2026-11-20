/**
 * T1 (idempotência do webhook): helper único de transição de status e métricas do lead.
 *   cd backend && node --import tsx --test src/modules/crm/orderStatus.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { planOrderTransition, applyLeadDelta, stageForPurchaseCount, type OrderStatus } from "./orderStatus.js";

/** Simula a sequência de eventos sobre um pedido e o LTV do lead, como salesIngest faz. */
function replay(events: OrderStatus[], amount = 1000n) {
  let status: string | null = null;
  let lead = { purchaseCount: 0, totalSpentCents: 0n, rfmPoints: 0, stage: "LEAD" };
  for (const e of events) {
    const p = planOrderTransition(status, e);
    if (!p.apply) continue;
    status = e;
    if (p.countDelta !== 0) lead = applyLeadDelta(lead, p.countDelta, amount);
  }
  return { status, lead };
}

test("pedido novo: aprovado conta uma vez; pendente não conta", () => {
  assert.deepEqual(planOrderTransition(null, "CONFIRMED"), { apply: true, countDelta: 1 });
  assert.deepEqual(planOrderTransition(null, "PENDING"), { apply: true, countDelta: 0 });
});

test("reenvio do mesmo aprovado não soma de novo", () => {
  const r = replay(["CONFIRMED", "CONFIRMED", "CONFIRMED"]);
  assert.equal(r.lead.purchaseCount, 1);
  assert.equal(r.lead.totalSpentCents, 1000n);
});

test("pix gerado atrasado depois do aprovado não rebaixa o pedido", () => {
  const r = replay(["PENDING", "CONFIRMED", "PENDING"]);
  assert.equal(r.status, "CONFIRMED");
  assert.equal(r.lead.purchaseCount, 1);
});

test("reembolso desconta uma vez; reenvio do reembolso e aprovado atrasado não mudam nada", () => {
  const r = replay(["CONFIRMED", "REFUNDED", "REFUNDED", "CONFIRMED"]);
  assert.equal(r.status, "REFUNDED");
  assert.equal(r.lead.purchaseCount, 0);
  assert.equal(r.lead.totalSpentCents, 0n);
  assert.equal(r.lead.stage, "LEAD");
});

test("chargeback depois de reembolso não desconta de novo", () => {
  const r = replay(["CONFIRMED", "REFUNDED", "CHARGEBACK"]);
  assert.equal(r.status, "CHARGEBACK");
  assert.equal(r.lead.purchaseCount, 0);
  assert.equal(r.lead.totalSpentCents, 0n);
});

test("cancelado pago depois conta; cancelamento de aprovado desconta", () => {
  assert.equal(replay(["PENDING", "CANCELED", "CONFIRMED"]).lead.purchaseCount, 1);
  assert.equal(replay(["CONFIRMED", "CANCELED"]).lead.purchaseCount, 0);
});

test("status TEST (simulação) nunca muda por webhook", () => {
  assert.equal(planOrderTransition("TEST", "CONFIRMED").apply, false);
});

test("estágio por número de compras e piso em zero", () => {
  assert.equal(stageForPurchaseCount(0), "LEAD");
  assert.equal(stageForPurchaseCount(1), "BUYER");
  assert.equal(stageForPurchaseCount(2), "RECURRING");
  assert.equal(stageForPurchaseCount(5), "VIP");
  const l = applyLeadDelta({ purchaseCount: 0, totalSpentCents: 0n, rfmPoints: 0, stage: "LEAD" }, -1, 500n);
  assert.deepEqual(l, { purchaseCount: 0, totalSpentCents: 0n, rfmPoints: 0, stage: "LEAD" });
  // VIP marcado à mão não é rebaixado por uma compra nova
  assert.equal(applyLeadDelta({ purchaseCount: 0, totalSpentCents: 0n, rfmPoints: 0, stage: "VIP" }, 1, 500n).stage, "VIP");
});
