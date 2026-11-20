/**
 *   cd backend && node --import tsx --test src/modules/crm/salesPeriod.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { salesPeriodStart, brtMonthDay } = await import("./salesPeriod.js");

test("22h de Brasília ainda é 'hoje' (UTC já virou o dia)", () => {
  const now = new Date("2026-11-21T01:00:00.000Z"); // 20/11 22:00 BRT
  assert.equal(salesPeriodStart("TODAY", now), "2026-11-20T03:00:00.000Z");
  assert.equal(salesPeriodStart("THIS_MONTH", now), "2026-11-01T03:00:00.000Z");
  assert.equal(salesPeriodStart("7D", now), "2026-11-14T03:00:00.000Z");
  assert.equal(salesPeriodStart("30D", now), "2026-10-22T03:00:00.000Z");
  assert.equal(salesPeriodStart("ALL", now), null);
  assert.deepEqual(brtMonthDay(now), { year: 2026, month: "11", day: "20" });
});

test("virada do mês às 21h30 de Brasília do dia 31", () => {
  const now = new Date("2026-11-01T00:30:00.000Z"); // 31/10 21:30 BRT
  assert.equal(salesPeriodStart("THIS_MONTH", now), "2026-10-01T03:00:00.000Z");
});
