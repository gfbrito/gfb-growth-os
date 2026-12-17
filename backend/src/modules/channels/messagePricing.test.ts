/** V3.13b: partes puras do medidor (sem banco e sem env). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizarPreco, precoDoStatus } from "./messagePricing.js";
import { limitesDoMes, microsParaTexto, paraMicros, somarCustos } from "../costs/messageCost.js";

test("normalizarPreco: categoria minúscula, cobrável só booleano, desconhecido fica nulo", () => {
  assert.deepEqual(normalizarPreco({ category: "Utility", billable: true, pricing_model: "CBP" }), { category: "utility", billable: true });
  assert.deepEqual(normalizarPreco({ category: "service", billable: false }), { category: "service", billable: false });
  assert.deepEqual(normalizarPreco({ billable: "true" }), null);
  assert.deepEqual(normalizarPreco({ category: "x y; drop", billable: true }), { category: null, billable: true });
  assert.equal(normalizarPreco(undefined), null);
  assert.equal(normalizarPreco([]), null);
});

const corpo = {
  entry: [{ id: "w", changes: [
    { value: { metadata: { phone_number_id: "N1" }, statuses: [
      { id: "A", status: "sent", pricing: { billable: true, category: "utility" } },
      { id: "B", status: "sent", pricing: { billable: false, category: "service" } },
      { id: "A", status: "delivered" },
      { id: "A", status: "sent", pricing: { billable: true, category: "marketing" } },
    ] } },
    { value: { metadata: { phone_number_id: "N2" }, statuses: [{ id: "A", status: "sent", pricing: { billable: true, category: "authentication" } }] } },
  ] }],
};

test("precoDoStatus: acha pela chave inteira (número, id, estado); repetido vale o primeiro", () => {
  assert.deepEqual(precoDoStatus(corpo, { phoneNumberId: "N1", providerMessageId: "A", estado: "sent" }), { category: "utility", billable: true });
  assert.deepEqual(precoDoStatus(corpo, { phoneNumberId: "N1", providerMessageId: "B", estado: "sent" }), { category: "service", billable: false });
  assert.equal(precoDoStatus(corpo, { phoneNumberId: "N1", providerMessageId: "A", estado: "delivered" }), null, "status sem preço");
  assert.deepEqual(precoDoStatus(corpo, { phoneNumberId: "N2", providerMessageId: "A", estado: "sent" }), { category: "authentication", billable: true });
  assert.equal(precoDoStatus(corpo, { phoneNumberId: "N3", providerMessageId: "A", estado: "sent" }), null);
  assert.equal(precoDoStatus(null, { phoneNumberId: "N1", providerMessageId: "A", estado: "sent" }), null);
});

test("dinheiro em micro-unidades e limites do mês", () => {
  assert.equal(paraMicros("0.0625"), 62500n);
  assert.equal(microsParaTexto(90000n), "0.090000");
  assert.deepEqual(limitesDoMes("2026-12"), { inicio: "2026-12-01", fim: "2027-01-01" });
  assert.throws(() => limitesDoMes("2026-13"));
});

test("somarCustos: tarifa do dia, não cobrável 0, dia sem tarifa avisa", () => {
  const t = (category: string, amount: string, validFrom: string) => ({ provider: "p", category, country: "BR", currency: "BRL", amount, validFrom, readAt: validFrom, sourceUrl: "u" });
  const r = somarCustos([
    { clientId: "c1", dia: "2026-12-02", category: "utility", billable: true, n: 3 },
    { clientId: "c1", dia: "2026-12-20", category: "utility", billable: true, n: 1 },
    { clientId: "c1", dia: "2026-12-20", category: "utility", billable: false, n: 5 },
    { clientId: "c1", dia: "2026-12-20", category: "marketing", billable: true, n: 2 },
  ], [t("utility", "0.04", "2026-01-01"), t("utility", "0.05", "2026-12-10")], { provider: "p", country: "BR", currency: "BRL" });
  assert.equal(r.length, 1);
  const u = r[0].categorias.find((c) => c.category === "utility")!;
  assert.deepEqual([u.cobraveis, u.naoCobraveis, u.custo, u.semTarifa], [4, 5, "0.170000", false]);
  const m = r[0].categorias.find((c) => c.category === "marketing")!;
  assert.deepEqual([m.custo, m.semTarifa], [null, true]);
  assert.equal(r[0].completo, false);
  assert.equal(r[0].total, "0.170000");
});
