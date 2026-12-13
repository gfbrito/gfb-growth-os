/**
 * runCapiTick: a fila do CAPI roda por runTick("capi-outbox") (0.6-a).
 *   cd backend && node --import tsx --test src/modules/capi/capiTick.test.ts
 */
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const hb = await import("../ops/heartbeat.js");
const capi = await import("./capi.outbox.js");
const { runCapiTick, registerCapiScheduler, CAPI_TICK_MAX_RUN_MS, LEASE_MS } = capi;

const never = () => new Promise<void>(() => {});
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const beat = () => hb.heartbeatSnapshot().find((s) => s.name === "capi-outbox")!;

beforeEach(() => {
  hb.resetHeartbeatsForTests();
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  registerCapiScheduler();
});
afterEach(() => {
  mock.timers.reset();
  hb.resetHeartbeatsForTests();
});

test("ciclo pendurado vira falha de prazo e o ciclo seguinte roda", async () => {
  assert.ok(CAPI_TICK_MAX_RUN_MS > LEASE_MS);
  let runs = 0;
  let done = false;
  void runCapiTick(() => (runs++, never())).then(() => (done = true));
  await flush();
  // Antes do prazo, outro tick não roda junto
  void runCapiTick(async () => void runs++);
  await flush();
  assert.equal(runs, 1);
  mock.timers.tick(CAPI_TICK_MAX_RUN_MS);
  await flush();
  assert.equal(done, true);
  assert.equal(beat().consecutiveFails, 1);
  assert.match(String(beat().lastError), /prazo/);
  await runCapiTick(async () => void runs++);
  assert.equal(runs, 2);
  assert.equal(beat().consecutiveFails, 0);
  assert.equal(beat().lastOkAt, CAPI_TICK_MAX_RUN_MS);
});

test("sem pendura: beatOk a cada ciclo", async () => {
  for (let i = 0; i < 3; i++) await runCapiTick(async () => {});
  const b = beat();
  assert.equal(b.ticks, 3);
  assert.equal(b.consecutiveFails, 0);
  assert.notEqual(b.lastOkAt, null);
  assert.equal(b.runningSince, null);
});

test("erro no ciclo: beatFail sem token no texto, e o próximo roda", async () => {
  await runCapiTick(async () => {
    throw new Error("falhou access_token=EAAB123segredo");
  });
  assert.equal(beat().consecutiveFails, 1);
  assert.doesNotMatch(String(beat().lastError), /EAAB123segredo/);
  await runCapiTick(async () => {});
  assert.equal(beat().consecutiveFails, 0);
});

test("startCapiOutboxSender registra capi-outbox no heartbeat", () => {
  hb.resetHeartbeatsForTests();
  const env = { NODE_ENV: process.env.NODE_ENV, OFF: process.env.CAPI_OUTBOX_DISABLED };
  process.env.NODE_ENV = "production";
  delete process.env.CAPI_OUTBOX_DISABLED;
  try {
    capi.startCapiOutboxSender();
  } finally {
    process.env.NODE_ENV = env.NODE_ENV;
    if (env.OFF !== undefined) process.env.CAPI_OUTBOX_DISABLED = env.OFF;
  }
  const snap = hb.heartbeatSnapshot();
  assert.deepEqual(snap.map((s) => [s.name, s.maxRunMs]), [["capi-outbox", CAPI_TICK_MAX_RUN_MS]]);
});
