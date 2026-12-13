/**
 * runExecutorTick: cada passo do executor é um ciclo próprio do runTick (0.6-a).
 *   cd backend && node --import tsx --test src/modules/whatsapp/executorTick.test.ts
 */
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const hb = await import("../ops/heartbeat.js");
const ex = await import("./outbox.executor.js");
const { runExecutorTick, registerExecutorSchedulers, STEP_MAX_RUN_MS, LEASE_MS } = ex;

const NAMES = ["whatsapp-launch", "whatsapp-outbox", "whatsapp-finalize"];
const never = () => new Promise<void>(() => {});
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const beat = (name: string) => hb.heartbeatSnapshot().find((s) => s.name === name)!;

function steps(calls: string[], over: Partial<Record<"launch" | "outbox" | "finalize", () => Promise<unknown>>> = {}) {
  const mk = (k: "launch" | "outbox" | "finalize") => over[k] ?? (async () => void calls.push(k));
  return { launch: mk("launch"), outbox: mk("outbox"), finalize: mk("finalize") };
}

beforeEach(() => {
  hb.resetHeartbeatsForTests();
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  registerExecutorSchedulers();
});
afterEach(() => {
  mock.timers.reset();
  hb.resetHeartbeatsForTests();
});

test("passo 1 pendurado: no prazo o passo 2 roda e o lançamento marca falha de prazo", async () => {
  const calls: string[] = [];
  let done = false;
  void runExecutorTick(steps(calls, { launch: () => (calls.push("launch"), never()) })).then(() => (done = true));
  await flush();
  assert.deepEqual(calls, ["launch"]);
  mock.timers.tick(STEP_MAX_RUN_MS.launch);
  await flush();
  assert.equal(done, true);
  assert.deepEqual(calls, ["launch", "outbox", "finalize"]);
  const l = beat("whatsapp-launch");
  assert.equal(l.consecutiveFails, 1);
  assert.match(String(l.lastError), /prazo/);
  assert.equal(beat("whatsapp-outbox").lastOkAt, STEP_MAX_RUN_MS.launch);
  assert.equal(beat("whatsapp-finalize").consecutiveFails, 0);
});

test("erro no passo 1 não impede os outros, e o ciclo seguinte roda", async () => {
  const calls: string[] = [];
  const boom = async () => {
    calls.push("launch");
    throw new Error("banco caiu");
  };
  await runExecutorTick(steps(calls, { launch: boom }));
  assert.deepEqual(calls, ["launch", "outbox", "finalize"]);
  assert.equal(beat("whatsapp-launch").lastError, "banco caiu");
  assert.equal(beat("whatsapp-outbox").ticks, 1);
  await runExecutorTick(steps(calls));
  assert.deepEqual(calls.slice(3), ["launch", "outbox", "finalize"]);
  assert.equal(beat("whatsapp-launch").consecutiveFails, 0);
});

test("dois ticks com a fila ainda rodando: runOutboxOnce é chamado uma vez", async () => {
  const calls: string[] = [];
  let outboxRuns = 0;
  let release!: () => void;
  const s = steps(calls, { outbox: () => (outboxRuns++, new Promise<void>((r) => (release = r))) });
  const a = runExecutorTick(s);
  await flush();
  const b = runExecutorTick(s);
  await flush();
  assert.equal(outboxRuns, 1);
  release();
  await Promise.all([a, b]);
  assert.equal(outboxRuns, 1);
  assert.equal(beat("whatsapp-outbox").ticks, 1);
});

test("fila pendurada: a trava segura até o prazo, que passa do aluguel da linha", async () => {
  assert.ok(STEP_MAX_RUN_MS.outbox > LEASE_MS);
  let outboxRuns = 0;
  const s = steps([], { outbox: () => (outboxRuns++, never()) });
  void runExecutorTick(s);
  await flush();
  // Aluguel ainda vivo: ciclo novo não roda a fila de novo
  mock.timers.tick(LEASE_MS - 1);
  void runExecutorTick(s);
  await flush();
  assert.equal(outboxRuns, 1);
  mock.timers.tick(STEP_MAX_RUN_MS.outbox - LEASE_MS + 1);
  await flush();
  assert.equal(beat("whatsapp-outbox").consecutiveFails, 1);
  void runExecutorTick(s);
  await flush();
  assert.equal(outboxRuns, 2);
});

test("startWhatsAppExecutor registra os três nomes no heartbeat", () => {
  hb.resetHeartbeatsForTests();
  const env = { NODE_ENV: process.env.NODE_ENV, OFF: process.env.WHATSAPP_EXECUTOR_DISABLED };
  process.env.NODE_ENV = "production";
  delete process.env.WHATSAPP_EXECUTOR_DISABLED;
  try {
    ex.startWhatsAppExecutor();
  } finally {
    process.env.NODE_ENV = env.NODE_ENV;
    if (env.OFF !== undefined) process.env.WHATSAPP_EXECUTOR_DISABLED = env.OFF;
  }
  const snap = hb.heartbeatSnapshot();
  assert.deepEqual(snap.map((s) => s.name).sort(), [...NAMES].sort());
  assert.deepEqual(snap.map((s) => s.maxRunMs).sort(), Object.values(STEP_MAX_RUN_MS).sort());
});
