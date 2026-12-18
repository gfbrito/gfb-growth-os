/**
 * IG.7b/1: corpo do Direct com imagem, botões e respostas rápidas. Puro.
 *   cd backend && node --import tsx --test src/modules/instagram/igPassos.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { montarMensagemDirect } from "./igPassos.js";
import { refDaPergunta } from "../automations/passosV1b.js";

const ligar = () => {
  process.env.IG_FLOW_STEPS_V1B_ENABLED = "1";
  process.env.IG_FLOW_STEPS_V1_ENABLED = "1";
};
afterEach(() => {
  delete process.env.IG_FLOW_STEPS_V1B_ENABLED;
  delete process.env.IG_FLOW_STEPS_V1_ENABLED;
});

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

test("revisão (decisão 4): botões levam a marca da pergunta com a /2 ligada; sem chave do passo ou desligada, como antes", () => {
  const ef = { opcoes: ["Sim", "Não"], estilo: "respostas_rapidas" };
  assert.deepEqual(montarMensagemDirect("Oi", ef, "cli:run:n:1"), { text: "Oi", quick_replies: [
    { content_type: "text", title: "Sim", payload: "opcao:1" }, { content_type: "text", title: "Não", payload: "opcao:2" }] });
  ligar();
  const marca = refDaPergunta("cli:run:n:1");
  assert.match(marca, /^[A-Za-z0-9_-]{16}$/);
  assert.notEqual(marca, refDaPergunta("cli:run:n:2"));
  const m = montarMensagemDirect("Oi", { opcoes: ["Sim"], estilo: "botoes" }, "cli:run:n:1") as { attachment: { payload: { buttons: Array<{ payload: string }> } } };
  assert.equal(m.attachment.payload.buttons[0]!.payload, `opcao:1:${marca}`);
  assert.deepEqual(montarMensagemDirect("Oi", ef), { text: "Oi", quick_replies: [
    { content_type: "text", title: "Sim", payload: "opcao:1" }, { content_type: "text", title: "Não", payload: "opcao:2" }] });
});
