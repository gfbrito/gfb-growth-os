/** Funções puras do relatório do mês: meses, filtro de tarefas e CSV. */

export const BRT = 'America/Sao_Paulo';

export interface MonthOption {
  /** AAAA-MM */
  value: string;
  label: string;
  /** Chave de período aceita pela API de tráfego (só mês atual e mês passado existem lá). */
  trafficPeriod: 'este_mes' | 'mes_passado';
}

function currentMonthBRT(now: Date): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BRT, year: 'numeric', month: '2-digit' }).formatToParts(now);
  return { year: Number(parts.find((p) => p.type === 'year')?.value), month: Number(parts.find((p) => p.type === 'month')?.value) };
}

export function monthOptions(now: Date = new Date()): MonthOption[] {
  const { year, month } = currentMonthBRT(now);
  const fmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  return [0, 1].map((i) => {
    const d = new Date(Date.UTC(year, month - 1 - i, 15));
    const value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const name = fmt.format(d);
    return {
      value,
      label: (name.charAt(0).toLocaleUpperCase('pt-BR') + name.slice(1)) + (i === 0 ? ' (em andamento)' : ''),
      trafficPeriod: i === 0 ? 'este_mes' : 'mes_passado',
    };
  });
}

/** AAAA-MM (Brasília) de um instante ISO. */
export function monthOfIso(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return null;
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: BRT, year: 'numeric', month: '2-digit' }).formatToParts(t);
  return `${p.find((x) => x.type === 'year')?.value}-${p.find((x) => x.type === 'month')?.value}`;
}

export interface DeliveredTask {
  id: string;
  title: string;
  area: string | null;
  completedAt: string;
}

/** Tarefas concluídas (DONE) cuja conclusão caiu no mês, da mais recente para a mais antiga. */
export function tasksDeliveredInMonth(tasks: Array<Record<string, any>>, month: string): DeliveredTask[] {
  return tasks
    .filter((t) => t.status === 'DONE' && monthOfIso(t.completedAt) === month)
    .map((t) => ({ id: String(t.id), title: String(t.title ?? ''), area: t.area ?? null, completedAt: String(t.completedAt) }))
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt));
}

/** Campo de CSV (separador ;): neutraliza fórmula e escapa aspas. */
export function csvCell(v: unknown): string {
  let t = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
}

export function buildCsv(rows: Array<Array<unknown>>): string {
  // BOM para o Excel abrir em UTF-8
  return '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
}
