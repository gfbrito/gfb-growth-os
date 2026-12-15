import { test, mock } from "node:test";
import assert from "node:assert/strict";
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);
const { runLote } = await import("./outboxLote.js");
const { logger } = await import("../../utils/logger.js");

test("chips diferentes progridem em paralelo", async () => {
  let release!: () => void;
  const blocked = new Promise<void>(r => { release = r; });
  const started: string[] = [];
  const run = runLote([{ id: "a", clientId: "1", instanceKey: "A" }, { id: "b", clientId: "2", instanceKey: "B" }], {
    process: async row => { started.push(row.id); if (row.id === "a") await blocked; return "SENT"; },
    holdRest: async () => {}, stop: () => false, deadline: () => new Promise(() => {}), now: () => new Date(),
  });
  await new Promise<void>(r => setImmediate(r));
  assert.deepEqual(started, ["a", "b"]);
  release();
  assert.deepEqual(await run, { SENT: 2 });
});

test("serializa chip e cliente e limita a quatro", async () => {
  const rows = Array.from({ length: 16 }, (_, i) => ({ id: String(i), clientId: String(i % 5), instanceKey: String(i % 6) }));
  const chips = new Set<string>(); const clients = new Set<string>(); let active = 0; let max = 0;
  const stats = await runLote(rows, { stop: () => false, holdRest: async () => {}, deadline: () => new Promise(() => {}), process: async row => {
    assert.ok(!chips.has(row.instanceKey)); assert.ok(!clients.has(row.clientId));
    chips.add(row.instanceKey); clients.add(row.clientId); max = Math.max(max, ++active);
    await new Promise<void>(r => setImmediate(r));
    chips.delete(row.instanceKey); clients.delete(row.clientId); active--; return "SENT";
  } });
  assert.deepEqual(stats, { SENT: 16 }); assert.equal(max, 4);
});

test("prazo segura somente o restante do chip e trata rejeição tardia", async () => {
  const log = mock.method(logger, "error", () => {});
  let expire!: () => void; let reject!: (e: Error) => void;
  const timeout = new Promise<void>(r => { expire = r; });
  const work = new Promise<string>((_, r) => { reject = r; });
  const holds: unknown[] = [];
  const run = runLote([{ id: "a", clientId: "1", instanceKey: "A" }, { id: "a2", clientId: "2", instanceKey: "A" }, { id: "b", clientId: "3", instanceKey: "B" }], {
    process: row => row.id === "a" ? work : Promise.resolve("SENT"), holdRest: async (...args) => { holds.push(args); }, stop: () => false,
    deadline: () => timeout, now: () => new Date(0),
  });
  await new Promise<void>(r => setImmediate(r)); expire();
  assert.deepEqual(await run, { SENT: 1, PRAZO_LINHA: 1, CHIP_LENTO: 1 });
  assert.deepEqual(holds, [[ ["a2"], "segurado: o chip demorou para responder, nova tentativa em 1 min", new Date(60_000), new Date(0) ]]);
  reject(new Error("tardio")); await new Promise<void>(r => setImmediate(r));
  assert.equal(log.mock.calls.length, 1); log.mock.restore();
});

test("desligamento e limite de início deixam restantes sem alteração", async () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ id: String(i), clientId: String(i), instanceKey: String(i) }));
  let calls = 0;
  const stopped = await runLote(rows, { process: async () => { calls++; return "SENT"; }, holdRest: async () => { assert.fail(); }, stop: () => calls >= 3, deadline: () => new Promise(() => {}) });
  assert.deepEqual(stopped, { SENT: 3, PARADO_DESLIGANDO: 2 });
  let clock = 0;
  const late = await runLote(rows, { process: async () => { clock = 90_000; return "SENT"; }, holdRest: async () => { assert.fail(); }, stop: () => false, now: () => new Date(clock), deadline: () => new Promise(() => {}) });
  assert.deepEqual(late, { SENT: 1, PROXIMO_CICLO: 4 });
});

test("erro de processamento não interrompe o lote", async () => {
  const stats = await runLote([{ id: "1", clientId: "1", instanceKey: "a" }, { id: "2", clientId: "2", instanceKey: "b" }], { process: async row => { if (row.id === "1") throw Error("falha"); return "SENT"; }, holdRest: async () => {}, stop: () => false, deadline: () => new Promise(() => {}) });
  assert.deepEqual(stats, { SENT: 1 });
});

