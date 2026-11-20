import { useState } from 'react';
import { LayoutGrid } from 'lucide-react';
import type { Estatistica, FormatoComparado, FormatosResponse } from '../organic.types';
import { useOrganicApi } from '../ui/api';
import { Card } from '../ui/Card';
import { ChipGroup } from '../ui/ChipGroup';
import { DataGate, EmptyState } from '../ui/StateViews';
import { InfoTip } from '../ui/InfoTip';
import { GLOSSARY } from '../ui/glossary';
import { DASH, FORMAT_LABELS, fmtCompact, fmtDayMonth, fmtDec, fmtInt } from '../ui/format';
import { CHART_COLORS, ChartFrame, ChartLive, ChartTooltip, FORMAT_COLORS, linearScale, niceTicks } from '../ui/charts';

type Janela = 'periodo' | '90d';
const JANELA_OPTS: Array<{ value: Janela; label: string }> = [
  { value: '90d', label: 'Últimos 90 dias' },
  { value: 'periodo', label: 'Período selecionado' },
];

const ROW_H = 56;
const AXIS_H = 26;
const M = { left: 10, right: 14 };
const SMALL_COLOR = '#64748B';

function colorOf(f: FormatoComparado): string {
  return f.amostraPequena ? SMALL_COLOR : FORMAT_COLORS[f.tipo];
}

/** Deterministic jitter in [-1, 1] from the post id. */
function jitter(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 1000) / 500 - 1;
}

function rotulo(f: FormatoComparado): string {
  return f.rotulo || FORMAT_LABELS[f.tipo];
}

function Strip(p: { formatos: FormatoComparado[]; width: number }) {
  const { formatos, width } = p;
  const all = formatos.flatMap((f, fi) => f.pontos.map((pt) => ({ ...pt, fi })));
  const reaches = all.map((x) => x.reach);
  const max = Math.max(1, ...reaches);
  const minPos = Math.min(...reaches.filter((r) => r > 0), Infinity);
  const useLog = all.length > 0 && reaches.every((r) => r > 0) && max / minPos > 30;
  const plotL = M.left;
  const plotR = width - M.right;

  let x: (v: number) => number;
  let ticks: number[];
  if (useLog) {
    const lo = Math.floor(Math.log10(minPos));
    const hi = Math.ceil(Math.log10(max));
    const s = linearScale([lo, hi], [plotL, plotR]);
    x = (v) => s(Math.log10(Math.max(v, 1e-9)));
    ticks = [];
    for (let e = lo; e <= hi; e++) ticks.push(Math.pow(10, e));
  } else {
    ticks = niceTicks(0, max, Math.max(3, Math.min(6, Math.floor(width / 90))));
    const top = ticks[ticks.length - 1] ?? max;
    x = linearScale([0, top], [plotL, plotR]);
  }
  const height = formatos.length * ROW_H + AXIS_H;
  const [sel, setSel] = useState<number | null>(null);
  const ordered = [...all].sort((a, b) => a.fi - b.fi || a.reach - b.reach);

  const pointY = (fi: number, id: string) => fi * ROW_H + 30 + jitter(id) * 8;

  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    let best = -1;
    let bestD = 24 * 24;
    ordered.forEach((pt, i) => {
      const dx = x(pt.reach) - px;
      const dy = pointY(pt.fi, pt.postId) - py;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    });
    setSel(best >= 0 ? best : null);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (ordered.length === 0) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => (s === null ? 0 : Math.min(ordered.length - 1, s + 1))); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => (s === null ? ordered.length - 1 : Math.max(0, s - 1))); }
    else if (e.key === 'Escape') setSel(null);
  };

  const cur = sel !== null ? ordered[sel] : null;

  return (
    <div style={{ position: 'relative' }}>
      <svg
        width={width}
        height={height}
        role="img"
        tabIndex={0}
        aria-label="Pontos por post; use as setas para navegar"
        style={{ touchAction: 'pan-y' }}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setSel(null); }}
        onKeyDown={onKey}
        onBlur={() => setSel(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={0} y2={formatos.length * ROW_H} stroke={CHART_COLORS.grid} />
            <text x={x(t)} y={height - 8} textAnchor="middle" fontSize={11} fill={CHART_COLORS.axis}>{fmtCompact(t)}</text>
          </g>
        ))}
        {formatos.map((f, fi) => {
          const y = fi * ROW_H;
          const c = colorOf(f);
          const a = f.alcance;
          return (
            <g key={f.tipo}>
              <text x={plotL} y={y + 13} fontSize={12} fontWeight={700} fill={f.amostraPequena ? CHART_COLORS.axis : CHART_COLORS.text}>
                {rotulo(f)} (n={f.n}){f.n === 0 ? ' · sem posts' : f.amostraPequena ? ' · amostra pequena' : ''}
              </text>
              <line x1={plotL} x2={plotR} y1={y + 30} y2={y + 30} stroke="rgba(255,255,255,.08)" />
              {a.q1 !== null && a.q3 !== null && (
                <rect x={x(Math.max(a.q1, useLog ? minPos : 0))} y={y + 19} width={Math.max(2, x(a.q3) - x(Math.max(a.q1, useLog ? minPos : 0)))} height={22} rx={3} fill={c} opacity={0.18} />
              )}
              {f.pontos.map((pt) => (
                <circle key={pt.postId} cx={x(pt.reach)} cy={pointY(fi, pt.postId)} r={4} fill={c} fillOpacity={0.75} stroke="#0F1524" strokeWidth={1} />
              ))}
              {a.mediana !== null && (
                <line x1={x(a.mediana)} x2={x(a.mediana)} y1={y + 16} y2={y + 44} stroke="#F8FAFC" strokeWidth={2.5} strokeLinecap="round" />
              )}
            </g>
          );
        })}
        {cur && (
          <circle cx={x(cur.reach)} cy={pointY(cur.fi, cur.postId)} r={6.5} fill="none" stroke="#F8FAFC" strokeWidth={2} pointerEvents="none" />
        )}
      </svg>
      <ChartLive text={cur ? `${rotulo(formatos[cur.fi])}: alcance ${fmtInt(cur.reach)}; ${GLOSSARY.intencaoPorMil.label.toLowerCase()} ${cur.intencaoPorMil === null ? DASH : fmtDec(cur.intencaoPorMil, 1)}.` : null} />
      <ChartTooltip x={cur ? x(cur.reach) : 0} y={cur ? pointY(cur.fi, cur.postId) : 0} width={width} visible={!!cur}>
        {cur && (
          <div>
            <div style={{ fontWeight: 700 }}>{rotulo(formatos[cur.fi])}</div>
            <div>Alcance: <b className="o-num">{fmtInt(cur.reach)}</b></div>
            <div>{GLOSSARY.intencaoPorMil.label}: <span className="o-num">{cur.intencaoPorMil === null ? DASH : fmtDec(cur.intencaoPorMil, 1)}</span></div>
          </div>
        )}
      </ChartTooltip>
      {useLog && <div className="o-xs o-muted" style={{ marginTop: 2 }}>Eixo em escala logarítmica (cada marca é 10× a anterior).</div>}
    </div>
  );
}

