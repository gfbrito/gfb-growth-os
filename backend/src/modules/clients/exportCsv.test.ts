import { test } from "node:test";
import assert from "node:assert/strict";
import { celulaCsv, linhasContatos, linhasFluxos, cabecalhoContatos, cabecalhoFluxos, BOM } from "./exportCsv.js";

test("celulaCsv: vírgula, aspas e quebra de linha", () => {
  assert.equal(celulaCsv("simples"), "simples");
  assert.equal(celulaCsv("a,b"), '"a,b"');
  assert.equal(celulaCsv('diz "oi"'), '"diz ""oi"""');
  assert.equal(celulaCsv("a\nb"), '"a\nb"');
  assert.equal(celulaCsv("a\r\nb"), '"a\r\nb"');
  assert.equal(celulaCsv(null), "");
  assert.equal(celulaCsv(undefined), "");
});

test("celulaCsv: começo de fórmula ganha apóstrofo", () => {
  assert.equal(celulaCsv("=1+1"), "'=1+1");
  assert.equal(celulaCsv("+5511999999999"), "'+5511999999999");
  assert.equal(celulaCsv("-2"), "'-2");
  assert.equal(celulaCsv("@soma"), "'@soma");
  assert.equal(celulaCsv("\tx"), "'\tx");
  assert.equal(celulaCsv("\rx"), `"'\rx"`);
  assert.equal(celulaCsv('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`);
  assert.equal(celulaCsv("a=b"), "a=b");
});

test("linhasContatos: etiquetas unidas por ponto e vírgula, data ISO, quebra CRLF", () => {
  const out = linhasContatos([
    { id: "1", name: "Ana, a", phone: "5511", email: "a@x.com", tags: ["vip", "a,b"], stage: "LEAD", createdAt: new Date("2026-01-02T03:04:05.000Z") },
    { id: "2", name: "=cmd", phone: "5512", email: "b@x.com", tags: [], stage: "LEAD", createdAt: null },
  ]);
  assert.equal(out, '1,"Ana, a",5511,a@x.com,"vip;a,b",LEAD,2026-01-02T03:04:05.000Z\r\n2,\'=cmd,5512,b@x.com,,LEAD,\r\n');
});

test("linhasFluxos e cabeçalhos", () => {
  assert.equal(linhasFluxos([{ id: "f", name: "Boas-vindas", status: "no_ar", channelAccountId: null, createdAt: new Date("2026-01-01T00:00:00.000Z") }]), "f,Boas-vindas,no_ar,,2026-01-01T00:00:00.000Z\r\n");
  assert.equal(cabecalhoContatos(), "id,nome,telefone,email,etiquetas,etapa,criado_em\r\n");
  assert.equal(cabecalhoFluxos(), "id,nome,situacao,conta,criado_em\r\n");
  assert.equal(BOM, "﻿");
});
