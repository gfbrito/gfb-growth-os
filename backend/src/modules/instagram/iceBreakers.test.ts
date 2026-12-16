/**
 * IG.6/c sem banco, sem env.ts e sem rede: validação e corpo dos ice breakers.
 *   cd backend && node --import tsx --test src/modules/instagram/iceBreakers.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  caminhoIceBreakers,
  corpoIceBreakers,
  ERRO_ICE_BREAKERS,
  iceBreakersLigados,
  PERGUNTA_MAX_CHARS,
  validarIceBreakers,
} from "./iceBreakers.js";

test("chave: só \"1\" liga", () => {
  const antes = process.env.IG_ICE_BREAKERS_ENABLED;
  try {
    delete process.env.IG_ICE_BREAKERS_ENABLED;
    assert.equal(iceBreakersLigados(), false);
    process.env.IG_ICE_BREAKERS_ENABLED = "1";
    assert.equal(iceBreakersLigados(), true);
  } finally {
    if (antes === undefined) delete process.env.IG_ICE_BREAKERS_ENABLED;
    else process.env.IG_ICE_BREAKERS_ENABLED = antes;
  }
});

test("validação: 1 a 4 perguntas, texto até o limite, sem repetida", () => {
  assert.deepEqual(validarIceBreakers([" Qual o preço? ", "Como funciona?"]), { ok: true, perguntas: ["Qual o preço?", "Como funciona?"] });
  assert.deepEqual(validarIceBreakers([]), { ok: false, erro: ERRO_ICE_BREAKERS.quantidade });
  assert.deepEqual(validarIceBreakers(["a", "b", "c", "d", "e"]), { ok: false, erro: ERRO_ICE_BREAKERS.quantidade });
  assert.deepEqual(validarIceBreakers("Qual?"), { ok: false, erro: ERRO_ICE_BREAKERS.quantidade });
  assert.deepEqual(validarIceBreakers(["  "]), { ok: false, erro: ERRO_ICE_BREAKERS.texto });
  assert.deepEqual(validarIceBreakers([42]), { ok: false, erro: ERRO_ICE_BREAKERS.texto });
  assert.deepEqual(validarIceBreakers(["x".repeat(PERGUNTA_MAX_CHARS + 1)]), { ok: false, erro: ERRO_ICE_BREAKERS.texto });
  assert.equal(validarIceBreakers(["ç".repeat(PERGUNTA_MAX_CHARS)]).ok, true);
  assert.deepEqual(validarIceBreakers(["Preço?", "preço?"]), { ok: false, erro: ERRO_ICE_BREAKERS.repetida });
});

test("corpo da Messenger Profile API do Instagram", () => {
  assert.equal(caminhoIceBreakers("123"), "123/messenger_profile?platform=instagram");
  assert.deepEqual(corpoIceBreakers(["Qual o preço?", "Como funciona?"]), {
    platform: "instagram",
    ice_breakers: [{
      call_to_actions: [
        { question: "Qual o preço?", payload: "ICE_BREAKER_1" },
        { question: "Como funciona?", payload: "ICE_BREAKER_2" },
      ],
      locale: "default",
    }],
  });
});
