/**
 * 1.22b-a: validação do pedido de encerrar cliente e prazo de exclusão (D17 provisória).
 *   cd backend && node --import tsx --test src/modules/clients/encerrarCliente.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { validarPedido, apagarAte, PRAZO_APAGAR_DIAS } from "./encerrarCliente.js";

const nome = "Loja Boa";

test("nome tem que vir igual ao cadastro, sem aparar", () => {
  assert.deepEqual(validarPedido({ confirm: nome, motivo: "fim do contrato", nome }), { ok: true, motivo: "fim do contrato" });
  for (const confirm of [" Loja Boa", "Loja Boa ", "loja boa", "", undefined, 1]) {
    assert.deepEqual(validarPedido({ confirm, motivo: "fim do contrato", nome }), { ok: false, code: "NOME" }, String(confirm));
  }
});

test("motivo de 5 a 300 letras", () => {
  assert.deepEqual(validarPedido({ confirm: nome, motivo: "abcd", nome }), { ok: false, code: "MOTIVO" });
  assert.deepEqual(validarPedido({ confirm: nome, motivo: "a".repeat(301), nome }), { ok: false, code: "MOTIVO" });
  assert.deepEqual(validarPedido({ confirm: nome, motivo: "   abcd   ", nome }), { ok: false, code: "MOTIVO" });
  assert.deepEqual(validarPedido({ confirm: nome, motivo: null, nome }), { ok: false, code: "MOTIVO" });
  assert.equal(validarPedido({ confirm: nome, motivo: "abcde", nome }).ok, true);
  assert.equal(validarPedido({ confirm: nome, motivo: "a".repeat(300), nome }).ok, true);
});

test("prazo para apagar: agora + 30 dias", () => {
  assert.equal(PRAZO_APAGAR_DIAS, 30);
  const agora = new Date("2026-12-15T12:00:00.000Z");
  assert.equal(apagarAte(agora).toISOString(), "2027-01-14T12:00:00.000Z");
});
