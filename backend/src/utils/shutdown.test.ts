/**
 * Testes unitários (puros) do registro de timers do desligamento.
 *   cd backend && node --import tsx --test src/utils/shutdown.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { gracefulShutdown, isShuttingDown, resetShutdownForTest, stopClaiming, stopTrackedTimers, trackTimer, type ShutdownDeps } from "./shutdown.js";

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

const DRAIN = 300;
const TIMEOUT = 600;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** waitInFlight falso: um ciclo que termina em `tickMs` (null = nunca). */
function fakeTicks(calls: string[], tickMs: number | null) {
  let done = false;
  if (tickMs !== null) setTimeout(() => { done = true; calls.push("ciclo terminou"); }, tickMs).unref();
  return async (ms: number) => {
    calls.push("waitTicks");
    const end = Date.now() + ms;
    while (!done && Date.now() < end) await sleep(10);
    return { pending: done ? 0 : 1 };
  };
}

function makeDeps(over: Partial<ShutdownDeps> = {}) {
  const calls: string[] = [];
  const logs: { level: string; obj: object; msg?: string }[] = [];
  let exited: (code: number) => void = () => {};
  const exit = new Promise<{ code: number; at: number }>((r) => { exited = (code) => r({ code, at: Date.now() }); });
  const log = (level: string) => (obj: object, msg?: string) => { logs.push({ level, obj, msg }); };
  const deps: ShutdownDeps = {
    closeServer: async () => { calls.push("closeServer"); },
    closeAllConnections: () => { calls.push("closeAllConnections"); },
    waitTicks: async () => { calls.push("waitTicks"); return { pending: 0 }; },
    disconnectDb: async () => { calls.push("disconnectDb"); },
    exit: (code) => { calls.push(`exit(${code})`); exited(code); },
    log: { info: log("info"), warn: log("warn"), error: log("error") },
    drainMs: DRAIN,
    timeoutMs: TIMEOUT,
    waitTicksEnabled: true,
    ...over,
  };
  // Timer ref: o processo de teste não termina antes da saída à força (que é unref)
  const guard = setTimeout(() => {}, (over.timeoutMs ?? TIMEOUT) + 1000);
  const firstExit = exit.finally(() => clearTimeout(guard));
  return { deps, calls, logs, firstExit };
}

test("com a chave, fecha o banco depois que o ciclo termina", async () => {
  // Drenagem e prazo largos: sob carga da máquina um timer atrasa centenas de ms, mas o que se prova é
  // "saiu quando o ciclo terminou (100 ms), muito antes de a drenagem acabar", não um tempo curto.
  const t = makeDeps({ drainMs: 30_000, timeoutMs: 60_000 });
  t.deps.waitTicks = fakeTicks(t.calls, 100);
  const t0 = Date.now();
  await gracefulShutdown("SIGTERM", t.deps);
  const { code, at } = await t.firstExit;
  assert.equal(code, 0);
  assert.ok(at - t0 < 30_000 / 2, `saiu em ${at - t0} ms`);
  assert.deepEqual(t.calls, ["closeServer", "waitTicks", "ciclo terminou", "disconnectDb", "exit(0)"]);
  assert.ok(t.logs.some((l) => l.level === "info" && (l.obj as { pendentes?: number }).pendentes === 0));
});

test("com a chave, ciclo que não termina: espera a drenagem, avisa e sai com 0", async () => {
  // Prazo total largo: a ordem (sai com 0, não à força com 1) prova que a drenagem terminou antes do prazo.
  const t = makeDeps({ timeoutMs: 30_000 });
  t.deps.waitTicks = fakeTicks(t.calls, null);
  const t0 = Date.now();
  await gracefulShutdown("SIGTERM", t.deps);
  const { code, at } = await t.firstExit;
  assert.equal(code, 0);
  assert.ok(at - t0 >= DRAIN - 20 && at - t0 < 30_000, `saiu em ${at - t0} ms`);
  assert.deepEqual(t.calls, ["closeServer", "waitTicks", "disconnectDb", "exit(0)"]);
  assert.ok(t.logs.some((l) => l.level === "warn" && (l.obj as { pendentes?: number }).pendentes === 1));
});

test("sem a chave, não espera ciclo: mesma ordem e logs de hoje", async () => {
  const t = makeDeps({ waitTicksEnabled: false });
  await gracefulShutdown("SIGINT", t.deps);
  assert.equal((await t.firstExit).code, 0);
  assert.deepEqual(t.calls, ["closeServer", "disconnectDb", "exit(0)"]);
  assert.deepEqual(t.logs.map((l) => l.msg), [
    "Sinal recebido; encerrando com segurança...",
    "Agendadores parados",
    "Server closed.",
  ]);
});

