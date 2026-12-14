/**
 * Assinatura da URL da porta EvoGo (1.5-evogo-p, L593). Funções puras, sem banco.
 *   cd backend && node --import tsx --test src/modules/webhooks/pathSignature.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

const { assinarCaminho, chavesDoAmbiente, confereAssinatura } = await import("./pathSignature.js");

const ATUAL = "a".repeat(32) + "-chave-atual";
const ANTERIOR = "b".repeat(32) + "-chave-anterior";
const OUTRA = "c".repeat(32) + "-chave-outra";
const NUMERO = "num_7f3a9c";

test("assinarCaminho: HMAC-SHA256 em base64url sem =", () => {
  const sig = assinarCaminho(NUMERO, ATUAL);
  assert.equal(sig, createHmac("sha256", ATUAL).update(NUMERO).digest("base64url"));
  assert.match(sig, /^[A-Za-z0-9_-]{43}$/);
});

test("confereAssinatura: chave atual e chave anterior aceitas, chave trocada recusada", () => {
  const chaves = { atual: ATUAL, anterior: ANTERIOR };
  assert.equal(confereAssinatura(NUMERO, assinarCaminho(NUMERO, ATUAL), chaves), true);
  assert.equal(confereAssinatura(NUMERO, assinarCaminho(NUMERO, ANTERIOR), chaves), true);
  assert.equal(confereAssinatura(NUMERO, assinarCaminho(NUMERO, OUTRA), chaves), false);
  assert.equal(confereAssinatura("num_outro", assinarCaminho(NUMERO, ATUAL), chaves), false);
  assert.equal(confereAssinatura(NUMERO, assinarCaminho(NUMERO, ANTERIOR), { atual: ATUAL, anterior: null }), false);
});

test("confereAssinatura: sem chave atual recusa tudo, mesmo com a anterior", () => {
  const sig = assinarCaminho(NUMERO, ANTERIOR);
  assert.equal(confereAssinatura(NUMERO, sig, { atual: null, anterior: ANTERIOR }), false);
  assert.equal(confereAssinatura(NUMERO, assinarCaminho(NUMERO, ""), { atual: "", anterior: null }), false);
});

test("confereAssinatura: chave curta passada direto conta como ausente", () => {
  const curta = "x".repeat(31);
  assert.equal(confereAssinatura(NUMERO, assinarCaminho(NUMERO, curta), { atual: curta, anterior: null }), false);
  assert.equal(confereAssinatura(NUMERO, assinarCaminho(NUMERO, curta), { atual: ATUAL, anterior: curta }), false);
});

test("confereAssinatura: formato errado de sig ou numberId recusado", () => {
  const chaves = { atual: ATUAL, anterior: ANTERIOR };
  const sig = assinarCaminho(NUMERO, ATUAL);
  assert.equal(confereAssinatura(NUMERO, sig.slice(0, -1), chaves), false);
  assert.equal(confereAssinatura(NUMERO, sig + "=", chaves), false);
  assert.equal(confereAssinatura(NUMERO, sig.slice(0, -1) + "=", chaves), false);
  assert.equal(confereAssinatura(NUMERO, sig.slice(0, -1) + "+", chaves), false);
  assert.equal(confereAssinatura(NUMERO, "", chaves), false);
  assert.equal(confereAssinatura(NUMERO, undefined as unknown as string, chaves), false);
  const longo = "n".repeat(65);
  assert.equal(confereAssinatura(longo, assinarCaminho(longo, ATUAL), chaves), false);
  const limite = "n".repeat(64);
  assert.equal(confereAssinatura(limite, assinarCaminho(limite, ATUAL), chaves), true);
  assert.equal(confereAssinatura("", assinarCaminho("", ATUAL), chaves), false);
});

test("chavesDoAmbiente: lê as duas chaves; curta ou vazia conta como ausente", () => {
  assert.deepEqual(chavesDoAmbiente({ WEBHOOK_PATH_KEY: ATUAL, WEBHOOK_PATH_KEY_PREV: ANTERIOR }), { atual: ATUAL, anterior: ANTERIOR });
  assert.deepEqual(chavesDoAmbiente({ WEBHOOK_PATH_KEY: "x".repeat(31), WEBHOOK_PATH_KEY_PREV: "" }), { atual: null, anterior: null });
  assert.deepEqual(chavesDoAmbiente({}), { atual: null, anterior: null });
  const chaves = chavesDoAmbiente({ WEBHOOK_PATH_KEY: ATUAL, WEBHOOK_PATH_KEY_PREV: "" });
  assert.equal(confereAssinatura(NUMERO, assinarCaminho(NUMERO, ""), chaves), false);
});

test("pathSignature.ts não importa banco nem log", () => {
  const src = readFileSync(new URL("./pathSignature.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /services\/db|prisma|logger/i);
});