test("linha pendurada não começa novamente no ciclo seguinte", async () => {
  let expire!: () => void; let finish!: (v: string) => void; let calls = 0;
  const work = new Promise<string>(r => { finish = r; });
  const timeout = new Promise<void>(r => { expire = r; });
  const row = { id: "repetida", clientId: "c", instanceKey: "chip-repetido" };
  const options = { process: () => { calls++; return work; }, holdRest: async () => {}, stop: () => false, deadline: () => timeout };
  const first = runLote([row], options); expire();
  assert.deepEqual(await first, { PRAZO_LINHA: 1 });
  assert.deepEqual(await runLote([row], options), { PROXIMO_CICLO: 1 });
  assert.equal(calls, 1); finish("SENT"); await new Promise<void>(r => setImmediate(r));
  assert.deepEqual(await runLote([row], { ...options, process: async () => "SENT", deadline: () => new Promise(() => {}) }), { SENT: 1 });
});

test("preserva ordem do chip e linhas sem chip podem avançar juntas", async () => {
  const started: string[] = []; let release!: () => void;
  const blocked = new Promise<void>(r => { release = r; });
  const rows = [{ id: "order1", clientId: "o1", instanceKey: "ord" }, { id: "order2", clientId: "o2", instanceKey: "ord" }, { id: "null1", clientId: "n1", instanceKey: null }, { id: "null2", clientId: "n2", instanceKey: null }];
  const run = runLote(rows, { process: async r => { started.push(r.id); if (r.id === "order1") await blocked; return "SENT"; }, holdRest: async () => {}, stop: () => false, deadline: () => new Promise(() => {}) });
  await new Promise<void>(r => setImmediate(r));
  assert.deepEqual(started, ["order1", "null1", "null2"]); release(); await run;
  assert.deepEqual(started, ["order1", "null1", "null2", "order2"]);
});

test("cliente continua bloqueado depois do prazo e é liberado ao terminar", async () => {
  let finish!: (v: string) => void; let expire!: () => void;
  const work = new Promise<string>(r => { finish = r; }); const timeout = new Promise<void>(r => { expire = r; });
  const first = { id: "client-first", clientId: "same-client", instanceKey: "first-chip" };
  const second = { id: "client-second", clientId: "same-client", instanceKey: "second-chip" };
  const options = { process: () => work, holdRest: async () => {}, stop: () => false, deadline: () => timeout };
  const run = runLote([first, second], options); expire();
  assert.deepEqual(await run, { PRAZO_LINHA: 1, PROXIMO_CICLO: 1 });
  assert.deepEqual(await runLote([second], options), { PROXIMO_CICLO: 1 });
  finish("SENT"); await new Promise<void>(r => setImmediate(r));
  assert.deepEqual(await runLote([second], { ...options, process: async () => "SENT", deadline: () => new Promise(() => {}) }), { SENT: 1 });
});

test("desligamento assíncrono evita hold de linha pendente", async () => {
  let expire!: () => void; let finish!: (v: string) => void; let stopped = false;
  const timeout = new Promise<void>(r => { expire = r; }); const work = new Promise<string>(r => { finish = r; });
  const rows = Array.from({ length: 5 }, (_, i) => ({ id: `stop${i}`, clientId: `stop${i}`, instanceKey: i === 4 ? "stop0" : `stop${i}` }));
  const run = runLote(rows, { process: () => work, holdRest: async () => { assert.fail("hold no desligamento"); }, stop: () => stopped, deadline: () => timeout });
  stopped = true; expire(); const stats = await run;
  assert.equal(stats.PARADO_DESLIGANDO, 1); assert.equal(stats.PRAZO_LINHA, 4); finish("SENT");
});

test("prazo do hold não bloqueia lote e não segura outro chip pendente", async () => {
  let expire!: () => void; let expireHold!: () => void; let finish!: (v: string) => void;
  const lineDeadline = new Promise<void>(r => { expire = r; }); const holdDeadline = new Promise<void>(r => { expireHold = r; });
  const work = new Promise<string>(r => { finish = r; }); const held: string[][] = []; const started: string[] = []; let lineDeadlines = 0;
  const rows = [{ id: "h0", clientId: "h0", instanceKey: "hA" }, { id: "h1", clientId: "h1", instanceKey: "hA" }, ...Array.from({ length: 4 }, (_, i) => ({ id: `hB${i}`, clientId: `hB${i}`, instanceKey: `hB${i}` }))];
  const run = runLote(rows, { process: async row => { started.push(row.id); return row.id === "h0" ? work : "SENT"; }, holdRest: async ids => { held.push(ids); await new Promise(() => {}); }, stop: () => false, deadline: ms => ms === 5_000 ? holdDeadline : ++lineDeadlines === 1 ? lineDeadline : new Promise(() => {}) });
  expire(); await new Promise<void>(r => setImmediate(r)); expireHold();
  const stats = await run; assert.deepEqual(held, [["h1"]]); assert.ok(started.includes("hB3")); assert.equal(stats.SENT, 4); finish("SENT");
});
