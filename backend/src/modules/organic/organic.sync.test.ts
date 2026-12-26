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

const { insightsDue, proximaTarefa, diffComments, avisarMotor } = await import("./organic.sync.js");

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

// Caracterização de diffComments (rede da extração de stageComments).
const AT = new Date("2026-11-14T10:00:00Z");
const linha = (o: Record<string, unknown> = {}) => ({
  id: "c1", mediaId: "m1", parentId: null, text: "oi", username: "ana", userId: "u1", postedAt: AT,
  likeCount: 0, hidden: false, fromProfile: false, ...o,
}) as any;
const gravado = (o: Record<string, unknown> = {}) => ({
  id: "c1", text: "oi", likeCount: 0, hidden: false, category: "OUTROS", fromProfile: false,
  replyStatus: "PENDING", answeredSource: null, ...o,
}) as any;
const cls = () => "OUTROS" as any;

test("diffComments: comentário novo vai para criação como PENDING", () => {
  const d = diffComments([linha()], [], cls, new Map());
  assert.equal(d.toCreate.length, 1);
  assert.equal(d.toCreate[0].replyStatus, "PENDING");
  assert.equal(d.toCreate[0].answeredAt, null);
  assert.equal(d.toCreate[0].answeredSource, null);
  assert.deepEqual([d.updated, d.answered], [[], []]);
});

test("diffComments: repetido sem mudança não faz nada", () => {
  const d = diffComments([linha()], [gravado()], cls, new Map());
  assert.deepEqual(d, { toCreate: [], updated: [], answered: [] });
});

test("diffComments: texto mudado vira atualização", () => {
  const d = diffComments([linha({ text: "novo", likeCount: 2 })], [gravado()], cls, new Map());
  assert.equal(d.toCreate.length, 0);
  assert.deepEqual(d.updated, [{ id: "c1", data: { text: "novo", likeCount: 2, hidden: false, category: "OUTROS", fromProfile: false } }]);
});

test("diffComments: resposta do próprio perfil marca ANSWERED com fonte meta", () => {
  const resp = new Map([["c1", AT]]);
  const novo = diffComments([linha()], [], cls, resp);
  assert.equal(novo.toCreate[0].replyStatus, "ANSWERED");
  assert.equal(novo.toCreate[0].answeredSource, "meta");
  assert.equal(novo.toCreate[0].answeredAt, AT);
  const velho = diffComments([linha()], [gravado()], cls, resp);
  assert.deepEqual(velho.answered, [{ id: "c1", answeredAt: AT }]);
  // Resposta manual antiga também passa para meta.
  const manual = diffComments([linha()], [gravado({ replyStatus: "ANSWERED", answeredSource: "manual" })], cls, resp);
  assert.equal(manual.answered.length, 1);
  // Já respondido pela Meta não repete.
  const meta = diffComments([linha()], [gravado({ replyStatus: "ANSWERED", answeredSource: "meta" })], cls, resp);
  assert.equal(meta.answered.length, 0);
});

test("diffComments: parentId diferente de null nunca marca resposta", () => {
  const resp = new Map([["c1", AT]]);
  const d = diffComments([linha({ parentId: "p1" })], [], cls, resp);
  assert.equal(d.toCreate[0].replyStatus, "PENDING");
  assert.equal(d.toCreate[0].answeredAt, null);
  assert.equal(diffComments([linha({ parentId: "p1" })], [gravado()], cls, resp).answered.length, 0);
});

test("diffComments: IGNORED nunca volta", () => {
  const resp = new Map([["c1", AT]]);
  const d = diffComments([linha()], [gravado({ replyStatus: "IGNORED" })], cls, resp);
  assert.equal(d.answered.length, 0);
});

