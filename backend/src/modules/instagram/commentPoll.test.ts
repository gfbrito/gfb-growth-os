/**
 * Ponte consulta -> motor (IG.2b), partes puras.
 *   cd backend && node --import tsx --test src/modules/instagram/commentPoll.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { paraMotor, corpoSintetico, consultaIncompleta } = await import("./commentPoll.js");
const { lerComentario } = await import("./commentTrigger.js");

const AGORA = new Date("2026-12-14T12:00:00Z");
const H = 3_600_000;
const D = 24 * H;
const linha = (o: Record<string, unknown> = {}) => ({
  id: "c1", mediaId: "m1", parentId: null, text: "Quero!", userId: "u1",
  postedAt: new Date(AGORA.getTime() - H), fromProfile: false, ...o,
}) as any;

test("paraMotor: resposta, perfil e sem userId ficam fora", () => {
  assert.equal(paraMotor([linha({ parentId: "p" })], AGORA).length, 0);
  assert.equal(paraMotor([linha({ fromProfile: true })], AGORA).length, 0);
  assert.equal(paraMotor([linha({ userId: null })], AGORA).length, 0);
  assert.equal(paraMotor([linha()], AGORA).length, 1);
});

test("paraMotor: 6 dias exatos fica fora, 5 dias e 23 h entra", () => {
  assert.equal(paraMotor([linha({ postedAt: new Date(AGORA.getTime() - 6 * D) })], AGORA).length, 0);
  assert.equal(paraMotor([linha({ postedAt: new Date(AGORA.getTime() - 5 * D - 23 * H) })], AGORA).length, 1);
});

test("paraMotor: 200 de 30 dias atrás e 3 de hoje devolvem 3", () => {
  const velhos = Array.from({ length: 200 }, (_, i) => linha({ id: `v${i}`, postedAt: new Date(AGORA.getTime() - 30 * D) }));
  const novos = Array.from({ length: 3 }, (_, i) => linha({ id: `n${i}` }));
  assert.equal(paraMotor([...velhos, ...novos], AGORA).length, 3);
});

test("corpoSintetico: lerComentario acha cada comentário, sem username", () => {
  const rows = [linha({ id: "c1" }), linha({ id: "c2", text: "Eu quero", userId: "u2" })];
  const corpo = corpoSintetico("conta1", "m1", rows, AGORA);
  for (const r of rows) {
    const c = lerComentario(corpo, { dedupeKey: `comment:${r.id}`, externalAccountId: "conta1" });
    assert.ok(c);
    assert.equal(c.texto, r.text);
    assert.equal(c.mediaId, "m1");
    assert.equal(c.fromId, r.userId);
    assert.equal(c.parentId, null);
    assert.equal(c.em?.getTime(), Math.floor(r.postedAt.getTime() / 1000) * 1000);
  }
  assert.ok(!JSON.stringify(corpo).includes("username"));
});

test("consultaIncompleta: 250 contra 200 é verdadeiro", () => {
  assert.equal(consultaIncompleta(250, 200), true);
  assert.equal(consultaIncompleta(200, 200), false);
  assert.equal(consultaIncompleta(10, 12), false);
});
