import { test } from "node:test";
import assert from "node:assert/strict";
import { prefixoChip, gerarChaveChip, chaveDaOrg } from "./instanceKey.js";

test("prefixo usa só letras e números em minúsculas, até 20", () => {
  assert.equal(prefixoChip("Org_ABC-123"), "gos-orgabc123-");
  assert.equal(prefixoChip("a".repeat(30)), `gos-${"a".repeat(20)}-`);
});

test("chave gerada leva o prefixo e casa com o formato aceito", () => {
  const k = gerarChaveChip("cmorg123");
  assert.ok(k.startsWith("gos-cmorg123-"));
  assert.match(k, /^[A-Za-z0-9_-]{3,64}$/);
  assert.notEqual(gerarChaveChip("cmorg123"), gerarChaveChip("cmorg123"));
  assert.equal(gerarChaveChip("x", () => 0), "gos-x-aaaaaaaaaa");
  assert.equal(gerarChaveChip("x", () => 0.9999999), "gos-x-9999999999");
});

test("chaveDaOrg confere o prefixo da organização", () => {
  const k = gerarChaveChip("orgA");
  assert.equal(chaveDaOrg("orgA", k), true);
  assert.equal(chaveDaOrg("orgB", k), false);
  assert.equal(chaveDaOrg("orgA", "inst_abc"), false);
  assert.equal(chaveDaOrg("orgA", "3763"), false);
});
