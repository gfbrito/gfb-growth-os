/**
 * Níveis do alertOps (0.20a), com relógio injetado (BRT = UTC-3).
 *   cd backend && node --import tsx --test src/modules/ops/alertLevels.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const L = await import("./alertLevels.js");
const { montarAlerta } = await import("./alertOps.js");

/** Hora de Brasília para Date (UTC = BRT + 3 h). */
const brt = (iso: string) => new Date(`${iso}:00-03:00`);
// 2026-12-14 é segunda.
const TER_10 = brt("2026-12-15T10:00");
const TER_23 = brt("2026-12-15T23:00");

test("nivelDaChave: por prefixo, desconhecida é crítica", () => {
  assert.equal(L.nivelDaChave("scheduler-stale:outbox"), "critico");
  assert.equal(L.nivelDaChave("chip-down:x"), "critico");
  assert.equal(L.nivelDaChave("meta-token:c1"), "aviso");
  assert.equal(L.nivelDaChave("qualquer-coisa"), "critico");
});

test("naCobertura: segunda a sábado, 08h00 às 20h59", () => {
  assert.equal(L.naCobertura(brt("2026-12-19T20:59")), true); // sábado
  assert.equal(L.naCobertura(brt("2026-12-19T21:00")), false);
  assert.equal(L.naCobertura(brt("2026-12-20T10:00")), false); // domingo
  assert.equal(L.naCobertura(brt("2026-12-14T07:59")), false); // segunda
  assert.equal(L.naCobertura(brt("2026-12-14T08:00")), true);
});

test("decidir: desligado, crítico, urgente e aviso", () => {
  assert.deepEqual(L.decidir("meta-token:c1", TER_23, false), { destino: "agora", janelaMs: 6 * 3600_000 });
  assert.deepEqual(L.decidir("chip-down:x", TER_10, true), { destino: "agora", janelaMs: 3600_000 });
  assert.equal(L.decidir("chip-down:x", TER_23, true).destino, "resumo");
  assert.equal(L.decidir("sistema-fora", TER_23, true).destino, "agora");
  assert.equal(L.decidir("meta-token:c1", TER_10, true).destino, "resumo");
});

test("resumo: junta repetidos, crítico primeiro, devido uma vez por dia, limite de 200", () => {
  const r = L.createResumo(brt("2026-12-15T06:00"));
  const t = brt("2026-12-15T06:00");
  for (let i = 0; i < 3; i++) r.guardar("meta-token:c1", "Token inválido", t);
  r.guardar("chip-down:x", "Chip caiu", t);
  assert.equal(r.devido(brt("2026-12-15T07:59")), false);
  assert.equal(r.devido(brt("2026-12-15T08:00")), true);
  const m = r.montar(brt("2026-12-15T08:00"));
  assert.match(m.texto, /3 vezes/);
  assert.match(m.texto, /primeira: 15\/12 06:00 \| última: 15\/12 06:00/);
  assert.ok(m.texto.indexOf("chip-down:x") < m.texto.indexOf("meta-token:c1"));
  assert.equal(m.texto.match(/Primeira ação: /g)?.length, 2);
  assert.match(m.assunto, /2 itens/);
  assert.equal(r.devido(brt("2026-12-15T09:00")), false);
  assert.equal(r.tamanho(), 0);
  assert.equal(r.devido(brt("2026-12-16T08:00")), true);
  for (let i = 0; i < 250; i++) r.guardar(`meta-token:${i}`, "x", t);
  assert.equal(r.tamanho(), 200);
});

test("todo prefixo tem primeira ação e o crítico enviado traz a linha", () => {
  for (const k of ["scheduler-stale:a", "scheduler-stuck:a", "scheduler-failing:a", "chip-down:a", "lead-notify-failed", "lead-notify-expired", "meta-token:a", "monthly-report:a", "media-missing-files", "outra"]) {
    assert.ok(L.primeiraAcao(k).length > 10, k);
  }
  const r = montarAlerta("chip-down:x", "Chip caiu", TER_10, true);
  assert.match(r.subject, /^\[Growth OS\] CRÍTICO: /);
  assert.match(r.text, /Primeira ação: /);
  assert.match(r.text, /Próximo aviso desta chave em 1 h, se continuar\./);
});

test("resumo vazio às 08h fecha o dia: aviso das 15h só sai no dia seguinte", () => {
  const r = L.createResumo(brt("2026-12-15T06:00"));
  assert.equal(r.devido(brt("2026-12-15T08:00")), true);
  r.marcarFeito(brt("2026-12-15T08:00"));
  r.guardar("meta-token:c1", "x", brt("2026-12-15T15:00"));
  assert.equal(r.devido(brt("2026-12-15T15:05")), false);
  assert.equal(r.devido(brt("2026-12-15T22:05")), false);
  assert.equal(r.devido(brt("2026-12-16T08:00")), true);
});

test("reinício depois das 08h: aviso do dia espera o dia seguinte", () => {
  const r = L.createResumo(brt("2026-12-15T14:00"));
  r.guardar("chip-down:x", "x", brt("2026-12-15T22:00"));
  assert.equal(r.devido(brt("2026-12-15T22:05")), false);
  assert.equal(r.devido(brt("2026-12-16T08:00")), true);
  assert.equal(L.createResumo(brt("2026-12-15T07:00")).devido(brt("2026-12-15T08:00")), true);
});
test("nivelDaChave: lead-notify-expired é aviso", () => { assert.equal(L.nivelDaChave("lead-notify-expired"), "aviso"); });
