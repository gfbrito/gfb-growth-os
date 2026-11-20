/**
 * Decisão de boot da criptografia de segredos (P1-14).
 *   cd backend && node --import tsx --test src/modules/ops/secrets.boot.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const { secretsBootDecision } = await import("./secrets.boot.js");

const inv = (encrypted: number, plaintext: number) => ({ encrypted, plaintext, sample: encrypted ? "enc:v1:x" : null });

test("produção sem chave e com valor cifrado no banco → não sobe", () => {
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: false, inv: inv(2, 0), sampleOk: null }).level, "fatal");
});

test("produção sem chave, mesmo sem nada cifrado → não sobe", () => {
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: false, inv: inv(0, 4), sampleOk: null }).level, "fatal");
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: false, inv: inv(0, 0), sampleOk: null }).level, "fatal");
  // Banco fora no boot não transforma a falta da chave em aviso
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: false, inv: null, sampleOk: null }).level, "fatal");
});

test("dev sem chave → não derruba", () => {
  assert.equal(secretsBootDecision({ production: false, keyError: null, hasKey: false, inv: inv(1, 0), sampleOk: null }).level, "warn");
  assert.equal(secretsBootDecision({ production: false, keyError: null, hasKey: false, inv: inv(0, 0), sampleOk: null }).level, "ok");
});

test("chave inválida ou que não decifra → não sobe", () => {
  assert.equal(secretsBootDecision({ production: true, keyError: "formato", hasKey: false, inv: null, sampleOk: null }).level, "fatal");
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: true, inv: inv(1, 0), sampleOk: false }).level, "fatal");
});

test("com chave: texto puro restante → aviso; tudo cifrado → ok; banco fora → aviso", () => {
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: true, inv: inv(1, 3), sampleOk: true }).level, "warn");
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: true, inv: inv(4, 0), sampleOk: true }).level, "ok");
  assert.equal(secretsBootDecision({ production: true, keyError: null, hasKey: true, inv: null, sampleOk: null }).level, "warn");
});
