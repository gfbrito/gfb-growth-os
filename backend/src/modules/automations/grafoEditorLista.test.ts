/**
 * IG.9b: o grafo que o editor em lista monta (frontend/src/components/automations/passos.ts, montarGrafo) passa na mesma
 * validação da publicação, e os erros que o editor traduz por passo têm o texto que o validarGrafo produz.
 * O fixture abaixo foi gerado por montarGrafo com os 9 tipos de passo e desvios por botão, condição e dado.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { validarGrafo, type Grafo } from "./graph.js";
import { hashGrafo, normalizarGrafo } from "./hash.js";

const grafoDoEditor = {"schemaVersion": 1, "id": "f1", "gatilho": {"tipo": "comentario", "palavras": ["quero"]}, "inicio": "p1", "nos": [{"id": "p1", "tipo": "mensagem", "sideEffect": "envio", "texto": "Oi {{first_name}}!"}, {"id": "p2", "tipo": "botoes", "sideEffect": "envio", "texto": "Quer?", "opcoes": ["Sim", "Não"]}, {"id": "p3", "tipo": "pedir_dado", "sideEffect": "envio", "texto": "E-mail?", "textoInvalido": "Confere?", "dado": "email", "campo": "email"}, {"id": "p4", "tipo": "espera", "sideEffect": "nenhum", "horas": 2}, {"id": "p5", "tipo": "condicao", "sideEffect": "nenhum", "se": {"etiqueta": "vip"}}, {"id": "p6", "tipo": "etiqueta", "sideEffect": "contato", "etiqueta": "quer", "acao": "adicionar"}, {"id": "p7", "tipo": "campo", "sideEffect": "contato", "campo": "cidade", "valor": "SP"}, {"id": "p8", "tipo": "iniciar_lead", "sideEffect": "crm"}, {"id": "p9", "tipo": "humano", "sideEffect": "atendimento", "nota": ""}, {"id": "fim", "tipo": "fim", "sideEffect": "nenhum"}], "arestas": [{"de": "p1", "rotulo": "proximo", "para": "p2"}, {"de": "p2", "rotulo": "Sim", "para": "p3"}, {"de": "p2", "rotulo": "Não", "para": "p9"}, {"de": "p2", "rotulo": "outro", "para": "fim"}, {"de": "p3", "rotulo": "valido", "para": "p4"}, {"de": "p3", "rotulo": "invalido", "para": "p9"}, {"de": "p4", "rotulo": "proximo", "para": "p5"}, {"de": "p5", "rotulo": "sim", "para": "p6"}, {"de": "p5", "rotulo": "nao", "para": "p9"}, {"de": "p6", "rotulo": "proximo", "para": "p7"}, {"de": "p7", "rotulo": "proximo", "para": "p8"}, {"de": "p8", "rotulo": "proximo", "para": "p9"}]} as unknown as Grafo;

test("grafo do editor em lista passa em validarGrafo", () => {
  assert.deepEqual(validarGrafo(grafoDoEditor), []);
});

test("o hash não depende da ordem dos nós (reordenar a lista sem mudar o fluxo não muda o hash)", () => {
  const embaralhado = { ...grafoDoEditor, nos: [...grafoDoEditor.nos].reverse() } as Grafo;
  assert.equal(hashGrafo(normalizarGrafo(embaralhado)), hashGrafo(normalizarGrafo(grafoDoEditor)));
});

test("erros que o editor traduz por passo", () => {
  const semAresta = { ...grafoDoEditor, arestas: grafoDoEditor.arestas.filter((a) => !(a.de === "p2" && a.rotulo === "Sim")) } as Grafo;
  assert.ok(validarGrafo(semAresta).includes('p2 precisa da aresta "Sim"'));
  const variavel = { ...grafoDoEditor, nos: grafoDoEditor.nos.map((n) => (n.id === "p1" ? { ...n, texto: "Oi {{nome}}" } : n)) } as Grafo;
  assert.ok(validarGrafo(variavel).includes("variável desconhecida em p1: nome"));
  const repetido = { ...grafoDoEditor, arestas: [...grafoDoEditor.arestas, { de: "p2", rotulo: "Sim", para: "fim" }] } as Grafo;
  assert.ok(validarGrafo(repetido).includes('rótulo "Sim" repetido em p2'));
});