function MedianBars(p: { title: string; tooltip: string; formatos: FormatoComparado[]; get: (f: FormatoComparado) => Estatistica; fmt: (v: number) => string }) {
  const vals = p.formatos.map((f) => p.get(f).mediana).filter((v): v is number => v !== null);
  const max = Math.max(0, ...vals);
  return (
    <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
      <div className="o-row" style={{ gap: 'var(--space-1)' }}>
        <span className="o-label">{p.title}</span>
        <InfoTip text={p.tooltip} />
      </div>
      <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        {p.formatos.map((f) => {
          const e = p.get(f);
          const pct = e.mediana !== null && max > 0 ? (e.mediana / max) * 100 : 0;
          return (
            <li key={f.tipo} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 92px) 1fr auto', gap: 'var(--space-2)', alignItems: 'center' }}>
              <span className="o-xs" style={{ color: f.amostraPequena ? 'var(--o-text-3)' : 'var(--o-text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {rotulo(f)}
              </span>
              <span className="o-bar-track" aria-hidden="true">
                {e.mediana !== null && e.mediana > 0 && <span style={{ display: 'block', width: `${pct}%`, height: '100%', background: colorOf(f), borderRadius: 4 }} />}
              </span>
              <span className="o-xs o-num" style={{ color: 'var(--o-text)', minWidth: '7ch', textAlign: 'right' }}>
                {e.mediana === null ? DASH : p.fmt(e.mediana)} <span className="o-dim">n={e.n}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** GET formatos: strip plot per formato (points + median + IQR) plus small multiples of medians. */
export function FormatComparison(p: { defaultJanela?: Janela }) {
  const [janela, setJanela] = useState<Janela>(p.defaultJanela ?? '90d');
  const st = useOrganicApi<FormatosResponse>('formatos', { params: { janela } });
  const d = st.data;

  return (
    <Card
      title={<><LayoutGrid size={16} aria-hidden="true" /> {GLOSSARY.comparacaoFormato.label} <InfoTip text={GLOSSARY.comparacaoFormato.tooltip} /></>}
      subtitle={d
        ? `Valores típicos por post, de ${fmtDayMonth(d.janela.de)} a ${fmtDayMonth(d.janela.ate)}${d.origem === '90d' ? ' (últimos 90 dias)' : ''}. Posts em maturação ficam de fora.`
        : 'Valores típicos por post, não totais.'}
      actions={<ChipGroup options={JANELA_OPTS} value={janela} onChange={setJanela} ariaLabel="Janela de comparação" size="sm" />}
    >
      <DataGate
        state={st}
        loadingVariant="chart"
        isEmpty={(x) => x.formatos.every((f) => f.n === 0)}
        empty={<EmptyState title="Sem posts para comparar" description={janela === 'periodo' ? 'Não há posts com alcance fora da maturação neste período. Tente os últimos 90 dias.' : 'Não há posts com alcance fora da maturação nos últimos 90 dias.'} action={janela === 'periodo' ? { label: 'Usar últimos 90 dias', onClick: () => setJanela('90d') } : undefined} />}
      >
        {(x) => {
          const formatos = [...x.formatos]
            .filter((f) => f.tipo !== 'FEED_VIDEO' || f.n > 0)
            .sort((a, b) => (b.alcance.mediana ?? -1) - (a.alcance.mediana ?? -1));
          const comDados = formatos.filter((f) => f.n > 0);
          const summary = comDados.length === 0
            ? 'Sem posts.'
            : comDados.map((f) => `${rotulo(f)}: mediana ${fmtInt(f.alcance.mediana)} contas alcançadas (n=${f.n}${f.amostraPequena ? ', amostra pequena' : ''})`).join('; ') + '.';
          return (
            <div className="o-stack" style={{ gap: 'var(--space-4)' }}>
              <div>
                <div className="o-label" style={{ marginBottom: 6 }}>Alcance por post</div>
                <ChartFrame
                  title="Alcance por post, por formato"
                  summary={summary}
                  height={formatos.length * ROW_H + AXIS_H}
                  table={{
                    columns: ['Formato', 'Posts (n)', 'Alcance mediano', 'Alcance Q1–Q3', 'Salvos + compartilhamentos por mil', 'Visitas ao perfil por mil', 'Seguidores por mil'],
                    rows: formatos.map((f) => [
                      rotulo(f) + (f.amostraPequena && f.n > 0 ? ' (amostra pequena)' : ''),
                      fmtInt(f.n),
                      fmtInt(f.alcance.mediana),
                      f.alcance.q1 !== null && f.alcance.q3 !== null ? `${fmtInt(f.alcance.q1)}–${fmtInt(f.alcance.q3)}` : DASH,
                      fmtDec(f.intencaoPorMil.mediana, 1),
                      fmtDec(f.visitasPerfilPorMil.mediana, 1),
                      fmtDec(f.seguidoresPorMil.mediana, 2),
                    ]),
                  }}
                >
                  {(w) => <Strip formatos={formatos} width={w} />}
                </ChartFrame>
                <div className="o-legend" style={{ marginTop: 6 }}>
                  <span><span aria-hidden="true" style={{ display: 'inline-block', width: 3, height: 12, background: '#F8FAFC', marginRight: 6, verticalAlign: -2 }} />Mediana</span>
                  <span><span className="o-legend-swatch" style={{ background: 'rgba(86,180,233,.25)' }} aria-hidden="true" />Faixa entre 25% e 75% dos posts</span>
                  <span><span className="o-legend-swatch" style={{ background: SMALL_COLOR, borderRadius: '50%' }} aria-hidden="true" />Amostra pequena (menos de 5 posts)</span>
                </div>
              </div>
              <div className="o-grid">
                <MedianBars title="Alcance mediano" tooltip={GLOSSARY.medianaPorPost.tooltip} formatos={formatos} get={(f) => f.alcance} fmt={(v) => fmtCompact(v)} />
                <MedianBars title={GLOSSARY.intencaoPorMil.label} tooltip={GLOSSARY.intencaoPorMil.tooltip} formatos={formatos} get={(f) => f.intencaoPorMil} fmt={(v) => fmtDec(v, 1)} />
                <MedianBars title={GLOSSARY.visitasPerfilPorMil.label} tooltip={GLOSSARY.visitasPerfilPorMil.tooltip} formatos={formatos} get={(f) => f.visitasPerfilPorMil} fmt={(v) => fmtDec(v, 1)} />
              </div>
            </div>
          );
        }}
      </DataGate>
    </Card>
  );
}
