import { DASH, fmtCompact, fmtDec, fmtInt } from '../../organic/ui/format';
import type { Variacao } from '../../organic/organic.types';
import type { Metric, ResultadoInfo } from '../traffic.types';

const isNum = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Ratios coming from the API (CTR, conversão, pct_gasto, pct_dia_decorrido) are already
 * PERCENTAGES (1.23 = 1,23%), per B2's traffic.metrics.ts. Keep the conversion in this single place.
 */
export const RATIO_TO_PCT = 1;

/** 1.23 → "1,23%" */
export function fmtRatioPct(v: number | null | undefined, digits = 2): string {
  if (!isNum(v)) return DASH;
  return `${fmtDec(v * RATIO_TO_PCT, digits)}%`;
}

/** Contribution values are already percentages (sum = 100). */
export function fmtPctPlain(v: number | null | undefined, digits = 0): string {
  if (!isNum(v)) return DASH;
  return `${fmtDec(v, digits)}%`;
}

export function fmtRoas(v: number | null | undefined): string {
  if (!isNum(v)) return DASH;
  return `${fmtDec(v, 2)}×`;
}

export function fmtFreq(v: number | null | undefined): string {
  if (!isNum(v)) return DASH;
  return fmtDec(v, 2);
}

/** Results are counts (leads, mensagens, compras…). */
export function fmtCount(v: number | null | undefined): string {
  if (!isNum(v)) return DASH;
  return Math.abs(v) >= 100_000 ? fmtCompact(v) : fmtInt(v);
}

/** "1 lead" / "12 leads" / "— leads" */
export function fmtResultados(v: number | null | undefined, r: ResultadoInfo): string {
  const label = r.label.toLocaleLowerCase('pt-BR');
  if (!isNum(v)) return `${DASH} ${label}`;
  return `${fmtCount(v)} ${Math.round(v) === 1 ? r.label_singular : label}`;
}

/**
 * Metric → organic Variacao, so the organic VarTag/KpiCard can render it.
 * Rates (CTR, taxa de qualificação: `isRate`) vary in percentage points ("+0,1 p.p."), like the
 * Orgânico tab; a relative "+10%" next to "1,10%" reads as ten points (P1-15). Absolute values keep %.
 */
export function metricVar(m: Metric | null | undefined, isRate = false): Variacao | null {
  if (!m) return null;
  if (isRate) {
    if (!isNum(m.valor) || !isNum(m.anterior)) return null;
    return { tipo: 'pp', valor: (m.valor - m.anterior) * RATIO_TO_PCT };
  }
  if (!isNum(m.variacao_pct)) return null;
  return { tipo: 'pct', valor: m.variacao_pct };
}

/** Variation between two raw values in %, null when not computable. */
export function pctChange(atual: number | null | undefined, anterior: number | null | undefined): number | null {
  if (!isNum(atual) || !isNum(anterior) || anterior === 0) return null;
  return ((atual - anterior) / Math.abs(anterior)) * 100;
}

/** "CPL" stays; "Custo por compra" → "custo por compra" (for use mid-sentence). */
export function midSentence(label: string): string {
  return /^[A-ZÀ-Ú]{2,}/.test(label) ? label : label.charAt(0).toLocaleLowerCase('pt-BR') + label.slice(1);
}

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const MESES_LONGOS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** "2026-11" or "2026-11-01" → "nov/26" */
export function fmtMesCurto(mes: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(mes);
  if (!m) return mes;
  return `${MESES[Number(m[2]) - 1] ?? m[2]}/${m[1].slice(2)}`;
}

/** "2026-11" → "novembro de 2026" */
export function fmtMesLongo(mes: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(mes);
  if (!m) return mes;
  return `${MESES_LONGOS[Number(m[2]) - 1] ?? m[2]} de ${m[1]}`;
}

/** Inclusive number of days between two YYYY-MM-DD. */
export function daysBetween(inicio: string, fim: string): number {
  const a = Date.parse(`${inicio}T00:00:00Z`);
  const b = Date.parse(`${fim}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000) + 1;
}
