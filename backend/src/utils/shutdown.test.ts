/**
 * Testes unitários (puros) do registro de timers do desligamento.
 *   cd backend && node --import tsx --test src/utils/shutdown.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isShuttingDown, stopTrackedTimers, trackTimer } from "./shutdown.js";

test("stopTrackedTimers cancela timeouts e intervals e bloqueia os novos", async () => {
  let fired = 0;
  trackTimer(setTimeout(() => fired++, 20));
  trackTimer(setInterval(() => fired++, 10));
  assert.equal(isShuttingDown(), false);
  assert.equal(stopTrackedTimers(), 2);
  assert.equal(isShuttingDown(), true);
  // criado depois do shutdown: cancelado na hora
  trackTimer(setInterval(() => fired++, 5));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(fired, 0);
  assert.equal(stopTrackedTimers(), 0);
});
