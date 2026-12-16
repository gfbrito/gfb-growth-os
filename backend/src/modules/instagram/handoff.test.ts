/**
 * Handoff (puro): horários dos avisos, janela, textos e origem do eco.
 *   cd backend && node --import tsx --test src/modules/instagram/handoff.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { RunHandoff } from "./handoff.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(32);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { descricaoTarefa, janelaFechaEm, LINK_DIRECT, origemDoEco, pedidoPush, proximoAviso, textoPush, tituloTarefa, trecho } =
  await import("./handoff.js");

const H = 3_600_000;
const T0 = new Date("2026-12-15T12:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const run = (o: Partial<RunHandoff> = {}): RunHandoff => ({ handoffAt: T0, janelaFechaEm: at(24 * H), avisos: [], respondida: false, ...o });

test("proximoAviso: bordas de 0 h, 4 h, 20 h e janela", () => {
  const casos: Array<[string, RunHandoff, number, string | null]> = [
    ["inicial já", run(), 0, "inicial"],
    ["3 h 59 min sem nada", run({ avisos: ["inicial"] }), 4 * H - 60_000, null],
    ["4 h em ponto", run({ avisos: ["inicial"] }), 4 * H, "4h"],
    ["4 h já dado, 19 h 59", run({ avisos: ["inicial", "4h"] }), 20 * H - 60_000, null],
    ["20 h em ponto", run({ avisos: ["inicial", "4h"] }), 20 * H, "20h"],
    ["ciclo perdido em 4 h: vai direto a 20 h", run({ avisos: ["inicial"] }), 21 * H, "20h"],
    ["20 h dado: 4 h não volta", run({ avisos: ["inicial", "20h"] }), 22 * H, null],
    ["janela fechada", run({ avisos: ["inicial", "4h", "20h"] }), 24 * H, "fim"],
    ["janela que fecha antes de 20 h vai direto a fim", run({ avisos: ["inicial", "4h"], janelaFechaEm: at(10 * H) }), 10 * H, "fim"],
    ["janela fechada antes do primeiro ciclo", run({ janelaFechaEm: at(-H) }), 0, "fim"],
    ["respondida nunca avisa", run({ respondida: true }), 0, null],
    ["respondida nem com janela fechada", run({ avisos: ["inicial"], respondida: true }), 30 * H, null],
    ["marca respondida", run({ avisos: ["inicial", "respondida"] }), 20 * H, null],
    ["fim só uma vez", run({ avisos: ["inicial", "4h", "20h", "fim"] }), 30 * H, null],
    ["inicial só uma vez", run({ avisos: ["inicial"] }), H, null],
  ];
  for (const [nome, r, ms, esperado] of casos) assert.equal(proximoAviso(r, at(ms)), esperado, nome);
});

test("janelaFechaEm: última mensagem + 24 h; sem ela, handoff + 24 h", () => {
  assert.equal(janelaFechaEm(T0, at(-2 * H)).toISOString(), at(22 * H).toISOString());
  assert.equal(janelaFechaEm(T0, null).toISOString(), at(24 * H).toISOString());
});

test("textos: título, descrição com trecho de até 140 caracteres e push", () => {
  assert.equal(tituloTarefa("maria"), "Responder @maria no Direct");
  assert.equal(tituloTarefa(null), "Responder a pessoa no Direct");
  const longo = "a".repeat(300);
  assert.equal([...trecho(longo)!].length, 140);
  assert.equal(trecho("  oi \n  tudo bem "), "oi tudo bem");
  assert.equal(trecho(""), null);
  assert.equal(descricaoTarefa("quero saber o preço"), `Mensagem: "quero saber o preço"\n\nAbrir o Direct: ${LINK_DIRECT}`);
  assert.equal(descricaoTarefa(null), `Abrir o Direct: ${LINK_DIRECT}`);
  assert.deepEqual(textoPush("inicial", "maria"), { title: "Pessoa pediu atendimento no Instagram", body: "@maria espera resposta no Direct." });
  assert.deepEqual(textoPush("4h", null), { title: "Ainda sem resposta no Direct", body: "a pessoa espera há 4 h." });
  assert.deepEqual(textoPush("20h", "maria"), {
    title: "Conversa fecha em 4 h",
    body: "Depois disso só dá para responder se @maria mandar mensagem de novo.",
  });
  for (const t of [tituloTarefa("x"), descricaoTarefa("x"), ...Object.values(textoPush("20h", "x"))]) assert.ok(!/[—–]/.test(t));
});

test("pedidoPush: responsável, chave por aviso e janela de 48 h", () => {
  const base = { runId: "r1", aviso: "4h" as const, clientId: "c1", organizationId: "o1", tarefaId: "t1", username: "maria" };
  const p = pedidoPush({ ...base, managerId: "u1" });
  assert.deepEqual(p.onlyUserIds, ["u1"]);
  assert.deepEqual(p.dedupe, { key: "handoff:r1:4h", windowMs: 48 * H });
  assert.equal(p.clientVisible, false);
  assert.equal(pedidoPush({ ...base, managerId: null }).onlyUserIds, undefined);
});

test("origemDoEco: app_id é app; sem app_id é humano; mensagem ausente é null", () => {
  const corpo = (msg: Record<string, unknown>) => ({ entry: [{ id: "1", messaging: [{ sender: { id: "1" }, recipient: { id: "2" }, message: { is_echo: true, ...msg } }] }] });
  assert.equal(origemDoEco(corpo({ mid: "m1", app_id: 123 }), "m1"), "app");
  assert.equal(origemDoEco(corpo({ mid: "m1" }), "m1"), "humano");
  assert.equal(origemDoEco(corpo({ mid: "m1" }), "m2"), null);
  assert.equal(origemDoEco(null, "m1"), null);
  assert.equal(origemDoEco({ entry: "x" }, "m1"), null);
});
