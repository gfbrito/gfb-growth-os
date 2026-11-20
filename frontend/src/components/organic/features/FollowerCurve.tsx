import { useState } from 'react';
import { Users } from 'lucide-react';
import type { CurvaSeguidoresPonto, CurvaSeguidoresResponse } from '../organic.types';
import { useOrganicApi } from '../ui/api';
import { Card } from '../ui/Card';
import { DataGate, EmptyState, PartialBadge } from '../ui/StateViews';
import { InfoTip } from '../ui/InfoTip';
import { GLOSSARY } from '../ui/glossary';
import { DASH, fmtCompact, fmtDateBR, fmtDateTimeBRT, fmtDayMonth, fmtInt, fmtSigned } from '../ui/format';
import { CHART_COLORS, ChartFrame, ChartLive, ChartTooltip, linearScale, niceTicks } from '../ui/charts';

const M = { left: 52, right: 12, top: 22 };
const H_LINE = 120;
const GAP = 30;
const H_BARS = 130;
const COLOR_NOVOS = CHART_COLORS.primaryStrong;
const COLOR_PERDIDOS = '#E5484D';
const COLOR_SALDO = '#F8FAFC';
const H_AXIS = 22;
const HEIGHT = M.top + H_LINE + GAP + H_BARS + H_AXIS;

function fonteLabel(f: CurvaSeguidoresPonto['fonte']): string {
  return f === 'snapshot' ? 'registro real do total' : f === 'reconstruido' ? 'reconstruído pelo saldo' : 'sem dado';
}

