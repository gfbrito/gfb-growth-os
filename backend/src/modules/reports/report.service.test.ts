/**
 * Composição do payload (builder mockado): seções visíveis, notas, o que o público não recebe.
 *   cd backend && node --import tsx --test src/modules/reports/report.service.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const { composePayload, secoesComDado } = await import("./report.service.js");
const { defaultConfig } = await import("./report.config.js");
const { fixtureData } = await import("./report.fixture.test-helper.js");

const at = new Date("2026-11-02T10:00:00Z");
const notes = [
  { secao: "geral", texto: "Bom mês", autor: "Ana", updatedAt: at },
  { secao: "trafego", texto: "CTR caiu", autor: "ana@agencia.com", updatedAt: at },
  { secao: "vendas", texto: "Sem vendas", autor: "Bia", updatedAt: at },
  { secao: "lixo", texto: "x", autor: "x", updatedAt: at },
];

test("seções com dado: null e listas vazias somem", () => {
  assert.deepEqual([...secoesComDado(fixtureData())].sort(), ["funil", "linha_do_tempo", "resumo", "trafego"]);
});

test("editor: config ∩ disponíveis, recebe tudo, notas sem e-mail de autor", () => {
  const p = composePayload(fixtureData(), notes, defaultConfig(), true);
  assert.deepEqual(p.secoes_visiveis, ["resumo", "trafego", "funil", "linha_do_tempo"]);
  assert.equal(p.pode_editar, true);
  assert.equal(p.layout, null);
  assert.ok(p.trafego);
  assert.deepEqual(Object.keys(p.notas).sort(), ["geral", "trafego", "vendas"]);
  assert.equal(p.notas.trafego?.autor, null);
  assert.equal(p.notas.geral?.autor, "Ana");
  assert.equal(p.notas.geral?.atualizado_em, at.toISOString());
});

test("público/cliente: seção escondida não vai (nem o dado nem a nota)", () => {
  const cfg = { ...defaultConfig(), secoes_visiveis: ["resumo" as const, "funil" as const] };
  const p = composePayload(fixtureData(), notes, cfg, false);
  assert.deepEqual(p.secoes_visiveis, ["resumo", "funil"]);
  assert.equal(p.pode_editar, false);
  assert.equal(p.trafego, null);
  assert.deepEqual(p.linha_do_tempo, []);
  assert.ok(p.funil);
  assert.ok(p.resumo.metricas.length > 0);
  assert.deepEqual(Object.keys(p.notas), ["geral"]);
});

test("com layout: o público recebe o que o layout usa, mesmo fora de secoes_visiveis", () => {
  const cfg = {
    ...defaultConfig(),
    secoes_visiveis: ["resumo" as const],
    layout: { versao: 1 as const, blocos: [{ id: "a", tipo: "tabela" as const, ref: "trafego.campanhas", largura: 4 as const }, { id: "b", tipo: "nota" as const, ref: "trafego", largura: 4 as const }] },
  };
  const p = composePayload(fixtureData(), notes, cfg, false);
  assert.ok(p.trafego);
  assert.deepEqual(p.resumo, { metricas: [], destaques: [] });
  assert.equal(p.funil, null);
  assert.deepEqual(Object.keys(p.notas), ["trafego"]);
  assert.deepEqual(p.layout, cfg.layout);
});

test("não altera o objeto do builder", () => {
  const d = fixtureData();
  composePayload(d, [], { ...defaultConfig(), secoes_visiveis: [] }, false);
  assert.ok(d.trafego);
  assert.ok(d.funil);
});
