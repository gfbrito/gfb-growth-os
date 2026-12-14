/**
 * Regras do gatilho de comentário (IG.5/a), sem banco.
 *   cd backend && node --import tsx --test src/modules/instagram/commentTrigger.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Comentario, ContextoComentario, GatilhoComentario } from "./commentTrigger.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { decidirComentario, lerComentario } = await import("./commentTrigger.js");

const AGORA = new Date("2026-12-14T12:00:00Z");
const MIN = 60_000;
const DIA = 24 * 60 * MIN;

const gat = (o: Partial<GatilhoComentario> = {}): GatilhoComentario => ({
  id: "tg1", flowId: "fl1", allPosts: true, mediaIds: [], keywords: ["quero"], minIntervalSeconds: 86_400, ...o,
});
const com = (o: Partial<Comentario> = {}): Comentario => ({
  commentId: "c1", texto: "Quero!", mediaId: "m1", fromId: "u1", parentId: null, em: AGORA, ...o,
});
const ctx = (o: Partial<ContextoComentario> = {}): ContextoComentario => ({
  contaExternalId: "conta", agora: AGORA, gatilhos: [gat()], ultimaExecucao: {}, recentes: 0, ...o,
});
const motivo = (c: Comentario | null, x: Partial<ContextoComentario> = {}) => {
  const d = decidirComentario(c, ctx(x));
  return d.disparar ? `dispara ${d.gatilho.id}` : d.motivo;
};

test("palavra inteira: quero casa com Quero! e QUERO o link, não com queroquero", () => {
  assert.equal(motivo(com({ texto: "Quero!" })), "dispara tg1");
  assert.equal(motivo(com({ texto: "QUERO o link" })), "dispara tg1");
  assert.equal(motivo(com({ texto: "queroquero" })), "sem palavra");
});

test("7 dias exatos dispara, 7 dias e 1 min não", () => {
  assert.equal(motivo(com({ em: new Date(AGORA.getTime() - 7 * DIA) })), "dispara tg1");
  assert.equal(motivo(com({ em: new Date(AGORA.getTime() - 7 * DIA - MIN) })), "comentário antigo");
  assert.equal(motivo(com({ em: null })), "comentário antigo");
});

test("resposta a comentário, própria conta e item sem comentário não disparam", () => {
  assert.equal(motivo(com({ parentId: "c0" })), "resposta a comentário");
  assert.equal(motivo(com({ fromId: "conta" })), "própria conta");
  assert.equal(motivo(null), "não é comentário");
});

test("post: fora da lista não dispara, na lista dispara, all_posts vale para qualquer post", () => {
  const lista = [gat({ allPosts: false, mediaIds: ["m9"] })];
  assert.equal(motivo(com({ mediaId: "m1" }), { gatilhos: lista }), "post fora do gatilho");
  assert.equal(motivo(com({ mediaId: "m9" }), { gatilhos: lista }), "dispara tg1");
  assert.equal(motivo(com({ mediaId: null }), { gatilhos: lista }), "post fora do gatilho");
  assert.equal(motivo(com({ mediaId: "novo" }), { gatilhos: [gat({ allPosts: true })] }), "dispara tg1");
});

test("uma regra por evento: o mais antigo que casa; intervalo dele não passa para o seguinte", () => {
  const g = [gat({ id: "a", flowId: "fa", keywords: ["outra"] }), gat({ id: "b", flowId: "fb" }), gat({ id: "c", flowId: "fc" })];
  assert.equal(motivo(com(), { gatilhos: g }), "dispara b");
  assert.equal(motivo(com(), { gatilhos: g, ultimaExecucao: { fb: new Date(AGORA.getTime() - 2 * 60 * MIN) } }), "intervalo mínimo");
});

test("intervalo mínimo: 24 h exatas dispara, menos não; padrão 86400", () => {
  assert.equal(motivo(com(), { ultimaExecucao: { fl1: new Date(AGORA.getTime() - DIA + MIN) } }), "intervalo mínimo");
  assert.equal(motivo(com(), { ultimaExecucao: { fl1: new Date(AGORA.getTime() - DIA) } }), "dispara tg1");
  assert.equal(motivo(com(), { gatilhos: [gat({ minIntervalSeconds: 60 })], ultimaExecucao: { fl1: new Date(AGORA.getTime() - 2 * MIN) } }), "dispara tg1");
});

test("possível robô: com 2 comentários antes na janela, o 3º não dispara", () => {
  assert.equal(motivo(com(), { recentes: 1 }), "dispara tg1");
  assert.equal(motivo(com(), { recentes: 2 }), "possível robô");
});

const corpo = {
  object: "instagram",
  entry: [
    { id: "conta", time: 1765713600, changes: [{ field: "mentions", value: { comment_id: "c2", media_id: "m1" } }] },
    {
      id: "conta",
      time: 1765713600,
      changes: [
        { field: "comments", value: { id: "c1", text: "não é este", from: { id: "u9" }, media: { id: "m9" } } },
        { field: "comments", value: { id: "c2", text: "Quero!", from: { id: "u1", username: "x" }, media: { id: "m1" }, parent_id: "c0", timestamp: 1765713660 } },
        { field: "live_comments", value: { id: "c2", text: "ao vivo" } },
      ],
    },
  ],
};

test("lerComentario: dois entry e três changes, acha o certo pela dedupe_key ou pelo id", () => {
  const esperado = { commentId: "c2", texto: "Quero!", mediaId: "m1", fromId: "u1", parentId: "c0", em: new Date(1765713660 * 1000) };
  assert.deepEqual(lerComentario(corpo, { dedupeKey: "comment:c2" }), esperado);
  assert.deepEqual(lerComentario(corpo, { providerId: "c2", externalAccountId: "conta" }), esperado);
  assert.equal(lerComentario(corpo, { dedupeKey: "comment:c1" })?.texto, "não é este");
  assert.equal(lerComentario(corpo, { dedupeKey: "comment:c1" })?.em?.getTime(), 1765713600 * 1000);
});

test("lerComentario: sem o comentário, outra conta, chave hash ou corpo torto devolve null", () => {
  assert.equal(lerComentario(corpo, { dedupeKey: "comment:c3" }), null);
  assert.equal(lerComentario(corpo, { dedupeKey: "comment:c2", externalAccountId: "outra" }), null);
  assert.equal(lerComentario(corpo, { dedupeKey: "hash:abc" }), null);
  assert.equal(lerComentario(null, { dedupeKey: "comment:c2" }), null);
  assert.equal(lerComentario({ entry: "x" }, { dedupeKey: "comment:c2" }), null);
});

test("via consulta: gatilho criado depois do comentário não vale; webhook segue a regra de hoje", () => {
  const depois = gat({ criadoEm: new Date(AGORA.getTime() + MIN) });
  const antes = gat({ id: "tg2", criadoEm: new Date(AGORA.getTime() - MIN) });
  assert.equal(motivo(com(), { gatilhos: [depois], viaConsulta: true }), "sem palavra");
  assert.equal(motivo(com(), { gatilhos: [depois], viaConsulta: false }), "dispara tg1");
  assert.equal(motivo(com(), { gatilhos: [antes], viaConsulta: true }), "dispara tg2");
  assert.equal(motivo(com(), { gatilhos: [antes, depois], viaConsulta: true }), "dispara tg2");
});