function Chart(p: { pontos: CurvaSeguidoresPonto[]; width: number }) {
  const { pontos, width } = p;
  const n = pontos.length;
  const [idx, setIdx] = useState<number | null>(null);
  const plotW = Math.max(10, width - M.left - M.right);
  const band = plotW / n;
  const xOf = (i: number) => M.left + band * (i + 0.5);

  const totals = pontos.map((q) => q.total).filter((v): v is number => v !== null);
  const hasTotals = totals.length > 0;
  const tMin = hasTotals ? Math.min(...totals) : 0;
  const tMax = hasTotals ? Math.max(...totals) : 1;
  const range = tMax - tMin;
  const pad = range > 0 ? range * 0.05 : Math.max(1, Math.abs(tMax) * 0.01);
  const lo = tMin - pad;
  const hi = tMax + pad;
  const yLine = linearScale([lo, hi], [M.top + H_LINE, M.top]);
  const lineTicks = !hasTotals ? [] : niceTicks(lo, hi, 4).filter((t) => t >= lo && t <= hi && Number.isInteger(t));

  // painel de baixo: novos (para cima), deixaram de seguir (para baixo) e saldo (ponto)
  const valores: number[] = [];
  for (const q of pontos) {
    if (q.novos !== null) valores.push(q.novos);
    if (q.perdidos !== null) valores.push(-q.perdidos);
    if (q.saldo !== null) valores.push(q.saldo);
  }
  const sMin = Math.min(0, ...valores);
  const sMax = Math.max(0, ...valores);
  const barsTop = M.top + H_LINE + GAP;
  const yBar = linearScale(sMin === sMax ? [0, 1] : [sMin, sMax], [barsTop + H_BARS, barsTop]);
  const y0 = yBar(0);

  // line paths: solid unless a provisional day is involved
  let solid = '';
  let dashed = '';
  const isolated: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = pontos[i];
    if (a.total === null) continue;
    const prevOk = i > 0 && pontos[i - 1].total !== null;
    const nextOk = i < n - 1 && pontos[i + 1].total !== null;
    if (!prevOk && !nextOk) isolated.push(i);
    if (nextOk) {
      const b = pontos[i + 1];
      const seg = `M${xOf(i).toFixed(1)},${yLine(a.total).toFixed(1)}L${xOf(i + 1).toFixed(1)},${yLine(b.total as number).toFixed(1)}`;
      if (a.provisorio || b.provisorio) dashed += seg; else solid += seg;
    }
  }

  const tickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 64))));
  const barW = Math.max(1, Math.min(14, band * 0.62));
  const dotR = band >= 10 ? 3.5 : 2.5;

  const pick = (clientX: number, rect: DOMRect) => {
    const x = clientX - rect.left - M.left;
    const i = Math.floor(x / band);
    setIdx(Math.max(0, Math.min(n - 1, i)));
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setIdx((cur) => {
        const c = cur ?? (e.key === 'ArrowLeft' ? n : -1);
        if (e.key === 'Home') return 0;
        if (e.key === 'End') return n - 1;
        return Math.max(0, Math.min(n - 1, c + (e.key === 'ArrowRight' ? 1 : -1)));
      });
    } else if (e.key === 'Escape') setIdx(null);
  };

  const sel = idx !== null ? pontos[idx] : null;

  return (
    <div style={{ position: 'relative' }}>
      <svg
        width={width}
        height={HEIGHT}
        tabIndex={0}
        aria-label="Gráfico interativo: use as setas para navegar pelos dias"
        style={{ touchAction: 'pan-y' }}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setIdx(null); }}
        onKeyDown={onKey}
        onBlur={() => setIdx(null)}
      >
        {/* line panel grid + y axis */}
        {lineTicks.map((t) => (
          <g key={`lt${t}`}>
            <line x1={M.left} x2={width - M.right} y1={yLine(t)} y2={yLine(t)} stroke={CHART_COLORS.grid} />
            <text x={M.left - 6} y={yLine(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={CHART_COLORS.axis}>{range < 5000 ? fmtInt(t) : fmtCompact(t)}</text>
          </g>
        ))}
        {!hasTotals && <text x={M.left + plotW / 2} y={M.top + H_LINE / 2} textAnchor="middle" fontSize={12} fill={CHART_COLORS.axis}>Total de seguidores sem dado no período</text>}
        <path d={solid} fill="none" stroke={CHART_COLORS.primary} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <path d={dashed} fill="none" stroke={CHART_COLORS.primary} strokeWidth={2} strokeDasharray="4 4" strokeLinecap="round" />
        {isolated.map((i) => (
          <circle key={`iso${i}`} cx={xOf(i)} cy={yLine(pontos[i].total as number)} r={3} fill={CHART_COLORS.primary} />
        ))}
        {n <= 45 && pontos.map((q, i) => (q.fonte === 'snapshot' && q.total !== null ? (
          <circle key={`sn${i}`} cx={xOf(i)} cy={yLine(q.total)} r={2.5} fill="#0F1524" stroke={CHART_COLORS.primary} strokeWidth={1.5} />
        ) : null))}

        <text x={M.left} y={12} fontSize={11} fill={CHART_COLORS.axis}>Total de seguidores</text>

        {/* novos / deixaram de seguir / saldo */}
        <text x={M.left} y={barsTop - 8} fontSize={11} fill={CHART_COLORS.axis}>Novos, deixaram de seguir e saldo do dia</text>
        <text x={M.left - 6} y={yBar(sMax)} dy="0.32em" textAnchor="end" fontSize={11} fill={CHART_COLORS.axis}>{sMax > 0 ? fmtSigned(sMax) : ''}</text>
        <text x={M.left - 6} y={y0} dy="0.32em" textAnchor="end" fontSize={11} fill={CHART_COLORS.axis}>0</text>
        {sMin < 0 && <text x={M.left - 6} y={yBar(sMin)} dy="0.32em" textAnchor="end" fontSize={11} fill={CHART_COLORS.axis}>{fmtSigned(sMin)}</text>}
        {pontos.map((q, i) => (
          <g key={`b${i}`} opacity={q.provisorio ? 0.55 : 1}>
            {q.novos !== null && q.novos > 0 && (
              <rect x={xOf(i) - barW / 2} y={yBar(q.novos)} width={barW} height={Math.max(1, y0 - yBar(q.novos))} fill={COLOR_NOVOS} />
            )}
            {q.perdidos !== null && q.perdidos > 0 && (
              <rect x={xOf(i) - barW / 2} y={y0} width={barW} height={Math.max(1, yBar(-q.perdidos) - y0)} fill={COLOR_PERDIDOS} />
            )}
          </g>
        ))}
        <line x1={M.left} x2={width - M.right} y1={y0} y2={y0} stroke={CHART_COLORS.axis} strokeWidth={1} />
        {pontos.map((q, i) => (q.saldo === null ? null : (
          <circle key={`s${i}`} cx={xOf(i)} cy={yBar(q.saldo)} r={idx === i ? dotR + 1.5 : dotR} fill={COLOR_SALDO} stroke="#0F1524" strokeWidth={1.5} opacity={q.provisorio ? 0.7 : 1} />
        )))}

        {/* x axis */}
        {pontos.map((q, i) => (i % tickEvery === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= tickEvery / 2) ? (
          <text key={`x${i}`} x={xOf(i)} y={HEIGHT - 6} textAnchor="middle" fontSize={11} fill={CHART_COLORS.axis}>{fmtDayMonth(q.data)}</text>
        ) : null)}

        {/* hover */}
        {sel && idx !== null && (
          <g pointerEvents="none">
            <line x1={xOf(idx)} x2={xOf(idx)} y1={M.top} y2={barsTop + H_BARS} stroke="rgba(248,250,252,.35)" strokeDasharray="2 3" />
            {sel.total !== null && <circle cx={xOf(idx)} cy={yLine(sel.total)} r={4.5} fill={CHART_COLORS.primary} stroke="#0F1524" strokeWidth={2} />}
          </g>
        )}
      </svg>
      <ChartLive text={sel ? `${fmtDateBR(sel.data)}${sel.provisorio ? ' (provisório)' : ''}: total ${fmtInt(sel.total)}, ${fonteLabel(sel.fonte)}; novos ${fmtInt(sel.novos)}, deixaram de seguir ${fmtInt(sel.perdidos)}, saldo ${sel.saldo === null ? DASH : fmtSigned(sel.saldo)}.` : null} />
      <ChartTooltip x={idx !== null ? xOf(idx) : 0} y={sel && sel.total !== null ? yLine(sel.total) : M.top + H_LINE / 2} width={width} visible={!!sel}>
        {sel && (
          <div>
            <div style={{ fontWeight: 700 }}>{fmtDateBR(sel.data)}{sel.provisorio ? ' · provisório' : ''}</div>
            <div>Total: <b className="o-num">{fmtInt(sel.total)}</b> <span className="o-muted">({fonteLabel(sel.fonte)})</span></div>
            <div>Novos: <span className="o-num">{fmtInt(sel.novos)}</span> · Deixaram de seguir: <span className="o-num">{fmtInt(sel.perdidos)}</span></div>
            <div>Saldo do dia: <b className="o-num">{sel.saldo === null ? DASH : fmtSigned(sel.saldo)}</b></div>
          </div>
        )}
      </ChartTooltip>
    </div>
  );
}

