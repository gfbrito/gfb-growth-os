/**
 * IG.7b/2 (revisão, decisão 4): leitura da resposta do Direct com a marca da pergunta no payload (sem banco).
 *   cd backend && node --import tsx --test src/modules/instagram/respostaFluxo.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { textoDaResposta } = await import("./respostaFluxo.js");
const CONTA = "17841400000000077";
const base = { sender: { id: "5550100200300" }, recipient: { id: CONTA }, timestamp: 1765713600000 };
const marca = "AbCdEfGh_-123456";

test("botão: número da opção e a marca da pergunta; sem marca, como antes", () => {
  assert.deepEqual(textoDaResposta({ ...base, postback: { mid: "m1", title: "Sim", payload: `opcao:2:${marca}` } }, CONTA)?.pergunta, marca);
  assert.equal(textoDaResposta({ ...base, postback: { mid: "m1", title: "Sim", payload: `opcao:2:${marca}` } }, CONTA)?.texto, "2");
  assert.deepEqual(textoDaResposta({ ...base, postback: { mid: "m1", title: "Sim", payload: "opcao:1" } }, CONTA)?.pergunta, null);
  // Marca fora do formato: vale o título, sem marca.
  const r = textoDaResposta({ ...base, postback: { mid: "m1", title: "Sim", payload: "opcao:1:curta" } }, CONTA);
  assert.deepEqual([r?.texto, r?.pergunta], ["Sim", null]);
});

test("resposta rápida: texto é o título; a marca vem do quick_reply; eco, apagada e da própria conta não contam", () => {
  const r = textoDaResposta({ ...base, message: { mid: "m2", text: "Sim", quick_reply: { payload: `opcao:1:${marca}` } } }, CONTA);
  assert.deepEqual([r?.texto, r?.pergunta], ["Sim", marca]);
  assert.equal(textoDaResposta({ ...base, message: { mid: "m3", text: "oi", is_echo: true } }, CONTA), null);
  assert.equal(textoDaResposta({ ...base, message: { mid: "m4", text: "oi", is_deleted: true } }, CONTA), null);
  assert.equal(textoDaResposta({ ...base, sender: { id: CONTA }, message: { mid: "m5", text: "oi" } }, CONTA), null);
  assert.equal(textoDaResposta({ ...base, message: { mid: "m6", text: "x".repeat(2000) } }, CONTA)?.texto.length, 1000);
});
