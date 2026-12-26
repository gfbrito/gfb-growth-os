/**
 * IG.poll: partes puras da consulta de comentários e a chave desligada.
 *   cd backend && node --import tsx --test src/modules/instagram/commentPoll.job.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { configConsulta, priorizarMidias, classificarMidias, ordenarFila, pisoDaConta, pisoDaMidia, rodarConsultaComentarios, igCommentsPollOn, JANELA_MIDIA_MS, LOOKBACK_MAX_MS, SOBREPOSICAO_MS } =
  await import("./commentPoll.job.js");

const AGORA = new Date("2026-12-22T12:00:00Z");
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "+0000");

test("configuração: padrão 3 min; fora da faixa vale o padrão", () => {
  assert.deepEqual(configConsulta({}), { intervaloMs: 3 * MIN });
  assert.deepEqual(configConsulta({ IG_COMMENTS_POLL_INTERVAL_MIN: "5" }), { intervaloMs: 5 * MIN });
  for (const v of ["0", "61", "2.5", "abc", " "]) assert.deepEqual(configConsulta({ IG_COMMENTS_POLL_INTERVAL_MIN: v }), { intervaloMs: 3 * MIN });
});

test("chave: só \"1\" liga", () => {
  assert.equal(igCommentsPollOn({}), false);
  assert.equal(igCommentsPollOn({ IG_COMMENTS_POLL_ENABLED: "true" }), false);
  assert.equal(igCommentsPollOn({ IG_COMMENTS_POLL_ENABLED: "1" }), true);
});

test("piso da conta: maior entre desde, cadastro e o teto de volta (sem cursor)", () => {
  const t = AGORA.getTime();
  const cad = { createdAt: new Date(t - 10 * 24 * 60 * MIN) };
  assert.equal(pisoDaConta(cad, { desde: new Date(t - 60 * MIN) }, AGORA).getTime(), t - 60 * MIN);
  assert.equal(pisoDaConta(cad, { desde: new Date(t - 9 * 24 * 60 * MIN) }, AGORA).getTime(), t - LOOKBACK_MAX_MS);
  assert.equal(pisoDaConta({ createdAt: new Date(t - MIN) }, { desde: new Date(t - 60 * MIN) }, AGORA).getTime(), t - MIN);
});

test("rev5 R5-P1-01: piso por mídia = última leitura confirmada menos a margem; nunca lida = piso da conta", () => {
  const t = AGORA.getTime();
  const base = new Date(t - 60 * MIN);
  assert.equal(pisoDaMidia(base, { n: 1, em: 0, lido: t - 21 * MIN }).getTime(), t - 21 * MIN - SOBREPOSICAO_MS);
  assert.equal(pisoDaMidia(base, { n: 1, em: 0, lido: t - 50 * MIN }).getTime(), base.getTime());
  assert.equal(pisoDaMidia(base, undefined).getTime(), base.getTime());
  assert.equal(pisoDaMidia(base, { n: 1, em: 0 }).getTime(), base.getTime());
});

test("mídias: só até 7 dias e com comentário; mudada ou nunca lida primeiro, depois continuação; estável não é lida", () => {
  const t = AGORA.getTime();
  const m = (id: string, n: number, idade = 60 * MIN) => ({ id, at: t - idade, n });
  const lista = [
    m("estavel", 3), m("velha", 5, JANELA_MIDIA_MS + MIN), m("zero", 0), m("antiga", 4), m("pend", 7), m("mudou", 2), m("nunca", 1),
  ];
  const antes = {
    estavel: { n: 3, em: 0, lido: t - MIN },
    antiga: { n: 4, em: 0, lido: t - 6 * 24 * 60 * MIN },
    pend: { n: 7, em: 0, lido: t - MIN },
    mudou: { n: 1, em: 0, lido: t - MIN },
  };
  assert.deepEqual(priorizarMidias(lista, antes, { pend: { after: "50", n: 7 } }, AGORA), ["nunca", "mudou", "pend"]);
});

test("limitação aceita: mesma contagem nunca volta à fila, por mais antiga que seja a última leitura", () => {
  const t = AGORA.getTime();
  const lista = [{ id: "p", at: t - 60 * MIN, n: 1 }];
  for (const ha of [MIN, 30 * MIN, 6 * 60 * MIN, 6 * 24 * 60 * MIN]) {
    assert.deepEqual(priorizarMidias(lista, { p: { n: 1, em: 0, lido: t - ha } }, {}, AGORA), []);
  }
  assert.deepEqual(priorizarMidias(lista, { p: { n: 2, em: 0, lido: t - MIN } }, {}, AGORA), ["p"]);
});

test("rev4 R4-P1-02: 21 estáveis não entram na fila; só a 22ª, com contagem nova", () => {
  const t = AGORA.getTime();
  const lista = Array.from({ length: 22 }, (_, i) => ({ id: `m${String(i).padStart(2, "0")}`, at: t - 4 * 60 * MIN, n: i === 21 ? 1 : 150 }));
  const antes: Record<string, { n: number; em: number; lido: number }> = {};
  for (let i = 0; i < 21; i++) antes[`m${String(i).padStart(2, "0")}`] = { n: 150, em: 0, lido: t - 3 * 60 * MIN };
  antes.m21 = { n: 0, em: 0, lido: t - 3 * MIN };
  assert.deepEqual(priorizarMidias(lista, antes, {}, AGORA), ["m21"]);
});

test("rev6 R6-P1-01: fila global entre contas: mudadas de todas as contas antes das continuações, contas alternadas", () => {
  const t = AGORA.getTime();
  // Conta 0 com 10 mídias mudadas; conta 1 com 1. A da conta 1 entra na 1ª volta, não depois das 10.
  const contaA = Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, at: t - 60 * MIN, n: 5 }));
  const antesA = Object.fromEntries(contaA.map((m) => [m.id, { n: 4, em: 0, lido: t - 30 * MIN }]));
  const contaB = [{ id: "b0", at: t - 60 * MIN, n: 1 }];
  const antesB = { b0: { n: 0, em: 0, lido: t - 6 * MIN } };
  const fila = ordenarFila([
    ...classificarMidias(contaA, antesA, {}, AGORA).map((x) => ({ ...x, conta: 0 })),
    ...classificarMidias(contaB, antesB, {}, AGORA).map((x) => ({ ...x, conta: 1 })),
  ]);
  assert.equal(fila.length, 11);
  assert.ok(fila.findIndex((x) => x.id === "b0") <= 1, JSON.stringify(fila.map((x) => x.id)));
  // Classe 1 de qualquer conta antes da 2; dentro da volta, lido mais antigo, depois a ordem da conta.
  const r = ordenarFila([
    { id: "x", classe: 1 as const, lido: t - 30 * MIN, conta: 0 },
    { id: "y", classe: 1 as const, lido: t - 40 * MIN, conta: 1 },
    { id: "z", classe: 2 as const, lido: t - 50 * MIN, conta: 2 },
    { id: "w", classe: 1 as const, lido: t - 30 * MIN, conta: 3 },
    { id: "x2", classe: 1 as const, lido: t - 90 * MIN, conta: 0 },
  ]);
  assert.deepEqual(r.map((x) => x.id), ["x2", "y", "w", "x", "z"]);
});

test("chave desligada: rodada sai sem tocar em banco nem na Graph", async () => {
  const antes = process.env.IG_COMMENTS_POLL_ENABLED;
  delete process.env.IG_COMMENTS_POLL_ENABLED;
  try {
    let chamadas = 0;
    const toca = () => {
      chamadas++;
      throw new Error("não devia chamar");
    };
    const db = new Proxy({}, { get: toca }) as any;
    assert.deepEqual(await rodarConsultaComentarios({ db, graphGet: toca as any, token: toca as any }), { parada: "desligada" });
    assert.equal(chamadas, 0);
  } finally {
    if (antes !== undefined) process.env.IG_COMMENTS_POLL_ENABLED = antes;
  }
});
