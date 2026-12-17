import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizarGrafo } from "./hash.js";
import { validarGrafo } from "./graph.js";

// Importar fluxosUi carrega services/db (sem conectar): valores falsos para env.ts
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { formularioDoGrafo, grafoDoFormulario, lerPalavras, validarFormulario } = await import("./fluxosUi.js");

test("grafo do formulário é válido e volta igual, mesmo normalizado", () => {
  const g = grafoDoFormulario("f1", { palavras: ["Quero", "guia"], resposta: "Oi {{first_name}}!" });
  assert.deepEqual(validarGrafo(g), []);
  assert.deepEqual(formularioDoGrafo(g), { palavras: ["Quero", "guia"], resposta: "Oi {{first_name}}!" });
  const n = formularioDoGrafo(normalizarGrafo(g));
  assert.equal(n?.resposta, "Oi {{first_name}}!");
  assert.deepEqual([...(n?.palavras ?? [])].sort(), ["Quero", "guia"]);
});

test("grafo de outro formato não é editável pela tela", () => {
  const g = grafoDoFormulario("f1", { palavras: ["a"], resposta: "b" });
  g.nos.push({ id: "x", tipo: "fim", sideEffect: "nenhum" });
  assert.equal(formularioDoGrafo(g), null);
  assert.equal(formularioDoGrafo(null), null);
});

test("validarFormulario: obrigatórios, saída e variável vira erro do motor", () => {
  assert.equal(validarFormulario({}).ok, false);
  assert.equal(validarFormulario({ nome: "A", palavras: "sair", resposta: "x" }).ok, false);
  assert.equal(validarFormulario({ nome: "A", palavras: "Pare", resposta: "x" }).ok, false);
  for (const p of ["sair!", "stop.", "Cancelar??"]) assert.equal(validarFormulario({ nome: "A", palavras: p, resposta: "x" }).ok, false, p);
  const v = validarFormulario({ nome: " A ", palavras: "quero, QUERO,preço", resposta: " oi " });
  assert.ok(v.ok && v.valor.nome === "A" && v.valor.resposta === "oi" && v.valor.palavras.length === 2);
  assert.deepEqual(lerPalavras(["a", "A", 3]), ["a"]);
  assert.ok(validarGrafo(grafoDoFormulario("f", { palavras: ["a"], resposta: "{{xx}}" })).length > 0);
});
