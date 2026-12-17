/**
 * 2.1c: regras puras de situação, notas e marcos de resposta. Sem banco e sem variáveis de ambiente.
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  contaComoEntrada, contaComoResposta, conversationSituationEnabled, lerDias, lerNota, lerSituacao,
  NOTA_MAX, podeMudarSituacao, situacaoAoReceber,
} from "./situacaoRegras.js";
import { marcarEntradaResposta, marcarRespostaHumana } from "./marcosResposta.js";

const guardado = process.env.CONVERSATION_SITUATION_ENABLED;
afterEach(() => {
  if (guardado === undefined) delete process.env.CONVERSATION_SITUATION_ENABLED;
  else process.env.CONVERSATION_SITUATION_ENABLED = guardado;
});

test("chave só com 1", () => {
  delete process.env.CONVERSATION_SITUATION_ENABLED;
  assert.equal(conversationSituationEnabled(), false);
  process.env.CONVERSATION_SITUATION_ENABLED = "true";
  assert.equal(conversationSituationEnabled(), false);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  assert.equal(conversationSituationEnabled(), true);
});

test("situação: só OPEN, PENDING ou RESOLVED", () => {
  assert.equal(lerSituacao({ situation: "OPEN" }), "OPEN");
  assert.equal(lerSituacao({ situation: "PENDING" }), "PENDING");
  assert.equal(lerSituacao({ situation: "RESOLVED" }), "RESOLVED");
  for (const b of [null, {}, { situation: "open" }, { situation: "CLOSED" }, { situation: 1 }, "OPEN"]) assert.equal(lerSituacao(b), null);
});

test("nota: aparada, 1 a 2000 caracteres", () => {
  assert.equal(lerNota({ text: "  ligar amanhã  " }), "ligar amanhã");
  assert.equal(lerNota({ text: "x".repeat(NOTA_MAX) })?.length, NOTA_MAX);
  for (const b of [null, {}, { text: "" }, { text: "   " }, { text: "x".repeat(NOTA_MAX + 1) }, { text: 5 }]) assert.equal(lerNota(b), null);
});

test("situação com responsável: só ele ou OWNER/ADMIN; livre ou responsável desligado, qualquer um", () => {
  assert.equal(podeMudarSituacao("ana", false, null, true), true);
  assert.equal(podeMudarSituacao("ana", false, "ana", true), true);
  assert.equal(podeMudarSituacao("bia", false, "ana", true), false);
  assert.equal(podeMudarSituacao("adm", true, "ana", true), true);
  assert.equal(podeMudarSituacao("bia", false, "ana", false), true);
});

test("D18 provisória: só INBOUND é base; resposta só PANEL ou PHONE", () => {
  assert.equal(contaComoEntrada("INBOUND"), true);
  for (const o of ["HISTORY", null, undefined, "PANEL", "PHONE", "inbound"]) assert.equal(contaComoEntrada(o), false, String(o));
  assert.equal(contaComoResposta("PANEL"), true);
  assert.equal(contaComoResposta("PHONE"), true);
  for (const o of ["HISTORY", null, undefined, "INBOUND", "AUTOMATION", "AI"]) assert.equal(contaComoResposta(o), false, String(o));
});

test("mensagem recebida reabre sem situação ou resolvida; Aguardando fica", () => {
  assert.equal(situacaoAoReceber(null), "OPEN");
  assert.equal(situacaoAoReceber("RESOLVED"), "OPEN");
  assert.equal(situacaoAoReceber("PENDING"), "PENDING");
  assert.equal(situacaoAoReceber("OPEN"), "OPEN");
});

test("período da métrica: vazio = 30, 1 a 90", () => {
  assert.equal(lerDias(undefined), 30);
  assert.equal(lerDias(""), 30);
  assert.equal(lerDias("7"), 7);
  assert.equal(lerDias("90"), 90);
  for (const v of ["0", "91", "-1", "1.5", "abc", ["7"], 7]) assert.equal(lerDias(v), null, JSON.stringify(v));
});

test("marcos: chave desligada, HISTORY ou origem desconhecida não gravam nada", async () => {
  let chamadas = 0;
  let atual: string | null = null;
  const db = {
    $executeRaw: async () => { chamadas++; return 1; },
    $queryRaw: async () => { chamadas++; return [{ situation: atual }]; },
  } as any;
  const at = new Date();
  delete process.env.CONVERSATION_SITUATION_ENABLED;
  await marcarEntradaResposta(db, "c1", "INBOUND", at);
  await marcarRespostaHumana(db, "c1", "PANEL", at);
  assert.equal(chamadas, 0);
  process.env.CONVERSATION_SITUATION_ENABLED = "1";
  await marcarEntradaResposta(db, "c1", "HISTORY", at);
  await marcarEntradaResposta(db, "c1", null, at);
  await marcarRespostaHumana(db, "c1", "HISTORY", at);
  await marcarRespostaHumana(db, "c1", null, at);
  assert.equal(chamadas, 0);
  assert.equal(await marcarEntradaResposta(db, "c1", "INBOUND", at), "OPEN");
  await marcarRespostaHumana(db, "c1", "PANEL", at);
  assert.equal(chamadas, 3);
  // A reabertura segue situacaoAoReceber: devolve a situação nova só quando mudou
  atual = "RESOLVED";
  assert.equal(await marcarEntradaResposta(db, "c1", "INBOUND", at), "OPEN");
  atual = "PENDING";
  assert.equal(await marcarEntradaResposta(db, "c1", "INBOUND", at), null);
  atual = "OPEN";
  assert.equal(await marcarEntradaResposta(db, "c1", "INBOUND", at), null);
});
