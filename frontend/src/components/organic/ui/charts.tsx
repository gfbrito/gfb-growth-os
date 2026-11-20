import { useLayoutEffect, useRef, useState } from 'react';
import type { FormatoKey } from '../organic.types';

/** Okabe-Ito based, colorblind-safe on the dark card background. */
export const CHART_COLORS: {
  primary: '#56B4E9'; primaryStrong: '#0072B2'; negative: '#E69F00'; critical: '#D55E00'; tertiary: '#009E73';
  neutral: '#94A3B8'; grid: 'rgba(255,255,255,0.06)'; axis: '#94A3B8'; text: '#CBD5E1';
} = {
  primary: '#56B4E9', primaryStrong: '#0072B2', negative: '#E69F00', critical: '#D55E00', tertiary: '#009E73',
  neutral: '#94A3B8', grid: 'rgba(255,255,255,0.06)', axis: '#94A3B8', text: '#CBD5E1',
};

export const FORMAT_COLORS: Record<FormatoKey, string> = {
  REELS: '#56B4E9', CAROUSEL: '#E69F00', IMAGE: '#009E73', FEED_VIDEO: '#CC79A7', STORY: '#94A3B8',
};

/** Measures an element's content width with ResizeObserver. */
export function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      setWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

export function linearScale(domain: [number, number], range: [number, number]): (v: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;
  if (span === 0 || !Number.isFinite(span)) {
    const mid = (r0 + r1) / 2;
    return () => mid;
  }
  return (v: number) => r0 + ((v - d0) / span) * (r1 - r0);
}

function niceStep(rough: number): number {
  const exp = Math.floor(Math.log10(rough));
  const base = Math.pow(10, exp);
  const f = rough / base;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nf * base;
}

/** "Nice" round tick values covering [min, max]. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min > max) [min, max] = [max, min];
  if (min === max) {
    if (min === 0) return [0, 1];
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const step = niceStep((max - min) / Math.max(1, count - 1));
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  const nSteps = Math.round((end - start) / step);
  for (let i = 0; i <= nSteps && i <= 50; i++) {
    ticks.push(Number.parseFloat((start + i * step).toPrecision(12)));
  }
  return ticks;
}

/**
 * Accessible chart wrapper: measured width, <div role="group" aria-label="{title}. {summary}">
 * (group, not img, so interactive children stay reachable), an optional polite live
 * line (`liveText`) announcing the selected point, and a <details> "Ver dados" table.
 */
export function ChartFrame(p: {
  title: string; summary: string; height: number;
  table?: { columns: string[]; rows: Array<Array<string>> };
  children: (width: number) => React.ReactNode;
  /** Text announced (aria-live=polite) when the user selects a point; null/'' = nothing selected. */
  liveText?: string | null;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  return (
    <div className="o-chart-frame">
      <div ref={ref} className="o-chart" role="group" aria-label={`${p.title}. ${p.summary}`} style={{ minHeight: p.height }}>
        {width > 0 ? p.children(width) : null}
      </div>
      {p.liveText !== undefined && <ChartLive text={p.liveText} />}
      {p.table && p.table.rows.length > 0 && (
        <details className="o-chart-data">
          <summary>Ver dados</summary>
          <div className="o-table-wrap" role="region" aria-label={`Dados: ${p.title}`} tabIndex={0}>
            <table className="o-table">
              <caption className="o-sr-only">{p.title}</caption>
              <thead>
                <tr>{p.table.columns.map((c, i) => <th key={i} scope="col" className={i > 0 ? 'o-r' : undefined}>{c}</th>)}</tr>
              </thead>
              <tbody>
                {p.table.rows.map((r, i) => (
                  <tr key={i}>
                    {r.map((c, j) => (j === 0
                      ? <th key={j} scope="row" style={{ textTransform: 'none', letterSpacing: 'normal', fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--o-text)' }}>{c}</th>
                      : <td key={j} className="o-r">{c}</td>))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

/** Visually hidden polite live region announcing the selected chart point. Usable inside chart children. */
export function ChartLive(p: { text: string | null | undefined }) {
  return <div className="o-sr-only" aria-live="polite" aria-atomic="true">{p.text ?? ''}</div>;
}

/**
 * Tooltip positioned inside the chart container (x,y in container px). On narrow
 * containers (< 480 px) it renders statically below the chart so it never covers marks.
 */
export function ChartTooltip(p: { x: number; y: number; width: number; children: React.ReactNode; visible: boolean }): React.JSX.Element | null {
  const tipRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 200, h: 60 });
  const narrow = p.width < 480;
  useLayoutEffect(() => {
    if (!p.visible || narrow || !tipRef.current) return;
    const r = tipRef.current.getBoundingClientRect();
    setSize((s) => (Math.abs(s.w - r.width) < 1 && Math.abs(s.h - r.height) < 1 ? s : { w: r.width, h: r.height }));
  });
  if (!p.visible) return null;
  if (narrow) {
    return <div className="o-chart-tip o-chart-tip--below">{p.children}</div>;
  }
  const gap = 12;
  let left = p.x + gap;
  if (left + size.w > p.width) left = p.x - gap - size.w;
  left = Math.max(0, Math.min(left, p.width - size.w));
  const top = Math.max(0, p.y - size.h - gap);
  return (
    <div ref={tipRef} className="o-chart-tip" style={{ left, top }}>
      {p.children}
    </div>
  );
}

// ---------- shared helpers (internal to organic charts) ----------

/** Text color (white or near-black) with sufficient contrast on a given hex fill. */
export function contrastText(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#F8FAFC';
  const n = parseInt(m[1], 16);
  const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.22 ? '#0B101A' : '#F8FAFC';
}

/** Interpolate between two hex colors (t in 0..1). */
export function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const c = (s: number) => {
    const ca = (pa >> s) & 255;
    const cb = (pb >> s) & 255;
    return Math.round(ca + (cb - ca) * Math.max(0, Math.min(1, t)));
  };
  return `#${((c(16) << 16) | (c(8) << 8) | c(0)).toString(16).padStart(6, '0')}`;
}
