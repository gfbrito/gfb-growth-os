import { DASH } from '../../organic/ui/format';
import type { EntidadeLinha, MetricasLinha, ResultadoInfo } from '../traffic.types';
import { TIPS, fmtCount, fmtFreq, fmtRate, fmtRoas } from './common';

export type SortKey = 'nome' | 'investimento' | 'resultados' | 'custo' | 'ctr' | 'cpm' | 'frequencia' | 'cpc' | 'receita' | 'roas' | 'custo_qualificado' | 'taxa_qualificacao';
export type SortDir = 'asc' | 'desc';
export interface SortState { key: SortKey; dir: SortDir; }

export interface ColumnCtx {
  /** Result type shared by every row of the level, or null when campaigns mix types. */
  comum: ResultadoInfo | null;
  money: (v: number | null) => string;
}

export interface MetricColumn {
  key: Exclude<SortKey, 'nome'>;
  label: (c: ColumnCtx) => string;
  tip: (c: ColumnCtx) => string;
  /** Default direction on first click: the "better first" order. */
  firstDir: SortDir;
  get: (m: MetricasLinha) => number | null;
  fmt: (m: MetricasLinha, c: ColumnCtx, row: { resultado: ResultadoInfo } | null) => string;
  /** Small suffix under the value when types are mixed (e.g. "leads", "CPL"). */
  hint?: (row: { resultado: ResultadoInfo }, c: ColumnCtx) => string | null;
  revenue?: boolean;
  /** Funil de leads: só aparece quando alguma linha tem lead qualificado. */
  funil?: boolean;
}

export const METRIC_COLUMNS: MetricColumn[] = [
  {
    key: 'investimento', label: () => 'Investimento', tip: () => TIPS.investimento, firstDir: 'desc',
    get: (m) => m.investimento, fmt: (m, c) => c.money(m.investimento),
  },
  {
    key: 'resultados', label: (c) => c.comum ? c.comum.label : 'Resultados', tip: (c) => TIPS.resultados(c.comum), firstDir: 'desc',
    get: (m) => m.resultados, fmt: (m) => fmtCount(m.resultados),
    hint: (row, c) => (c.comum ? null : row.resultado.label.toLowerCase()),
  },
  {
    key: 'custo', label: (c) => c.comum ? c.comum.custo_label : 'Custo por resultado', tip: (c) => TIPS.custo(c.comum), firstDir: 'asc',
    get: (m) => m.custo, fmt: (m, c) => c.money(m.custo),
    hint: (row, c) => (c.comum ? null : row.resultado.custo_label),
  },
  { key: 'ctr', label: () => 'CTR', tip: () => TIPS.ctr, firstDir: 'desc', get: (m) => m.ctr, fmt: (m) => fmtRate(m.ctr) },
  { key: 'cpm', label: () => 'CPM', tip: () => TIPS.cpm, firstDir: 'asc', get: (m) => m.cpm, fmt: (m, c) => c.money(m.cpm) },
  { key: 'frequencia', label: () => 'Frequência', tip: () => TIPS.frequencia, firstDir: 'desc', get: (m) => m.frequencia, fmt: (m) => fmtFreq(m.frequencia) },
  { key: 'cpc', label: () => 'CPC', tip: () => TIPS.cpc, firstDir: 'asc', get: (m) => m.cpc, fmt: (m, c) => c.money(m.cpc) },
  {
    key: 'receita', label: () => 'Receita', tip: () => TIPS.receita, firstDir: 'desc', revenue: true,
    get: (m) => m.receita, fmt: (m, c) => (m.receita === null ? DASH : c.money(m.receita)),
  },
  { key: 'roas', label: () => 'ROAS', tip: () => TIPS.roas, firstDir: 'desc', revenue: true, get: (m) => m.roas, fmt: (m) => fmtRoas(m.roas) },
  {
    key: 'custo_qualificado', label: () => 'Custo por qualificado', tip: () => TIPS.custoQualificado, firstDir: 'asc', funil: true,
    get: (m) => m.custo_qualificado ?? null, fmt: (m, c) => (m.custo_qualificado == null ? DASH : c.money(m.custo_qualificado)),
  },
  {
    key: 'taxa_qualificacao', label: () => 'Taxa de qualificação', tip: () => TIPS.taxaQualificacao, firstDir: 'desc', funil: true,
    get: (m) => m.taxa_qualificacao ?? null, fmt: (m) => (m.taxa_qualificacao == null ? DASH : fmtRate(m.taxa_qualificacao)),
  },
];

export function visibleColumns(showRevenue: boolean, showFunil = false): MetricColumn[] {
  return METRIC_COLUMNS.filter((c) => (showRevenue || !c.revenue) && (showFunil || !c.funil));
}

/** Sorts a copy; nulls always last regardless of direction. */
export function sortLinhas(linhas: EntidadeLinha[], s: SortState): EntidadeLinha[] {
  const out = [...linhas];
  if (s.key === 'nome') {
    out.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base', numeric: true }) * (s.dir === 'asc' ? 1 : -1));
    return out;
  }
  const col = METRIC_COLUMNS.find((c) => c.key === s.key);
  if (!col) return out;
  out.sort((a, b) => {
    const va = col.get(a.metricas);
    const vb = col.get(b.metricas);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    return s.dir === 'asc' ? va - vb : vb - va;
  });
  return out;
}

export function sameTipo(linhas: Array<{ resultado: ResultadoInfo }>): ResultadoInfo | null {
  if (linhas.length === 0) return null;
  const t = linhas[0].resultado.tipo;
  return linhas.every((l) => l.resultado.tipo === t) ? linhas[0].resultado : null;
}

export const CHILD_NIVEL: Record<EntidadeLinha['nivel'], 'conjunto' | 'anuncio' | null> = {
  campanha: 'conjunto', conjunto: 'anuncio', anuncio: null,
};

export const NIVEL_LABEL: Record<EntidadeLinha['nivel'], { um: string; varios: string }> = {
  campanha: { um: 'campanha', varios: 'campanhas' },
  conjunto: { um: 'conjunto', varios: 'conjuntos' },
  anuncio: { um: 'anúncio', varios: 'anúncios' },
};