test("conexão presa: corta todas ao fim da drenagem", async () => {
  let release: () => void = () => {};
  const t = makeDeps({
    waitTicksEnabled: false,
    closeServer: () => new Promise<void>((r) => { release = r; }),
  });
  t.deps.closeAllConnections = () => { t.calls.push("closeAllConnections"); release(); };
  const t0 = Date.now();
  await gracefulShutdown("SIGTERM", t.deps);
  const { at } = await t.firstExit;
  assert.ok(at - t0 >= DRAIN - 20, `saiu em ${at - t0} ms`);
  assert.deepEqual(t.calls, ["closeAllConnections", "disconnectDb", "exit(0)"]);
});

test("banco que trava: sai com 1 no prazo total", async () => {
  const t = makeDeps({ disconnectDb: () => new Promise<void>(() => {}) });
  const t0 = Date.now();
  void gracefulShutdown("SIGTERM", t.deps);
  const { code, at } = await t.firstExit;
  assert.equal(code, 1);
  assert.ok(at - t0 >= TIMEOUT - 20, `saiu em ${at - t0} ms`);
  assert.ok(t.logs.some((l) => l.level === "error" && l.msg?.includes("saindo à força")));
});

test("segunda chamada não repete nada", async () => {
  const t = makeDeps({ waitTicksEnabled: false });
  await gracefulShutdown("SIGTERM", t.deps);
  await gracefulShutdown("SIGINT", t.deps);
  await sleep(20);
  assert.deepEqual(t.calls, ["closeServer", "disconnectDb", "exit(0)"]);
  assert.equal(t.logs.filter((l) => l.msg?.startsWith("Sinal recebido")).length, 1);
});

test("stopClaiming: falso sem a chave mesmo depois do sinal; verdadeiro com SHUTDOWN_WAIT_TICKS=1", () => {
  const prev = process.env.SHUTDOWN_WAIT_TICKS;
  try {
    resetShutdownForTest();
    delete process.env.SHUTDOWN_WAIT_TICKS;
    assert.equal(stopClaiming(), false);
    stopTrackedTimers();
    assert.equal(isShuttingDown(), true);
    assert.equal(stopClaiming(), false);
    process.env.SHUTDOWN_WAIT_TICKS = "1";
    assert.equal(stopClaiming(), true);
    resetShutdownForTest();
    assert.equal(isShuttingDown(), false);
    assert.equal(stopClaiming(), false);
  } finally {
    if (prev === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
    else process.env.SHUTDOWN_WAIT_TICKS = prev;
    resetShutdownForTest();
  }
});

test("3.2c: com SSE ligado, fecha o SSE primeiro antes do resto do desligamento", async () => {
  resetShutdownForTest();
  try {
    let shuttingDownNoCloseSse = false;
    const t = makeDeps({
      waitTicksEnabled: true,
      sseEnabled: true,
      closeSse: () => {
        shuttingDownNoCloseSse = isShuttingDown();
        t.calls.push("closeSse");
        return 3;
      },
    });
    await gracefulShutdown("SIGTERM", t.deps);
    assert.equal((await t.firstExit).code, 0);
    assert.equal(shuttingDownNoCloseSse, true);
    assert.deepEqual(t.calls, ["closeSse", "closeServer", "waitTicks", "disconnectDb", "exit(0)"]);
    const msgs = t.logs.map((l) => l.msg);
    const idxSse = msgs.findIndex((m) => m?.includes("SSE"));
    const idxTimers = msgs.indexOf("Agendadores parados");
    const idxServer = msgs.indexOf("Server closed.");
    assert.ok(idxSse > 0 && idxSse < idxTimers && idxTimers < idxServer, `ordem de logs inesperada: ${JSON.stringify(msgs)}`);
    assert.equal((t.logs[idxSse].obj as { conexoes?: number }).conexoes, 3);
  } finally {
    resetShutdownForTest();
  }
});

test("3.2c: com SSE desligado, não chama closeSse e nada muda nos passos e logs", async () => {
  resetShutdownForTest();
  try {
    const t = makeDeps({
      waitTicksEnabled: false,
      sseEnabled: false,
      closeSse: () => {
        t.calls.push("closeSse");
        return 99;
      },
    });
    await gracefulShutdown("SIGTERM", t.deps);
    assert.equal((await t.firstExit).code, 0);
    assert.deepEqual(t.calls, ["closeServer", "disconnectDb", "exit(0)"]);
    assert.deepEqual(t.logs.map((l) => l.msg), [
      "Sinal recebido; encerrando com segurança...",
      "Agendadores parados",
      "Server closed.",
    ]);
  } finally {
    resetShutdownForTest();
  }
});

test("3.2c: falha ao fechar o SSE avisa e segue o desligamento", async () => {
  resetShutdownForTest();
  try {
    const t = makeDeps({
      waitTicksEnabled: false,
      sseEnabled: true,
      closeSse: () => {
        t.calls.push("closeSse");
        throw new Error("falha sse");
      },
    });
    await gracefulShutdown("SIGTERM", t.deps);
    assert.equal((await t.firstExit).code, 0);
    assert.deepEqual(t.calls, ["closeSse", "closeServer", "disconnectDb", "exit(0)"]);
    assert.ok(t.logs.some((l) => l.level === "warn" && l.msg?.includes("SSE")));
  } finally {
    resetShutdownForTest();
  }
});
