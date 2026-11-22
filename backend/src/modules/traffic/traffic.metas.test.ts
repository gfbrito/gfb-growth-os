/**
 * Testes de resolveMetas: tipo de resultado do painel x cadastro do cliente.
 *   cd backend && node --import tsx --test src/modules/traffic/traffic.metas.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { resolveMetas } = await import("./traffic.analytics.js");
const cli = { targetCplCents: null, adBudgetCents: null, monthlyLeadsGoal: null, metaTokenOk: true };

test("sem nada: automático, origem nenhuma", () => {
  const m = resolveMetas({}, cli);
  assert.equal(m.tipo_resultado, "auto");
  assert.equal(m.origem, "nenhuma");
});

test("tipo do painel vence o do cadastro e marca origem painel", () => {
  const m = resolveMetas({ tipoResultado: "leads" }, { ...cli, mainResultType: "compras" });
  assert.equal(m.tipo_resultado, "leads");
  assert.equal(m.origem, "painel");
});

test("tipo do cadastro do cliente quando o painel não define (origem cadastro_cliente)", () => {
  const m = resolveMetas({ tipoResultado: "xyz" }, { ...cli, mainResultType: "mensagens" });
  assert.equal(m.tipo_resultado, "mensagens");
  assert.equal(m.origem, "cadastro_cliente");
});

test("faturamento vira compras; seguidores e inválido ficam automáticos", () => {
  assert.equal(resolveMetas({}, { ...cli, mainResultType: "faturamento" }).tipo_resultado, "compras");
  const seg = resolveMetas({}, { ...cli, mainResultType: "seguidores" });
  assert.equal(seg.tipo_resultado, "auto");
  assert.equal(seg.origem, "nenhuma");
  assert.equal(resolveMetas({}, { ...cli, mainResultType: "foo" }).tipo_resultado, "auto");
});

test("custo do painel + tipo do cadastro: origem painel", () => {
  const m = resolveMetas({ custoMeta: 30 }, { ...cli, mainResultType: "leads", targetCplCents: 5000 });
  assert.equal(m.custo_meta, 30);
  assert.equal(m.tipo_resultado, "leads");
  assert.equal(m.origem, "painel");
});
