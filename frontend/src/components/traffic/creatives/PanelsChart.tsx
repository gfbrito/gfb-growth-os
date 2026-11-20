import { useState } from 'react';
import { CHART_COLORS, ChartFrame, ChartLive, ChartTooltip, linearScale, niceTicks } from '../../organic/ui/charts';
import { DASH, fmtDateBR, fmtDayMonth } from '../../organic/ui/format';

/**
 * Small-multiples time chart: N stacked panels sharing the x axis (one day per band).
 * Avoids dual y-axes: each panel has its own scale. Keyboard (←/→/Home/End/Esc),
 * pointer tooltip, polite live text and a "Ver dados" table (via ChartFrame).
 */
export interface Panel {
  label: string;
  kind: 'bar' | 'line';
  color: string;
  values: Array<number | null>;
  fmt: (v: number | null) => string;
  /** Short tick formatter for the y axis. */
  tick?: (v: number) => string;
  height?: number;
}

const M = { left: 60, right: 12 };
const TITLE_H = 18;
const GAP = 14;
const AXIS_H = 22;
const DEFAULT_H = 96;

function layout(panels: Panel[]) {
  let y = 4;
  const out = panels.map((p) => {
    const top = y + TITLE_H;
    const h = p.height ?? DEFAULT_H;
    y = top + h + GAP;
    return { top, h };
  });
  return { boxes: out, height: y - GAP + AXIS_H };
}

function Chart(p: { dias: string[]; parcial: boolean[]; panels: Panel[]; width: number; describe: (i: number) => string }) {
  const { dias, panels, width } = p;
  const n = dias.length;
  const [idx, setIdx] = useState<number | null>(null);
  const { boxes, height } = layout(panels);
  const plotW = Math.max(10, width - M.left - M.right);
  const band = plotW / Math.max(1, n);
  const xOf = (i: number) => M.left + band * (i + 0.5);
  const barW = Math.max(1, Math.min(18, band * 0.66));
  const tickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 60))));

  const scales = panels.map((pn, k) => {
    const vals = pn.values.filter((v): v is number => v !== null && Number.isFinite(v));
    const max = vals.length ? Math.max(...vals) : 0;
    const min = pn.kind === 'bar' ? 0 : (vals.length ? Math.min(...vals) : 0);
    const lo = pn.kind === 'bar' ? 0 : Math.max(0, min - (max - min) * 0.1);
    const hiRaw = max === lo ? (max === 0 ? 1 : max * 1.1) : max;
    const ticks = niceTicks(lo, hiRaw, 3);
    const hi = ticks.length ? Math.max(hiRaw, ticks[ticks.length - 1]) : hiRaw;
    const lo2 = ticks.length ? Math.min(lo, ticks[0]) : lo;
    const { top, h } = boxes[k];
    return { y: linearScale([lo2, hi], [top + h, top]), ticks: ticks.filter((t) => t >= lo2 && t <= hi), has: vals.length > 0 };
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

  const lastBox = boxes[boxes.length - 1];
  const bottom = lastBox.top + lastBox.h;

  return (
    <div style={{ position: 'relative' }}>
      <svg
        width={width}
        height={height}
        role="img"
        tabIndex={0}
        aria-label="Gráfico interativo: use as setas para navegar pelos dias"
        style={{ touchAction: 'pan-y', display: 'block' }}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setIdx(null); }}
        onKeyDown={onKey}
        onBlur={() => setIdx(null)}
      >
        {panels.map((pn, k) => {
          const sc = scales[k];
          const { top, h } = boxes[k];
          let path = '';
          const isolated: number[] = [];
          if (pn.kind === 'line') {
            for (let i = 0; i < n; i++) {
              const v = pn.values[i];
              if (v === null) continue;
              const prevOk = i > 0 && pn.values[i - 1] !== null;
              const nextOk = i < n - 1 && pn.values[i + 1] !== null;
              path += `${prevOk ? 'L' : 'M'}${xOf(i).toFixed(1)},${sc.y(v).toFixed(1)}`;
              if (!prevOk && !nextOk) isolated.push(i);
            }
          }
          return (
            <g key={k}>
              <text x={M.left} y={top - 6} fontSize={11} fill={CHART_COLORS.axis}>{pn.label}</text>
              {sc.ticks.map((t) => (
                <g key={t}>
                  <line x1={M.left} x2={width - M.right} y1={sc.y(t)} y2={sc.y(t)} stroke={CHART_COLORS.grid} />
                  <text x={M.left - 6} y={sc.y(t)} dy="0.32em" textAnchor="end" fontSize={10} fill={CHART_COLORS.axis}>{(pn.tick ?? pn.fmt)(t)}</text>
                </g>
              ))}
              {!sc.has && <text x={M.left + plotW / 2} y={top + h / 2} textAnchor="middle" fontSize={12} fill={CHART_COLORS.axis}>Sem dado no período</text>}
              {pn.kind === 'bar' && pn.values.map((v, i) => (v === null || v <= 0 ? null : (
                <rect key={i} x={xOf(i) - barW / 2} y={sc.y(v)} width={barW} height={Math.max(1, top + h - sc.y(v))} fill={pn.color} opacity={p.parcial[i] ? 0.45 : idx === null || idx === i ? 1 : 0.75} rx={1.5} />
              )))}
              {pn.kind === 'line' && (
                <>
                  <path d={path} fill="none" stroke={pn.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                  {(n <= 45 ? pn.values.map((_, i) => i) : isolated).map((i) => (pn.values[i] === null ? null : (
                    <circle key={i} cx={xOf(i)} cy={sc.y(pn.values[i] as number)} r={idx === i ? 4.5 : 2.5} fill={pn.color} stroke="#0F1524" strokeWidth={1} opacity={p.parcial[i] ? 0.5 : 1} />
                  )))}
                </>
              )}
              <line x1={M.left} x2={width - M.right} y1={top + h} y2={top + h} stroke={CHART_COLORS.axis} strokeOpacity={0.4} />
            </g>
          );
        })}
        {dias.map((d, i) => ((i % tickEvery === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= tickEvery / 2) ? (
          <text key={d} x={xOf(i)} y={height - 6} textAnchor="middle" fontSize={11} fill={CHART_COLORS.axis}>{fmtDayMonth(d)}</text>
        ) : null))}
        {idx !== null && (
          <line pointerEvents="none" x1={xOf(idx)} x2={xOf(idx)} y1={boxes[0].top} y2={bottom} stroke="rgba(248,250,252,.35)" strokeDasharray="2 3" />
        )}
      </svg>
      <ChartLive text={idx !== null ? p.describe(idx) : null} />
      <ChartTooltip x={idx !== null ? xOf(idx) : 0} y={boxes[0].top + 10} width={width} visible={idx !== null}>
        {idx !== null && (
          <div>
            <div style={{ fontWeight: 700 }}>{fmtDateBR(dias[idx])}{p.parcial[idx] ? ' · parcial' : ''}</div>
            {panels.map((pn) => (
              <div key={pn.label}>
                <span aria-hidden="true" style={{ display: 'inline-block', width: 8, height: 8, borderRadius: pn.kind === 'line' ? '50%' : 2, background: pn.color, marginRight: 6 }} />
                {pn.label}: <b className="o-num">{pn.fmt(pn.values[idx])}</b>
              </div>
            ))}
          </div>
        )}
      </ChartTooltip>
    </div>
  );
}

