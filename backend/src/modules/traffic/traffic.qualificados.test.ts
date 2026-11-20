/**
 *   cd backend && npx tsx --test src/modules/traffic/traffic.qualificados.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregateLeadGroups, qualRatios, qualKpis, sumCounts, sumForIds, emptyCounts } from "./traffic.qualificados.js";
import type { LeadGroupRow } from "./traffic.qualificados.js";

const rows: LeadGroupRow[] = [
  { campaignId: "c1", adsetId: "s1", adId: "a1", stage: "NOVO", n: 6 },
  { campaignId: "c1", adsetId: "s1", adId: "a1", stage: "QUALIFICADO", n: 3 },
  { campaignId: "c1", adsetId: "s2", adId: "a2", stage: "VENDA", n: 1 },
  { campaignId: "c1", adsetId: "s2", adId: "a2", stage: "DESQUALIFICADO", n: 2 },
  { campaignId: "c2", adsetId: "s3", adId: "a3", stage: "CONTATO", n: 4 },
  { campaignId: null, adsetId: null, adId: null, stage: "QUALIFICADO", n: 5 },
];

test("agrega por nível; QUALIFICADO e VENDA contam, DESQUALIFICADO e CONTATO não", () => {
  const c = aggregateLeadGroups(rows);
  assert.deepEqual(c.campanha.get("c1"), { leads: 12, qualificados: 4 });
  assert.deepEqual(c.campanha.get("c2"), { leads: 4, qualificados: 0 });
  assert.deepEqual(c.conjunto.get("s2"), { leads: 3, qualificados: 1 });
  assert.deepEqual(c.anuncio.get("a1"), { leads: 9, qualificados: 3 });
});

test("lead sem atribuição entra só no total", () => {
  const c = aggregateLeadGroups(rows);
  assert.deepEqual(c.total, { leads: 21, qualificados: 9 });
  assert.equal(c.campanha.size, 2);
});

test("linhas com n inválido ou zero são ignoradas", () => {
  const c = aggregateLeadGroups([{ campaignId: "x", adsetId: null, adId: null, stage: "VENDA", n: 0 }, { campaignId: "x", adsetId: null, adId: null, stage: "VENDA", n: NaN }]);
  assert.deepEqual(c, emptyCounts());
});

test("razões: custo = investimento ÷ qualificados, taxa = qualificados ÷ leads (%)", () => {
  assert.deepEqual(qualRatios(300, { leads: 12, qualificados: 4 }), { qualificados: 4, custo_qualificado: 75, taxa_qualificacao: 33.33 });
});

test("zero qualificados: custo null, taxa 0; zero leads: taxa null; sem contagem: tudo zerado/null", () => {
  assert.deepEqual(qualRatios(100, { leads: 5, qualificados: 0 }), { qualificados: 0, custo_qualificado: null, taxa_qualificacao: 0 });
  assert.deepEqual(qualRatios(100, { leads: 0, qualificados: 0 }), { qualificados: 0, custo_qualificado: null, taxa_qualificacao: null });
  assert.deepEqual(qualRatios(100, undefined), { qualificados: 0, custo_qualificado: null, taxa_qualificacao: null });
});

test("totais são razão das somas, não média das razões", () => {
  const a = { leads: 10, qualificados: 5 }; // taxa 50%
  const b = { leads: 90, qualificados: 9 }; // taxa 10%
  const t = sumCounts([a, b, undefined]);
  assert.deepEqual(t, { leads: 100, qualificados: 14 });
  const r = qualRatios(1400, t);
  assert.equal(r.taxa_qualificacao, 14); // média simples daria 30
  assert.equal(r.custo_qualificado, 100);
});

test("KPIs: variação contra o período anterior; menor custo é melhor", () => {
  const k = qualKpis({ leads: 100, qualificados: 20 }, 1000, { leads: 80, qualificados: 10 }, 1000);
  assert.equal(k.qualificados.valor, 20);
  assert.equal(k.qualificados.variacao_pct, 100);
  assert.equal(k.custo_qualificado.valor, 50);
  assert.equal(k.custo_qualificado.anterior, 100);
  assert.equal(k.custo_qualificado.variacao_pct, -50);
  assert.equal(k.custo_qualificado.melhor, "menor");
  assert.equal(k.taxa_qualificacao.valor, 20);
  assert.equal(k.taxa_qualificacao.anterior, 12.5);
});

test("KPIs sem período anterior: anterior e variação nulos", () => {
  const k = qualKpis({ leads: 10, qualificados: 2 }, 100, null, null);
  assert.equal(k.qualificados.anterior, null);
  assert.equal(k.custo_qualificado.variacao_pct, null);
});

test("sumForIds: soma só as campanhas pedidas (mesmo recorte do investimento), ignora ausentes e repetidas", () => {
  const c = aggregateLeadGroups(rows);
  assert.deepEqual(sumForIds(c.campanha, ["c1"]), { leads: 12, qualificados: 4 });
  assert.deepEqual(sumForIds(c.campanha, ["c1", "c2", "c1", "zz"]), { leads: 16, qualificados: 4 });
  assert.deepEqual(sumForIds(c.campanha, []), { leads: 0, qualificados: 0 });
  // o total (21/9) inclui leads sem atribuição/de outras contas; o recorte por campanhas não
  assert.notDeepEqual(sumForIds(c.campanha, ["c1", "c2"]), c.total);
});

test("ADS-7: custo por venda e ROAS do CRM", async () => {
  const { crmSalesKpis } = await import("./traffic.qualificados.js");
  const k = crmSalesKpis({ vendas: 4, receita: 2000 }, 500, { vendas: 2, receita: 500 }, 500);
  assert.equal(k.vendas_crm.valor, 4);
  assert.equal(k.custo_venda_crm.valor, 125);
  assert.equal(k.roas_crm.valor, 4);
  assert.equal(k.roas_crm.anterior, 1);
  assert.equal(k.custo_venda_crm.melhor, "menor");
  const z = crmSalesKpis({ vendas: 1, receita: 100 }, 0, null, null);
  assert.equal(z.roas_crm.valor, null);
  assert.equal(z.vendas_crm.anterior, null);
});

test("ADS-7: ROAS do CRM só com pedidos na moeda da conta; os outros viram aviso", async () => {
  const { crmSalesInCurrency, crmCurrencyNotice } = await import("./traffic.qualificados.js");
  const s = crmSalesInCurrency(
    [
      { currency: "BRL", n: 3, grossCents: 30000n },
      { currency: "USD", n: 2, grossCents: 5000n },
      { currency: null, n: 1, grossCents: 1050 },
    ],
    "BRL",
  );
  assert.deepEqual(s, { vendas: 4, receita: 310.5, foraDaMoeda: 2 });
  assert.equal(crmCurrencyNotice(s), "2 pedidos em outra moeda fora do cálculo");
  assert.equal(crmCurrencyNotice({ vendas: 1, receita: 1, foraDaMoeda: 1 }), "1 pedido em outra moeda fora do cálculo");
  assert.equal(crmCurrencyNotice({ vendas: 1, receita: 1, foraDaMoeda: 0 }), null);
  const usd = crmSalesInCurrency([{ currency: "BRL", n: 3, grossCents: 30000n }, { currency: "usd", n: 2, grossCents: 5000n }], "USD");
  assert.deepEqual(usd, { vendas: 2, receita: 50, foraDaMoeda: 3 });
  // conta sem moeda conhecida = BRL
  assert.equal(crmSalesInCurrency([{ currency: "BRL", n: 1, grossCents: 100 }], null).vendas, 1);
});
