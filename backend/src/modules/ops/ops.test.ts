/**
 * Observabilidade (P1-01): heartbeat dos agendadores, deduplicação do alertOps e token do /health/ready.
 *   cd backend && node --import tsx --test src/modules/ops/ops.test.ts
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const hb = await import("./heartbeat.js");
const { createDeduper, opsTargetsFromEnv, ALERT_DEDUP_MS, montarAlerta } = await import("./alertOps.js");
const { healthTokenOk } = await import("./health.js");

const MIN = 60_000;
beforeEach(() => hb.resetHeartbeatsForTests());

test("heartbeat: agendador sem tick há mais de 3x o intervalo vira problema; tick ok limpa", () => {
  hb.registerScheduler("x", { intervalMs: 5 * MIN, firstDelayMs: MIN }, 0);
  assert.deepEqual(hb.schedulerProblems(hb.heartbeatSnapshot(), 15 * MIN), []);
  const p = hb.schedulerProblems(hb.heartbeatSnapshot(), 17 * MIN);
  assert.equal(p.length, 1);
  assert.equal(p[0].kind, "stale");
  hb.beatStart("x", 17 * MIN);
  hb.beatOk("x", 18 * MIN);
  assert.deepEqual(hb.schedulerProblems(hb.heartbeatSnapshot(), 30 * MIN), []);
});

test("heartbeat: tick longo dentro do limite não alerta; além de maxRunMs é preso", () => {
  hb.registerScheduler("y", { intervalMs: 5 * MIN, maxRunMs: 60 * MIN }, 0);
  hb.beatStart("y", MIN);
  assert.deepEqual(hb.schedulerProblems(hb.heartbeatSnapshot(), 50 * MIN), []);
  assert.equal(hb.schedulerProblems(hb.heartbeatSnapshot(), 62 * MIN)[0].kind, "stuck");
});

test("heartbeat: 3 falhas seguidas → failing; um sucesso zera", () => {
  hb.registerScheduler("z", { intervalMs: MIN }, 0);
  for (let i = 1; i <= 3; i++) hb.beatFail("z", new Error("banco fora"), i * MIN);
  const p = hb.schedulerProblems(hb.heartbeatSnapshot(), 3 * MIN);
  assert.equal(p.length, 1);
  assert.equal(p[0].kind, "failing");
  assert.match(p[0].message, /banco fora/);
  hb.beatOk("z", 4 * MIN);
  assert.equal(hb.heartbeatSnapshot()[0].consecutiveFails, 0);
});

test("heartbeat: agendador não registrado (desligado por env) é ignorado", () => {
  hb.beatOk("nunca-registrado");
  assert.deepEqual(hb.heartbeatSnapshot(), []);
});

test("alertOps: no máximo 1 envio por chave a cada 6 h", () => {
  const d = createDeduper(ALERT_DEDUP_MS);
  assert.equal(d.take("k", 0), true);
  assert.equal(d.take("k", 1000), false);
  assert.equal(d.take("outra", 1000), true);
  assert.equal(d.take("k", ALERT_DEDUP_MS - 1), false);
  assert.equal(d.take("k", ALERT_DEDUP_MS), true);
});

test("alertOps: destinos do ambiente (e-mails válidos e telefones normalizados)", () => {
  const t = opsTargetsFromEnv({ OPS_ALERT_EMAIL: "ops@agencia.com, inválido", OPS_ALERT_WHATSAPP: "(11) 99999-8888" });
  assert.deepEqual(t.emails, ["ops@agencia.com"]);
  assert.equal(t.phones.length, 1);
  assert.deepEqual(opsTargetsFromEnv({}), { emails: [], phones: [] });
  assert.deepEqual(opsTargetsFromEnv({ ALERT_EMAIL_TO: "a@b.com" }).emails, ["a@b.com"]);
  assert.deepEqual(opsTargetsFromEnv({ OPS_ALERT_EMAIL: "x@y.com", ALERT_EMAIL_TO: "a@b.com" }).emails, ["x@y.com"]);
});

test("/health/ready: token em tempo constante; sem token configurado nunca aceita", () => {
  assert.equal(healthTokenOk("segredo-longo", "segredo-longo"), true);
  assert.equal(healthTokenOk("segredo-longo", "segredo-errado"), false);
  assert.equal(healthTokenOk("segredo-longo", undefined), false);
  assert.equal(healthTokenOk(undefined, "x"), false);
  assert.equal(healthTokenOk("", ""), false);
});

test("alertOps: com os níveis desligados o assunto e o texto são os de sempre", () => {
  const now = new Date("2026-12-14T13:00:00.000Z");
  const r = montarAlerta("chip-down:x", "Chip caiu", now, false);
  assert.equal(r.subject, "[Growth OS] Chip caiu");
  assert.equal(r.text, "Chip caiu\n\nChave: chip-down:x\nQuando: 2026-12-14T13:00:00.000Z\n(Próximo alerta desta chave só depois de 6 h.)");
});
