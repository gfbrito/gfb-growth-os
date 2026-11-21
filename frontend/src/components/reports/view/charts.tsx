/**
 * Gráficos SVG do relatório. Reaproveita a infraestrutura acessível do orgânico
 * (ChartFrame com tabela "Ver dados", ChartTooltip, ChartLive, escalas) e o gráfico
 * diário do tráfego (SpendCostChart: barras de investimento + linha de custo por resultado).
 * Sem dependências novas.
 */
import { useState } from 'react';
import { ChartFrame, ChartLive, ChartTooltip, linearScale, niceTicks } from '../../organic/ui/charts';
import { SpendCostChart, type SpendCostMarker, type SpendCostPoint } from '../../traffic/features/SpendCostChart';
import type { ResultadoInfo, ResultType } from '../../traffic/traffic.types';
import type { Formato, ReportData } from '../report.types';
import { fmtCompacto, fmtData, fmtDiaMes, fmtValor, isNum } from './format';

export interface PontoSerie {
  data: string; // AAAA-MM-DD
  valor: number | null;
  /** linha extra no detalhe/tabela, ex.: "3 pedidos" */
  extra?: string;
}

const M = { left: 64, right: 12, top: 14, bottom: 24 };

/**
 * Série diária simples (barras ou linha) com navegação por teclado (setas, Home, End, Esc),
 * toque/ponteiro e tabela de dados. Cores vêm de classes CSS (rv-series-*) para a impressão clara.
 */
export function SerieDiaria(p: {
  titulo: string;
  resumo: string;
  pontos: PontoSerie[];
  formato: Formato;
  tipo: 'barras' | 'linha';
  rotuloValor: string;
  rotuloExtra?: string;
  altura?: number;
}) {
  const altura = p.altura ?? 180;
  return (
    <ChartFrame
      title={p.titulo}
      summary={p.resumo}
      height={altura}
      table={{
        columns: ['Dia', p.rotuloValor, ...(p.rotuloExtra ? [p.rotuloExtra] : [])],
        rows: p.pontos.map((q) => [fmtData(q.data), fmtValor(q.valor, p.formato), ...(p.rotuloExtra ? [q.extra ?? '—'] : [])]),
      }}
    >
      {(w) => <SeriePlot {...p} width={w} altura={altura} />}
    </ChartFrame>
  );
}

function SeriePlot(p: { pontos: PontoSerie[]; formato: Formato; tipo: 'barras' | 'linha'; rotuloValor: string; width: number; altura: number }) {
  const { pontos, width, altura } = p;
  const n = pontos.length;
  const [idx, setIdx] = useState<number | null>(null);
  const plotW = Math.max(10, width - M.left - M.right);
  const band = plotW / Math.max(1, n);
  const xOf = (i: number) => M.left + band * (i + 0.5);
  const vals = pontos.map((q) => q.valor).filter(isNum);
  let lo = 0;
  let hi = vals.length ? Math.max(...vals) : 1;
  if (p.tipo === 'linha' && vals.length) {
    // seguidores: eixo não começa no zero (senão a curva vira uma reta); aviso fica no resumo do bloco
    const mn = Math.min(...vals);
    const pad = hi - mn > 0 ? (hi - mn) * 0.1 : Math.max(1, Math.abs(hi) * 0.01);
    lo = mn - pad;
    hi = hi + pad;
  }
  const ticks = niceTicks(lo, hi || 1, 4).filter((t) => t >= lo && t <= (hi || 1) * 1.0001);
  const top = p.tipo === 'barras' ? (niceTicks(0, hi || 1, 4).slice(-1)[0] ?? (hi || 1)) : hi;
  const yTicks = p.tipo === 'barras' ? niceTicks(0, hi || 1, 4) : ticks;
  const y = linearScale([lo, top], [altura - M.bottom, M.top]);
  const barW = Math.max(1, Math.min(18, band * 0.66));
  const tickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 56))));

  let path = '';
  pontos.forEach((q, i) => {
    if (!isNum(q.valor)) return;
    const prev = i > 0 && isNum(pontos[i - 1].valor);
    path += `${prev ? 'L' : 'M'}${xOf(i).toFixed(1)},${y(q.valor).toFixed(1)}`;
  });

  const pick = (clientX: number, rect: DOMRect) => {
    const i = Math.floor((clientX - rect.left - M.left) / band);
    setIdx(Math.max(0, Math.min(n - 1, i)));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      setIdx((cur) => {
        if (e.key === 'Home') return 0;
        if (e.key === 'End') return n - 1;
        const c = cur ?? (e.key === 'ArrowLeft' ? n : -1);
        return Math.max(0, Math.min(n - 1, c + (e.key === 'ArrowRight' ? 1 : -1)));
      });
    } else if (e.key === 'Escape') setIdx(null);
  };
  const sel = idx !== null ? pontos[idx] : null;

  return (
    <div style={{ position: 'relative' }}>
      <svg
        className="rv-svg"
        width={width}
        height={altura}
        viewBox={`0 0 ${width} ${altura}`}
        tabIndex={0}
        aria-label="Gráfico interativo: use as setas para navegar pelos dias"
        style={{ touchAction: 'pan-y' }}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setIdx(null); }}
        onKeyDown={onKey}
        onBlur={() => setIdx(null)}
      >
        {yTicks.map((t) => (
          <g key={t}>
            <line className="rv-grid" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
            <text className="rv-axis" x={M.left - 6} y={y(t)} dy="0.32em" textAnchor="end">{fmtCompacto(t, p.formato)}</text>
          </g>
        ))}
        {p.tipo === 'barras'
          ? pontos.map((q, i) => (isNum(q.valor) && q.valor > 0 ? (
            <rect key={i} className={idx === i ? 'rv-series-bar is-sel' : 'rv-series-bar'} x={xOf(i) - barW / 2} y={y(q.valor)} width={barW} height={Math.max(1, y(0) - y(q.valor))} rx={2} />
          ) : null))
          : (
            <>
              <path className="rv-series-line" d={path} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {pontos.map((q, i) => (isNum(q.valor) && (n <= 31 || idx === i) ? (
                <circle key={i} className="rv-series-dot" cx={xOf(i)} cy={y(q.valor)} r={idx === i ? 4.5 : 2.5} />
              ) : null))}
            </>
          )}
        {pontos.map((q, i) => ((i % tickEvery === 0 && n - 1 - i >= tickEvery / 2) || i === n - 1 ? (
          <text key={`x${i}`} className="rv-axis" x={xOf(i)} y={altura - 6} textAnchor="middle">{fmtDiaMes(q.data)}</text>
        ) : null))}
        {idx !== null && <line className="rv-cursor" x1={xOf(idx)} x2={xOf(idx)} y1={M.top} y2={altura - M.bottom} pointerEvents="none" />}
      </svg>
      <ChartLive text={sel ? `${fmtData(sel.data)}: ${p.rotuloValor} ${fmtValor(sel.valor, p.formato)}${sel.extra ? `, ${sel.extra}` : ''}.` : null} />
      <ChartTooltip x={idx !== null ? xOf(idx) : 0} y={sel && isNum(sel.valor) ? y(sel.valor) : M.top} width={width} visible={!!sel}>
        {sel && (
          <div>
            <div style={{ fontWeight: 700 }}>{fmtData(sel.data)}</div>
            <div>{p.rotuloValor}: <b className="o-num">{fmtValor(sel.valor, p.formato)}</b></div>
            {sel.extra && <div className="o-muted">{sel.extra}</div>}
          </div>
        )}
      </ChartTooltip>
    </div>
  );
}

