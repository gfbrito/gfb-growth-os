/** 4.7: matriz pura das paradas (sem banco). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { decidirParada, digitosDoContato, digitosInternacionaisDoContato, MOTIVO_PARADA_47, paradasOn, type FatosParada } from "./parada.js";

const base: FatosParada = { comprou: false, gatilhoVenda: false, mudouEtapa: false, respondeu: false, noAtualTipo: "mensagem" };

test("matriz: nada acontece = segue", () => {
  assert.equal(decidirParada(base), null);
});

test("matriz: comprou para, salvo fluxo de pós-venda (gatilho foi a mudança para VENDA)", () => {
  assert.equal(decidirParada({ ...base, comprou: true }), MOTIVO_PARADA_47.comprou);
  assert.equal(decidirParada({ ...base, comprou: true, gatilhoVenda: true }), null);
  assert.equal(decidirParada({ ...base, comprou: true, gatilhoVenda: true, mudouEtapa: true }), MOTIVO_PARADA_47.etapa);
});

test("matriz: mudou de etapa para", () => {
  assert.equal(decidirParada({ ...base, mudouEtapa: true }), MOTIVO_PARADA_47.etapa);
});

test("matriz: compra vem antes de etapa, etapa antes de resposta", () => {
  assert.equal(decidirParada({ ...base, comprou: true, mudouEtapa: true, respondeu: true }), MOTIVO_PARADA_47.comprou);
  assert.equal(decidirParada({ ...base, mudouEtapa: true, respondeu: true }), MOTIVO_PARADA_47.etapa);
});

test("matriz D29: resposta para de vez, salvo em nó que espera resposta", () => {
  for (const no of ["mensagem", "espera", "etiqueta", null]) {
    assert.equal(decidirParada({ ...base, respondeu: true, noAtualTipo: no }), MOTIVO_PARADA_47.respondeu, String(no));
  }
  for (const no of ["botoes", "pedir_dado"]) assert.equal(decidirParada({ ...base, respondeu: true, noAtualTipo: no }), null, no);
});

test("telefone do contato casa com o do lead com e sem 55 e com e sem o nono dígito", () => {
  const d = digitosDoContato("5562987654321");
  for (const x of ["5562987654321", "62987654321", "6287654321", "556287654321"]) assert.ok(d.includes(x), x);
  assert.ok(d.every((x) => /^[1-9][0-9]+$/.test(x)));
  assert.deepEqual(digitosDoContato("123"), []);
  // Menos de 10 dígitos (sem DDD) é ambíguo: não casa com nada.
  assert.deepEqual(digitosDoContato("987654321"), []);
  assert.deepEqual(digitosDoContato("62987654"), []);
  assert.ok(digitosDoContato("6287654321").length > 0);
});

test("DDI explícito: só as formas com 55 são internacionais do contato brasileiro", () => {
  const i = digitosInternacionaisDoContato("556287654321");
  assert.ok(i.includes("556287654321") && i.includes("5562987654321"));
  assert.ok(!i.includes("6287654321"));
  // Contato de fora do Brasil: só o próprio número completo.
  assert.deepEqual(digitosInternacionaisDoContato("6281234567890"), ["6281234567890"]);
});

test("chave AUTOMATION_STOPS_ENABLED: só \"1\" liga", () => {
  const antes = process.env.AUTOMATION_STOPS_ENABLED;
  try {
    delete process.env.AUTOMATION_STOPS_ENABLED;
    assert.equal(paradasOn(), false);
    process.env.AUTOMATION_STOPS_ENABLED = "true";
    assert.equal(paradasOn(), false);
    process.env.AUTOMATION_STOPS_ENABLED = "1";
    assert.equal(paradasOn(), true);
  } finally {
    if (antes === undefined) delete process.env.AUTOMATION_STOPS_ENABLED;
    else process.env.AUTOMATION_STOPS_ENABLED = antes;
  }
});
