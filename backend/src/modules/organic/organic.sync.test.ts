/**
 * Unit tests of the Instagram scheduler helpers (pure functions, no DB, no network).
 *   cd backend && node --import tsx --test src/modules/organic/organic.sync.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { insightsDue, proximaTarefa } = await import("./organic.sync.js");

const H = 3_600_000;
const D = 24 * H;
const NOW = Date.parse("2026-11-14T15:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

test("insightsDue: cadência pela idade do post", () => {
  // nunca lido
  assert.equal(insightsDue(iso(NOW - 400 * D), null, NOW), true);
  // até 48 h: de hora em hora
  assert.equal(insightsDue(iso(NOW - 10 * H), iso(NOW - 30 * 60_000), NOW), false);
  assert.equal(insightsDue(iso(NOW - 10 * H), iso(NOW - 55 * 60_000), NOW), true);
  // até 30 dias: 1x por dia
  assert.equal(insightsDue(iso(NOW - 10 * D), iso(NOW - 5 * H), NOW), false);
  assert.equal(insightsDue(iso(NOW - 10 * D), iso(NOW - 21 * H), NOW), true);
  // até 90 dias: 1x por semana
  assert.equal(insightsDue(iso(NOW - 60 * D), iso(NOW - 3 * D), NOW), false);
  assert.equal(insightsDue(iso(NOW - 60 * D), iso(NOW - 7 * D), NOW), true);
  // até 2 anos: 1x por mês
  assert.equal(insightsDue(iso(NOW - 300 * D), iso(NOW - 20 * D), NOW), false);
  assert.equal(insightsDue(iso(NOW - 300 * D), iso(NOW - 30 * D), NOW), true);
  // mais de 2 anos: para de ler
  assert.equal(insightsDue(iso(NOW - 800 * D), iso(NOW - 300 * D), NOW), false);
});

const base = {
  sincronizada: true,
  completaIniciadaRecente: false,
  leveEm: NOW - 5 * 60_000,
  comentariosEm: NOW - 10 * 60_000,
  midiasEm: NOW - 20 * 60_000,
  diarioEm: NOW - 10 * H,
  diarioOkDia: "2026-11-14",
};
const HOJE = "2026-11-14";

test("proximaTarefa: prioridade e frequências", () => {
  assert.equal(proximaTarefa(base, NOW, HOJE, 720, 0), null);
  assert.equal(proximaTarefa({ ...base, leveEm: NOW - 15 * 60_000 }, NOW, HOJE, 720, 0), "leve");
  assert.equal(proximaTarefa({ ...base, comentariosEm: NOW - 30 * 60_000 }, NOW, HOJE, 720, 0), "comentarios");
  assert.equal(proximaTarefa({ ...base, midiasEm: NOW - 60 * 60_000 }, NOW, HOJE, 720, 0), "midias");
  // leve vem antes dos comentários
  assert.equal(proximaTarefa({ ...base, leveEm: null, comentariosEm: null }, NOW, HOJE, 720, 0), "leve");
  // nunca sincronizada: coleta completa
  assert.equal(proximaTarefa({ ...base, sincronizada: false }, NOW, HOJE, 720, 0), "completa");
});

test("proximaTarefa: coleta diária a partir de 01:30 e nova tentativa em 30 min", () => {
  const ontem = { ...base, diarioOkDia: "2026-11-13" };
  assert.equal(proximaTarefa(ontem, NOW, HOJE, 89, 0), null);
  assert.equal(proximaTarefa(ontem, NOW, HOJE, 90, 0), "completa");
  assert.equal(proximaTarefa({ ...ontem, diarioEm: NOW - 10 * 60_000 }, NOW, HOJE, 120, 0), null);
  assert.equal(proximaTarefa({ ...ontem, diarioEm: NOW - 30 * 60_000 }, NOW, HOJE, 120, 0), "completa");
  assert.equal(proximaTarefa({ ...ontem, completaIniciadaRecente: true }, NOW, HOJE, 120, 0), null);
});

test("proximaTarefa: limite de uso da API", () => {
  const tudo = { ...base, leveEm: null, comentariosEm: null, midiasEm: null, diarioOkDia: null };
  assert.equal(proximaTarefa(tudo, NOW, HOJE, 720, 95), "leve");
  assert.equal(proximaTarefa({ ...tudo, leveEm: NOW }, NOW, HOJE, 720, 95), null);
  assert.equal(proximaTarefa({ ...base, diarioOkDia: null }, NOW, HOJE, 720, 80), null);
  assert.equal(proximaTarefa({ ...base, diarioOkDia: null }, NOW, HOJE, 720, 70), "completa");
});

test("proximaTarefa: tarefa que falhou espera 30 min", () => {
  const e = { ...base, comentariosEm: null, falhaComentariosEm: NOW - 10 * 60_000 };
  assert.equal(proximaTarefa(e, NOW, HOJE, 720, 0), null);
  assert.equal(proximaTarefa({ ...e, falhaComentariosEm: NOW - 31 * 60_000 }, NOW, HOJE, 720, 0), "comentarios");
});
