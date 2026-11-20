/**
 * Testes da saúde do cliente na carteira (função pura).
 *   cd backend && node --import tsx --test src/modules/dashboard/portfolio.routes.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { evaluateClientHealth } = await import("./portfolio.routes.js");

const now = new Date("2026-11-20T12:00:00Z");
const base = {
  hasToken: true, metaTokenValid: true, organicTokenValid: true as boolean | null, organicTokenNeverExpires: false,
  organicTokenExpiresAt: new Date(now.getTime() + 30 * 86_400_000), organicSyncError: false, adsSyncError: false,
  lastSyncAt: new Date(now.getTime() - 3_600_000), hasSyncTarget: true, now,
};

test("cliente saudável não tem alertas", () => {
  const r = evaluateClientHealth(base);
  assert.equal(r.token, "ok");
  assert.equal(r.alerts.length, 0);
});

test("sem token", () => {
  assert.equal(evaluateClientHealth({ ...base, hasToken: false }).token, "missing");
});

test("token inválido gera alerta", () => {
  const r = evaluateClientHealth({ ...base, organicTokenValid: false });
  assert.equal(r.token, "invalid");
  assert.equal(r.alerts[0].code, "TOKEN_INVALID");
});

test("token vencendo em 3 dias", () => {
  const r = evaluateClientHealth({ ...base, organicTokenExpiresAt: new Date(now.getTime() + 3.5 * 86_400_000) });
  assert.equal(r.token, "expiring");
  assert.equal(r.tokenDaysLeft, 3);
});

test("token permanente nunca vence", () => {
  assert.equal(evaluateClientHealth({ ...base, organicTokenNeverExpires: true, organicTokenExpiresAt: new Date(0) }).token, "ok");
});

test("sync com erro e sync parada", () => {
  assert.equal(evaluateClientHealth({ ...base, adsSyncError: true }).alerts[0].code, "SYNC_ERROR");
  assert.equal(evaluateClientHealth({ ...base, lastSyncAt: new Date(now.getTime() - 72 * 3_600_000) }).alerts[0].code, "SYNC_STALE");
});
