/**
 * Limpeza periódica (1B.7).
 *   cd backend && node --import tsx --test src/modules/ops/dataRetention.test.ts
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const dr = await import("./dataRetention.js");
const hb = await import("./heartbeat.js");

const NOW = new Date("2026-12-13T12:00:00.000Z");

function fakeDb(opts: { webhookOld?: number; outboxOld?: number; deleteReturns?: number[]; failOn?: "count" } = {}) {
  const calls: string[] = [];
  const sql: string[] = [];
  const returns = [...(opts.deleteReturns ?? [])];
  const db = {
    launchWebhookDelivery: {
      async count(args: unknown) {
        calls.push(`webhook.count ${JSON.stringify(args)}`);
        if (opts.failOn === "count") throw new Error("banco caiu");
        return opts.webhookOld ?? 0;
      },
    },
    whatsAppOutbox: {
      async count(args: unknown) {
        calls.push(`outbox.count ${JSON.stringify(args)}`);
        return opts.outboxOld ?? 0;
      },
      async deleteMany() {
        calls.push("outbox.deleteMany");
        return { count: 0 };
      },
    },
    async $executeRaw(q: TemplateStringsArray, ..._v: unknown[]) {
      const text = q.join("?");
      sql.push(text);
      calls.push("executeRaw");
      return returns.shift() ?? 0;
    },
  };
  return { db, calls, sql };
}

beforeEach(() => {
  delete process.env.DATA_RETENTION_DELETE;
  hb.resetHeartbeatsForTests();
});

test("planRetention: cortes de 30 e 90 dias e status finais", () => {
  const p = dr.planRetention(NOW);
  assert.equal(p.webhookDeliveriesBefore.toISOString(), "2026-11-13T12:00:00.000Z");
  assert.equal(p.outboxBefore.toISOString(), "2026-09-14T12:00:00.000Z");
  assert.deepEqual([...p.outboxStatuses], ["SENT", "FAILED", "NOT_SENT", "SKIPPED", "CANCELED"]);
});

test("sem DATA_RETENTION_DELETE: só conta, nenhum DELETE", async () => {
  const f = fakeDb({ webhookOld: 5000, outboxOld: 300, deleteReturns: [1000, 1000] });
  const s = await dr.runRetentionOnce({ db: f.db, now: NOW });
  assert.equal(f.sql.length, 0);
  assert.ok(!f.calls.includes("outbox.deleteMany"));
  assert.deepEqual(s, {
    deleteEnabled: false, webhookDeliveriesOld: 5000, webhookDeliveriesDeleted: 0, webhookBatches: 0, outboxFinalOld: 300,
  });
  assert.match(f.calls[0], /2026-11-13T12:00:00.000Z/);
  assert.match(f.calls[1], /"SENT","FAILED","NOT_SENT","SKIPPED","CANCELED"/);
  assert.match(f.calls[1], /2026-09-14T12:00:00.000Z/);
});

test("DATA_RETENTION_DELETE com valor diferente de 1 não apaga", async () => {
  process.env.DATA_RETENTION_DELETE = "true";
  const f = fakeDb({ webhookOld: 10, deleteReturns: [10] });
  await dr.runRetentionOnce({ db: f.db, now: NOW });
  assert.equal(f.sql.length, 0);
});

test("com DATA_RETENTION_DELETE=1: apaga entregas em lotes e para no lote curto", async () => {
  process.env.DATA_RETENTION_DELETE = "1";
  const B = dr.DELETE_BATCH;
  const f = fakeDb({ webhookOld: 2 * B + 7, outboxOld: 99, deleteReturns: [B, B, 7] });
  const s = await dr.runRetentionOnce({ db: f.db, now: NOW });
  assert.equal(s.webhookDeliveriesDeleted, 2 * B + 7);
  assert.equal(s.webhookBatches, 3);
  for (const q of f.sql) {
    assert.match(q, /^DELETE FROM "launch_webhook_deliveries" WHERE "id" IN \(SELECT "id" FROM "launch_webhook_deliveries" WHERE "occurred_at" < \? LIMIT \?\)$/);
  }
  assert.ok(f.sql.every((q) => !q.includes("whatsapp_outbox")), "fila recebeu DELETE");
  assert.ok(!f.calls.includes("outbox.deleteMany"));
});

test("com a chave ligada: para no teto de lotes por ciclo", async () => {
  const B = dr.DELETE_BATCH;
  const f = fakeDb({ webhookOld: 10 * B * dr.MAX_BATCHES, deleteReturns: Array(dr.MAX_BATCHES + 5).fill(B) });
  const s = await dr.runRetentionOnce({ db: f.db, now: NOW, deleteEnabled: true });
  assert.equal(f.sql.length, dr.MAX_BATCHES);
  assert.equal(s.webhookDeliveriesDeleted, B * dr.MAX_BATCHES);
});

test("batchSize e maxBatches mudam o lote e o teto sem mexer no padrão", async () => {
  const f = fakeDb({ webhookOld: 500, deleteReturns: [100, 100, 100, 100] });
  const s = await dr.runRetentionOnce({ db: f.db, now: NOW, deleteEnabled: true, batchSize: 100, maxBatches: 3 });
  assert.equal(f.sql.length, 3);
  assert.equal(s.webhookDeliveriesDeleted, 300);
  assert.equal(s.webhookBatches, 3);
});

test("com a chave ligada e nada velho: nenhum DELETE", async () => {
  const f = fakeDb({ webhookOld: 0, outboxOld: 40 });
  await dr.runRetentionOnce({ db: f.db, now: NOW, deleteEnabled: true });
  assert.equal(f.sql.length, 0);
});

test("ciclo normal marca beatOk; erro no meio marca beatFail", async () => {
  hb.registerScheduler("data-retention", { intervalMs: 86400_000 });
  await dr.retentionTick({ db: fakeDb({ webhookOld: 1 }).db, now: NOW });
  let st = hb.heartbeatSnapshot().find((s) => s.name === "data-retention");
  assert.ok(st?.lastOkAt);
  assert.equal(st?.consecutiveFails, 0);

  await dr.retentionTick({ db: fakeDb({ failOn: "count" }).db, now: NOW });
  st = hb.heartbeatSnapshot().find((s) => s.name === "data-retention");
  assert.equal(st?.consecutiveFails, 1);
  assert.equal(st?.lastError?.includes("banco caiu"), true);
});
