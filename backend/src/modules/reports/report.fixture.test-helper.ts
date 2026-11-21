// Fixture de ReportData para os testes do módulo reports (não é teste: sem sufixo .test.ts).
import type { ReportData } from "./report.types.js";

export function fixtureData(over: Partial<ReportData> = {}): ReportData {
  return {
    versao: 1,
    cliente: { id: "c1", nome: "Loja Exemplo", logo_url: null },
    mes: "2026-10",
    rotulo_mes: "outubro de 2026",
    periodo: { inicio: "2026-10-01", fim: "2026-10-31" },
    parcial: false,
    emitido_em: "2026-11-21T12:00:00.000Z",
    resumo: {
      metricas: [
        { chave: "investimento", rotulo: "Investimento", valor: 1234.5, formato: "moeda", polaridade: "neutro", anterior: 1000, ano_anterior: null, ajuda: "", origem: "pago", escopo: "periodo" },
        { chave: "leads", rotulo: "Leads", valor: 120, formato: "numero", polaridade: "maior_melhor", anterior: 100, ano_anterior: null, ajuda: "", origem: "pago", escopo: "periodo" },
        { chave: "cpl", rotulo: "Custo por lead", valor: 10.29, formato: "moeda", polaridade: "menor_melhor", anterior: 10, ano_anterior: null, ajuda: "", origem: "pago", escopo: "periodo" },
        { chave: "ctr", rotulo: "CTR", valor: 1.8, formato: "pct", polaridade: "maior_melhor", anterior: 1.5, ano_anterior: null, ajuda: "", origem: "pago", escopo: "periodo" },
        { chave: "faturamento", rotulo: "Faturamento", valor: null, formato: "moeda", polaridade: "maior_melhor", anterior: null, ano_anterior: null, ajuda: "", origem: "vendas", escopo: "periodo" },
        { chave: "seguidores", rotulo: "Seguidores", valor: 5000, formato: "numero", polaridade: "maior_melhor", anterior: null, ano_anterior: null, ajuda: "", origem: "organico", escopo: "total" },
        { chave: "alcance", rotulo: "Alcance", valor: 90000, formato: "numero", polaridade: "maior_melhor", anterior: 80000, ano_anterior: null, ajuda: "", origem: "pago", escopo: "periodo" },
        { chave: "roas", rotulo: "ROAS", valor: 3.2, formato: "decimal", polaridade: "maior_melhor", anterior: 3.2, ano_anterior: null, ajuda: "", origem: "misto", escopo: "periodo" },
      ],
      destaques: [
        { tipo: "negativo", secao: "trafego", texto: "O CTR caiu em relação a setembro." },
        { tipo: "positivo", secao: "trafego", texto: "Os leads subiram 20% em relação a setembro." },
        { tipo: "neutro", secao: "resumo", texto: "O investimento ficou dentro da verba." },
      ],
    },
    metas: { itens: [] },
    vendas: null,
    trafego: {
      contas: [{ id: "act_1", nome: "Conta" }],
      tipo_resultado: "Leads",
      metricas: [],
      diario: [],
      campanhas: [],
      criativos: [],
      aviso_reprocessamento: null,
    },
    funil: { etapas: [{ chave: "impressoes", rotulo: "Impressões", valor: 1000, taxa_da_anterior: null, ajuda: "" }] },
    instagram: null,
    linha_do_tempo: [{ data: "2026-10-10", texto: "Nova campanha", origem: "marco" }],
    entregas: [],
    ...over,
  };
}
