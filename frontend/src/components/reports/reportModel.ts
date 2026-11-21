/** Funções puras do relatório do mês: meses e CSV. */

import type { Formato, Metric, ReportPayload, SecaoKey } from './report.types';

export const BRT = 'America/Sao_Paulo';

export interface MonthOption {
  /** AAAA-MM */
  value: string;
  label: string;
  /** Recorte aceito pela API de tráfego: 'este_mes' (mês em andamento) ou 'mes:AAAA-MM'. */
  trafficPeriod: string;
}

/** Quantos meses o seletor oferece (o atual e os 11 anteriores). */
export const MONTHS_OFFERED = 12;

function currentMonthBRT(now: Date): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BRT, year: 'numeric', month: '2-digit' }).formatToParts(now);
  return { year: Number(parts.find((p) => p.type === 'year')?.value), month: Number(parts.find((p) => p.type === 'month')?.value) };
}

export function monthOptions(now: Date = new Date()): MonthOption[] {
  const { year, month } = currentMonthBRT(now);
  const fmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  return Array.from({ length: MONTHS_OFFERED }, (_, i) => {
    const d = new Date(Date.UTC(year, month - 1 - i, 15));
    const value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const name = fmt.format(d);
    return {
      value,
      label: (name.charAt(0).toLocaleUpperCase('pt-BR') + name.slice(1)) + (i === 0 ? ' (em andamento)' : ''),
      trafficPeriod: i === 0 ? 'este_mes' : `mes:${value}`,
    };
  });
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

/** Valor no formato da métrica, para o CSV (pt-BR; null = "sem dado"). */
export function fmtValor(v: number | null | undefined, formato: Formato): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'sem dado';
  switch (formato) {
    case 'moeda':
      return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    case 'pct':
      return `${v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
    case 'decimal':
      return v.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
    default:
      return v.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
  }
}

const SECAO_CSV: Record<SecaoKey | 'geral', string> = {
  geral: 'Comentário geral',
  resumo: 'Resumo',
  metas: 'Metas',
  vendas: 'Vendas',
  trafego: 'Tráfego pago',
  funil: 'Funil',
  instagram: 'Instagram',
  linha_do_tempo: 'Linha do tempo',
  entregas: 'Entregas',
};

/**
 * Linhas do CSV a partir do payload: uma por métrica/item, só das seções visíveis.
 * Colunas: Seção; Indicador; Valor; Mês anterior; Mesmo mês do ano anterior.
 */
export function payloadCsvRows(p: ReportPayload): Array<Array<unknown>> {
  const vis = new Set(p.secoes_visiveis);
  const rows: Array<Array<unknown>> = [];
  const metric = (secao: string, m: Metric) =>
    rows.push([secao, m.rotulo, fmtValor(m.valor, m.formato), fmtValor(m.anterior, m.formato), fmtValor(m.ano_anterior, m.formato)]);
  const note = (s: SecaoKey | 'geral') => {
    const t = p.notas[s]?.texto;
    if (t) rows.push([SECAO_CSV[s], 'Comentário da agência', t, '', '']);
  };

  note('geral');
  if (vis.has('resumo')) {
    p.resumo.metricas.forEach((m) => metric('Resumo', m));
    p.resumo.destaques.forEach((d) => rows.push(['Resumo', 'Destaque', d.texto, '', '']));
    note('resumo');
  }
  if (vis.has('metas')) {
    p.metas.itens.forEach((m) =>
      rows.push(['Metas', m.rotulo, `${fmtValor(m.atual, m.formato)} de ${fmtValor(m.alvo, m.formato)} (${m.status})`, '', '']),
    );
    note('metas');
  }
  if (vis.has('vendas') && p.vendas) {
    p.vendas.metricas.forEach((m) => metric('Vendas', m));
    p.vendas.top_produtos.forEach((t) => rows.push(['Vendas', `Produto: ${t.nome}`, `${fmtValor(t.valor, 'moeda')} (${t.pedidos} pedidos)`, '', '']));
    note('vendas');
  }
  if (vis.has('trafego') && p.trafego) {
    p.trafego.metricas.forEach((m) => metric('Tráfego pago', m));
    p.trafego.campanhas.forEach((c) =>
      rows.push(['Tráfego pago', `Campanha: ${c.nome}`, `${fmtValor(c.investimento, 'moeda')} · ${c.resultados} ${p.trafego?.tipo_resultado ?? 'resultados'}`, '', '']),
    );
    note('trafego');
  }
  if (vis.has('funil') && p.funil) {
    p.funil.etapas.forEach((e) =>
      rows.push(['Funil', e.rotulo, fmtValor(e.valor, 'numero') + (e.taxa_da_anterior === null ? '' : ` (${fmtValor(e.taxa_da_anterior, 'pct')} da etapa anterior)`), '', '']),
    );
    note('funil');
  }
  if (vis.has('instagram') && p.instagram) {
    p.instagram.contas.forEach((c) => {
      const last = c.seguidores_diario[c.seguidores_diario.length - 1];
      if (last) rows.push(['Instagram', `Seguidores @${c.username}`, fmtValor(last.seguidores, 'numero'), '', '']);
    });
    note('instagram');
  }
  if (vis.has('linha_do_tempo')) {
    p.linha_do_tempo.forEach((e) => rows.push(['Linha do tempo', e.data, e.texto, '', '']));
    note('linha_do_tempo');
  }
  if (vis.has('entregas')) {
    p.entregas.forEach((e) => rows.push(['Entregas', e.titulo, e.concluida_em.slice(0, 10), '', '']));
    note('entregas');
  }
  return rows;
}
