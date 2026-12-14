/**
 * Fila do CAPI no desligamento (0.21-a): com SHUTDOWN_WAIT_TICKS=1, nada de aluguel novo depois do sinal.
 *   cd backend && node --import tsx --test src/modules/capi/capi.outbox.shutdown.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const capi = await import("./capi.outbox.js");
const { prisma } = await import("../../services/db.js");
const { resetShutdownForTest, stopTrackedTimers } = await import("../../utils/shutdown.js");

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

const prevKey = process.env.SHUTDOWN_WAIT_TICKS;
const prevEnv = process.env.NODE_ENV;
afterEach(() => {
  if (prevKey === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
  else process.env.SHUTDOWN_WAIT_TICKS = prevKey;
  process.env.NODE_ENV = prevEnv;
  resetShutdownForTest();
});

function setKey(key: string | undefined) {
  if (key === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
  else process.env.SHUTDOWN_WAIT_TICKS = key;
}

/** Dois rounds com linha; o sinal chega durante o 1º. */
async function twoRounds(key: string | undefined) {
  setKey(key);
  let calls = 0;
  const done = await capi.runClaimRounds("c1", async () => {
    calls++;
    if (calls === 1) stopTrackedTimers();
    return calls < 2;
  });
  return { calls, done };
}

test("rounds com SHUTDOWN_WAIT_TICKS=1: o 2º round não aluga depois do sinal", async () => {
  assert.deepEqual(await twoRounds("1"), { calls: 1, done: 1 });
});

test("rounds sem a chave: os 2 rodam, como hoje", async () => {
  assert.deepEqual(await twoRounds(undefined), { calls: 2, done: 2 });
});

/** kick fora do modo de teste, com a busca do Prisma trocada por um contador. */
async function kickAfterSignal(key: string | undefined) {
  setKey(key);
  const db = prisma.capiOutbox as unknown as Record<string, unknown>;
  const saved = db.findMany;
  let reads = 0;
  db.findMany = async () => (reads++, []);
  process.env.NODE_ENV = "development";
  try {
    stopTrackedTimers();
    capi.kickCapiSender("c1");
    await flush();
    return reads;
  } finally {
    db.findMany = saved;
  }
}

test("kickCapiSender com SHUTDOWN_WAIT_TICKS=1 depois do sinal: não abre envio", async () => {
  assert.equal(await kickAfterSignal("1"), 0);
});

test("kickCapiSender sem a chave depois do sinal: abre envio, como hoje", async () => {
  assert.equal(await kickAfterSignal(undefined), 1);
});