/** GET seguidores-curva: total line (dashed when provisional, gaps for null) + daily saldo bars. */
export function FollowerCurve() {
  const st = useOrganicApi<CurvaSeguidoresResponse>('seguidores-curva');
  return (
    <Card
      title={<><Users size={16} aria-hidden="true" /> {GLOSSARY.curvaSeguidores.label} <InfoTip text={GLOSSARY.curvaSeguidores.tooltip} /></>}
      subtitle={st.data ? `${st.data.periodo.label} · entre registros reais, o total é reconstruído a partir do saldo diário.` : 'Total de seguidores, novos, deixaram de seguir e saldo diário.'}
    >
      <DataGate
        state={st}
        loadingVariant="chart"
        isEmpty={(d) => d.pontos.length === 0 || d.pontos.every((q) => q.total === null && q.saldo === null)}
        empty={<EmptyState description="Ainda não há registros de seguidores neste período." />}
      >
        {(d) => {
          const validos = d.pontos.filter((q) => q.total !== null);
          const temSaldo = d.pontos.some((q) => q.saldo !== null);
          const temProvisorio = d.pontos.some((q) => q.provisorio);
          const v = d.variacao;
          const firstT = validos[0];
          const lastT = validos[validos.length - 1];
          const saldoTodoZero = temSaldo && d.pontos.every((q) => q.saldo === null || q.saldo === 0);
          const summary = validos.length >= 2
            ? `De ${fmtInt(firstT.total)} em ${fmtDateBR(firstT.data)} para ${fmtInt(lastT.total)} em ${fmtDateBR(lastT.data)}` +
              (v.abs !== null ? `, ${fmtSigned(v.abs)} seguidores` : '') + (v.pct !== null ? ` (${fmtSigned(v.pct, 1)}%)` : '') + '.'
            : `Total atual: ${fmtInt(d.atual.total)}.`;
          return (
            <div className="o-stack">
              <div className="o-row" style={{ gap: 'var(--space-1) var(--space-4)', alignItems: 'baseline' }}>
                <span className="o-kpi-value">{fmtInt(d.atual.total)}</span>
                <span className="o-muted o-small">seguidores{d.atual.em ? ` em ${fmtDateTimeBRT(d.atual.em).slice(0, 10)}` : ''}</span>
                {v.abs !== null && (
                  <span className="o-small o-num" style={{ fontWeight: 700, color: v.abs > 0 ? 'var(--o-pos)' : v.abs < 0 ? 'var(--o-neg)' : 'var(--o-text)' }}>
                    {v.abs > 0 ? '▲' : v.abs < 0 ? '▼' : '='} {fmtSigned(v.abs)}{v.pct !== null ? ` (${fmtSigned(v.pct, 1)}%)` : ''} no período
                  </span>
                )}
              </div>
              {(d.aviso || d.divergencia) && (
                <div className="o-row">
                  {d.aviso && <PartialBadge tone="info">{d.aviso}</PartialBadge>}
                  {d.divergencia && <PartialBadge>{d.divergencia}</PartialBadge>}
                </div>
              )}
              {validos.length <= 1 && !temSaldo ? (
                <p className="o-small o-muted">Mais dias necessários para desenhar a curva.</p>
              ) : (
                <>
                  {validos.length <= 1 && <p className="o-small o-muted">Mais dias necessários para desenhar a curva do total; abaixo, o saldo diário.</p>}
                  {(() => {
                    const tot = validos.map((q) => q.total as number);
                    if (tot.length < 2) return null;
                    const lo = Math.min(...tot);
                    const hi = Math.max(...tot);
                    const range = hi - lo;
                    const pad = range > 0 ? range * 0.05 : Math.max(1, Math.abs(hi) * 0.01);
                    const eixoMin = Math.ceil(lo - pad);
                    return eixoMin > 0 ? (
                      <p className="o-xs o-muted">Atenção: o eixo do total de seguidores começa em {fmtInt(eixoMin)}, não em zero. Uma variação pequena parece maior no desenho do que é de fato ({fmtSigned(range)} seguidores entre o menor e o maior valor).</p>
                    ) : null;
                  })()}
                  {saldoTodoZero && <p className="o-small o-muted">Sem variação de seguidores no período.</p>}
                  {(() => { const ult = d.pontos.filter((q) => q.saldo !== null).pop(); const fim = d.pontos[d.pontos.length - 1]; return ult && fim && ult.data < fim.data ? <p className="o-xs o-muted">Novos e deixaram de seguir vão até {fmtDateBR(ult.data)}: a Meta entrega esses números com até 48 h de atraso. O total de seguidores é lido a cada 15 min.</p> : null; })()}
                  <ChartFrame
                    title="Seguidores por dia"
                    summary={summary}
                    height={HEIGHT}
                    table={{
                      columns: ['Data', 'Total', 'Novos', 'Deixaram de seguir', 'Saldo', 'Origem do total'],
                      rows: d.pontos.map((q) => [
                        fmtDateBR(q.data) + (q.provisorio ? ' (provisório)' : ''),
                        fmtInt(q.total), fmtInt(q.novos), fmtInt(q.perdidos),
                        q.saldo === null ? DASH : fmtSigned(q.saldo), fonteLabel(q.fonte),
                      ]),
                    }}
                  >
                    {(w) => <Chart pontos={d.pontos} width={w} />}
                  </ChartFrame>
                  <div className="o-legend">
                    <span><span className="o-legend-swatch" style={{ background: CHART_COLORS.primary, height: 3, verticalAlign: 3 }} aria-hidden="true" />Total</span>
                    {temProvisorio && <span><span aria-hidden="true" style={{ display: 'inline-block', width: 14, borderTop: `2px dashed ${CHART_COLORS.primary}`, verticalAlign: 3, marginRight: 6 }} />Provisório (pode mudar)</span>}
                    <span><span aria-hidden="true" style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', border: `1.5px solid ${CHART_COLORS.primary}`, marginRight: 6 }} />Registro real do total</span>
                    <span><span className="o-legend-swatch" style={{ background: COLOR_NOVOS }} aria-hidden="true" />Novos seguidores</span>
                    <span><span className="o-legend-swatch" style={{ background: COLOR_PERDIDOS }} aria-hidden="true" />Deixaram de seguir</span>
                    <span><span aria-hidden="true" style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: COLOR_SALDO, border: '1.5px solid #0F1524', marginRight: 6 }} />Saldo do dia</span>
                  </div>
                </>
              )}
              {validos.length === 1 && (
                <p className="o-xs o-muted">Único registro no período: {fmtInt(validos[0].total)} em {fmtDateBR(validos[0].data)}.</p>
              )}
              {!temSaldo && validos.length >= 2 && <p className="o-xs o-dim">Saldo diário indisponível no período.</p>}
            </div>
          );
        }}
      </DataGate>
    </Card>
  );
}