export function PanelsChart(p: {
  title: string; summary: string; dias: string[]; parcial?: boolean[]; panels: Panel[];
  extraColumns?: Array<{ label: string; values: string[] }>;
}) {
  const parcial = p.parcial ?? p.dias.map(() => false);
  const { height } = layout(p.panels);
  const describe = (i: number) =>
    `${fmtDateBR(p.dias[i])}${parcial[i] ? ' (parcial)' : ''}: ${p.panels.map((pn) => `${pn.label} ${pn.fmt(pn.values[i])}`).join('; ')}.`;
  const extra = p.extraColumns ?? [];
  return (
    <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
      <ChartFrame
        title={p.title}
        summary={p.summary}
        height={height}
        table={{
          columns: ['Data', ...p.panels.map((pn) => pn.label), ...extra.map((e) => e.label)],
          rows: p.dias.map((d, i) => [
            fmtDateBR(d) + (parcial[i] ? ' (parcial)' : ''),
            ...p.panels.map((pn) => pn.fmt(pn.values[i]) || DASH),
            ...extra.map((e) => e.values[i] ?? DASH),
          ]),
        }}
      >
        {(w) => <Chart dias={p.dias} parcial={parcial} panels={p.panels} width={w} describe={describe} />}
      </ChartFrame>
      <div className="o-legend">
        {p.panels.map((pn) => (
          <span key={pn.label}>
            {pn.kind === 'bar'
              ? <span className="o-legend-swatch" style={{ background: pn.color }} aria-hidden="true" />
              : <span className="o-legend-swatch" style={{ background: pn.color, height: 3, verticalAlign: 3 }} aria-hidden="true" />}
            {pn.label}
          </span>
        ))}
        {parcial.some(Boolean) && <span className="o-xs o-muted">Dia parcial (hoje) aparece mais claro.</span>}
      </div>
    </div>
  );
}
