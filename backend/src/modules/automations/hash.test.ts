/**
 * IG.8/a: hash canônico do grafo e alvos de cobertura (sem banco).
 *   cd backend && node --import tsx --test src/modules/automations/hash.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { grafoEmail, grafoGuia } from "./cenarios.js";
import type { Grafo } from "./graph.js";
import { alvosCobertura, hashGrafo, normalizarGrafo } from "./hash.js";

const grafoBotoes: Grafo = {
  schemaVersion: 1,
  id: "botoes-1",
  gatilho: { tipo: "comentario", palavras: ["QUERO", "LINK"] },
  inicio: "pergunta",
  nos: [
    { id: "pergunta", tipo: "botoes", sideEffect: "envio", texto: "Quer ver o guia?", opcoes: ["Sim", "Não"] },
    { id: "msg_sim", tipo: "mensagem", sideEffect: "envio", texto: "Aqui está o link." },
    { id: "msg_nao", tipo: "mensagem", sideEffect: "envio", texto: "Tudo bem, qualquer coisa me chama." },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "pergunta", rotulo: "Sim", para: "msg_sim" },
    { de: "pergunta", rotulo: "Não", para: "msg_nao" },
    { de: "msg_sim", rotulo: "proximo", para: "fim" },
    { de: "msg_nao", rotulo: "proximo", para: "fim" },
  ],
};

test("hashGrafo gera SHA-256 hex de 64 caracteres e é estável com ordem diferente", () => {
  const h1 = hashGrafo(grafoBotoes);
  assert.match(h1, /^[a-f0-9]{64}$/);

  // Mesma semântica, com nós, arestas, palavras e chaves de objeto reordenados
  const reordenado: Grafo = {
    arestas: [...grafoBotoes.arestas].reverse().map((a) => ({ para: a.para, rotulo: a.rotulo, de: a.de })),
    nos: [...grafoBotoes.nos].reverse().map((n) => {
      if (n.tipo === "botoes") {
        return { opcoes: [...n.opcoes], texto: n.texto, sideEffect: n.sideEffect, tipo: n.tipo, id: n.id };
      }
      return { ...n };
    }),
    inicio: grafoBotoes.inicio,
    gatilho: { palavras: ["  LINK  ", "QUERO", "QUERO"], tipo: "comentario" },
    id: grafoBotoes.id,
    schemaVersion: 1,
  };

  assert.equal(hashGrafo(reordenado), h1);
  assert.deepEqual(normalizarGrafo(reordenado), normalizarGrafo(grafoBotoes));
});

test("hashGrafo muda quando texto, palavra, aresta ou ordem de botões muda", () => {
  const base = hashGrafo(grafoBotoes);

  const outroTexto: Grafo = structuredClone(grafoBotoes);
  (outroTexto.nos[1] as { texto: string }).texto = "Aqui está o novo link.";
  assert.notEqual(hashGrafo(outroTexto), base);

  const outraPalavra: Grafo = structuredClone(grafoBotoes);
  outraPalavra.gatilho.palavras = ["QUERO", "GUIA"];
  assert.notEqual(hashGrafo(outraPalavra), base);

  const outraOrdemBotoes: Grafo = structuredClone(grafoBotoes);
  (outraOrdemBotoes.nos[0] as { opcoes: string[] }).opcoes = ["Não", "Sim"];
  assert.notEqual(hashGrafo(outraOrdemBotoes), base);

  const outraAresta: Grafo = structuredClone(grafoBotoes);
  outraAresta.arestas[1] = { de: "pergunta", rotulo: "Não", para: "fim" };
  assert.notEqual(hashGrafo(outraAresta), base);
});

test("alvosCobertura lista nós de envio e ramos de botão alcançáveis", () => {
  assert.deepEqual(alvosCobertura(grafoGuia), {
    nosEnvio: ["guia"],
    ramosBotoes: [],
  });
  assert.deepEqual(alvosCobertura(grafoEmail), {
    nosEnvio: ["obrigado", "pede_email"],
    ramosBotoes: [],
  });
  assert.deepEqual(alvosCobertura(grafoBotoes), {
    nosEnvio: ["msg_nao", "msg_sim", "pergunta"],
    ramosBotoes: ["pergunta:Não", "pergunta:Sim"],
  });

  // Nó desconectado não entra nos alvos alcançáveis
  const comMorto: Grafo = {
    ...structuredClone(grafoGuia),
    nos: [
      ...structuredClone(grafoGuia.nos),
      { id: "morto", tipo: "mensagem", sideEffect: "envio", texto: "Nunca alcançado" },
    ],
  };
  assert.deepEqual(alvosCobertura(comMorto), {
    nosEnvio: ["guia"],
    ramosBotoes: [],
  });
});
