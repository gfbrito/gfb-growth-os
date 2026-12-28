import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizarCampo, normalizarIdentidade, valueHash } from "./registry.normalize.js";

test("telefone vira contactKey e E.164; o mesmo número escrito de outro jeito dá a mesma chave", () => {
  const a = normalizarIdentidade("WHATSAPP", "(71) 99999-0001");
  assert.deepEqual(a, { valueNorm: "M557199990001", displayValue: "+5571999990001" });
  assert.equal(normalizarIdentidade("PHONE", "https://wa.me/5571999990001").valueNorm, a.valueNorm);
  assert.equal(normalizarCampo("identity.WHATSAPP", "+55 71 9999-0001"), a.valueNorm);
});

test("telefone inválido é recusado sem repetir o número na mensagem", () => {
  assert.throws(() => normalizarIdentidade("WHATSAPP", "99999-0001"), (e: Error) => !/9999/.test(e.message));
});

test("CNPJ canônico; inválido e vazio recusados", () => {
  assert.equal(normalizarCampo("unit.cnpj", "11.222.333/0001-81"), "11222333000181");
  assert.throws(() => normalizarCampo("unit.cnpj", "11.222.333/0001-00"), /CNPJ/);
  assert.throws(() => normalizarCampo("unit.alcance", "  "), /vazio/);
  assert.throws(() => normalizarIdentidade("DOMAIN", "  "), /DOMAIN/);
});

test("valueHash separa campo de valor", () => {
  assert.match(valueHash("unit.alcance", "LOCAL"), /^[0-9a-f]{64}$/);
  assert.notEqual(valueHash("unit.alcance", "LOCAL"), valueHash("unit.uf", "LOCAL"));
});