const TIPOS: Record<string, { tipo: ResultType; singular: string; custo: string }> = {
  leads: { tipo: 'leads', singular: 'lead', custo: 'Custo por lead' },
  conversas: { tipo: 'mensagens', singular: 'conversa', custo: 'Custo por conversa' },
  mensagens: { tipo: 'mensagens', singular: 'mensagem', custo: 'Custo por mensagem' },
  compras: { tipo: 'compras', singular: 'compra', custo: 'Custo por compra' },
  cadastros: { tipo: 'cadastros', singular: 'cadastro', custo: 'Custo por cadastro' },
  cliques: { tipo: 'cliques', singular: 'clique', custo: 'Custo por clique' },
  alcance: { tipo: 'alcance', singular: 'pessoa alcançada', custo: 'Custo por mil pessoas' },
};

/** Monta o ResultadoInfo que o SpendCostChart espera a partir do rótulo livre do contrato ("Leads"). */
export function resultadoInfo(tipoResultado: string): ResultadoInfo {
  const key = tipoResultado.trim().toLocaleLowerCase('pt-BR');
  const t = TIPOS[key];
  const label = tipoResultado.trim() || 'Resultados';
  return {
    tipo: t?.tipo ?? 'leads',
    label,
    label_singular: t?.singular ?? 'resultado',
    custo_label: t?.custo ?? 'Custo por resultado',
    auto: false,
    motivo: '',
  };
}

/** Gráfico diário do tráfego: reaproveita o SpendCostChart do painel de tráfego, com os marcos do mês numerados. */
export function GraficoTrafego(p: { trafego: NonNullable<ReportData['trafego']>; marcos?: ReportData['linha_do_tempo'] }) {
  const { trafego } = p;
  const r = resultadoInfo(trafego.tipo_resultado);
  const pontos: SpendCostPoint[] = trafego.diario.map((d) => ({
    tick: fmtDiaMes(d.data),
    label: fmtData(d.data),
    investimento: d.investimento,
    resultados: d.resultados,
    custo: d.resultados > 0 ? d.investimento / d.resultados : null,
    faixa: null,
    parcial: false,
  }));
  if (pontos.length === 0 || !trafego.diario.some((d) => d.investimento > 0)) {
    return <p className="rv-empty">Sem investimento registrado no mês.</p>;
  }
  if (pontos.length < 2) {
    const d = trafego.diario[0];
    return <p className="rv-empty">Só um dia com dados ({fmtData(d.data)}): investimento {fmtValor(d.investimento, 'moeda')}, {r.label.toLocaleLowerCase('pt-BR')}: {fmtValor(d.resultados, 'numero')}.</p>;
  }
  const idx = new Map(trafego.diario.map((d, i) => [d.data, i]));
  const marcos: SpendCostMarker[] = (p.marcos ?? [])
    .filter((m) => m.origem === 'marco' && idx.has(m.data.slice(0, 10)))
    .sort((a, b) => a.data.localeCompare(b.data))
    .map((m, i) => ({ index: idx.get(m.data.slice(0, 10)) as number, num: i + 1, texto: m.texto, data: m.data.slice(0, 10) }));
  return (
    <SpendCostChart
      title={`Investimento e ${r.custo_label.toLocaleLowerCase('pt-BR')} por dia`}
      pontos={pontos}
      marcos={marcos}
      r={r}
      moeda="BRL"
      unidade="dia"
      showBand={false}
    />
  );
}
