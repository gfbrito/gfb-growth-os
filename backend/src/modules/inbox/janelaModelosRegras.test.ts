import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveParameterSpec } from "../channels/templateParams.js";
import {
  corpoDoModelo, janelaModelosEnabled, limparValor, modeloParaEscolha, montarComponentes, renderizarCorpo, type ModeloLinha,
} from "./janelaModelosRegras.js";

const componentes = [
  { type: "BODY", text: "Olá {{1}}, seu pedido {{2}} saiu." },
  { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Ok" }] },
];

function linha(over: Partial<ModeloLinha> = {}): ModeloLinha {
  return {
    name: "pedido_saiu", language: "pt_BR", category: "UTILITY", status: "APPROVED", missingSince: null,
    components: componentes, parameterSpec: deriveParameterSpec(componentes), ...over,
  };
}

test("a chave nasce desligada e só liga com 1", () => {
  const antes = process.env.INBOX_WINDOW_TEMPLATE_ENABLED;
  try {
    delete process.env.INBOX_WINDOW_TEMPLATE_ENABLED;
    assert.equal(janelaModelosEnabled(), false);
    process.env.INBOX_WINDOW_TEMPLATE_ENABLED = "true";
    assert.equal(janelaModelosEnabled(), false);
    process.env.INBOX_WINDOW_TEMPLATE_ENABLED = "1";
    assert.equal(janelaModelosEnabled(), true);
  } finally {
    if (antes === undefined) delete process.env.INBOX_WINDOW_TEMPLATE_ENABLED; else process.env.INBOX_WINDOW_TEMPLATE_ENABLED = antes;
  }
});

test("modeloParaEscolha: lista modelo UTILITY aprovado e ignora resposta rápida", () => {
  const m = modeloParaEscolha(linha());
  assert.ok(m);
  assert.equal(m.corpo, "Olá {{1}}, seu pedido {{2}} saiu.");
  assert.deepEqual(m.variaveis.map((v) => [v.componente, v.posicao]), [["body", 1], ["body", 2]]);
});

test("modeloParaEscolha: recusa marketing, não aprovado, sumido e mídia no cabeçalho", () => {
  assert.equal(modeloParaEscolha(linha({ category: "MARKETING" })), null);
  assert.equal(modeloParaEscolha(linha({ status: "PENDING" })), null);
  assert.equal(modeloParaEscolha(linha({ missingSince: new Date() })), null);
  const comImagem = [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "oi" }];
  assert.equal(modeloParaEscolha(linha({ components: comImagem, parameterSpec: deriveParameterSpec(comImagem) })), null);
});

test("modelo sem variável é listado com zero variáveis", () => {
  const c = [{ type: "BODY", text: "Obrigado pelo contato." }];
  const m = modeloParaEscolha(linha({ components: c, parameterSpec: deriveParameterSpec(c) }));
  assert.deepEqual(m?.variaveis, []);
  assert.equal(corpoDoModelo(c), "Obrigado pelo contato.");
});

test("montarComponentes: monta o corpo e limpa quebra de linha", () => {
  const r = montarComponentes(linha().parameterSpec, ["Ana\n", "  123  45 "]);
  assert.ok(r.ok);
  assert.deepEqual(r.valores, ["Ana", "123 45"]);
  assert.deepEqual(r.components, [{ type: "body", parameters: [{ type: "text", text: "Ana" }, { type: "text", text: "123 45" }] }]);
});

test("montarComponentes: recusa quantidade errada, vazio, tipo errado e valor longo", () => {
  const spec = linha().parameterSpec;
  assert.equal(montarComponentes(spec, ["só um"]).ok, false);
  assert.equal(montarComponentes(spec, ["Ana", "   "]).ok, false);
  assert.equal(montarComponentes(spec, ["Ana", 7]).ok, false);
  assert.equal(montarComponentes(spec, "Ana").ok, false);
  assert.equal(montarComponentes(spec, ["Ana", "x".repeat(501)]).ok, false);
});

test("montarComponentes: variável nomeada leva parameter_name", () => {
  const c = [{ type: "BODY", text: "Oi {{nome}}" }];
  const spec = deriveParameterSpec(c, "NAMED");
  const r = montarComponentes(spec, ["Ana"]);
  assert.ok(r.ok);
  assert.deepEqual(r.components[0].parameters, [{ type: "text", text: "Ana", parameter_name: "nome" }]);
});

test("renderizarCorpo troca as variáveis do corpo pelos valores", () => {
  assert.equal(renderizarCorpo(componentes, linha().parameterSpec, ["Ana", "123"]), "Olá Ana, seu pedido 123 saiu.");
});

test("limparValor", () => {
  assert.equal(limparValor(null), "");
  assert.equal(limparValor("a\r\nb\tc"), "a b c");
});
