/**
 * IG.6/c sem banco e sem env.ts: formato da linha pública e o nó resposta_publica no motor.
 *   cd backend && node --import tsx --test src/modules/automations/respostaPublica.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { alvoDaLinha, chavePublica, respostaPublicaLigada, TETO_PUBLICA_HORA } from "./respostaPublica.js";
import { decideNext, novaExecucao } from "./engine.js";
import type { Grafo } from "./graph.js";

const T0 = new Date("2026-12-16T12:00:00.000Z");

function comChave<T>(valor: string | undefined, fn: () => T): T {
  const antes = process.env.IG_PUBLIC_REPLY_ENABLED;
  if (valor === undefined) delete process.env.IG_PUBLIC_REPLY_ENABLED;
  else process.env.IG_PUBLIC_REPLY_ENABLED = valor;
  try {
    return fn();
  } finally {
    if (antes === undefined) delete process.env.IG_PUBLIC_REPLY_ENABLED;
    else process.env.IG_PUBLIC_REPLY_ENABLED = antes;
  }
}

test("chave: só \"1\" liga", () => {
  assert.equal(comChave(undefined, respostaPublicaLigada), false);
  assert.equal(comChave("true", respostaPublicaLigada), false);
  assert.equal(comChave("1", respostaPublicaLigada), true);
});

test("linha da fila: pub:<id> é pública, id puro é privada, nulo é Direct", () => {
  assert.equal(chavePublica("178"), "pub:178");
  assert.deepEqual(alvoDaLinha("pub:178"), { tipo: "publica", commentId: "178" });
  assert.deepEqual(alvoDaLinha("178"), { tipo: "privada", commentId: "178" });
  assert.deepEqual(alvoDaLinha(null), { tipo: "direct" });
  assert.ok(TETO_PUBLICA_HORA < 200, "teto público menor que o do Direct (D93)");
});

const grafo: Grafo = {
  schemaVersion: 1,
  id: "g",
  gatilho: { tipo: "comentario", palavras: ["quero"] },
  inicio: "pub",
  nos: [
    { id: "pub", tipo: "resposta_publica", sideEffect: "publico", texto: "Te chamei no Direct!" },
    { id: "dm", tipo: "mensagem", sideEffect: "envio", texto: "Oi! Aqui está." },
    { id: "fim", tipo: "fim", sideEffect: "nenhum" },
  ],
  arestas: [
    { de: "pub", rotulo: "proximo", para: "dm" },
    { de: "dm", rotulo: "proximo", para: "fim" },
  ],
};
const conta = { id: "ca", provider: "instagram", scope: "CLIENT" };
const contato = { id: "ct", ultimaMensagemEm: null, saiu: false, etiquetas: [], campos: {} };

test("motor: resposta_publica não pede janela do Direct e para no envio em real", () => {
  comChave("1", () => {
    let janelas = 0;
    const politica = { channel: "instagram", windowFor: () => (janelas++, { aberta: true, fechaEm: null, motivo: null }) };
    const d = decideNext(
      { grafo, execucao: novaExecucao({ clientId: "c", runId: "r", grafo, conta }), evento: { id: "cm1", tipo: "comentario", texto: "quero", em: T0 }, contato, politica, agora: T0 },
      { pararNoEnvio: true },
    );
    assert.equal(janelas, 0, "a pública não gasta a janela (nem a resposta privada)");
    assert.equal(d.efeitos.length, 1);
    assert.equal(d.efeitos[0].tipo, "responder_publico");
    assert.equal(d.proximoEstado.status, "esperando");

    // Retoma depois do envio: segue para o Direct, que agora pede a janela.
    const d2 = decideNext({ grafo, execucao: d.proximoEstado, contato, politica, agora: T0 }, { pararNoEnvio: true });
    assert.equal(janelas, 1);
    assert.deepEqual(d2.efeitos.map((e) => e.tipo), ["enviar"]);
  });
});

test("motor: chave desligada, grafo com resposta_publica é inválido", () => {
  comChave(undefined, () => {
    const politica = { channel: "instagram", windowFor: () => ({ aberta: true, fechaEm: null, motivo: null }) };
    assert.throws(
      () => decideNext({ grafo, execucao: novaExecucao({ clientId: "c", runId: "r", grafo, conta }), contato, politica, agora: T0 }),
      /tipo desconhecido: resposta_publica/,
    );
  });
});
