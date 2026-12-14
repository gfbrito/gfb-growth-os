/**
 * runTick / waitInFlight / wake (0.6-b).
 *   cd backend && node --import tsx --test src/modules/ops/heartbeat.test.ts
 */
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import * as hb from "./heartbeat.js";
import { resetShutdownForTest, stopTrackedTimers } from "../../utils/shutdown.js";

const MIN = 60_000;
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  hb.resetHeartbeatsForTests();
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  hb.registerScheduler("job", { intervalMs: MIN });
});
afterEach(() => mock.timers.reset());

test("runTick: ciclo que não termina estoura o prazo, vira falha e não trava o seguinte", async () => {
  let calls = 0;
  const p1 = hb.runTick("job", () => { calls++; return new Promise(() => {}); }, { maxRunMs: 1000 });
  await flush();
  assert.equal(hb.heartbeatSnapshot()[0].runningSince, 0);

  mock.timers.tick(1000);
  const r1 = await p1;
  assert.equal(r1.ok, false);
  assert.equal(r1.timedOut, true);
  const s = hb.heartbeatSnapshot()[0];
  assert.equal(s.runningSince, null);
  assert.equal(s.consecutiveFails, 1);
  assert.match(s.lastError ?? "", /prazo/);

  const r2 = await hb.runTick("job", () => { calls++; }, { maxRunMs: 1000 });
  assert.equal(r2.ok, true);
  assert.equal(calls, 2);
  assert.equal(hb.heartbeatSnapshot()[0].consecutiveFails, 0);
});

test("runTick: ciclo que estourou e termina depois não mexe no estado do ciclo seguinte", async () => {
  const d1 = deferred();
  const p1 = hb.runTick("job", () => d1.promise, { maxRunMs: 1000 });
  mock.timers.tick(1000);
  await p1;
  const d2 = deferred();
  const p2 = hb.runTick("job", () => d2.promise, { maxRunMs: 1000 });
  await flush();
  d1.reject(new Error("tarde"));
  await flush();
  const s = hb.heartbeatSnapshot()[0];
  assert.notEqual(s.runningSince, null);
  assert.equal(s.ticks, 1);
  d2.resolve();
  assert.equal((await p2).ok, true);
});

test("runTick: segundo do mesmo nome ao mesmo tempo recebe a mesma promessa e não roda fn", async () => {
  const d = deferred();
  let calls = 0;
  const p1 = hb.runTick("job", () => { calls++; return d.promise; }, { maxRunMs: MIN });
  const p2 = hb.runTick("job", () => { calls++; }, { maxRunMs: MIN });
  assert.equal(p1, p2);
  await flush();
  assert.equal(calls, 1);
  d.resolve();
  assert.deepEqual(await p1, { ok: true });
  assert.equal(hb.heartbeatSnapshot()[0].ticks, 1);
});

test("runTick: exceção (inclusive síncrona) vira beatFail e solta a trava", async () => {
  const r = await hb.runTick("job", () => { throw new Error("boom"); }, { maxRunMs: MIN });
  assert.deepEqual(r, { ok: false, error: "boom" });
  const s = hb.heartbeatSnapshot()[0];
  assert.equal(s.runningSince, null);
  assert.equal(s.lastError, "boom");
  assert.equal((await hb.runTick("job", () => {}, { maxRunMs: MIN })).ok, true);
});

test("runTick: sem maxRunMs usa o do registerScheduler", async () => {
  const p = hb.runTick("job", () => new Promise(() => {}));
  mock.timers.tick(3 * MIN - 1);
  await flush();
  assert.notEqual(hb.heartbeatSnapshot()[0].runningSince, null);
  mock.timers.tick(1);
  assert.equal((await p).timedOut, true);
});

test("waitInFlight: resolve quando os ciclos terminam", async () => {
  const d = deferred();
  hb.runTick("job", () => d.promise, { maxRunMs: MIN });
  let res: { pending: number } | undefined;
  hb.waitInFlight(10_000).then((r) => { res = r; });
  await flush();
  assert.equal(res, undefined);
  d.resolve();
  await flush();
  assert.deepEqual(res, { pending: 0 });
});

