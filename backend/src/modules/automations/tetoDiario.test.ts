/**
 * 4.8: partes puras do teto por dia (dia de Brasília, retomada, leitura do teto, teto que vale).
 *   cd backend && node --import tsx --test src/modules/automations/tetoDiario.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  devolverVagasFluxo,
  lerTetoSimulado,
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

test("4.9: com AUTOMATION_CONDITIONS_V2_ENABLED o motivo diz 08:05; sem ela segue 08h", () => {
  const antes = process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
  try {
    process.env.AUTOMATION_CONDITIONS_V2_ENABLED = "1";
    assert.equal(motivoTetoFluxo(30), "segurada: limite do dia da automação atingido (30 mensagens); volta amanhã às 08:05");
    assert.equal(motivoTetoChip(50), "segurada: limite do dia do chip atingido (50 mensagens); volta amanhã às 08:05");
  } finally {
    if (antes === undefined) delete process.env.AUTOMATION_CONDITIONS_V2_ENABLED;
    else process.env.AUTOMATION_CONDITIONS_V2_ENABLED = antes;
  }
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

// ---- 4.6: leitura do teto para o simulador (só um SELECT) ----
function bancoFalso(linha: Record<string, unknown> | undefined) {
  const consultas: string[] = [];
  return {
    consultas,
    db: {
      $queryRaw: async (q: TemplateStringsArray) => {
        consultas.push(q.join("?"));
        return linha ? [linha] : [];
      },
    } as never,
  };
}
const P46 = { organizationId: "o", flowId: "f", channelAccountId: "a", agora: new Date("2026-12-17T15:00:00Z") };

test("4.6: lerTetoSimulado faz uma leitura e não grava", async () => {
  const b = bancoFalso({ chip_cap: 50, chip_n: 10, chip_dia: "2026-12-17", fluxo_cap: 5, fluxo_n: 2, fluxo_dia: "2026-12-17" });
  const t = await lerTetoSimulado(b.db, P46);
  assert.equal(b.consultas.length, 1);
  assert.match(b.consultas[0], /^\s*SELECT/);
  assert.doesNotMatch(b.consultas[0], /INSERT|UPDATE|DELETE/i);
  assert.deepEqual([t.tetoEfetivo, t.usadoFluxoHoje, t.usadoChipHoje, t.restanteHoje, t.seguraProxima], [5, 2, 10, 3, false]);
});

test("4.6: lerTetoSimulado segura pelo fluxo, pelo chip e zera o usado de outro dia", async () => {
  const cheioFluxo = await lerTetoSimulado(bancoFalso({ chip_cap: 50, chip_n: 0, chip_dia: null, fluxo_cap: 2, fluxo_n: 3, fluxo_dia: "2026-12-17" }).db, P46);
  assert.deepEqual([cheioFluxo.seguraProxima, cheioFluxo.seguradoPor, cheioFluxo.motivo, cheioFluxo.voltaEm], [true, "fluxo", motivoTetoFluxo(2), retomadaDiaSeguinte(P46.agora).toISOString()]);
  const cheioChip = await lerTetoSimulado(bancoFalso({ chip_cap: 4, chip_n: 4, chip_dia: "2026-12-17", fluxo_cap: 9, fluxo_n: 1, fluxo_dia: "2026-12-17" }).db, P46);
  assert.deepEqual([cheioChip.seguradoPor, cheioChip.motivo, cheioChip.tetoEfetivo], ["chip", motivoTetoChip(4), 4]);
  const ontem = await lerTetoSimulado(bancoFalso({ chip_cap: 4, chip_n: 4, chip_dia: "2026-12-16", fluxo_cap: 2, fluxo_n: 9, fluxo_dia: "2026-12-16" }).db, P46);
  assert.deepEqual([ontem.usadoChipHoje, ontem.usadoFluxoHoje, ontem.seguraProxima, ontem.restanteHoje], [0, 0, false, 2]);
  const nada = await lerTetoSimulado(bancoFalso(undefined).db, P46);
  assert.deepEqual([nada.tetoEfetivo, nada.restanteHoje, nada.seguraProxima, nada.voltaEm], [null, null, false, null]);
});
