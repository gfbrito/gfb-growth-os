/**
 *   cd backend && node --import tsx --test src/modules/crm/leadMatch.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLeadIndex, duplicatePhoneGroups, emailKey, matchCrmLead, phoneKey } from "./leadMatch.js";

test("chave de telefone: mesmo número em formatos diferentes, inclusive o legado sem DDI", () => {
  const k = "5511987654321";
  assert.equal(phoneKey("(11) 98765-4321"), k);
  assert.equal(phoneKey("+5511987654321"), k);
  assert.equal(phoneKey("+11987654321"), k); // antigo createLead do CRM
  assert.equal(phoneKey("011 98765-4321"), k);
  assert.equal(phoneKey("123"), null);
  assert.equal(emailKey("  Ana@X.com "), "ana@x.com");
  assert.equal(emailKey("sem-arroba"), null);
});

const idx = buildLeadIndex([
  { id: "a", email: "ana@x.com", phone: "+5511987654321" },
  { id: "b", email: "bia@x.com", secondaryEmails: ["bia2@x.com"], phone: "+11912345678" },
  { id: "c", email: "", phone: "+5521900000000" },
  { id: "d", email: "", phone: "21 90000-0000" },
]);

test("liga por telefone, e-mail ou os dois quando o resultado é único", () => {
  assert.deepEqual(matchCrmLead(idx, { phone: "11 98765-4321" }), { kind: "match", leadId: "a", by: "phone" });
  assert.deepEqual(matchCrmLead(idx, { email: "BIA2@x.com" }), { kind: "match", leadId: "b", by: "email" });
  assert.deepEqual(matchCrmLead(idx, { email: "bia@x.com", phone: "(11) 91234-5678" }), { kind: "match", leadId: "b", by: "phone+email" });
  assert.deepEqual(matchCrmLead(idx, { email: "zé@x.com", phone: "" }), { kind: "none" });
});

test("não liga quando é ambíguo", () => {
  assert.equal(matchCrmLead(idx, { phone: "21900000000" }).kind, "ambiguous");
  assert.equal(matchCrmLead(idx, { email: "ana@x.com", phone: "(11) 91234-5678" }).kind, "ambiguous");
});

test("duplicados por telefone: só grupos com mais de um contato", () => {
  const g = duplicatePhoneGroups([
    { id: "1", phone: "+5521900000000" },
    { id: "2", phone: "(21) 90000-0000" },
    { id: "3", phone: "+5511987654321" },
    { id: "4", phone: null },
  ]);
  assert.equal(g.length, 1);
  assert.equal(g[0].phone, "+5521900000000");
  assert.deepEqual(g[0].leads.map((l) => l.id), ["1", "2"]);
});
