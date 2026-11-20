/**
 * Resumo diário de alertas de tráfego (P1-20): horário, "novos" e texto.
 *   cd backend && node --import tsx --test src/modules/ops/trafficDigest.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const { digestDue, newSevereAlerts, buildDigest, parseDigestState, brtClock } = await import("./trafficDigest.js");

const alerta = (id: string, gravidade: "critico" | "alto" | "medio" | "baixo", titulo = id) => ({
  id, tipo: id.split(":")[0], gravidade, titulo, descricao: "desc", acao: "agir", entidade: null, valor: null,
});

test("horário: só a partir das 08:00 BRT e uma vez por dia", () => {
  // 10:59 UTC = 07:59 BRT
  assert.equal(digestDue(new Date("2026-11-20T10:59:00Z"), null), false);
  assert.equal(digestDue(new Date("2026-11-20T11:00:00Z"), null), true);
  assert.equal(digestDue(new Date("2026-11-20T11:00:00Z"), "2026-11-20"), false);
  assert.equal(digestDue(new Date("2026-11-21T11:05:00Z"), "2026-11-20"), true);
  // 02:00 UTC do dia 21 ainda é dia 20 em BRT (23:00)
  assert.deepEqual(brtClock(new Date("2026-11-21T02:00:00Z")), { date: "2026-11-20", hour: 23 });
});

test("novos: só crítico/alto que não estavam no resumo anterior", () => {
  const atuais = [alerta("conta:1", "critico"), alerta("gasto:2", "alto"), alerta("fadiga:3", "medio"), alerta("x:4", "baixo")];
  assert.deepEqual(newSevereAlerts(atuais, undefined).map((a) => a.id), ["conta:1", "gasto:2"]);
  assert.deepEqual(newSevereAlerts(atuais, ["conta:1"]).map((a) => a.id), ["gasto:2"]);
  assert.deepEqual(newSevereAlerts(atuais, ["conta:1", "gasto:2"]), []);
});

test("texto: por cliente, com gravidade, e HTML escapado", () => {
  const d = buildDigest("2026-11-20", [
    { cliente: "Pasuri <b>", conta: "act_1", contaNome: "Conta Pasuri", alertas: [alerta("conta:1", "critico", "Conta desativada")] },
  ]);
  assert.match(d.subject, /20\/11\/2026: 1 alerta\(s\) novo\(s\), 1 crítico/);
  assert.match(d.text, /Pasuri <b> · Conta Pasuri/);
  assert.match(d.text, /\[CRÍTICO\] Conta desativada/);
  assert.ok(d.html.includes("Pasuri &lt;b&gt;"));
  assert.ok(!d.html.includes("<b>"));
});

test("estado salvo: tolera lixo", () => {
  assert.deepEqual(parseDigestState(null), { lastDate: null, seen: {} });
  assert.deepEqual(parseDigestState({ lastDate: "2026-11-20", seen: { "c|act_1": ["a", 1] } }), { lastDate: "2026-11-20", seen: { "c|act_1": ["a"] } });
});
