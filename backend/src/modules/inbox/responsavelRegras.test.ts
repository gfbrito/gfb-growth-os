/**
 * 2.1b: regras puras de transferir e do bloqueio de envio. Sem banco e sem variáveis de ambiente.
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  conversationSendLockEnabled,
  envioBloqueado,
  lerPedidoTransferir,
  podeTransferir,
  TEXTO_21B,
} from "./responsavelRegras.js";

const guardado = { a: process.env.CONVERSATION_ASSIGN_ENABLED, b: process.env.CONVERSATION_SEND_LOCK_ENABLED };
afterEach(() => {
  if (guardado.a === undefined) delete process.env.CONVERSATION_ASSIGN_ENABLED; else process.env.CONVERSATION_ASSIGN_ENABLED = guardado.a;
  if (guardado.b === undefined) delete process.env.CONVERSATION_SEND_LOCK_ENABLED; else process.env.CONVERSATION_SEND_LOCK_ENABLED = guardado.b;
});

test("bloqueio de envio só com as duas chaves em 1", () => {
  delete process.env.CONVERSATION_ASSIGN_ENABLED;
  delete process.env.CONVERSATION_SEND_LOCK_ENABLED;
  assert.equal(conversationSendLockEnabled(), false);
  process.env.CONVERSATION_SEND_LOCK_ENABLED = "1";
  assert.equal(conversationSendLockEnabled(), false);
  process.env.CONVERSATION_ASSIGN_ENABLED = "1";
  assert.equal(conversationSendLockEnabled(), true);
  process.env.CONVERSATION_SEND_LOCK_ENABLED = "0";
  assert.equal(conversationSendLockEnabled(), false);
});

test("envioBloqueado: livre envia, responsável envia, outro (admin inclusive) não", () => {
  assert.equal(envioBloqueado(null, "u1"), false);
  assert.equal(envioBloqueado("u1", "u1"), false);
  assert.equal(envioBloqueado("u1", "u2"), true);
  assert.equal(envioBloqueado("u1", undefined), true);
});

test("podeTransferir: responsável visto ou OWNER/ADMIN; livre só admin", () => {
  assert.equal(podeTransferir("u1", false, "u1"), true);
  assert.equal(podeTransferir("u2", false, "u1"), false);
  assert.equal(podeTransferir("u2", false, null), false);
  assert.equal(podeTransferir("adm", true, "u1"), true);
  assert.equal(podeTransferir("adm", true, null), true);
});

test("lerPedidoTransferir exige toUserId e expectedAssignedUserId (texto ou null)", () => {
  assert.deepEqual(lerPedidoTransferir({ toUserId: "b", expectedAssignedUserId: "a" }), { toUserId: "b", expectedAssignedUserId: "a" });
  assert.deepEqual(lerPedidoTransferir({ toUserId: "b", expectedAssignedUserId: null }), { toUserId: "b", expectedAssignedUserId: null });
  assert.equal(lerPedidoTransferir({ toUserId: "b" }), null);
  assert.equal(lerPedidoTransferir({ toUserId: "", expectedAssignedUserId: null }), null);
  assert.equal(lerPedidoTransferir({ toUserId: 1, expectedAssignedUserId: null }), null);
  assert.equal(lerPedidoTransferir({ toUserId: "b", expectedAssignedUserId: 3 }), null);
  assert.equal(lerPedidoTransferir(null), null);
});

test("textos com e sem nome", () => {
  assert.ok(TEXTO_21B.envioBloqueadoNome("Ana").includes("Ana"));
  assert.ok(TEXTO_21B.mudouNome("Bia").includes("Bia"));
  assert.equal(TEXTO_21B.envioBloqueado.includes("undefined"), false);
});
