/**
 * Retenção do rastreamento (puros).
 *   cd backend && node --import tsx --test src/modules/tracking/tracking.retention.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { retentionCutoffs, testCodeAlertText, RETENTION_DAYS } = await import("./tracking.retention.js");

test("cortes: 90 dias para apagar, 7 para tirar o IP em claro do checkout", () => {
  const now = new Date("2026-11-20T12:00:00Z");
  const c = retentionCutoffs(now);
  assert.equal(RETENTION_DAYS, 90);
  assert.equal(c.purgeBefore.toISOString(), "2026-08-22T12:00:00.000Z");
  assert.equal(c.anonymizeIntentsBefore.toISOString(), "2026-11-13T12:00:00.000Z");
});

test("aviso de código de teste só quando há pixel com código", () => {
  assert.equal(testCodeAlertText([{ pixelId: "1", testCode: null, clientName: "A" }]), null);
  const t = testCodeAlertText([{ pixelId: "123456", testCode: "TEST1", clientName: "Pasuri" }]);
  assert.match(t!, /Pasuri \(pixel 123456, código TEST1\)/);
});
