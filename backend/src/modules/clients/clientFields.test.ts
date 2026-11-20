/**
 * Testes unitários (puros) da lista branca de campos de cliente para usuário restrito.
 *   cd backend && node --import tsx --test src/modules/clients/clientFields.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SCOPED_CLIENT_FIELDS, SCOPED_CLIENT_LIST_FIELDS, pickFields } from "./clientFields.js";

const FULL = {
  id: "c1",
  name: "Cliente",
  tradeName: null,
  slug: "cliente",
  segment: "Saúde",
  status: "ATIVO",
  selectedAdAccountIds: ["act_1"],
  monthlyLeadsGoal: 100,
  // nunca podem sair para restrito
  internalNotes: "risco de cancelar",
  billingNotes: "atrasou 2x",
  billingEmail: "fin@x.com",
  contractTotalCents: 500000n,
  contractFileUrl: "https://x/contrato.pdf",
  cancellationReason: "preço",
  adjustmentIndex: "IPCA",
  document: "12345678000199",
  managerId: "u9",
  assignedGestorId: "u8",
  metaToken: "EAAB...",
  metaTokenLast4: "abcd",
  leadNotifyWhatsapp: "5511999999999",
  leadNotifyEmail: "a@b.com",
  adBudgetCents: 100n,
  origin: "indicação",
  email: "contato@x.com",
  phone: "11999999999",
  services: [],
};

const FORBIDDEN = [
  "internalNotes", "billingNotes", "billingEmail", "contractTotalCents", "contractFileUrl", "cancellationReason",
  "adjustmentIndex", "document", "managerId", "assignedGestorId", "metaToken", "metaTokenLast4",
  "leadNotifyWhatsapp", "leadNotifyEmail", "adBudgetCents", "origin", "email", "phone", "services", "billingType",
];

test("detalhe para restrito: só campos da lista branca, sem null", () => {
  const out = pickFields(FULL, SCOPED_CLIENT_FIELDS);
  for (const k of FORBIDDEN) assert.ok(!(k in out), `vazou ${k}`);
  assert.deepEqual(out, {
    id: "c1", name: "Cliente", slug: "cliente", status: "ATIVO", segment: "Saúde",
    selectedAdAccountIds: ["act_1"], monthlyLeadsGoal: 100,
  });
});

test("listagem para restrito: sem contrato, documento nem gestor", () => {
  const out = pickFields({ ...FULL, billingType: "MENSAL", selectedAdAccountsCount: 1 }, SCOPED_CLIENT_LIST_FIELDS);
  for (const k of FORBIDDEN) assert.ok(!(k in out), `vazou ${k}`);
  assert.equal(out.selectedAdAccountsCount, 1);
});

test("listas brancas não contêm campo sensível", () => {
  for (const k of FORBIDDEN) {
    assert.ok(!(SCOPED_CLIENT_FIELDS as readonly string[]).includes(k), k);
    assert.ok(!(SCOPED_CLIENT_LIST_FIELDS as readonly string[]).includes(k), k);
  }
});
