/**
 *   cd backend && node --import tsx --test src/modules/automations/graph.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SCHEMA_VERSION, SIDE_EFFECT_POR_TIPO, TIPOS_NO, validarGrafo, type Grafo } from "./graph.js";

const base: Grafo = {
  schemaVersion: 1,
  id: "g",
  gatilho: { tipo: "comentario", palavras: ["QUERO"] },
  inicio: "oi",
  nos: [
    { id: "oi", tipo: "mensagem", sideEffect: "envio", texto: "Oi" },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [{ de: "oi", rotulo: "proximo", para: "fim" }],
};

test("schemaVersion 1 e lista fechada de tipos de nó", () => {
  assert.equal(SCHEMA_VERSION, 1);
  assert.deepEqual([...TIPOS_NO], [
    "mensagem", "botoes", "espera", "condicao", "etiqueta", "campo", "humano", "pedir_dado", "iniciar_lead", "fim",
  ]);
  assert.deepEqual(Object.keys(SIDE_EFFECT_POR_TIPO).sort(), [...TIPOS_NO].sort());
});

test("grafo válido não tem erro", () => {
  assert.deepEqual(validarGrafo(base), []);
});

test("recusa versão, tipo fora da lista, sideEffect errado, aresta solta e rótulo desconhecido", () => {
  const ruim = {
    ...base,
    schemaVersion: 2,
    nos: [
      { id: "oi", tipo: "mensagem", sideEffect: "nenhum", texto: "Oi" },
      { id: "x", tipo: "sorteio", sideEffect: "nenhum" },
      { id: "fim", tipo: "fim", sideEffect: "nenhum" },
    ],
    arestas: [
      { de: "oi", rotulo: "proximo", para: "nada" },
      { de: "fim", rotulo: "sim", para: "oi" },
    ],
  } as unknown as Grafo;
  const erros = validarGrafo(ruim).join("\n");
  assert.match(erros, /schemaVersion/);
  assert.match(erros, /tipo desconhecido: sorteio/);
  assert.match(erros, /sideEffect de oi/);
  assert.match(erros, /aresta oi -> nada/);
  assert.match(erros, /rótulo "sim" não vale para fim/);
});

test("sideEffect ausente reprova", () => {
  const sem = { ...base, nos: [{ id: "oi", tipo: "mensagem", texto: "Oi" }, base.nos[1]] } as unknown as Grafo;
  assert.match(validarGrafo(sem).join("\n"), /sideEffect de oi/);
});

test("nó sem a aresta obrigatória reprova", () => {
  const g: Grafo = { ...base, arestas: [] };
  assert.match(validarGrafo(g).join("\n"), /oi precisa da aresta "proximo"/);
});
