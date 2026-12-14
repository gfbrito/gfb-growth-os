// @ts-nocheck — teste node:test; o tsconfig do app não carrega os tipos do Node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reservasDeHoje } from './chipCota.ts';

const agora = new Date('2026-12-14T15:00:00Z');

test('contador de ontem vira 0', () => {
  assert.equal(reservasDeHoje({ sentTodayCount: 7, sentCountDay: '2026-12-13' }, agora), 0);
});

test('contador de hoje aparece', () => {
  assert.equal(reservasDeHoje({ sentTodayCount: 7, sentCountDay: '2026-12-14' }, agora), 7);
  assert.equal(reservasDeHoje({ sentTodayCount: 7, sentCountDay: '2026-12-14T00:00:00.000Z' }, agora), 7);
});

test('sem dia ou sem contador dá 0', () => {
  assert.equal(reservasDeHoje({ sentTodayCount: 7 }, agora), 0);
  assert.equal(reservasDeHoje({ sentCountDay: '2026-12-14' }, agora), 0);
});

test('o dia vira à meia-noite de Brasília, não de UTC', () => {
  const tarde = new Date('2026-12-15T02:30:00Z');
  assert.equal(reservasDeHoje({ sentTodayCount: 4, sentCountDay: '2026-12-14' }, tarde), 4);
  const depois = new Date('2026-12-15T03:30:00Z');
  assert.equal(reservasDeHoje({ sentTodayCount: 4, sentCountDay: '2026-12-14' }, depois), 0);
});

test('ChipsTab mostra reservas e limite, sem risco de ban', () => {
  const src = readFileSync(new URL('./ChipsTab.tsx', import.meta.url), 'utf8');
  assert.ok(!src.includes('banRiskScore'));
  assert.ok(!src.includes('Risco de Ban'));
  assert.ok(src.includes('Reservas do dia'));
  assert.ok(src.includes('Limite por dia'));
});
