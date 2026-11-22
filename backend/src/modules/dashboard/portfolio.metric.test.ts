/**
 * Testes da métrica principal da carteira (funções puras).
 *   cd backend && node --import tsx --test src/modules/dashboard/portfolio.metric.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const m = await import("./portfolio.metric.js");
const { emptySums, addInto } = await import("../traffic/traffic.metrics.js");
type Sums = ReturnType<typeof emptySums>;
type ResultType = "leads" | "mensagens" | "compras" | "cadastros" | "cliques" | "alcance";

const s = (p: Partial<Sums>): Sums => addInto(emptySums(), p);
const janelas = m.metricWindows("2026-11-22");

function conta(camps: Array<{ id: string; name: string; tipo: ResultType; semana?: Partial<Sums>; mes?: Partial<Sums>; dec?: Partial<Sums> }>, tipoConta: ResultType | null = null) {
  return {
    campaigns: camps.map((c) => ({ id: c.id, name: c.name, effectiveStatus: "ACTIVE" })),
    types: new Map(camps.map((c) => [c.id, c.tipo] as [string, ResultType])),
    decisao: new Map(camps.map((c) => [c.id, s(c.dec ?? c.mes ?? c.semana ?? {})])),
    semana: new Map(camps.filter((c) => c.semana).map((c) => [c.id, s(c.semana!)])),
    mes: new Map(camps.filter((c) => c.mes).map((c) => [c.id, s(c.mes!)])),
    tipoConta,
  };
}
const base = { objetivo: null as string | null, targetCplCents: null as number | null, targetRoas: null as number | null, monthlyFollowersGoal: null as number | null, products: [] as any[], janelas };

test("janelas: semana D-7..D-1, mês dia 1..D-1, null no dia 1", () => {
  assert.deepEqual(janelas.semana, { inicio: "2026-11-15", fim: "2026-11-21" });
  assert.deepEqual(janelas.mes, { inicio: "2026-11-01", fim: "2026-11-21" });
  assert.deepEqual(janelas.decisao, { inicio: "2026-10-23", fim: "2026-11-21" });
  assert.equal(m.metricWindows("2026-12-01").mes, null);
  assert.deepEqual(m.metricWindows("2026-12-01").semana, { inicio: "2026-11-24", fim: "2026-11-30" });
});

test("normalizeName e assignProducts: sem acento, maiúsculas, primeiro produto vence", () => {
  assert.equal(m.normalizeName("  [Depoimento] Ação "), "[DEPOIMENTO] ACAO");
  const map = m.assignProducts(
    [
      { id: "1", name: "[GFBDIGITAL] [VENDA] [AAPBT] 051126" },
      { id: "2", name: "[gfbdigital] [venda] [dep] 271026" },
      { id: "3", name: "[GFBDIGITAL] [VENDA] [AAPBT] [DEP]" },
      { id: "4", name: "Institucional" },
    ],
    [
      { id: "p1", name: "AAPBT", match: "[AAPBT]", targetCostCents: null },
      { id: "p2", name: "Depoimento", match: "[DÉP]", targetCostCents: null },
    ],
  );
  assert.equal(map.get("1"), "p1");
  assert.equal(map.get("2"), "p2");
  assert.equal(map.get("3"), "p1");
  assert.equal(map.has("4"), false);
});

test("statusCusto: faixas de bom/atenção/ruim", () => {
  assert.equal(m.statusCusto(0, 0, null, 50), "sem_dados");
  assert.equal(m.statusCusto(100, 2, 50, null), "sem_meta");
  assert.equal(m.statusCusto(100, 2, 50, 0), "sem_meta");
  assert.equal(m.statusCusto(60, 0, null, 50), "ruim");
  assert.equal(m.statusCusto(40, 0, null, 50), "atencao");
  assert.equal(m.statusCusto(100, 2, 50, 50), "bom");
  assert.equal(m.statusCusto(120, 2, 60, 50), "atencao");
  assert.equal(m.statusCusto(122, 2, 61, 50), "ruim");
});

test("statusRoas e statusSeguidores", () => {
  assert.equal(m.statusRoas(0, null, 3), "sem_dados");
  assert.equal(m.statusRoas(100, 2, null), "sem_meta");
  assert.equal(m.statusRoas(100, 3, 3), "bom");
  assert.equal(m.statusRoas(100, 2.4, 3), "atencao");
  assert.equal(m.statusRoas(100, 2.3, 3), "ruim");
  assert.equal(m.statusRoas(100, null, 3), "ruim");
  assert.equal(m.statusSeguidores(null, 100), "sem_dados");
  assert.equal(m.statusSeguidores(10, null), "sem_meta");
  assert.equal(m.statusSeguidores(10, 10), "bom");
  assert.equal(m.statusSeguidores(8, 10), "atencao");
  assert.equal(m.statusSeguidores(-3, 10), "ruim");
});

test("sem produtos: só campanhas do tipo principal (automático pelo investimento)", () => {
  const r = m.buildAdsMetric({ ...base, targetCplCents: 5000 }, [
    conta([
      { id: "a", name: "Venda A", tipo: "compras", semana: { spend: 600, purchases: 12, purchaseValue: 2400 }, mes: { spend: 1500.456, purchases: 30, purchaseValue: 6000 } },
      { id: "b", name: "Leads B", tipo: "leads", semana: { spend: 100, leads: 50 }, mes: { spend: 200, leads: 90 } },
    ]),
  ]);
  assert.equal(r.tipo, "compras");
  assert.equal(r.objetivo, "compras");
  assert.equal(r.objetivoLabel, "Vendas");
  assert.equal(r.auto, true);
  assert.equal(r.label, "Compras");
  assert.equal(r.labelSingular, "compra");
  assert.equal(r.custoLabel, "Custo por compra");
  assert.equal(r.targetCost, 50);
  assert.deepEqual(r.semana, { inicio: "2026-11-15", fim: "2026-11-21", investimento: 600, resultados: 12, custo: 50, faturamento: 2400, roas: 4, status: "bom" });
  assert.equal(r.mes!.investimento, 1500.46);
  assert.equal(r.mes!.custo, 50.02);
  assert.equal(r.mes!.status, "atencao"); // 50,02 > 50
  assert.deepEqual(r.produtos, []);
  assert.equal(r.outros, null);
});

test("tipo: cadastro do cliente vence; painel das contas quando concordam", () => {
  const contas = [
    conta([{ id: "a", name: "x", tipo: "compras", semana: { spend: 900, purchases: 3 } }, { id: "b", name: "y", tipo: "leads", semana: { spend: 100, leads: 10 } }], "leads"),
    conta([{ id: "c", name: "z", tipo: "leads", semana: { spend: 10, leads: 1 } }], null),
  ];
  const painel = m.buildAdsMetric(base, contas);
  assert.equal(painel.tipo, "leads");
  assert.equal(painel.auto, false);
  assert.equal(painel.semana.resultados, 11);
  assert.equal(painel.semana.faturamento, null);
  const cad = m.buildAdsMetric({ ...base, objetivo: "mensagens" }, contas);
  assert.equal(cad.tipo, "mensagens");
  assert.equal(cad.auto, false);
  assert.equal(cad.semana.status, "sem_dados");
  const discord = m.buildAdsMetric(base, [contas[0], conta([{ id: "d", name: "w", tipo: "compras", semana: { spend: 5 } }], "compras")]);
  assert.equal(discord.auto, true);
  assert.equal(discord.tipo, "compras");
});

test("com produtos: todas as campanhas que casam, outros e meta do cliente como padrão", () => {
  const r = m.buildAdsMetric(
    {
      ...base,
      targetCplCents: 4000,
      products: [
        { id: "p1", name: "AAPBT", match: "[AAPBT]", targetCostCents: 6000 },
        { id: "p2", name: "Depoimento", match: "[DEP]", targetCostCents: null },
      ],
    },
    [
      conta([
        { id: "1", name: "[GFBDIGITAL] [VENDA] [AAPBT] 051126", tipo: "compras", semana: { spend: 500, purchases: 10 } },
        { id: "2", name: "[GFBDIGITAL] [LEADS] [AAPBT] 011126", tipo: "leads", semana: { spend: 100, leads: 40, purchases: 1 } },
        { id: "3", name: "[GFBDIGITAL] [VENDA] [DEP] 271026", tipo: "compras", semana: { spend: 300, purchases: 5 } },
        { id: "4", name: "Remarketing geral", tipo: "compras", semana: { spend: 50, purchases: 2 } },
      ]),
    ],
  );
  assert.equal(r.tipo, "compras");
  assert.equal(r.semana.investimento, 850);
  assert.equal(r.semana.resultados, 17);
  assert.equal(r.produtos.length, 2);
  const [a, d] = r.produtos;
  assert.equal(a.semana.investimento, 600);
  assert.equal(a.semana.resultados, 11);
  assert.equal(a.semana.custo, 54.55);
  assert.equal(a.targetCost, 60);
  assert.equal(a.semana.status, "bom");
  assert.equal(d.targetCost, 40);
  assert.equal(d.semana.custo, 60);
  assert.equal(d.semana.status, "ruim");
  assert.deepEqual(r.outros, { semana: 50, mes: 0 });
});

test("faturamento: status por ROAS, resultados = compras", () => {
  const r = m.buildAdsMetric({ ...base, objetivo: "faturamento", targetRoas: 3, targetCplCents: 1000 }, [
    conta([{ id: "a", name: "x", tipo: "leads", semana: { spend: 1000, purchases: 20, purchaseValue: 2500, leads: 300 } }]),
  ]);
  assert.equal(r.objetivo, "faturamento");
  assert.equal(r.objetivoLabel, "Faturamento (ROAS)");
  assert.equal(r.tipo, "compras");
  assert.equal(r.targetRoas, 3);
  // campanha classificada como leads não entra no total de compras
  assert.equal(r.semana.status, "sem_dados");
  const r2 = m.buildAdsMetric({ ...base, objetivo: "faturamento", targetRoas: 3 }, [
    conta([{ id: "a", name: "x", tipo: "compras", semana: { spend: 1000, purchases: 20, purchaseValue: 2500 } }]),
  ]);
  assert.equal(r2.semana.resultados, 20);
  assert.equal(r2.semana.custo, 50);
  assert.equal(r2.semana.roas, 2.5);
  assert.equal(r2.semana.status, "atencao");
});

test("alcance: custo por mil", () => {
  const r = m.buildAdsMetric({ ...base, objetivo: "alcance", targetCplCents: 1000 }, [
    conta([{ id: "a", name: "x", tipo: "alcance", semana: { spend: 50, reach: 10000 } }]),
  ]);
  assert.equal(r.semana.custo, 5);
  assert.equal(r.semana.status, "bom");
});

test("seguidores: saldo diário, fallback por snapshot e meta proporcional", () => {
  const days = [];
  for (let d = 1; d <= 21; d++) days.push({ igUserId: "1", date: `2026-11-${String(d).padStart(2, "0")}`, newFollowers: 12, lostFollowers: 2, followersCount: null });
  days.push({ igUserId: "2", date: "2026-11-14", newFollowers: null, lostFollowers: null, followersCount: 1000 });
  days.push({ igUserId: "2", date: "2026-11-21", newFollowers: null, lostFollowers: null, followersCount: 1030 });
  assert.equal(m.followersGain(days, janelas.semana), 70 + 30);
  assert.equal(m.followersGain(days, janelas.mes!), 210); // conta 2 sem snapshot antes de 01/11
  assert.equal(m.followersGain([], janelas.semana), null);
  const r = m.buildFollowersMetric({ ...base, objetivo: "seguidores", monthlyFollowersGoal: 300 }, days, "2026-11-22");
  assert.equal(r.tipo, null);
  assert.equal(r.objetivo, "seguidores");
  assert.equal(r.metaSeguidoresMes, 300);
  assert.equal(r.semana.resultados, 100);
  assert.equal(r.semana.status, "bom"); // meta 300*7/30 = 70
  assert.equal(r.mes!.resultados, 210);
  assert.equal(r.mes!.status, "bom"); // meta 300*21/30 = 210
  assert.equal(m.buildFollowersMetric({ ...base, objetivo: "seguidores", monthlyFollowersGoal: 400 }, days, "2026-11-22").mes!.status, "ruim"); // meta 280
});

test("mapLimit respeita o limite e a ordem", async () => {
  let ativos = 0;
  let pico = 0;
  const out = await m.mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    ativos++;
    pico = Math.max(pico, ativos);
    await new Promise((r) => setTimeout(r, 5));
    ativos--;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.ok(pico <= 3);
});
