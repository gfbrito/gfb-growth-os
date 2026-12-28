/**
 * IG.dm: regras puras da caixa de Direct (leitura do evento, corpo da busca, janela, cursores, chaves).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  codificarCursor, contasLiberadas, corpoDaBusca, cortar, decodificarCursor, dmBuscaLigada, dmCaixaLigada, dmEnvioLigado,
  janela, lerDm, maisRecente, PAUSA_ATE_RETOMAR, previa, retencaoDias, textoDeEnvio, tipoPausa,
} from "./dmRegras.js";
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
const { splitInstagramBody } = await import("./instagram.webhook.js");
import { igCorpo, igDirectTexto, igEco, igMencaoStory, igRespostaStory, IG_CONTA, IG_PESSOA, IG_TS } from "../../test-fixtures/meta/instagramMessaging.js";

test("chaves desligadas por padrão; envio e busca exigem a caixa", () => {
  const antes = { ...process.env };
  try {
    delete process.env.IG_DM_INBOX_ENABLED;
    process.env.IG_DM_SEND_ENABLED = "1";
    process.env.IG_DM_POLL_ENABLED = "1";
    assert.equal(dmCaixaLigada(), false);
    assert.equal(dmEnvioLigado(), false);
    assert.equal(dmBuscaLigada(), false);
    process.env.IG_DM_INBOX_ENABLED = "1";
    assert.equal(dmEnvioLigado(), true);
    assert.equal(dmBuscaLigada(), true);
  } finally {
    for (const k of ["IG_DM_INBOX_ENABLED", "IG_DM_SEND_ENABLED", "IG_DM_POLL_ENABLED"]) {
      if (antes[k] === undefined) delete process.env[k];
      else process.env[k] = antes[k];
    }
  }
});

test("lista de permissão: vazia = nenhuma conta; ignora lixo", () => {
  assert.equal(contasLiberadas(undefined).size, 0);
  assert.equal(contasLiberadas("").size, 0);
  assert.deepEqual([...contasLiberadas(" ca_1, ca_2 ,;drop,ca_ig_c7dc28ede9a78554")], ["ca_1", "ca_2", "ca_ig_c7dc28ede9a78554"]);
  assert.equal(retencaoDias(undefined), 90);
  assert.equal(retencaoDias("30"), 30);
  assert.equal(retencaoDias("0"), 90);
});

test("lerDm: texto, eco, resposta a Story com miniatura, menção e mensagem sem texto", () => {
  const t = lerDm(IG_CONTA, igDirectTexto("m1", "Oi, qual o horário?"))!;
  assert.deepEqual([t.mid, t.direcao, t.contato, t.tipo, t.texto], ["m1", "in", IG_PESSOA, "texto", "Oi, qual o horário?"]);
  assert.equal(t.em.getTime(), IG_TS);

  const e = lerDm(IG_CONTA, igEco("m2", "Respondido"))!;
  assert.deepEqual([e.direcao, e.contato], ["out", IG_PESSOA]);

  const s = lerDm(IG_CONTA, igRespostaStory("m3", "Que lindo!", "17900001"))!;
  assert.equal(s.tipo, "resposta_story");
  assert.equal(s.storyId, "17900001");
  assert.match(s.storyUrl!, /^https:\/\/lookaside/);

  const m = lerDm(IG_CONTA, igMencaoStory("m4"))!;
  assert.equal(m.tipo, "mencao_story");
  assert.equal(m.texto, null);
  assert.ok(m.storyUrl);

  assert.equal(lerDm(IG_CONTA, { sender: { id: IG_PESSOA }, message: { mid: "m5" }, timestamp: IG_TS })!.tipo, "nao_suportada");
  assert.equal(lerDm(IG_CONTA, { sender: { id: IG_PESSOA }, postback: { mid: "p" } }), null, "postback não entra na caixa");
  assert.equal(lerDm(IG_CONTA, { sender: { id: "abc" }, message: { mid: "x", text: "oi" } }), null, "remetente sem id numérico");
  assert.equal(lerDm(IG_CONTA, { sender: { id: IG_PESSOA }, message: { mid: "x", text: "oi" }, reply_to: {} })!.storyUrl, null);
});

test("lerDm: URL de Story que não é https não passa", () => {
  const ev = igRespostaStory("m6", "oi", "1");
  (ev.message as any).reply_to.story.url = "javascript:alert(1)";
  assert.equal(lerDm(IG_CONTA, ev)!.storyUrl, null);
});

test("corpoDaBusca: mesmo formato e mesma dedupe_key do webhook (dedupe webhook × busca pelo mid)", () => {
  const graph = [
    { id: "mid.A", created_time: "2026-12-22T10:00:00+0000", from: { id: IG_PESSOA }, to: { data: [{ id: IG_CONTA }] }, message: "PARAR" },
    { id: "mid.B", created_time: "2026-12-22T10:01:00+0000", from: { id: IG_CONTA }, to: { data: [{ id: IG_PESSOA }] }, message: "Ok" },
    { id: "mid.C", created_time: "2026-12-22T10:02:00+0000", from: { id: IG_PESSOA }, to: { data: [{ id: IG_CONTA }] }, message: "Lindo", story: { reply_to: { id: "st1", link: "https://cdn.exemplo/st1.jpg" } } },
    { id: "lixo", from: { id: "x" }, to: { data: [] } },
  ];
  const corpo = corpoDaBusca(IG_CONTA, graph, new Date("2026-12-22T11:00:00Z"));
  const { items, invalidos } = splitInstagramBody(corpo);
  assert.equal(invalidos, 0);
  assert.deepEqual(items.map((i) => [i.kind, i.dedupeKey, i.optoutCandidate]), [
    ["message", "message:mid.A", true],
    ["echo", "echo:mid.B", false],
    ["message", "message:mid.C", false],
  ]);
  const doWebhook = splitInstagramBody(igCorpo([igDirectTexto("mid.A", "PARAR")])).items[0];
  assert.equal(doWebhook.dedupeKey, items[0].dedupeKey, "a mesma chave: o segundo a chegar não grava de novo");
  const story = lerDm(IG_CONTA, corpo.entry[0].messaging[2])!;
  assert.deepEqual([story.tipo, story.storyId, story.storyUrl], ["resposta_story", "st1", "https://cdn.exemplo/st1.jpg"]);
  assert.equal(story.em.toISOString(), "2026-12-22T10:02:00.000Z");
});

test("janela de 24 h: aberta até 24 h depois da última mensagem da pessoa; futuro e nulo fecham", () => {
  const agora = new Date("2026-12-22T12:00:00Z");
  assert.deepEqual(janela(new Date("2026-12-21T12:00:01Z"), agora), { aberta: true, fechaEm: "2026-12-22T12:00:01.000Z" });
  assert.equal(janela(new Date("2026-12-21T12:00:00Z"), agora).aberta, false);
  assert.deepEqual(janela(null, agora), { aberta: false, fechaEm: null });
  assert.equal(janela(new Date("2026-12-22T13:00:00Z"), agora).aberta, false);
  assert.equal(maisRecente(null, new Date(1), new Date(5), undefined)!.getTime(), 5);
});

test("pausa: até retomar, atendente e nenhuma", () => {
  const agora = new Date("2026-12-22T12:00:00Z");
  assert.equal(tipoPausa(PAUSA_ATE_RETOMAR, agora), "ate_retomar");
  assert.equal(tipoPausa(new Date("2026-12-22T14:00:00Z"), agora), "atendente");
  assert.equal(tipoPausa(new Date("2026-12-22T11:00:00Z"), agora), null);
  assert.equal(tipoPausa(null, agora), null);
});

test("cursor ida e volta; cursor torto é recusado", () => {
  const c = codificarCursor(new Date("2026-12-22T12:00:00Z"), "igm_1");
  assert.deepEqual(decodificarCursor(c), { t: new Date("2026-12-22T12:00:00Z"), id: "igm_1" });
  assert.equal(decodificarCursor("nao-e-cursor"), null);
  assert.equal(decodificarCursor(Buffer.from('["x","y"]').toString("base64url")), null);
  assert.equal(decodificarCursor(123), null);
});

test("texto do envio, prévia e corte sem partir emoji", () => {
  assert.equal(textoDeEnvio("  oi  "), "oi");
  assert.equal(textoDeEnvio("   "), null);
  assert.equal(textoDeEnvio("a".repeat(1001)), null);
  assert.equal(textoDeEnvio("😀".repeat(1000)), "😀".repeat(1000));
  assert.equal(previa("resposta_story", null), "Respondeu ao seu Story");
  assert.equal(previa("texto", "a\n\nb"), "a b");
  assert.equal(Array.from(previa("texto", "😀".repeat(200))).length, 140);
  assert.equal(cortar("😀😀", 1), "😀");
});
