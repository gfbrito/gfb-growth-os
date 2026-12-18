/**
 * IG.7b/1: corpo do Direct com imagem, botões e respostas rápidas. Puro.
 *   cd backend && node --import tsx --test src/modules/instagram/igPassos.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { montarMensagemDirect } from "./igPassos.js";

test("Direct: corpo da Meta por efeito; sem v1 ou fora do formato, só texto", () => {
  assert.deepEqual(montarMensagemDirect("oi", { tipo: "enviar" }), { text: "oi" });
  assert.deepEqual(montarMensagemDirect("oi", null), { text: "oi" });
  assert.deepEqual(montarMensagemDirect("", { imagem: "https://cdn.exemplo.com/a.png" }), {
    attachment: { type: "image", payload: { url: "https://cdn.exemplo.com/a.png" } },
  });
  assert.throws(() => montarMensagemDirect("", { imagem: "http://x.com/a.png" }));
  assert.deepEqual(montarMensagemDirect("Quer?", { opcoes: ["Sim", "Não"], estilo: "respostas_rapidas" }), {
    text: "Quer?",
    quick_replies: [
      { content_type: "text", title: "Sim", payload: "opcao:1" },
      { content_type: "text", title: "Não", payload: "opcao:2" },
    ],
  });
  assert.deepEqual(montarMensagemDirect("Quer?", { opcoes: ["Sim"], estilo: "botoes" }), {
    attachment: { type: "template", payload: { template_type: "button", text: "Quer?", buttons: [{ type: "postback", title: "Sim", payload: "opcao:1" }] } },
  });
  // Botões sem estilo (grafo antigo) ou texto longo demais: só texto, a alternativa já vai nele.
  assert.deepEqual(montarMensagemDirect("Quer?", { opcoes: ["Sim"] }), { text: "Quer?" });
  assert.deepEqual(montarMensagemDirect("x".repeat(641), { opcoes: ["Sim"], estilo: "botoes" }), { text: "x".repeat(641) });
});
