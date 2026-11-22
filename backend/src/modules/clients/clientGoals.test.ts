/**
 * Testes (puros) da validação do objetivo principal e dos produtos do cliente.
 *   cd backend && node --import tsx --test src/modules/clients/clientGoals.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMainResultType, parseGoalProducts, readGoalProducts, objectiveResultType } from "./clientGoals.js";

test("mainResultType: tipos válidos, vazio = null, inválido = erro", () => {
  for (const t of ["leads", "mensagens", "compras", "cadastros", "cliques", "alcance", "faturamento", "seguidores"]) {
    assert.deepEqual(parseMainResultType(t), { ok: true, value: t });
  }
  assert.deepEqual(parseMainResultType(null), { ok: true, value: null });
  assert.deepEqual(parseMainResultType(""), { ok: true, value: null });
  assert.equal(parseMainResultType("vendas").ok, false);
  assert.equal(parseMainResultType(3).ok, false);
});

test("objectiveResultType: faturamento conta compras; seguidores não força", () => {
  assert.equal(objectiveResultType("faturamento"), "compras");
  assert.equal(objectiveResultType("seguidores"), null);
  assert.equal(objectiveResultType("leads"), "leads");
  assert.equal(objectiveResultType(null), null);
});

test("goalProducts: normaliza, gera id e valida limites", () => {
  const r = parseGoalProducts([
    { name: "  AAPBT ", match: " [AAPBT] ", targetCostCents: 4800 },
    { id: "prd_x", name: "Depoimento", match: "[DEP]", targetCostCents: null },
    { id: "prd_x", name: "Outro", match: "[OUT]", targetCostCents: "1000" },
  ]);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.value[0].name, "AAPBT");
  assert.equal(r.value[0].match, "[AAPBT]");
  assert.equal(r.value[0].targetCostCents, 4800);
  assert.match(r.value[0].id, /^prd_[0-9a-f]{12}$/);
  assert.equal(r.value[1].id, "prd_x");
  assert.notEqual(r.value[2].id, "prd_x"); // id repetido ganha outro
  assert.equal(r.value[2].targetCostCents, 1000);
  assert.deepEqual(parseGoalProducts(null), { ok: true, value: [] });

  assert.equal(parseGoalProducts("x").ok, false);
  assert.equal(parseGoalProducts(Array.from({ length: 11 }, (_, i) => ({ name: `P${i}`, match: `[P${i}]` }))).ok, false);
  assert.equal(parseGoalProducts([{ name: " ", match: "[A]" }]).ok, false);
  assert.equal(parseGoalProducts([{ name: "A".repeat(61), match: "[A]" }]).ok, false);
  assert.equal(parseGoalProducts([{ name: "A", match: "" }]).ok, false);
  assert.equal(parseGoalProducts([{ name: "A", match: "[A]", targetCostCents: -1 }]).ok, false);
  assert.equal(parseGoalProducts([{ name: "A", match: "[A]", targetCostCents: 10.5 }]).ok, false);
  assert.equal(parseGoalProducts([{ id: "a b/c", name: "A", match: "[A]" }]).ok, false);
});

test("readGoalProducts tolera JSON malformado", () => {
  assert.deepEqual(readGoalProducts(null), []);
  assert.deepEqual(readGoalProducts([null, { name: "A" }, { id: "p", name: "B", match: "[B]", targetCostCents: "x" }]), [
    { id: "p", name: "B", match: "[B]", targetCostCents: null },
  ]);
});
