/**
 * Cálculos puros do relatório mensal (sem banco, sem relógio implícito): meses e janelas de
 * comparação, variação, montagem de Metric, metas com ritmo linear, funil e aviso de reprocessamento.
 * As consultas ficam em report.builder.ts.
 */
import type { Formato, MetaItem, Metric, Origem, Polaridade } from "./report.types.js";

export const REPORT_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Datas (strings AAAA-MM-DD / AAAA-MM; aritmética em UTC, sem fuso)
// ---------------------------------------------------------------------------
export function addDaysIso(d: string, n: number): string {
  const t = Date.parse(`${d}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function daysInMonthOf(mes: string): number {
  const [y, m] = mes.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function lastDayOf(mes: string): string {
  return `${mes}-${String(daysInMonthOf(mes)).padStart(2, "0")}`;
}

export function prevMonthOf(mes: string): string {
  const [y, m] = mes.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export function sameMonthLastYear(mes: string): string {
  return `${Number(mes.slice(0, 4)) - 1}-${mes.slice(5, 7)}`;
}

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** "novembro de 2026" */
export function rotuloMes(mes: string): string {
  return `${MESES[Number(mes.slice(5, 7)) - 1]} de ${mes.slice(0, 4)}`;
}

/** Só o nome do mês ("outubro") quando é do mesmo ano de `base`; senão "outubro de 2025". */
export function nomeMesRelativo(mes: string, base: string): string {
  return mes.slice(0, 4) === base.slice(0, 4) ? MESES[Number(mes.slice(5, 7)) - 1] : rotuloMes(mes);
}

// ---------------------------------------------------------------------------
// Janelas de comparação
// ---------------------------------------------------------------------------
export interface Janela {
  mes: string;
  inicio: string;
  fim: string; // inclusivo; fim < inicio = janela vazia
}
export interface Janelas {
  /** Mês ainda não terminou (há dias depois de `ate`). */
  parcial: boolean;
  /** Dias com dado na janela atual (0 = nenhum ainda). */
  dias: number;
  atual: Janela;
  anterior: Janela;
  ano_anterior: Janela;
}

export const janelaVazia = (j: Janela): boolean => j.fim < j.inicio;

/**
 * Janelas do mês `mes` com dados até `ate` (inclusive; AAAA-MM-DD). Mês fechado: os três meses inteiros.
 * Mês em andamento: 1..ate contra os MESMOS dias do mês anterior e do mesmo mês do ano anterior
 * (comparação justa; mesmo critério do boletim do orgânico).
 */
export function janelasDoMes(mes: string, ate: string): Janelas {
  const ini = `${mes}-01`;
  const ultimo = lastDayOf(mes);
  const fim = ate < ultimo ? ate : ultimo;
  const parcial = ate < ultimo;
  const dias = fim < ini ? 0 : Number(fim.slice(8, 10));
  const comp = (m: string): Janela => {
    if (!parcial) return { mes: m, inicio: `${m}-01`, fim: lastDayOf(m) };
    const d = Math.min(dias, daysInMonthOf(m));
    return { mes: m, inicio: `${m}-01`, fim: d === 0 ? addDaysIso(`${m}-01`, -1) : `${m}-${String(d).padStart(2, "0")}` };
  };
  return { parcial, dias, atual: { mes, inicio: ini, fim: dias === 0 ? addDaysIso(ini, -1) : fim }, anterior: comp(prevMonthOf(mes)), ano_anterior: comp(sameMonthLastYear(mes)) };
}

// ---------------------------------------------------------------------------
// Variação e Metric
// ---------------------------------------------------------------------------
export function round(v: number | null | undefined, digits = 2): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** Divisão segura: null se algum lado faltar ou o denominador for 0. */
export function div(num: number | null | undefined, den: number | null | undefined): number | null {
  if (num == null || den == null || !Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

/** Variação relativa em % ((valor − base) ÷ |base| × 100); null sem valor, sem base ou base 0. */
export function variacaoPct(valor: number | null | undefined, base: number | null | undefined): number | null {
  if (valor == null || base == null || !Number.isFinite(valor) || !Number.isFinite(base) || base === 0) return null;
  return ((valor - base) / Math.abs(base)) * 100;
}

/** A mudança foi para melhor? null quando não há variação ou a métrica é neutra. */
export function sentido(polaridade: Polaridade, variacao: number | null): "melhor" | "pior" | null {
  if (variacao == null || variacao === 0 || polaridade === "neutro") return null;
  const subiu = variacao > 0;
  return (polaridade === "maior_melhor") === subiu ? "melhor" : "pior";
}

const DIGITOS: Record<Formato, number> = { moeda: 2, numero: 0, pct: 2, decimal: 2 };

export interface MetricaInput {
  chave: string;
  rotulo: string;
  formato: Formato;
  polaridade: Polaridade;
  origem: Origem;
  ajuda: string;
  escopo?: Metric["escopo"];
  valor: number | null;
  anterior: number | null;
  ano_anterior: number | null;
}

export function metrica(i: MetricaInput): Metric {
  const d = DIGITOS[i.formato];
  return {
    chave: i.chave,
    rotulo: i.rotulo,
    valor: round(i.valor, d),
    formato: i.formato,
    polaridade: i.polaridade,
    anterior: round(i.anterior, d),
    ano_anterior: round(i.ano_anterior, d),
    ajuda: i.ajuda,
    origem: i.origem,
    escopo: i.escopo ?? "periodo",
  };
}

/** Soma que respeita "sem dado": null se todos forem null; senão soma só os conhecidos. */
export function somaOuNull(vals: Array<number | null | undefined>): number | null {
  let any = false;
  let s = 0;
  for (const v of vals) if (v != null && Number.isFinite(v)) { any = true; s += v; }
  return any ? s : null;
}

/** Soma só se TODOS forem conhecidos (ex.: seguidores de várias contas: faltando uma, o total engana). */
export function somaTodosOuNull(vals: Array<number | null | undefined>): number | null {
  if (vals.length === 0) return null;
  let s = 0;
  for (const v of vals) {
    if (v == null || !Number.isFinite(v)) return null;
    s += v;
  }
  return s;
}

// ---------------------------------------------------------------------------
// Metas
// ---------------------------------------------------------------------------
/**
 * atingir   = quanto mais, melhor (faturamento, resultados): ritmo linear no mês corrente.
 * teto      = não passar do alvo (custo por resultado): sem ritmo.
 * orcamento = gastar perto do alvo, nem muito abaixo nem acima (verba do mês): ritmo linear no mês corrente.
 */
export type MetaTipo = "atingir" | "teto" | "orcamento";

export interface MetaInput {
  rotulo: string;
  formato: Formato;
  tipo: MetaTipo;
  alvo: number;
  atual: number | null;
  parcial: boolean;
  /** Dias do mês já cobertos por `atual` (mês corrente). */
  diasDecorridos: number;
  diasNoMes: number;
}

export type MetaAvaliada = MetaItem & { tipo: MetaTipo };

/** Esperado até agora por ritmo linear: alvo × dias decorridos ÷ dias do mês. */
export function esperadoAteHoje(alvo: number, diasDecorridos: number, diasNoMes: number): number {
  const dim = Math.max(1, diasNoMes);
  const d = Math.min(dim, Math.max(0, diasDecorridos));
  return (alvo * d) / dim;
}

/**
 * Status da meta:
 * - atingir: atual ÷ referência (esperado até hoje no mês corrente; o alvo no mês fechado) ≥ 100% verde, ≥ 85% amarelo.
 * - teto: atual ≤ alvo verde, ≤ alvo + 15% amarelo.
 * - orcamento: atual ÷ referência entre 85% e 105% verde, entre 70% e 115% amarelo.
 * Sem valor atual: amarelo (não dá para afirmar nem que bateu nem que perdeu).
 */
export function avaliarMeta(i: MetaInput): MetaAvaliada {
  const esperado = i.parcial && i.tipo !== "teto" ? esperadoAteHoje(i.alvo, i.diasDecorridos, i.diasNoMes) : null;
  const ref = esperado ?? i.alvo;
  let status: MetaItem["status"] = "amarelo";
  if (i.atual != null && Number.isFinite(i.atual)) {
    if (i.tipo === "teto") {
      status = i.atual <= i.alvo ? "verde" : i.atual <= i.alvo * 1.15 ? "amarelo" : "vermelho";
    } else if (i.tipo === "atingir") {
      if (i.atual >= i.alvo || ref <= 0) status = "verde";
      else {
        const r = i.atual / ref;
        status = r >= 1 ? "verde" : r >= 0.85 ? "amarelo" : "vermelho";
      }
    } else if (ref <= 0) {
      status = i.atual <= 0 ? "verde" : "amarelo";
    } else {
      const r = i.atual / ref;
      status = r >= 0.85 && r <= 1.05 ? "verde" : r >= 0.7 && r <= 1.15 ? "amarelo" : "vermelho";
    }
  }
  const d = DIGITOS[i.formato];
  return {
    rotulo: i.rotulo,
    formato: i.formato,
    alvo: round(i.alvo, d)!,
    atual: round(i.atual, d),
    esperado_ate_hoje: round(esperado, d),
    status,
    tipo: i.tipo,
  };
}

// ---------------------------------------------------------------------------
// Funil
// ---------------------------------------------------------------------------
export interface EtapaInput { chave: string; rotulo: string; valor: number | null; ajuda: string }
export interface EtapaFunil extends EtapaInput { taxa_da_anterior: number | null }

/** Taxa de cada etapa sobre a anterior, em % (2 casas); null na primeira, sem valor ou anterior 0. */
export function montarFunil(etapas: EtapaInput[]): EtapaFunil[] {
  return etapas.map((e, i) => {
    const prev = i > 0 ? etapas[i - 1].valor : null;
    const t = i > 0 ? div(e.valor, prev) : null;
    return { ...e, taxa_da_anterior: t == null ? null : round(t * 100, 2) };
  });
}

// ---------------------------------------------------------------------------
// Aviso de reprocessamento da Meta (mesma regra de frontend/src/components/reports/reportModel.ts)
// ---------------------------------------------------------------------------
export const META_REPROCESS_DAYS = 28;
export const TRAFFIC_REPROCESS_NOTE =
  "Os números de tráfego dos últimos 28 dias ainda podem mudar: a Meta reprocessa o gasto e as conversões atribuídas por até 28 dias. Valores fechados só depois disso.";

/** O mês tem dias dentro dos últimos 28 dias (hoje = AAAA-MM-DD em BRT)? Mês em andamento: sempre true. */
export function trafficMayChange(mes: string, hoje: string): boolean {
  if (!DATE_RE.test(hoje)) return true;
  return lastDayOf(mes) >= addDaysIso(hoje, -(META_REPROCESS_DAYS - 1));
}

// ---------------------------------------------------------------------------
// Séries diárias
// ---------------------------------------------------------------------------
/** Todos os dias de [inicio, fim] (inclusivo). */
export function cadaDia(inicio: string, fim: string): string[] {
  const out: string[] = [];
  for (let d = inicio; d <= fim; d = addDaysIso(d, 1)) out.push(d);
  return out;
}

/** Série diária com os dias sem linha preenchidos com `vazio()`. */
export function preencherDias<T>(inicio: string, fim: string, linhas: Map<string, T>, vazio: (data: string) => T): T[] {
  return cadaDia(inicio, fim).map((d) => linhas.get(d) ?? vazio(d));
}

// ---------------------------------------------------------------------------
// Logo da capa: foto de perfil do Instagram
// ---------------------------------------------------------------------------
/** Folga mínima de validade da URL (o relatório pode ser aberto/impresso um pouco depois). */
export const LOGO_MARGEM_MS = 6 * 3_600_000;

/**
 * profile_picture_url da Meta só serve de logo enquanto a assinatura do CDN vale: o parâmetro `oe`
 * (hex, segundos Unix) marca a expiração. Sem `oe` legível, host fora do CDN da Meta, não https ou
 * vencendo em menos de LOGO_MARGEM_MS → null (a capa usa a inicial). O sync do perfil renova a URL.
 */
export function logoDoPerfil(url: string | null | undefined, agoraMs: number): string | null {
  if (!url || typeof url !== "string") return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || !(host.endsWith(".cdninstagram.com") || host.endsWith(".fbcdn.net"))) return null;
  const oe = u.searchParams.get("oe");
  if (!oe || !/^[0-9a-f]{1,12}$/i.test(oe)) return null;
  const expiraMs = parseInt(oe, 16) * 1000;
  return expiraMs - agoraMs >= LOGO_MARGEM_MS ? url : null;
}
