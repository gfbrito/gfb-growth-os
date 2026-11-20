/**
 * Testes do ritmo/projeção do dashboard (T4 do relatório de testes): funções puras.
 *   cd backend && node --import tsx --test src/modules/dashboard/dashboard.metrics.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { brtDay, brtDayRangeIso, brtMonthRangeIso, computePace, dateRangeFilter, daysInMonth, healthOf, resolveReportMonth } from "./dashboard.metrics.js";

test("dia 1: ritmo é o faturado no dia e a projeção é linear", () => {
  const p = computePace({ revenue: 1000, goal: 30000, dayOfMonth: 1, daysInMonth: 30 });
  assert.equal(p.currentDailyPace, 1000);
  assert.equal(p.projectedClosing, 30000);
  assert.equal(p.remainingDays, 29);
  assert.equal(p.requiredDailyPace, round(29000 / 29));
  assert.equal(p.status, "ON_TRACK");
});

test("meta zero: sem percentuais nem status contra a meta, e sem divisão por zero", () => {
  const p = computePace({ revenue: 5000, goal: 0, dayOfMonth: 10, daysInMonth: 31 });
  assert.equal(p.progressPct, null);
  assert.equal(p.pacePct, null);
  assert.equal(p.requiredDailyPace, null);
  assert.equal(p.projectedDeltaGoal, null);
  assert.equal(p.status, "NO_GOAL");
  assert.equal(healthOf(p), "NO_GOAL");
  assert.equal(p.projectedClosing, 15500);
});

test("meta batida: ritmo necessário é 0 e status GOAL_REACHED", () => {
  const p = computePace({ revenue: 12000, goal: 10000, dayOfMonth: 20, daysInMonth: 30 });
  assert.equal(p.status, "GOAL_REACHED");
  assert.equal(p.requiredDailyPace, 0);
  assert.equal(p.remainingAmount, 0);
  assert.equal(p.progressPct, 120);
  assert.equal(healthOf(p), "HEALTHY");
});

test("fevereiro (28 e 29 dias): usa os dias reais do mês", () => {
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2028, 2), 29);
  const p = computePace({ revenue: 14000, goal: 28000, dayOfMonth: 14, daysInMonth: 28 });
  assert.equal(p.currentDailyPace, 1000);
  assert.equal(p.projectedClosing, 28000);
  assert.equal(p.pacePct, 100);
  assert.equal(p.status, "ON_TRACK");
});

test("último dia do mês sem bater a meta: sem ritmo necessário (não há dias restantes)", () => {
  const p = computePace({ revenue: 5000, goal: 10000, dayOfMonth: 30, daysInMonth: 30 });
  assert.equal(p.remainingDays, 0);
  assert.equal(p.requiredDailyPace, null);
  assert.equal(p.status, "BEHIND");
  assert.equal(healthOf(p), "ATTENTION_NEEDED");
});

test("sem constantes de IA: projeção = receita / dias decorridos x dias do mês", () => {
  const p = computePace({ revenue: 3000, goal: 20000, dayOfMonth: 10, daysInMonth: 30 });
  assert.equal(p.projectedClosing, 9000);
  assert.equal(p.projectedDeltaGoal, -11000);
});

test("entradas inválidas não geram NaN", () => {
  const p = computePace({ revenue: Number.NaN, goal: -5, dayOfMonth: 0, daysInMonth: 0 });
  assert.equal(p.projectedClosing, 0);
  assert.equal(p.status, "NO_GOAL");
});

test("brtDay: virada de dia e de mês em Brasília", () => {
  // 01/12 02:30Z ainda é 30/11 23:30 em BRT
  assert.deepEqual(brtDay(new Date("2026-12-01T02:30:00Z")).date, "2026-11-30");
  assert.equal(brtDay(new Date("2026-12-01T03:00:00Z")).month, "2026-12");
});

test("intervalos em ISO UTC refletem o offset de -3h", () => {
  assert.deepEqual(brtMonthRangeIso("2026-11"), { from: "2026-11-01T03:00:00.000Z", to: "2026-12-01T03:00:00.000Z" });
  assert.deepEqual(brtMonthRangeIso("2026-12"), { from: "2026-12-01T03:00:00.000Z", to: "2027-01-01T03:00:00.000Z" });
  assert.deepEqual(brtDayRangeIso("2026-11-20"), { from: "2026-11-20T03:00:00.000Z", to: "2026-11-21T03:00:00.000Z" });
});

function round(n: number) {
  return Math.round(n * 100) / 100;
}

test("resolveReportMonth: vazio = mês atual; mês passado fechado; futuro e formato inválido recusados (BRT)", () => {
  const now = new Date("2026-11-20T15:00:00Z");
  assert.deepEqual(resolveReportMonth(undefined, now), { ok: true, month: "2026-11", isCurrent: true, dayOfMonth: 20, daysInMonth: 30 });
  assert.deepEqual(resolveReportMonth("2026-11", now), { ok: true, month: "2026-11", isCurrent: true, dayOfMonth: 20, daysInMonth: 30 });
  assert.deepEqual(resolveReportMonth("2026-02", now), { ok: true, month: "2026-02", isCurrent: false, dayOfMonth: 28, daysInMonth: 28 });
  assert.deepEqual(resolveReportMonth("2024-02", now), { ok: true, month: "2024-02", isCurrent: false, dayOfMonth: 29, daysInMonth: 29 });
  for (const bad of ["2026-13", "2026-1", "26-11", "2026-11-01", ["2026-10"], 5]) assert.equal(resolveReportMonth(bad, now).ok, false);
  assert.equal(resolveReportMonth("2026-12", now).ok, false);
  // 01h UTC de 01/12 ainda é novembro em BRT: dezembro continua futuro
  assert.equal(resolveReportMonth("2026-12", new Date("2026-12-01T01:00:00Z")).ok, false);
  assert.equal(resolveReportMonth("2026-12", new Date("2026-12-01T04:00:00Z")).ok, true);
});

test("dateRangeFilter: mês de Brasília vira [gte, lt) em Date para coluna timestamptz (DB-10)", () => {
  const f = dateRangeFilter(brtMonthRangeIso("2026-11"));
  assert.ok(f.gte instanceof Date && f.lt instanceof Date);
  assert.equal(f.gte.toISOString(), "2026-11-01T03:00:00.000Z");
  assert.equal(f.lt.toISOString(), "2026-12-01T03:00:00.000Z");
  // Venda às 23:30 de 30/11 em Brasília (02:30Z de 01/12) ainda é de novembro
  const venda = new Date("2026-12-01T02:30:00.000Z");
  assert.ok(venda >= f.gte && venda < f.lt);
});
