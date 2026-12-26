import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizarGrafo } from "./hash.js";
import { validarGrafo } from "./graph.js";

// Importar fluxosUi carrega services/db (sem conectar): valores falsos para env.ts
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { formularioDoGrafo, grafoDoFormulario, lerMidias, lerPalavras, validarFormulario } = await import("./fluxosUi.js");
const { hashGrafo } = await import("./hash.js");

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

test("IG.poll: post marcado no gatilho (midias): formulário, grafo, validação e hash", () => {
  assert.deepEqual(lerMidias("179, 180\n179"), ["179", "180"]);
  assert.deepEqual(lerMidias(["181", 182]), ["181", "182"]);
  const base = { nome: "G", palavras: "quero", resposta: "oi" };
  const ok = validarFormulario({ ...base, midias: ["17912345678901234"] });
  assert.ok(ok.ok && ok.valor.midias?.length === 1);
  // R8-P1-01: campo ausente (ou null) não é lista vazia: ausente preserva a seleção já gravada no gatilho.
  for (const semCampo of [base, { ...base, midias: null }]) {
    const sem = validarFormulario(semCampo);
    assert.ok(sem.ok && sem.valor.midias === undefined, "sem o campo: não mexe na seleção");
  }
  const vazia = validarFormulario({ ...base, midias: [] });
  assert.ok(vazia.ok && Array.isArray(vazia.valor.midias) && vazia.valor.midias.length === 0, "lista vazia explícita: qualquer post");
  assert.deepEqual(grafoDoFormulario("f1", { palavras: ["quero"], resposta: "oi", midias: [] }).gatilho.midias, []);
  assert.equal(validarFormulario({ ...base, midias: ["https://instagram.com/p/abc"] }).ok, false);
  assert.equal(validarFormulario({ ...base, midias: Array.from({ length: 21 }, (_, i) => String(i + 1)) }).ok, false);
  assert.equal(validarFormulario({ ...base, midias: { a: 1 } }).ok, false);

  const g = grafoDoFormulario("f1", { palavras: ["quero"], resposta: "oi", midias: ["2", "1", "2"] });
  assert.deepEqual(validarGrafo(g), []);
  const n = normalizarGrafo(g);
  assert.deepEqual(n.gatilho.midias, ["1", "2"], "único e ordenado, guardado no grafo");
  assert.deepEqual(formularioDoGrafo(n)?.midias, ["1", "2"]);
  // Sem post marcado o grafo e o hash ficam como antes do IG.poll.
  const semMidia = grafoDoFormulario("f1", { palavras: ["quero"], resposta: "oi" });
  assert.equal("midias" in semMidia.gatilho, false);
  assert.equal("midias" in normalizarGrafo(semMidia).gatilho, false);
  // Lista vazia explícita amplia o gatilho (outro comportamento): hash diferente do grafo sem o campo.
  assert.notEqual(hashGrafo(semMidia), hashGrafo(grafoDoFormulario("f1", { palavras: ["quero"], resposta: "oi", midias: [] })));
  assert.equal(formularioDoGrafo(semMidia)?.midias, undefined);
  assert.notEqual(hashGrafo(g), hashGrafo(semMidia));
  // Grafo com post inválido não publica.
  assert.ok(validarGrafo({ ...g, gatilho: { ...g.gatilho, midias: ["abc"] } }).some((e) => e.includes("post do gatilho")));
});
