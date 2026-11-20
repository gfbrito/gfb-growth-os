import { useId, useState } from 'react';
import { fmtDateBR } from '../../organic/ui/format';
import { CHART_COLORS, ChartFrame, ChartLive, ChartTooltip, linearScale, niceTicks } from '../../organic/ui/charts';
import { fmtMoney, fmtMoneyCompact } from '../ui/api';
import type { ResultadoInfo } from '../traffic.types';
import { fmtCount, fmtResultados } from './fmt';

export interface SpendCostPoint {
  /** x-axis tick text ("11/11", "nov/26") */
  tick: string;
  /** full label for tooltip/table ("11/11/2026", "novembro de 2026") */
  label: string;
  investimento: number;
  resultados: number | null;
  custo: number | null;
  faixa: { min: number; max: number } | null;
  parcial: boolean;
  /** month absent from Meta's monthly history (no delivery recorded): drawn as a gap */
  semRegistro?: boolean;
}
export interface SpendCostMarker { index: number; num: number; texto: string; data: string }

const M = { left: 60, right: 12, top: 26 };
const H_COST = 132;
const GAP = 30;
const H_BARS = 104;
const H_AXIS = 22;
const HEIGHT = M.top + H_COST + GAP + H_BARS + H_AXIS;
const COLOR_BAR = CHART_COLORS.primaryStrong;
const COLOR_LINE = CHART_COLORS.negative;
const COLOR_BAND = 'rgba(230,159,0,0.34)';
const COLOR_BAND_EDGE = 'rgba(230,159,0,0.55)';
const COLOR_MARKER = '#CC79A7';

/**
 * Cost axis. With clamp=true the top is max(p90 of the costs, band max) × 1.15, so a few
 * outlier days do not flatten everything else; points above it are drawn at the edge with ▲.
 */
function costScale(pontos: SpendCostPoint[], showBand: boolean, clamp: boolean): { top: number; ticks: number[]; clamped: boolean } {
  const custos = pontos.map((q) => q.custo).filter((v): v is number => v !== null);
  const maxCusto = custos.length ? Math.max(...custos) : 0;
  const bandMaxes = showBand ? pontos.map((q) => q.faixa?.max).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)) : [];
  // The band can explode when there are few results: cap its influence on the scale (it is clipped, not hidden).
  const bandMax = bandMaxes.length && maxCusto > 0 ? Math.min(Math.max(...bandMaxes), maxCusto * 1.6) : 0;
  let target = Math.max(maxCusto, bandMax) * 1.08;
  if (clamp && custos.length >= 5) {
    const sorted = [...custos].sort((a, b) => a - b);
    const p90 = sorted[Math.min(sorted.length - 1, Math.ceil(0.9 * sorted.length) - 1)];
    const cap = Math.max(p90, bandMax) * 1.15;
    if (cap > 0 && cap < maxCusto) target = cap;
  }
  const ticks = niceTicks(0, target || 1, 4);
  const top = ticks[ticks.length - 1] ?? (target || 1);
  return { top, ticks, clamped: maxCusto > top };
}

