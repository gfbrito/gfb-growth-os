/**
 * 4.8: partes puras do teto por dia (dia de Brasília, retomada, leitura do teto, teto que vale).
 *   cd backend && node --import tsx --test src/modules/automations/tetoDiario.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  devolverVagasFluxo,
  diaBrt,
  lerTetoFluxo,
  motivoTetoChip,
  motivoTetoFluxo,
  retomadaDiaSeguinte,
  tetoEfetivo,
  tetosDiariosOn,
} from "./tetoDiario.js";

test("o dia vira à meia-noite de Brasília (03:00 UTC)", () => {
  assert.equal(diaBrt(new Date("2026-12-17T02:59:59.999Z")), "2026-12-16");
  assert.equal(diaBrt(new Date("2026-12-17T03:00:00.000Z")), "2026-12-17");
  assert.equal(diaBrt(new Date("2027-01-01T02:59:59Z")), "2026-12-31");
});

test("a execução volta às 08:05 de Brasília do dia seguinte", () => {
  assert.equal(retomadaDiaSeguinte(new Date("2026-12-17T20:00:00Z")).toISOString(), "2026-12-18T11:05:00.000Z");
  // 23:30 de Brasília do dia 17 (02:30 UTC do dia 18): ainda é o dia 17, volta no dia 18.
  assert.equal(retomadaDiaSeguinte(new Date("2026-12-18T02:30:00Z")).toISOString(), "2026-12-18T11:05:00.000Z");
  // 00:10 de Brasília do dia 18: volta no dia 19.
  assert.equal(retomadaDiaSeguinte(new Date("2026-12-18T03:10:00Z")).toISOString(), "2026-12-19T11:05:00.000Z");
  assert.equal(retomadaDiaSeguinte(new Date("2026-12-31T15:00:00Z")).toISOString(), "2027-01-01T11:05:00.000Z");
});

test("teto do fluxo: inteiro de 1 a 1000", () => {
  assert.equal(lerTetoFluxo(1), 1);
  assert.equal(lerTetoFluxo(1000), 1000);
  assert.equal(lerTetoFluxo(" 30 "), 30);
  for (const v of [0, -1, 1001, 2.5, "2.5", "abc", "", null, undefined, {}, NaN]) assert.equal(lerTetoFluxo(v), null, String(v));
});

test("o teto que vale nunca passa do chip", () => {
  assert.equal(tetoEfetivo(30, 50), 30);
  assert.equal(tetoEfetivo(80, 50), 50);
  assert.equal(tetoEfetivo(null, 50), 50);
  assert.equal(tetoEfetivo(30, null), 30);
  assert.equal(tetoEfetivo(null, null), null);
});

test("motivos legíveis", () => {
  assert.equal(motivoTetoFluxo(30), "segurada: limite do dia da automação atingido (30 mensagens); volta amanhã às 08h");
  assert.equal(motivoTetoChip(50), "segurada: limite do dia do chip atingido (50 mensagens); volta amanhã às 08h");
});

test("chave desligada: a devolução não toca o banco", async () => {
  assert.equal(tetosDiariosOn({}), false);
  assert.equal(tetosDiariosOn({ AUTOMATION_DAILY_CAPS_ENABLED: "1" }), true);
  const antes = process.env.AUTOMATION_DAILY_CAPS_ENABLED;
  delete process.env.AUTOMATION_DAILY_CAPS_ENABLED;
  let chamadas = 0;
  const tx = { $queryRaw: async () => { chamadas++; return []; } };
  try {
    assert.equal(await devolverVagasFluxo(tx as never, ["k1"], new Date("2026-12-17T12:00:00Z")), 0);
    assert.equal(chamadas, 0);
  } finally {
    if (antes !== undefined) process.env.AUTOMATION_DAILY_CAPS_ENABLED = antes;
  }
});