test("waitInFlight: resolve no prazo dizendo quantos ficaram", async () => {
  hb.registerScheduler("outro", { intervalMs: MIN });
  hb.runTick("job", () => new Promise(() => {}), { maxRunMs: 10 * MIN });
  hb.runTick("outro", () => {}, { maxRunMs: 10 * MIN });
  let res: { pending: number } | undefined;
  hb.waitInFlight(5000).then((r) => { res = r; });
  await flush();
  assert.equal(res, undefined);
  mock.timers.tick(5000);
  await flush();
  assert.deepEqual(res, { pending: 1 });
});

test("waitInFlight: sem ciclo em andamento resolve na hora", async () => {
  assert.deepEqual(await hb.waitInFlight(1000), { pending: 0 });
});

test("wake: 50 chamadas durante um ciclo geram exatamente 1 ciclo a mais", async () => {
  const gates = [deferred(), deferred(), deferred()];
  let calls = 0;
  const fn = () => gates[calls++].promise;
  hb.runTick("job", fn, { maxRunMs: MIN });
  await flush();
  for (let i = 0; i < 50; i++) assert.equal(hb.wake("job"), true);
  gates[0].resolve();
  await flush();
  assert.equal(calls, 2);
  gates[1].resolve();
  await flush();
  assert.equal(calls, 2);
  assert.equal(hb.heartbeatSnapshot()[0].ticks, 2);
});

test("wake: parado roda na hora; nome desconhecido devolve false", async () => {
  let calls = 0;
  await hb.runTick("job", () => { calls++; }, { maxRunMs: MIN });
  assert.equal(hb.wake("job"), true);
  await flush();
  assert.equal(calls, 2);
  assert.equal(hb.wake("nada"), false);
});

test("wake: ciclo que estoura o prazo ainda roda a vez pedida", async () => {
  let calls = 0;
  hb.runTick("job", () => { calls++; return calls === 1 ? new Promise(() => {}) : undefined; }, { maxRunMs: 1000 });
  await flush();
  hb.wake("job");
  mock.timers.tick(1000);
  await flush();
  assert.equal(calls, 2);
  assert.equal(hb.heartbeatSnapshot()[0].lastOkAt, 1000);
});

test("lastDurationMs: beatOk e beatFail gravam a duração do ciclo", () => {
  assert.equal(hb.heartbeatSnapshot()[0].lastDurationMs, null);
  hb.beatStart("job", 1000);
  hb.beatOk("job", 2500);
  assert.equal(hb.heartbeatSnapshot()[0].lastDurationMs, 1500);
  hb.beatStart("job", 5000);
  hb.beatFail("job", new Error("x"), 5200);
  assert.equal(hb.heartbeatSnapshot()[0].lastDurationMs, 200);
});

// 0.21-a: com SHUTDOWN_WAIT_TICKS=1, o sinal não deixa abrir ciclo novo
async function withShutdownKey(fn: () => Promise<void>) {
  const prev = process.env.SHUTDOWN_WAIT_TICKS;
  process.env.SHUTDOWN_WAIT_TICKS = "1";
  try {
    await fn();
  } finally {
    if (prev === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
    else process.env.SHUTDOWN_WAIT_TICKS = prev;
    resetShutdownForTest();
  }
}

test("desligando: ciclo com rerun marcado termina e não roda de novo", () => withShutdownKey(async () => {
  const gate = deferred();
  let calls = 0;
  const p = hb.runTick("job", () => { calls++; return gate.promise; }, { maxRunMs: MIN });
  await flush();
  assert.equal(hb.wake("job"), true);
  stopTrackedTimers();
  gate.resolve();
  assert.deepEqual(await p, { ok: true });
  await flush();
  assert.equal(calls, 1);
  assert.deepEqual(await hb.waitInFlight(10), { pending: 0 });
}));

test("desligando: wake devolve false e não chama fn", () => withShutdownKey(async () => {
  let calls = 0;
  await hb.runTick("job", () => { calls++; }, { maxRunMs: MIN });
  stopTrackedTimers();
  assert.equal(hb.wake("job"), false);
  await flush();
  assert.equal(calls, 1);
}));

test("desligando sem a chave: wake segue como hoje", async () => {
  let calls = 0;
  await hb.runTick("job", () => { calls++; }, { maxRunMs: MIN });
  stopTrackedTimers();
  try {
    assert.equal(hb.wake("job"), true);
    await flush();
    assert.equal(calls, 2);
  } finally {
    resetShutdownForTest();
  }
});
