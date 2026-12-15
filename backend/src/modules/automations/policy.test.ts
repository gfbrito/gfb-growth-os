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