test("avisarMotor: gravar que lança não lança e não vira falha", async () => {
  const { logger } = await import("../../utils/logger.js");
  const avisos: any[] = [];
  const orig = logger.warn.bind(logger);
  (logger as any).warn = (o: any) => { avisos.push(o); };
  try {
    await assert.doesNotReject(avisarMotor({ clientId: "cl", igUserId: "ig", mediaId: "m1", rows: [linha()] }, async () => {
      throw new Error("texto secreto do comentário");
    }));
  } finally {
    (logger as any).warn = orig;
  }
  assert.equal(avisos.length, 1);
  assert.equal(avisos[0].lidos, 1);
  assert.ok(!JSON.stringify(avisos).includes("secreto"));
});

test("avisarMotor: gravar recebe as linhas lidas, sem filtrar", async () => {
  const ordem: string[] = [];
  const rows = [linha({ id: "a" }), linha({ id: "b", parentId: "a" })];
  await avisarMotor({ clientId: "cl", igUserId: "ig", mediaId: "m1", rows }, async (a) => {
    ordem.push(`gravar:${a.rows.length}`);
    return { gravados: 0, jaExistiam: 0 };
  });
  ordem.push("createMany");
  assert.deepEqual(ordem, ["gravar:2", "createMany"]);
});

test("IG.poll: com IG_COMMENTS_POLL_ENABLED=1 a ponte não avisa mídia dos últimos 7 dias (a consulta é a fonte); rev1 P2-04: avisa a mais velha", async () => {
  const antes = process.env.IG_COMMENTS_POLL_ENABLED;
  process.env.IG_COMMENTS_POLL_ENABLED = "1";
  const agora = new Date("2026-12-20T12:00:00Z");
  const DIA = 24 * 3600_000;
  const avisadas: string[] = [];
  const gravar = async (a: { mediaId: string }) => {
    assert.ok(!("mediaAt" in a), "gravar não recebe mediaAt");
    avisadas.push(a.mediaId);
    return { gravados: 1, jaExistiam: 0 };
  };
  const at = (ms: number) => new Date(agora.getTime() - ms).toISOString().replace(".000Z", "+0000");
  // Todos marcados em automação (a consulta lê os recentes).
  const marcado = async () => true;
  try {
    await avisarMotor({ clientId: "cl", igUserId: "ig", mediaId: "nova", rows: [linha()], mediaAt: at(DIA) }, gravar, agora, marcado);
    await avisarMotor({ clientId: "cl", igUserId: "ig", mediaId: "6d", rows: [linha()], mediaAt: at(6 * DIA) }, gravar, agora, marcado);
    await avisarMotor({ clientId: "cl", igUserId: "ig", mediaId: "7d-30min", rows: [linha()], mediaAt: at(7 * DIA - 30 * 60_000) }, gravar, agora, marcado);
    await avisarMotor({ clientId: "cl", igUserId: "ig", mediaId: "8d", rows: [linha()], mediaAt: at(8 * DIA) }, gravar, agora, marcado);
    await avisarMotor({ clientId: "cl", igUserId: "ig", mediaId: "1ano", rows: [linha()], mediaAt: at(365 * DIA) }, gravar, agora, marcado);
    // Post recente sem automação marcada: a consulta não lê, então a ponte avisa (como antes do IG.poll). Erro na
    // conferência também avisa (a dedupe por id evita repetir).
    await avisarMotor({ clientId: "cl", igUserId: "ig", mediaId: "nao-marcado", rows: [linha()], mediaAt: at(DIA) }, gravar, agora, async () => false);
    await avisarMotor({ clientId: "cl", igUserId: "ig", mediaId: "erro", rows: [linha()], mediaAt: at(DIA) }, gravar, agora, async () => {
      throw new Error("db");
    });
  } finally {
    if (antes === undefined) delete process.env.IG_COMMENTS_POLL_ENABLED;
    else process.env.IG_COMMENTS_POLL_ENABLED = antes;
  }
  assert.deepEqual(avisadas, ["7d-30min", "8d", "1ano", "nao-marcado", "erro"]);
});
