/**
 * Testes puros do relatório mensal (métricas, janelas, metas, funil, aviso de 28 dias, destaques).
 *   cd backend && node --import tsx --test src/modules/reports/report.metrics.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  avaliarMeta, esperadoAteHoje, logoDoPerfil, LOGO_MARGEM_MS, janelaVazia, janelasDoMes, metrica, montarFunil, nomeMesRelativo, preencherDias, rotuloMes,
  sentido, somaOuNull, somaTodosOuNull, trafficMayChange, variacaoPct,
} from "./report.metrics.js";
import type { MetaAvaliada } from "./report.metrics.js";
import { buildDestaques, MAX_DESTAQUES } from "./report.insights.js";
import type { Metric } from "./report.types.js";

// ---------- meses e janelas ----------
test("rotuloMes e nome relativo", () => {
  assert.equal(rotuloMes("2026-11"), "novembro de 2026");
  assert.equal(nomeMesRelativo("2026-10", "2026-11"), "outubro");
  assert.equal(nomeMesRelativo("2025-12", "2026-01"), "dezembro de 2025");
});

test("janelasDoMes: mês fechado compara meses inteiros", () => {
  const w = janelasDoMes("2026-03", "2026-11-21");
  assert.equal(w.parcial, false);
  assert.equal(w.dias, 31);
  assert.deepEqual(w.atual, { mes: "2026-03", inicio: "2026-03-01", fim: "2026-03-31" });
  assert.deepEqual(w.anterior, { mes: "2026-02", inicio: "2026-02-01", fim: "2026-02-28" });
  assert.deepEqual(w.ano_anterior, { mes: "2025-03", inicio: "2025-03-01", fim: "2025-03-31" });
});

test("janelasDoMes: mês corrente compara os mesmos dias (limitado ao tamanho do mês)", () => {
  const w = janelasDoMes("2026-03", "2026-03-30");
  assert.equal(w.parcial, true);
  assert.equal(w.dias, 30);
  assert.equal(w.atual.fim, "2026-03-30");
  assert.equal(w.anterior.fim, "2026-02-28"); // fevereiro só tem 28
  assert.equal(w.ano_anterior.fim, "2025-03-30");
  // janeiro → dezembro do ano anterior
  assert.equal(janelasDoMes("2026-01", "2026-01-10").anterior.fim, "2025-12-10");
});

test("janelasDoMes: dia 1 do tráfego (dados até ontem) = janelas vazias", () => {
  const w = janelasDoMes("2026-11", "2026-10-31");
  assert.equal(w.dias, 0);
  assert.ok(janelaVazia(w.atual) && janelaVazia(w.anterior) && janelaVazia(w.ano_anterior));
});

// ---------- variação e Metric ----------
test("variacaoPct: null sem base, base 0 ou valor ausente", () => {
  assert.equal(variacaoPct(110, 100), 10);
  assert.equal(variacaoPct(90, 100), -10);
  assert.equal(variacaoPct(5, 0), null);
  assert.equal(variacaoPct(null, 10), null);
  assert.equal(variacaoPct(10, null), null);
  assert.equal(variacaoPct(-5, -10), 50);
});

test("sentido respeita a polaridade (custo que cai = melhor)", () => {
  assert.equal(sentido("menor_melhor", -12), "melhor");
  assert.equal(sentido("menor_melhor", 12), "pior");
  assert.equal(sentido("maior_melhor", 12), "melhor");
  assert.equal(sentido("neutro", 50), null);
  assert.equal(sentido("maior_melhor", null), null);
});

test("metrica arredonda pelo formato e preserva null (sem histórico ≠ 0)", () => {
  const m = metrica({ chave: "x", rotulo: "X", formato: "moeda", polaridade: "menor_melhor", origem: "pago", ajuda: "a", valor: 12.3456, anterior: null, ano_anterior: 10 });
  assert.equal(m.valor, 12.35);
  assert.equal(m.anterior, null);
  assert.equal(m.ano_anterior, 10);
  assert.equal(m.escopo, "periodo");
  assert.equal(metrica({ chave: "n", rotulo: "N", formato: "numero", polaridade: "maior_melhor", origem: "pago", ajuda: "", valor: 3.6, anterior: 0, ano_anterior: null }).valor, 4);
});

test("somas com null", () => {
  assert.equal(somaOuNull([null, undefined]), null);
  assert.equal(somaOuNull([null, 2, 3]), 5);
  assert.equal(somaTodosOuNull([1, null]), null);
  assert.equal(somaTodosOuNull([1, 2]), 3);
  assert.equal(somaTodosOuNull([]), null);
});

// ---------- metas ----------
test("esperadoAteHoje: ritmo linear", () => {
  assert.equal(esperadoAteHoje(3000, 10, 30), 1000);
  assert.equal(esperadoAteHoje(3000, 40, 30), 3000);
  assert.equal(esperadoAteHoje(3000, 0, 30), 0);
});

test("meta de atingir: mês fechado usa o alvo; corrente usa o ritmo", () => {
  const base = { rotulo: "Faturamento", formato: "moeda" as const, tipo: "atingir" as const, alvo: 10000, diasNoMes: 30 };
  assert.equal(avaliarMeta({ ...base, atual: 10500, parcial: false, diasDecorridos: 30 }).status, "verde");
  assert.equal(avaliarMeta({ ...base, atual: 9000, parcial: false, diasDecorridos: 30 }).status, "amarelo");
  assert.equal(avaliarMeta({ ...base, atual: 5000, parcial: false, diasDecorridos: 30 }).status, "vermelho");
  const f = avaliarMeta({ ...base, atual: 5000, parcial: false, diasDecorridos: 30 });
  assert.equal(f.esperado_ate_hoje, null);
  // dia 15 de 30: esperado 5.000
  const p = avaliarMeta({ ...base, atual: 5200, parcial: true, diasDecorridos: 15 });
  assert.equal(p.esperado_ate_hoje, 5000);
  assert.equal(p.status, "verde");
  assert.equal(avaliarMeta({ ...base, atual: 4400, parcial: true, diasDecorridos: 15 }).status, "amarelo");
  assert.equal(avaliarMeta({ ...base, atual: 3000, parcial: true, diasDecorridos: 15 }).status, "vermelho");
  assert.equal(avaliarMeta({ ...base, atual: null, parcial: true, diasDecorridos: 15 }).status, "amarelo");
});

test("meta de teto (custo) e de orçamento (verba)", () => {
  const teto = { rotulo: "Custo por lead", formato: "moeda" as const, tipo: "teto" as const, alvo: 20, parcial: true, diasDecorridos: 10, diasNoMes: 30 };
  assert.equal(avaliarMeta({ ...teto, atual: 18 }).status, "verde");
  assert.equal(avaliarMeta({ ...teto, atual: 22 }).status, "amarelo");
  assert.equal(avaliarMeta({ ...teto, atual: 30 }).status, "vermelho");
  assert.equal(avaliarMeta({ ...teto, atual: 18 }).esperado_ate_hoje, null);
  const orc = { rotulo: "Verba", formato: "moeda" as const, tipo: "orcamento" as const, alvo: 3000, parcial: false, diasDecorridos: 30, diasNoMes: 30 };
  assert.equal(avaliarMeta({ ...orc, atual: 2900 }).status, "verde");
  assert.equal(avaliarMeta({ ...orc, atual: 2300 }).status, "amarelo");
  assert.equal(avaliarMeta({ ...orc, atual: 4000 }).status, "vermelho"); // gastou demais
  assert.equal(avaliarMeta({ ...orc, atual: 1000 }).status, "vermelho");
  assert.equal(avaliarMeta({ ...orc, atual: 1000, parcial: true, diasDecorridos: 10 }).status, "verde"); // no ritmo
});

// ---------- funil ----------
test("montarFunil: taxa sobre a etapa anterior, null na primeira e com anterior 0/ausente", () => {
  const f = montarFunil([
    { chave: "impressoes", rotulo: "Impressões", valor: 10000, ajuda: "" },
    { chave: "cliques_link", rotulo: "Cliques", valor: 150, ajuda: "" },
    { chave: "leads", rotulo: "Leads", valor: 30, ajuda: "" },
    { chave: "qualificados", rotulo: "Qualificados", valor: null, ajuda: "" },
    { chave: "vendas", rotulo: "Vendas", valor: 2, ajuda: "" },
  ]);
  assert.deepEqual(f.map((e) => e.taxa_da_anterior), [null, 1.5, 20, null, null]);
  assert.equal(montarFunil([{ chave: "a", rotulo: "A", valor: 0, ajuda: "" }, { chave: "b", rotulo: "B", valor: 0, ajuda: "" }])[1].taxa_da_anterior, null);
});

// ---------- aviso de reprocessamento (mesma regra do frontend) ----------
test("trafficMayChange: mês com dias nos últimos 28 dias", () => {
  assert.equal(trafficMayChange("2026-11", "2026-11-21"), true); // corrente
  assert.equal(trafficMayChange("2026-10", "2026-11-21"), true); // 31/10 está a 21 dias
  assert.equal(trafficMayChange("2026-10", "2026-11-27"), true); // 31/10 = hoje − 27
  assert.equal(trafficMayChange("2026-10", "2026-11-28"), false); // 31/10 = hoje − 28
  assert.equal(trafficMayChange("2026-09", "2026-11-21"), false);
});

test("preencherDias completa os dias sem linha", () => {
  const s = preencherDias("2026-02-27", "2026-03-02", new Map([["2026-02-28", { d: "2026-02-28", v: 5 }]]), (d) => ({ d, v: 0 }));
  assert.deepEqual(s, [{ d: "2026-02-27", v: 0 }, { d: "2026-02-28", v: 5 }, { d: "2026-03-01", v: 0 }, { d: "2026-03-02", v: 0 }]);
});

// ---------- destaques ----------
const M = (p: Partial<Metric> & Pick<Metric, "chave" | "valor">): Metric => ({
  rotulo: p.chave, formato: "numero", polaridade: "maior_melhor", anterior: null, ano_anterior: null, ajuda: "", origem: "pago", escopo: "periodo", ...p,
});

test("destaques: variações ≥ 10% com polaridade, ordenadas por relevância", () => {
  const d = buildDestaques({
    mes: "2026-11",
    parcial: false,
    metricas: [
      M({ chave: "custo_por_resultado", rotulo: "Custo por lead", formato: "moeda", polaridade: "menor_melhor", valor: 8.8, anterior: 10 }),
      M({ chave: "faturamento", formato: "moeda", origem: "vendas", valor: 15000, anterior: 10000 }),
      M({ chave: "investimento", formato: "moeda", polaridade: "neutro", valor: 5000, anterior: 2000 }), // neutro: não vira destaque
      M({ chave: "seguidores", origem: "organico", valor: 10500, anterior: 10000 }), // 5%: abaixo do limiar
      M({ chave: "vendas", origem: "vendas", valor: 3, anterior: 2 }), // contagem pequena
    ],
    metas: [],
    sujeitos: { custo_por_resultado: { texto: "o custo por lead", plural: false } },
  });
  assert.deepEqual(d.map((x) => x.texto), [
    "O faturamento subiu 50% em relação a outubro.",
    "O custo por lead caiu 12% em relação a outubro.",
    // completado com fato neutro (menos de 3 destaques)
    "O faturamento do mês foi de R$ 15.000,00 em 3 vendas.",
  ]);
  assert.equal(d[0].tipo, "positivo");
  assert.equal(d[0].secao, "vendas");
  assert.equal(d[1].tipo, "positivo"); // custo caiu = bom
});

test("destaques: piora vira negativo; sem mês anterior usa o ano anterior", () => {
  const d = buildDestaques({
    mes: "2026-11",
    parcial: true,
    metricas: [
      M({ chave: "leads", valor: 50, anterior: 100 }),
      M({ chave: "faturamento", formato: "moeda", origem: "vendas", valor: 13000, anterior: null, ano_anterior: 10000 }),
    ],
    metas: [],
  });
  assert.equal(d[0].texto, "Os leads caíram 50% em relação aos mesmos dias de outubro.");
  assert.equal(d[0].tipo, "negativo");
  assert.ok(d.some((x) => x.texto === "Na comparação com os mesmos dias de novembro de 2025, o faturamento subiu 30%."));
});

test("destaques: metas, melhor criativo, melhor post e limite de 6", () => {
  const metas: MetaAvaliada[] = [
    { rotulo: "Faturamento", formato: "moeda", alvo: 10000, atual: 12000, esperado_ate_hoje: null, status: "verde", tipo: "atingir" },
    { rotulo: "Custo por lead", formato: "moeda", alvo: 10, atual: 14, esperado_ate_hoje: null, status: "vermelho", tipo: "teto" },
  ];
  const d = buildDestaques({
    mes: "2026-10",
    parcial: false,
    metricas: Array.from({ length: 8 }, (_, i) => M({ chave: `m${i}`, rotulo: `M${i}`, valor: 200 + i, anterior: 100 })),
    metas,
    melhorCriativo: { titulo: "Vídeo depoimento", resultados: 34, custo_por_resultado: 12.3, label_plural: "leads", label_singular: "lead" },
    melhorPost: { alcance: 12345, formato: "Reels" },
  });
  assert.equal(d.length, MAX_DESTAQUES);
  const textos = d.map((x) => x.texto);
  assert.ok(textos.includes("Meta de faturamento batida: R$ 12.000,00 de R$ 10.000,00 (120%)."));
  assert.ok(textos.some((t) => t.startsWith("Custo por lead passou da meta")));
  const all = buildDestaques({ mes: "2026-10", parcial: false, metricas: [], metas: [], melhorCriativo: { titulo: "Vídeo depoimento", resultados: 34, custo_por_resultado: 12.3, label_plural: "leads", label_singular: "lead" }, melhorPost: { alcance: 12345, formato: "Reels" } });
  assert.deepEqual(all.map((x) => x.texto), [
    "O criativo que mais trouxe leads foi “Vídeo depoimento”: 34 leads a R$ 12,30 cada.",
    "A publicação de maior alcance do mês (reels) chegou a 12.345 contas.",
  ]);
});

test("destaques: meta no ritmo do mês corrente", () => {
  const d = buildDestaques({
    mes: "2026-11", parcial: true, metricas: [],
    metas: [{ rotulo: "Faturamento", formato: "moeda", alvo: 30000, atual: 9000, esperado_ate_hoje: 15000, status: "vermelho", tipo: "atingir" }],
  });
  assert.equal(d[0].texto, "Faturamento está abaixo do ritmo da meta: 30% do alvo até agora, quando o esperado para hoje era 50%.");
  assert.equal(d[0].tipo, "negativo");
});

test("logoDoPerfil: usa a foto do Instagram só enquanto a assinatura do CDN vale", () => {
  const agora = Date.parse("2026-11-21T12:00:00Z");
  const oe = (ms: number) => Math.floor(ms / 1000).toString(16).toUpperCase();
  const url = (exp: number, host = "scontent-gru1-1.cdninstagram.com") => `https://${host}/v/t51.2885-19/1_n.jpg?stp=dst-jpg&_nc_ht=x&oh=00_abc&oe=${oe(exp)}`;
  const dias = (n: number) => agora + n * 86_400_000;
  assert.equal(logoDoPerfil(url(dias(3)), agora), url(dias(3)));
  assert.equal(logoDoPerfil(url(dias(3), "scontent.xx.fbcdn.net"), agora), url(dias(3), "scontent.xx.fbcdn.net"));
  // vencida ou vencendo dentro da folga → inicial
  assert.equal(logoDoPerfil(url(dias(-1)), agora), null);
  assert.equal(logoDoPerfil(url(agora + LOGO_MARGEM_MS - 60_000), agora), null);
  // sem oe, oe inválido, host de fora, http ou lixo → inicial
  assert.equal(logoDoPerfil("https://scontent.cdninstagram.com/x.jpg", agora), null);
  assert.equal(logoDoPerfil("https://scontent.cdninstagram.com/x.jpg?oe=zz", agora), null);
  assert.equal(logoDoPerfil(`https://evil.example.com/x.jpg?oe=${oe(dias(3))}`, agora), null);
  assert.equal(logoDoPerfil(`https://cdninstagram.com.evil.io/x.jpg?oe=${oe(dias(3))}`, agora), null);
  assert.equal(logoDoPerfil(url(dias(3)).replace("https:", "http:"), agora), null);
  assert.equal(logoDoPerfil("não é url", agora), null);
  assert.equal(logoDoPerfil(null, agora), null);
});
