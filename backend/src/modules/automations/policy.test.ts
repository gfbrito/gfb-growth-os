import { test } from "node:test";
import assert from "node:assert/strict";
import { canalInstagram } from "./policy.js";

test("política distingue resposta privada, Direct e janela fechada", () => {
  const agora = new Date("2026-12-15T12:00:00Z");
  const dia = 24 * 60 * 60 * 1000;
  assert.equal(canalInstagram("comentario", null, agora), "comentario");
  assert.equal(canalInstagram(null, new Date(agora.getTime() - dia + 1000), agora), "direct");
  assert.equal(canalInstagram(null, new Date(agora.getTime() - dia), agora), "fechado");
  assert.equal(canalInstagram(null, new Date(agora.getTime() - dia - 1000), agora), "fechado");
  assert.equal(canalInstagram(null, new Date(agora.getTime() + 1000), agora), "fechado");
  assert.equal(canalInstagram(null, null, agora), "fechado");
});

test("4.4 WhatsApp (D31 provisória): só com mensagem da pessoa nas últimas 24 h, oficial ou não", async () => {
  const { politicaWhatsApp } = await import("./policy.js");
  const agora = new Date("2026-12-15T12:00:00Z");
  const dia = 24 * 60 * 60 * 1000;
  const c = (ultima: Date | null) => ({ id: "c", ultimaMensagemEm: ultima, saiu: false, etiquetas: [], campos: {} });
  for (const conta of [{ id: "a", provider: "whatsapp", scope: "CLIENT" }]) {
    assert.equal(politicaWhatsApp.windowFor(c(new Date(agora.getTime() - dia + 1000)), conta, agora).aberta, true);
    assert.equal(politicaWhatsApp.windowFor(c(new Date(agora.getTime() - dia)), conta, agora).aberta, false);
    assert.equal(politicaWhatsApp.windowFor(c(new Date(agora.getTime() + 1000)), conta, agora).aberta, false);
    const nunca = politicaWhatsApp.windowFor(c(null), conta, agora);
    assert.deepEqual(nunca, { aberta: false, fechaEm: null, motivo: "janela de 24 h" });
  }
});