function Plot(p: { pontos: SpendCostPoint[]; marcos: SpendCostMarker[]; width: number; r: ResultadoInfo; moeda: string; showBand: boolean; clamp: boolean; unidade: 'dia' | 'mês' }) {
  const { pontos, marcos, width, r, moeda } = p;
  const n = pontos.length;
  const clipId = useId().replace(/:/g, '');
  const [idx, setIdx] = useState<number | null>(null);
  const plotW = Math.max(10, width - M.left - M.right);
  const band = plotW / n;
  const xOf = (i: number) => M.left + band * (i + 0.5);

  // ---- cost panel (line + Poisson band) ----
  const custos = pontos.map((q) => q.custo).filter((v): v is number => v !== null);
  const hasCost = custos.length > 0;
  const scale = costScale(pontos, p.showBand, p.clamp);
  const costTicks = scale.ticks;
  const domainMax = scale.top;
  const cTop = M.top;
  const cBottom = M.top + H_COST;
  const yRaw = linearScale([0, domainMax], [cBottom, cTop]);
  /** Values above the axis top are drawn at the top edge (marked with ▲). */
  const yC = (v: number) => yRaw(Math.min(v, domainMax));
  const isOver = (v: number | null) => v !== null && v > domainMax;

  let solid = '';
  let dashed = '';
  const isolated: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = pontos[i];
    if (a.custo === null) continue;
    const prevOk = i > 0 && pontos[i - 1].custo !== null;
    const nextOk = i < n - 1 && pontos[i + 1].custo !== null;
    if (!prevOk && !nextOk) isolated.push(i);
    if (nextOk) {
      const b = pontos[i + 1];
      const seg = `M${xOf(i).toFixed(1)},${yC(a.custo).toFixed(1)}L${xOf(i + 1).toFixed(1)},${yC(b.custo as number).toFixed(1)}`;
      if (a.parcial || b.parcial) dashed += seg; else solid += seg;
    }
  }

  // band polygons over consecutive runs with a faixa
  const bandPaths: string[] = [];
  if (p.showBand) {
    let run: number[] = [];
    const flush = () => {
      if (run.length === 0) return;
      const pts = run.length === 1 ? [run[0], run[0]] : run;
      const half = run.length === 1 ? band * 0.3 : 0;
      const top = pts.map((i, k) => `${k === 0 ? 'M' : 'L'}${(xOf(i) + (run.length === 1 ? (k === 0 ? -half : half) : 0)).toFixed(1)},${yC(pontos[i].faixa!.max).toFixed(1)}`).join('');
      const bottom = [...pts].reverse().map((i, k) => `L${(xOf(i) + (run.length === 1 ? (k === 0 ? half : -half) : 0)).toFixed(1)},${yC(pontos[i].faixa!.min).toFixed(1)}`).join('');
      bandPaths.push(`${top}${bottom}Z`);
      run = [];
    };
    for (let i = 0; i < n; i++) {
      if (pontos[i].faixa) run.push(i); else flush();
    }
    flush();
  }

  // ---- spend panel (bars) ----
  const maxInv = Math.max(0, ...pontos.map((q) => q.investimento));
  const invTicks = niceTicks(0, maxInv || 1, 3);
  const invTop = invTicks[invTicks.length - 1] ?? (maxInv || 1);
  const barsTop = cBottom + GAP;
  const barsBottom = barsTop + H_BARS;
  const yB = linearScale([0, invTop], [barsBottom, barsTop]);
  const barW = Math.max(1, Math.min(22, band * 0.64));

  const tickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 58))));
  const dotR = band >= 10 ? 3 : 2;

  const pick = (clientX: number, rect: DOMRect) => {
    const x = clientX - rect.left - M.left;
    setIdx(Math.max(0, Math.min(n - 1, Math.floor(x / band))));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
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
  const selMarcos = idx !== null ? marcos.filter((m) => m.index === idx) : [];
  const describe = (q: SpendCostPoint, ms: SpendCostMarker[]) =>
    `${q.label}${q.parcial ? ' (parcial)' : ''}: investimento ${fmtMoney(q.investimento, moeda)}; ${fmtResultados(q.resultados, r)}; ${r.custo_label} ${q.custo === null ? 'sem valor' : fmtMoney(q.custo, moeda)}` +
    (q.faixa ? `; faixa de 7 dias de ${fmtMoney(q.faixa.min, moeda)} a ${fmtMoney(q.faixa.max, moeda)}` : '') +
    (ms.length ? `; marco: ${ms.map((m) => m.texto).join('; ')}` : '') + '.';

  return (
    <div style={{ position: 'relative' }}>
      <svg
        width={width}
        height={HEIGHT}
        tabIndex={0}
        aria-label={`Gráfico interativo: use as setas para navegar por ${p.unidade === 'dia' ? 'dia' : 'mês'}`}
        style={{ touchAction: 'pan-y' }}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setIdx(null); }}
        onKeyDown={onKey}
        onBlur={() => setIdx(null)}
      >
        <defs>
          <clipPath id={clipId}><rect x={M.left} y={cTop} width={plotW} height={H_COST} /></clipPath>
        </defs>

        {/* cost grid + axis */}
        <text x={M.left} y={12} fontSize={11} fill={CHART_COLORS.axis}>{r.custo_label} por {p.unidade}</text>
        {hasCost && costTicks.map((t) => (
          <g key={`c${t}`}>
            <line x1={M.left} x2={width - M.right} y1={yC(t)} y2={yC(t)} stroke={CHART_COLORS.grid} />
            <text x={M.left - 6} y={yC(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={CHART_COLORS.axis}>{fmtMoneyCompact(t, moeda)}</text>
          </g>
        ))}
        {!hasCost && (
          <text x={M.left + plotW / 2} y={cTop + H_COST / 2} textAnchor="middle" fontSize={12} fill={CHART_COLORS.axis}>
            Sem {r.label.toLocaleLowerCase('pt-BR')} no período: {r.custo_label} sem valor
          </text>
        )}
        <g clipPath={`url(#${clipId})`}>
          {bandPaths.map((d, i) => <path key={`band${i}`} d={d} fill={COLOR_BAND} stroke={COLOR_BAND_EDGE} strokeWidth={0.75} strokeLinejoin="round" />)}
          <path d={solid} fill="none" stroke={COLOR_LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <path d={dashed} fill="none" stroke={COLOR_LINE} strokeWidth={2} strokeDasharray="4 4" strokeLinecap="round" />
          {isolated.map((i) => <circle key={`iso${i}`} cx={xOf(i)} cy={yC(pontos[i].custo as number)} r={3} fill={COLOR_LINE} />)}
          {n <= 45 && pontos.map((q, i) => (q.custo === null || isOver(q.custo) ? null : (
            <circle key={`d${i}`} cx={xOf(i)} cy={yC(q.custo)} r={dotR} fill={q.parcial ? '#0F1524' : COLOR_LINE} stroke={COLOR_LINE} strokeWidth={q.parcial ? 1.5 : 0} />
          )))}
        </g>
        {pontos.map((q, i) => (isOver(q.custo) ? (
          <path
            key={`over${i}`}
            d={`M${xOf(i).toFixed(1)},${(cTop - 1).toFixed(1)}l-5,8h10z`}
            fill={COLOR_LINE}
            stroke="#0F1524"
            strokeWidth={1}
            pointerEvents="none"
          />
        ) : null))}

        {/* spend bars */}
        <text x={M.left} y={barsTop - 9} fontSize={11} fill={CHART_COLORS.axis}>Investimento por {p.unidade}</text>
        {invTicks.map((t) => (
          <g key={`b${t}`}>
            <line x1={M.left} x2={width - M.right} y1={yB(t)} y2={yB(t)} stroke={CHART_COLORS.grid} />
            <text x={M.left - 6} y={yB(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={CHART_COLORS.axis}>{fmtMoneyCompact(t, moeda)}</text>
          </g>
        ))}
        {pontos.map((q, i) => (q.investimento > 0 ? (
          <rect
            key={`bar${i}`}
            x={xOf(i) - barW / 2}
            y={yB(q.investimento)}
            width={barW}
            height={Math.max(1, barsBottom - yB(q.investimento))}
            fill={COLOR_BAR}
            opacity={q.parcial ? 0.45 : idx === null || idx === i ? 1 : 0.7}
            stroke={q.parcial ? CHART_COLORS.primary : 'none'}
            strokeDasharray={q.parcial ? '3 2' : undefined}
            rx={1.5}
          />
        ) : null))}
        <line x1={M.left} x2={width - M.right} y1={barsBottom} y2={barsBottom} stroke={CHART_COLORS.axis} />

        {/* markers */}
        {marcos.map((m) => (
          <g key={`m${m.num}`} pointerEvents="none">
            <line x1={xOf(m.index)} x2={xOf(m.index)} y1={cTop - 2} y2={barsBottom} stroke={COLOR_MARKER} strokeDasharray="3 3" strokeWidth={1.25} />
            <circle cx={xOf(m.index)} cy={cTop - 4} r={8} fill={COLOR_MARKER} />
            <text x={xOf(m.index)} y={cTop - 4} dy="0.34em" textAnchor="middle" fontSize={10} fontWeight={800} fill="#0B101A">{m.num}</text>
          </g>
        ))}

        {/* x axis */}
        {pontos.map((q, i) => ((i % tickEvery === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= tickEvery / 2) ? (
          <text key={`x${i}`} x={xOf(i)} y={HEIGHT - 6} textAnchor="middle" fontSize={11} fill={CHART_COLORS.axis}>{q.tick}</text>
        ) : null))}

        {/* hover */}
        {sel && idx !== null && (
          <g pointerEvents="none">
            <rect x={M.left + band * idx} y={cTop} width={band} height={barsBottom - cTop} fill="rgba(248,250,252,.05)" />
            <line x1={xOf(idx)} x2={xOf(idx)} y1={cTop} y2={barsBottom} stroke="rgba(248,250,252,.35)" strokeDasharray="2 3" />
            {sel.custo !== null && (
              <circle cx={xOf(idx)} cy={yC(sel.custo)} r={4.5} fill={COLOR_LINE} stroke="#0F1524" strokeWidth={2} />
            )}
          </g>
        )}
      </svg>
      <ChartLive text={sel ? describe(sel, selMarcos) : null} />
      <ChartTooltip x={idx !== null ? xOf(idx) : 0} y={sel && sel.custo !== null ? yC(sel.custo) : cTop + H_COST / 2} width={width} visible={!!sel}>
        {sel && (
          <div>
            <div style={{ fontWeight: 700 }}>{sel.label}{sel.parcial ? ' · parcial' : ''}</div>
            <div>Investimento: <b className="o-num">{sel.semRegistro ? 'sem gasto registrado' : fmtMoney(sel.investimento, moeda)}</b></div>
            <div>{r.label}: <b className="o-num">{fmtCount(sel.resultados)}</b></div>
            <div>{r.custo_label}: <b className="o-num">{sel.custo === null ? (sel.investimento > 0 ? `sem ${r.label.toLocaleLowerCase('pt-BR')}` : '—') : fmtMoney(sel.custo, moeda)}</b>{isOver(sel.custo) ? <span className="o-muted"> ▲ acima da escala</span> : null}</div>
            {sel.faixa && <div className="o-muted">Faixa de 7 dias: {fmtMoney(sel.faixa.min, moeda)} a {fmtMoney(sel.faixa.max, moeda)}</div>}
            {selMarcos.map((m) => <div key={m.num} style={{ color: COLOR_MARKER }}>Marco {m.num}: {m.texto}</div>)}
          </div>
        )}
      </ChartTooltip>
    </div>
  );
}

/** Bars = investimento, line = custo por resultado (+ Poisson band), numbered markers, partial day dimmed. */
export function SpendCostChart(p: {
  title: string; pontos: SpendCostPoint[]; marcos?: SpendCostMarker[]; r: ResultadoInfo; moeda: string;
  unidade: 'dia' | 'mês'; showBand?: boolean; clampCost?: boolean;
}) {
  const marcos = p.marcos ?? [];
  const showBand = p.showBand ?? true;
  const clamp = p.clampCost ?? true;
  const scale = costScale(p.pontos, showBand, clamp);
  const nAcima = scale.clamped ? p.pontos.filter((q) => q.custo !== null && q.custo > scale.top).length : 0;
  const notaEscala = nAcima > 0
    ? `O eixo do ${p.r.custo_label} vai até ${fmtMoney(scale.top, p.moeda)} para não achatar os outros ${p.unidade === 'dia' ? 'dias' : 'meses'}; ${nAcima} ${nAcima === 1 ? (p.unidade === 'dia' ? 'dia acima disso aparece' : 'mês acima disso aparece') : (p.unidade === 'dia' ? 'dias acima disso aparecem' : 'meses acima disso aparecem')} na borda de cima com ▲ (o valor real está na tabela e no detalhe).`
    : null;
  const { pontos, r, moeda } = p;
  const totalInv = pontos.reduce((s, q) => s + q.investimento, 0);
  const totalRes = pontos.reduce((s, q) => s + (q.resultados ?? 0), 0);
  const custos = pontos.filter((q) => q.custo !== null);
  const min = custos.length ? custos.reduce((a, b) => ((a.custo as number) <= (b.custo as number) ? a : b)) : null;
  const max = custos.length ? custos.reduce((a, b) => ((a.custo as number) >= (b.custo as number) ? a : b)) : null;
  const summary = `${pontos.length} ${p.unidade === 'dia' ? 'dias' : 'meses'}, de ${pontos[0]?.label} a ${pontos[pontos.length - 1]?.label}. ` +
    `Investimento somado ${fmtMoney(totalInv, moeda)}; ${fmtResultados(totalRes, r)}.` +
    (min && max ? ` ${r.custo_label} variou de ${fmtMoney(min.custo, moeda)} (${min.label}) a ${fmtMoney(max.custo, moeda)} (${max.label}).` : '') +
    (notaEscala ? ` ${notaEscala}` : '');
  const temParcial = pontos.some((q) => q.parcial);
  const temFaixa = showBand && pontos.some((q) => q.faixa);

  return (
    <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
      <ChartFrame
        title={p.title}
        summary={summary}
        height={HEIGHT}
        table={{
          columns: [p.unidade === 'dia' ? 'Dia' : 'Mês', 'Investimento', r.label, r.custo_label, ...(temFaixa ? ['Faixa de 7 dias'] : [])],
          rows: pontos.map((q) => [
            q.label + (q.parcial ? ' (parcial)' : ''),
            q.semRegistro ? 'sem gasto registrado' : fmtMoney(q.investimento, moeda),
            fmtCount(q.resultados),
            fmtMoney(q.custo, moeda) + (q.custo !== null && q.custo > scale.top ? ' ▲ acima do eixo' : ''),
            ...(temFaixa ? [q.faixa ? `${fmtMoney(q.faixa.min, moeda)} a ${fmtMoney(q.faixa.max, moeda)}` : '—'] : []),
          ]),
        }}
      >
        {(w) => <Plot pontos={pontos} marcos={marcos} width={w} r={r} moeda={moeda} showBand={showBand} clamp={clamp} unidade={p.unidade} />}
      </ChartFrame>
      {notaEscala && <p className="o-xs o-muted" style={{ margin: 0 }}>{notaEscala}</p>}
      <div className="o-legend">
        <span><span className="o-legend-swatch" style={{ background: COLOR_BAR }} aria-hidden="true" />Investimento</span>
        <span><span className="o-legend-swatch" style={{ background: COLOR_LINE, height: 3, verticalAlign: 3 }} aria-hidden="true" />{r.custo_label}</span>
        {temFaixa && <span><span className="o-legend-swatch" style={{ background: COLOR_BAND, border: `1px solid ${COLOR_BAND_EDGE}` }} aria-hidden="true" />Faixa esperada do {r.custo_label} de 7 dias (80%)</span>}
        {temParcial && <span><span className="o-legend-swatch" style={{ background: 'transparent', border: `1px dashed ${CHART_COLORS.primary}` }} aria-hidden="true" />{p.unidade === 'dia' ? 'Dia' : 'Mês'} em andamento (parcial)</span>}
        {marcos.length > 0 && <span><span className="t-marco-num" aria-hidden="true" style={{ width: 14, height: 14, fontSize: 'var(--fs-xs)' }}>1</span>Marco de mudança</span>}
      </div>
      {marcos.length > 0 && (
        <ol className="t-marcos" aria-label="Marcos no período">
          {marcos.map((m) => (
            <li key={m.num} style={{ display: 'flex', alignItems: 'flex-start' }}>
              <span className="t-marco-num" aria-hidden="true">{m.num}</span>
              <span><span className="o-num">{fmtDateBR(m.data)}</span> · {m.texto}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
