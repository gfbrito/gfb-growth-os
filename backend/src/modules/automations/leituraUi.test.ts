import { test } from "node:test";
import assert from "node:assert/strict";
import { celulaCsv, contatosParaCsv, gatilhoDaChave, padraoDeBusca, paginaValida, periodoDaSemana, type ContatoLista } from "./leituraUi.js";

test("7 dias de calendário de Brasília, hoje incluído, com fronteira da meia-noite", () => {
  // 17/12 02:59 UTC = 16/12 23:59 em Brasília: hoje é 16/12, começa em 10/12 00:00 de Brasília (03:00 UTC)
  const antes = periodoDaSemana(new Date("2026-12-17T02:59:00Z"));
  assert.equal(antes.ateDia, "2026-12-16");
  assert.equal(antes.desdeDia, "2026-12-10");
  assert.equal(antes.desde.toISOString(), "2026-12-10T03:00:00.000Z");
  // 03:00 UTC já é 17/12 em Brasília
  const depois = periodoDaSemana(new Date("2026-12-17T03:00:00Z"));
  assert.equal(depois.ateDia, "2026-12-17");
  assert.equal(depois.desdeDia, "2026-12-11");
  assert.equal(depois.desde.toISOString(), "2026-12-11T03:00:00.000Z");
  // virada de mês e de ano
  assert.equal(periodoDaSemana(new Date("2027-01-03T12:00:00Z")).desdeDia, "2026-12-28");
});

test("busca vira padrão com coringas escapados; página inválida vira 1", () => {
  assert.equal(padraoDeBusca("  "), null);
  assert.equal(padraoDeBusca(undefined), null);
  assert.equal(padraoDeBusca("a%b_c\\d"), "%a\\%b\\_c\\\\d%");
  assert.equal(paginaValida("3"), 3);
  assert.equal(paginaValida(2), 2);
  for (const v of ["0", "-1", "x", undefined, "999999999"]) assert.equal(paginaValida(v), 1);
});

test("origem só é provada pela chave do comentário", () => {
  assert.equal(gatilhoDaChave("comment:123"), "comentario");
  for (const v of [null, "", "etapa:1", "wamid.XYZ"]) assert.equal(gatilhoDaChave(v), null);
});

const c = (o: Partial<ContatoLista>): ContatoLista => ({
  id: "1", usuario: "maria", nome: "Maria", etiquetas: ["quente", "guia"], campos: { cidade: "Recife" },
  origem: { tipo: "post", ref: "post-9", em: null }, ultimoContatoEm: "2026-12-16T10:00:00.000Z", criadoEm: "", disparos: 2, ...o,
});

test("CSV: separador ;, BOM, aspas e proteção contra fórmula", () => {
  assert.equal(celulaCsv("a;b"), '"a;b"');
  assert.equal(celulaCsv('diz "oi"'), '"diz ""oi"""');
  assert.equal(celulaCsv(null), "");
  for (const x of ["=1+1", "+55", "-2", "@cmd", "\tx"]) assert.ok(celulaCsv(x).replace(/^"/, "").startsWith("'"), x);
  const csv = contatosParaCsv([c({}), c({ usuario: "joao", nome: "=SOMA(A1)", etiquetas: [], campos: {}, origem: { tipo: null, ref: null, em: null }, ultimoContatoEm: null, disparos: 0 })]);
  assert.ok(csv.startsWith("\uFEFFUsuário;Nome;Etiquetas;Campos;Origem;Última mensagem;Disparos\r\n"));
  const l = csv.replace("\uFEFF", "").trimEnd().split("\r\n");
  assert.equal(l[1], "maria;Maria;quente, guia;cidade: Recife;Comentou em um post: post-9;2026-12-16T10:00:00.000Z;2");
  assert.equal(l[2], "joao;'=SOMA(A1);;;Origem não registrada;;0");
});
