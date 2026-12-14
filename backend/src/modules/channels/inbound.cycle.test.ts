/**
 * Ciclo de entrada (IG.2q), parte pura: espera crescente, divisão justa, descadastro na frente.
 *   cd backend && node --import tsx --test src/modules/channels/inbound.cycle.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const mod = await import("./inbound.cycle.js");
const { retryDelayMs, pickFair, PER_ACCOUNT, BATCH, MAX_ATTEMPTS } = mod;

const T0 = Date.UTC(2026, 11, 14, 12);
const cand = (id: number, conta: string, min: number, optout = false) => ({
  id: String(id), channel: "instagram", externalAccountId: conta, optoutCandidate: optout, orderAt: new Date(T0 + min * 60_000),
});

test("espera crescente: base, 2x, 4x, 8x por tentativa", () => {
  assert.deepEqual([1, 2, 3, 4].map((n) => retryDelayMs(n, 1000)), [1000, 2000, 4000, 8000]);
  assert.equal(retryDelayMs(1), 60_000);
  assert.equal(MAX_ATTEMPTS, 5);
});

test("divisão justa: conta com 2.000 itens não segura o item da conta com 1", () => {
  const a = Array.from({ length: 2000 }, (_, i) => cand(i + 1, "A", i));
  const b = cand(5000, "B", 3000); // o mais novo de todos
  const lote = pickFair([...a, b]);
  assert.equal(PER_ACCOUNT, 20);
  assert.equal(BATCH, 100);
  assert.ok(lote.some((c) => c.id === "5000"), "o item da conta B devia entrar no lote");
  assert.equal(lote.filter((c) => c.externalAccountId === "A").length, PER_ACCOUNT);
  assert.deepEqual(lote.filter((c) => c.externalAccountId === "A").map((c) => c.id).slice(0, 3), ["1", "2", "3"]);
});

test("divisão justa: rodízio entre contas e teto do lote", () => {
  const cands = ["A", "B", "C"].flatMap((conta, k) => Array.from({ length: 5 }, (_, i) => cand(k * 100 + i, conta, i)));
  const lote = pickFair(cands, 2, 4);
  assert.equal(lote.length, 4);
  assert.deepEqual(lote.slice(0, 3).map((c) => c.externalAccountId).sort(), ["A", "B", "C"]);
});

test("descadastro na frente, mesmo mais novo e de conta cheia", () => {
  const cands = [cand(1, "A", 0), cand(2, "A", 1), cand(3, "B", 2), cand(4, "A", 9, true)];
  const lote = pickFair(cands, 2, 10);
  assert.equal(lote[0].id, "4");
  // o descadastro conta no teto da conta A
  assert.deepEqual(lote.map((c) => c.id), ["4", "3", "1"]);
});
