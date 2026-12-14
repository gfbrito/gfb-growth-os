import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { PURGE_AFTER_DAYS, purgeCutoff } = await import("./inbound.purge.js");

const DIA = 24 * 3600_000;
const agora = new Date("2026-12-14T12:00:00.000Z");

test("janela mínima é 14 dias", () => {
  assert.equal(PURGE_AFTER_DAYS, 14);
});

test("corte: 14 dias exatos não sai; 14 dias e 1 ms sai", () => {
  const corte = purgeCutoff(agora);
  const exato = new Date(agora.getTime() - 14 * DIA);
  const velho = new Date(agora.getTime() - 14 * DIA - 1);
  assert.equal(corte.getTime(), exato.getTime());
  assert.equal(exato < corte, false);
  assert.equal(velho < corte, true);
});

test("recusa dias menor que 14", () => {
  assert.throws(() => purgeCutoff(agora, 13));
  assert.throws(() => purgeCutoff(agora, 0));
  assert.throws(() => purgeCutoff(agora, Number.NaN));
  assert.doesNotThrow(() => purgeCutoff(agora, 30));
});
