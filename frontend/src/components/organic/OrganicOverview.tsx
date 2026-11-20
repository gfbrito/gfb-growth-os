import { useId, useMemo, useState } from 'react';
import type React from 'react';
import { ChevronRight, ExternalLink } from 'lucide-react';
import type {
  AcaoDTO,
  FormatoTotais,
  OrganicKpisDTO,
  OrganicTabKey,
  PeriodoInfo,
  PostDTO,
  SerieDiariaItem,
  VisaoGeralResponse,
} from './organic.types';
import { useOrganicApi } from './ui/api';
import {
  DASH,
  fmtCompact,
  fmtDateBR,
  fmtDateTimeBRT,
  fmtDayMonth,
  fmtDec,
  fmtInt,
  fmtPct,
  fmtSigned,
  safeUrl,
} from './ui/format';
import { GLOSSARY, kpiLabel } from './ui/glossary';
import { Card } from './ui/Card';
import { DataGate, EmptyState, ErrorState, PartialBadge } from './ui/StateViews';
import { KpiCard } from './ui/KpiCard';
import { downloadCsv } from './ui/csv';
import { InfoTip } from './ui/InfoTip';
import { PostCard } from './ui/PostCard';
import { CHART_COLORS, ChartFrame, ChartLive, ChartTooltip, FORMAT_COLORS, linearScale, niceTicks, useElementWidth } from './ui/charts';
import { FollowerCurve } from './features/FollowerCurve';
import { FormatComparison } from './features/FormatComparison';

type ApiState = ReturnType<typeof useOrganicApi<VisaoGeralResponse>>;

/** totalEm may be a BRT day (YYYY-MM-DD) or an ISO timestamp. */
function fmtWhen(s: string | null | undefined): string {
  if (!s) return DASH;
  return s.length === 10 ? fmtDateBR(s) : fmtDateTimeBRT(s);
}

// ---------------------------------------------------------------------------
// 1. O que fazer agora
// ---------------------------------------------------------------------------

function badgeTone(a: AcaoDTO): 'neg' | 'warn' | 'info' {
  if (a.tipo === 'token') return 'neg';
  if (a.prioridade === 1) return 'warn';
  return 'info';
}

function ActionsSection({ state, onNavigateTab, onOpenDiagnostic }: {
  state: ApiState;
  onNavigateTab: (t: OrganicTabKey) => void;
  onOpenDiagnostic: () => void;
}) {
  const n = state.data?.acoes.length ?? null;
  return (
    <Card
      title="O que fazer agora"
      badge={n != null && n > 0 ? <span className="o-badge o-badge--info">{fmtInt(n)}</span> : undefined}
    >
      <DataGate
        state={state}
        loadingVariant="list"
        isEmpty={(d) => d.acoes.length === 0}
        empty={<EmptyState title="Nenhuma ação pendente" description="Quando houver comentários a responder, candidatos a anúncio ou alertas, eles aparecem aqui." />}
      >
        {(d) => (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {[...d.acoes].sort((a, b) => a.prioridade - b.prioridade).map((a, i, arr) => (
              <li key={a.id} style={{ borderBottom: i === arr.length - 1 ? 'none' : '1px solid var(--o-border)' }}>
                <button
                  type="button"
                  onClick={() => (a.rota === 'diagnostico' ? onOpenDiagnostic() : onNavigateTab(a.rota))}
                  style={{
                    width: '100%',
                    minHeight: 'var(--o-hit)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--o-s3)',
                    padding: 'var(--o-s3) 0',
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--o-text)',
                    textAlign: 'left',
                    cursor: 'pointer',
                    font: 'inherit',
                  }}
                >
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 'var(--fs-md)', fontWeight: 600 }}>{a.titulo}</span>
                    {a.descricao && (
                      <span style={{ display: 'block', fontSize: 'var(--fs-sm)', color: 'var(--o-text-2)', marginTop: 2, overflowWrap: 'anywhere' }}>
                        {a.descricao}
                      </span>
                    )}
                  </span>
                  {a.badge && <span className={`o-badge o-badge--${badgeTone(a)}`}>{a.badge}</span>}
                  <ChevronRight size={16} aria-hidden="true" style={{ color: 'var(--o-text-3)', flexShrink: 0 }} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </DataGate>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 2. KPIs
// ---------------------------------------------------------------------------

function periodSubtitle(p: PeriodoInfo, motivo?: string | null): string {
  return p.comparacao ? `${p.label} · comparado com ${p.comparacao.label}` : `${p.label} · sem comparação${motivo ? ` (${motivo})` : ''}`;
}

function KpiGrid({ kpis, periodo }: { kpis: OrganicKpisDTO; periodo: PeriodoInfo }) {
  const comparadoCom = periodo.comparacao?.label ?? null;
  const motivo = kpis.motivoSemComparacao?.texto ?? null;
  const pg = kpis.pago;
  const s = kpis.seguidores;
  const a = kpis.alcance;
  const lAlc = kpiLabel('alcance', a.metodo);
  const lEng = kpiLabel('contasEngajadas', kpis.contasEngajadas.metodo);
  const lTaxa = kpiLabel('taxaEngajamento', kpis.taxaEngajamento.metodo);
  const lFora = kpiLabel('foraDaBolhaPct', kpis.foraDaBolhaPct.metodo);
  const lViews = kpiLabel('views');
  const lInter = kpiLabel('interacoes');
  const lToques = kpiLabel('toquesPerfil');
  const lSeg = kpiLabel('seguidores');
  const mediana = GLOSSARY.medianaPorPost;
  const conc = a.concentracao;
  const concUrl = conc ? safeUrl(conc.permalink) : null;

  const subStyle: React.CSSProperties = { fontSize: 'var(--fs-sm)', color: 'var(--o-text-2)', lineHeight: 1.45 };

  return (
    <div className="o-grid">
      <KpiCard
        label={lSeg.label}
        tooltip={lSeg.tooltip}
        value={fmtInt(s.total)}
        variacao={s.variacao}
        comparadoCom={comparadoCom} motivo={motivo}
        sub={
          <div style={subStyle}>
            <div>
              {fmtInt(s.ganhos)} novos · {fmtInt(s.perdidos)} deixaram de seguir
            </div>
            <div>Saldo {s.saldo == null ? DASH : fmtSigned(s.saldo, 0)}</div>
            {s.totalEm && <div className="o-muted">Total em {fmtWhen(s.totalEm)}</div>}
          </div>
        }
      />
      <KpiCard
        label={lAlc.label}
        tooltip={lAlc.tooltip}
        value={fmtInt(a.valor)}
        variacao={a.variacao}
        comparadoCom={comparadoCom} motivo={motivo}
        sub={
          <div style={subStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', flexWrap: 'wrap' }}>
              <span>
                {mediana.label}: {fmtInt(a.medianaPorPost)} ({fmtInt(a.nPosts)} {a.nPosts === 1 ? 'post' : 'posts'})
              </span>
              <InfoTip text={mediana.tooltip} label={`O que é ${mediana.label.toLowerCase()}?`} />
            </div>
            {conc && (
              <div style={{ marginTop: 'var(--space-1)' }}>
                1 publicação gerou {fmtPct(conc.pct, 1)} do alcance somado dos posts ({fmtInt(conc.nPosts)} publicações)
                {concUrl && (
                  <>
                    {' · '}
                    <a href={concUrl} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--o-info)', whiteSpace: 'nowrap' }}>
                      Ver publicação <ExternalLink size={14} aria-hidden="true" />
                      <span className="o-sr-only"> (abre o Instagram em nova aba)</span>
                    </a>
                  </>
                )}
              </div>
            )}
          </div>
        }
      />
      <KpiCard label={lEng.label} tooltip={lEng.tooltip} value={fmtInt(kpis.contasEngajadas.valor)} variacao={kpis.contasEngajadas.variacao} comparadoCom={comparadoCom} motivo={motivo} />
      <KpiCard label={lViews.label} tooltip={lViews.tooltip} value={fmtInt(kpis.views.valor)} variacao={kpis.views.variacao} comparadoCom={comparadoCom} motivo={motivo} />
      <KpiCard label={lInter.label} tooltip={lInter.tooltip} value={fmtInt(kpis.interacoes.valor)} variacao={kpis.interacoes.variacao} comparadoCom={comparadoCom} motivo={motivo} />
      <KpiCard label={lTaxa.label} tooltip={lTaxa.tooltip} value={fmtPct(kpis.taxaEngajamento.valor, 2)} variacao={kpis.taxaEngajamento.variacao} comparadoCom={comparadoCom} motivo={motivo} />
      <KpiCard label={lFora.label} tooltip={lFora.tooltip} value={fmtPct(kpis.foraDaBolhaPct.valor, 1)} variacao={kpis.foraDaBolhaPct.variacao} comparadoCom={comparadoCom} motivo={motivo} />
      <KpiCard
        label="Engajamento por seguidores"
        tooltip="Interações ÷ média de seguidores no período. É a taxa usada como referência de mercado (benchmarks de 1% a 3%); a taxa de engajamento acima divide pelo alcance e por isso é maior."
        value={fmtPct(kpis.taxaPorSeguidores.valor, 2)}
        variacao={kpis.taxaPorSeguidores.variacao}
        comparadoCom={comparadoCom}
        motivo={motivo}
        sub={kpis.taxaPorSeguidores.baseSeguidores != null ? `Base: ${fmtInt(kpis.taxaPorSeguidores.baseSeguidores)} seguidores` : undefined}
      />
      {pg && (
        <KpiCard
          label="Alcance orgânico (sem anúncios)"
          tooltip="Alcance da conta menos a parcela atribuída a anúncios (media_product_type = AD). Com alcance diário somado, vale a mesma ressalva do alcance total."
          value={fmtInt(pg.alcanceOrganico)}
          variacao={pg.variacaoAlcanceOrganico}
          comparadoCom={comparadoCom}
          motivo={motivo}
          sub={`Pago: ${fmtInt(pg.alcancePago)}`}
        />
      )}
      {pg && (
        <KpiCard
          label="Views orgânicas (sem anúncios)"
          tooltip="Visualizações da conta menos as de anúncios (media_product_type = AD)."
          value={fmtInt(pg.viewsOrganico)}
          variacao={pg.variacaoViewsOrganico}
          comparadoCom={comparadoCom}
          motivo={motivo}
          sub={`Pago: ${fmtInt(pg.viewsPago)}`}
        />
      )}
      <KpiCard label={lToques.label} tooltip={lToques.tooltip} value={fmtInt(kpis.toquesPerfil.valor)} variacao={kpis.toquesPerfil.variacao} comparadoCom={comparadoCom} motivo={motivo} />
    </div>
  );
}

function KpiSection({ state }: { state: ApiState }) {
  const p = state.data?.periodo;
  const parcial = p ? p.cobertura.diasComDados < p.cobertura.diasNoPeriodo : false;
  return (
    <Card
      title="Resumo do período"
      subtitle={p ? periodSubtitle(p, state.data?.kpis.motivoSemComparacao?.codigo === 'periodo_sem_comparacao' ? state.data.kpis.motivoSemComparacao.texto : null) : undefined}
      badge={
        p && (parcial || p.incluiProvisorios) ? (
          <span style={{ display: 'inline-flex', gap: 'var(--o-s2)', flexWrap: 'wrap' }}>
            {parcial && (
              <PartialBadge tone="warn">
                Dados parciais ({fmtInt(p.cobertura.diasComDados)} de {fmtInt(p.cobertura.diasNoPeriodo)} dias)
              </PartialBadge>
            )}
            {p.incluiProvisorios && <PartialBadge tone="info">Inclui dias provisórios</PartialBadge>}
          </span>
        ) : undefined
      }
    >
      <DataGate state={state} loadingVariant="kpis">
        {(d) => (
          <>
            <KpiGrid kpis={d.kpis} periodo={d.periodo} />
            <div style={{ marginTop: 'var(--o-s3)' }}>
              <button
                type="button"
                className="o-btn o-btn--ghost no-print"
                disabled={d.serieDiaria.length === 0}
                onClick={() =>
                  downloadCsv<SerieDiariaItem>(`serie-diaria-${d.periodo.de}-a-${d.periodo.ate}.csv`, d.serieDiaria, [
                    { header: 'Data', value: (r) => r.data },
                    { header: 'Alcance (diário)', value: (r) => r.alcance },
                    { header: 'Views', value: (r) => r.views },
                    { header: 'Interações', value: (r) => r.interacoes },
                    { header: 'Contas engajadas', value: (r) => r.contasEngajadas },
                    { header: 'Toques no perfil', value: (r) => r.toquesPerfil },
                    { header: 'Alcance fora dos seguidores (%)', value: (r) => r.foraDaBolhaPct },
                    { header: 'Alcance pago', value: (r) => r.alcancePago },
                    { header: 'Views pagas', value: (r) => r.viewsPago },
                    { header: 'Total de seguidores', value: (r) => r.seguidoresTotal },
                    { header: 'Novos seguidores', value: (r) => r.novosSeguidores },
                    { header: 'Deixaram de seguir', value: (r) => r.perdidos },
                    { header: 'Saldo', value: (r) => r.saldo },
                    { header: 'Provisório', value: (r) => (r.provisorio ? 'sim' : 'não') },
                  ])
                }
              >
                Exportar CSV da série diária
              </button>
            </div>
            {d.periodo.incluiProvisorios && (
              <p className="o-muted" style={{ margin: 'var(--o-s3) 0 0', fontSize: 'var(--fs-sm)' }}>
                Os 2 dias mais recentes podem mudar (até 48 h).
              </p>
            )}
          </>
        )}
      </DataGate>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 4. Alcance e taxa de engajamento por dia (two stacked panels, shared X)
// ---------------------------------------------------------------------------

interface DayPoint {
  data: string;
  alcance: number | null;
  interacoes: number | null;
  taxa: number | null; // interações ÷ alcance × 100
  provisorio: boolean;
}

function toDayPoints(serie: SerieDiariaItem[]): DayPoint[] {
  return serie.map((s) => ({
    data: s.data,
    alcance: s.alcance,
    interacoes: s.interacoes,
    taxa: s.alcance != null && s.alcance > 0 && s.interacoes != null ? (s.interacoes / s.alcance) * 100 : null,
    provisorio: s.provisorio,
  }));
}

const CHART_H = 300;
const M = { top: 22, right: 12, bottom: 24, left: 52 };
const PANEL_GAP = 34;
const C_ALC = CHART_COLORS.primary;
const C_TAXA = CHART_COLORS.tertiary;

function pctTick(v: number): string {
  return fmtPct(v, Number.isInteger(v) ? 0 : 1);
}

function DailyPanels({ width, pts }: { width: number; pts: DayPoint[] }) {
  const uid = useId().replace(/:/g, '');
  const [act, setAct] = useState<number | null>(null);
  const n = pts.length;
  const w = Math.max(width, 200);
  const innerW = w - M.left - M.right;
  const panelH = (CHART_H - M.top - M.bottom - PANEL_GAP) / 2;
  const top1 = M.top;
  const top2 = M.top + panelH + PANEL_GAP;

  const maxAlc = Math.max(0, ...pts.map((p) => p.alcance ?? 0));
  const maxTaxa = Math.max(0, ...pts.map((p) => p.taxa ?? 0));
  const tAlc = niceTicks(0, maxAlc > 0 ? maxAlc : 1, 4);
  const tTaxa = niceTicks(0, maxTaxa > 0 ? maxTaxa : 1, 3);
  const yAlc = linearScale([0, tAlc[tAlc.length - 1] || 1], [top1 + panelH, top1]);
  const yTaxa = linearScale([0, tTaxa[tTaxa.length - 1] || 1], [top2 + panelH, top2]);
  const x = (i: number) => M.left + (n <= 1 ? innerW / 2 : (i * innerW) / (n - 1));
  const step = n <= 1 ? innerW : innerW / (n - 1);

  const maxXTicks = Math.max(2, Math.floor(innerW / 64));
  const every = Math.max(1, Math.ceil(n / maxXTicks));
  const xTickIdx = pts.map((_, i) => i).filter((i) => i % every === 0);
  if (xTickIdx[xTickIdx.length - 1] !== n - 1) {
    if (n - 1 - xTickIdx[xTickIdx.length - 1] < every / 2 && xTickIdx.length > 1) xTickIdx.pop();
    xTickIdx.push(n - 1);
  }
  const showDots = n <= 45;

  const segments = (val: (p: DayPoint) => number | null, y: (v: number) => number, color: string) => {
    const out: React.ReactNode[] = [];
    for (let i = 0; i < n - 1; i++) {
      const a = val(pts[i]);
      const b = val(pts[i + 1]);
      if (a == null || b == null) continue; // gap
      const prov = pts[i].provisorio || pts[i + 1].provisorio;
      out.push(
        <line key={i} x1={x(i)} y1={y(a)} x2={x(i + 1)} y2={y(b)} stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray={prov ? '4 3' : undefined} />,
      );
    }
    return out;
  };
  const dots = (val: (p: DayPoint) => number | null, y: (v: number) => number, color: string) =>
    pts.map((p, i) => {
      const v = val(p);
      if (v == null) return null;
      const isAct = act === i;
      const isolated = (i === 0 || val(pts[i - 1]) == null) && (i === n - 1 || val(pts[i + 1]) == null);
      if (!showDots && !isAct && !isolated) return null;
      return <circle key={i} cx={x(i)} cy={y(v)} r={isAct ? 4.5 : 2.5} fill={p.provisorio ? 'var(--o-card)' : color} stroke={color} strokeWidth={1.5} />;
    });

  const idxFromClientX = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * w;
    const i = Math.round(n <= 1 ? 0 : (px - M.left) / step);
    return Math.min(n - 1, Math.max(0, i));
  };

  const onKey = (e: React.KeyboardEvent) => {
    const cur = act ?? n - 1;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = Math.min(n - 1, cur + 1);
    else if (e.key === 'ArrowLeft') next = Math.max(0, cur - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else if (e.key === 'Escape') { setAct(null); return; }
    if (next != null) { e.preventDefault(); setAct(next); }
  };

  const ap = act != null ? pts[act] : null;
  const axisText = { fontSize: 'var(--fs-xs)', fill: CHART_COLORS.axis } as const;

  return (
    <div
      style={{ position: 'relative', width: '100%' }}
      tabIndex={0}
      aria-label="Navegue pelos dias com as setas para ver os valores"
      onKeyDown={onKey}
      onFocus={() => setAct((a) => a ?? n - 1)}
      onBlur={() => setAct(null)}
    >
      <svg
        width={w}
        height={CHART_H}
        viewBox={`0 0 ${w} ${CHART_H}`}
        style={{ display: 'block', touchAction: 'pan-y', maxWidth: '100%' }}
        aria-hidden="true"
        onPointerMove={(e) => setAct(idxFromClientX(e))}
        onPointerDown={(e) => setAct(idxFromClientX(e))}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setAct(null); }}
      >
        <defs>
          <pattern id={`hatch-${uid}`} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1={0} y1={0} x2={0} y2={6} stroke={CHART_COLORS.neutral} strokeOpacity={0.25} strokeWidth={2} />
          </pattern>
        </defs>
        <rect x={0} y={0} width={w} height={CHART_H} fill="transparent" pointerEvents="all" />

        {/* provisional days: hatched band in both panels */}
        {pts.map((p, i) =>
          p.provisorio ? (
            <g key={`h${i}`}>
              {[top1, top2].map((t) => (
                <rect key={t} x={Math.max(M.left, x(i) - step / 2)} y={t} width={Math.min(step, w - M.right - Math.max(M.left, x(i) - step / 2))} height={panelH} fill={`url(#hatch-${uid})`} />
              ))}
            </g>
          ) : null,
        )}

        {/* panel titles */}
        <text x={M.left} y={top1 - 8} style={{ ...axisText, fill: CHART_COLORS.text }}>Alcance do dia</text>
        <text x={M.left} y={top2 - 8} style={{ ...axisText, fill: CHART_COLORS.text }}>Taxa de engajamento diária (interações ÷ alcance)</text>

        {/* grids + y ticks */}
        {tAlc.map((t) => (
          <g key={`a${t}`}>
            <line x1={M.left} x2={w - M.right} y1={yAlc(t)} y2={yAlc(t)} stroke={t === 0 ? CHART_COLORS.axis : CHART_COLORS.grid} strokeOpacity={t === 0 ? 0.5 : 1} />
            <text x={M.left - 6} y={yAlc(t)} dy="0.32em" textAnchor="end" style={axisText}>{fmtCompact(t)}</text>
          </g>
        ))}
        {tTaxa.map((t) => (
          <g key={`t${t}`}>
            <line x1={M.left} x2={w - M.right} y1={yTaxa(t)} y2={yTaxa(t)} stroke={t === 0 ? CHART_COLORS.axis : CHART_COLORS.grid} strokeOpacity={t === 0 ? 0.5 : 1} />
            <text x={M.left - 6} y={yTaxa(t)} dy="0.32em" textAnchor="end" style={axisText}>{pctTick(t)}</text>
          </g>
        ))}

        {/* x ticks (shared) */}
        {xTickIdx.map((i) => (
          <text key={`x${i}`} x={x(i)} y={CHART_H - 6} textAnchor={i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'} style={axisText}>
            {fmtDayMonth(pts[i].data)}
          </text>
        ))}

        {/* crosshair */}
        {act != null && <line x1={x(act)} x2={x(act)} y1={top1} y2={top2 + panelH} stroke={CHART_COLORS.axis} strokeOpacity={0.35} />}

        {segments((p) => p.alcance, yAlc, C_ALC)}
        {dots((p) => p.alcance, yAlc, C_ALC)}
        {segments((p) => p.taxa, yTaxa, C_TAXA)}
        {dots((p) => p.taxa, yTaxa, C_TAXA)}
      </svg>

      <ChartLive
        text={ap ? `${fmtDateBR(ap.data)}: alcance ${fmtInt(ap.alcance)}, taxa de engajamento ${fmtPct(ap.taxa, 2)}${ap.provisorio ? ', provisório' : ''}` : null}
      />
      <ChartTooltip x={act != null ? x(act) : 0} y={top1} width={w} visible={ap != null}>
        {ap && (
          <div style={{ fontSize: 'var(--fs-sm)', lineHeight: 1.5 }}>
            <div style={{ fontWeight: 600 }}>{fmtDateBR(ap.data)}</div>
            <div>Alcance: {fmtInt(ap.alcance)}</div>
            <div>Interações: {fmtInt(ap.interacoes)}</div>
            <div>Taxa de engajamento: {fmtPct(ap.taxa, 2)}</div>
            {ap.provisorio && <div className="o-muted">Provisório: pode mudar (até 48 h)</div>}
          </div>
        )}
      </ChartTooltip>

      <div style={{ display: 'flex', gap: 'var(--o-s4)', flexWrap: 'wrap', marginTop: 'var(--o-s2)', fontSize: 'var(--fs-xs)', color: 'var(--o-text-2)' }}>
        <span><svg width={18} height={8} aria-hidden="true"><line x1={0} y1={4} x2={18} y2={4} stroke={C_ALC} strokeWidth={2} /></svg> Alcance</span>
        <span><svg width={18} height={8} aria-hidden="true"><line x1={0} y1={4} x2={18} y2={4} stroke={C_TAXA} strokeWidth={2} /></svg> Taxa de engajamento</span>
        {pts.some((p) => p.provisorio) && (
          <span><svg width={18} height={8} aria-hidden="true"><line x1={0} y1={4} x2={18} y2={4} stroke={CHART_COLORS.neutral} strokeWidth={2} strokeDasharray="4 3" /></svg> Dias provisórios (tracejado e hachurado)</span>
        )}
      </div>
    </div>
  );
}

function DailyChart({ serie, periodo }: { serie: SerieDiariaItem[]; periodo: PeriodoInfo }) {
  const pts = useMemo(() => toDayPoints(serie), [serie]);
  const withAlc = pts.filter((p) => p.alcance != null);
  if (withAlc.length === 0) return <EmptyState description="A Meta não informou alcance diário neste período." />;
  if (withAlc.every((p) => p.alcance === 0)) return <EmptyState title="Sem alcance no período" description="A Meta informou alcance zero em todos os dias." />;

  if (withAlc.length === 1) {
    const p = withAlc[0];
    return (
      <div className="o-state">
        <div className="o-label">{fmtDateBR(p.data)}{p.provisorio ? ' · provisório' : ''}</div>
        <div className="o-kpi-value">{fmtInt(p.alcance)}</div>
        <div className="o-muted" style={{ fontSize: 'var(--fs-sm)' }}>
          contas alcançadas · taxa de engajamento {fmtPct(p.taxa, 2)}
        </div>
        <div className="o-muted" style={{ fontSize: 'var(--fs-sm)', marginTop: 'var(--o-s2)' }}>Mais dias são necessários para desenhar a curva.</div>
      </div>
    );
  }

  const best = withAlc.reduce((m, p) => ((p.alcance ?? 0) > (m.alcance ?? 0) ? p : m), withAlc[0]);
  const summary = `Alcance diário e taxa de engajamento diária, ${periodo.label}. Maior alcance: ${fmtInt(best.alcance)} em ${fmtDateBR(best.data)}.`;
  const table = {
    columns: ['Data', 'Alcance', 'Interações', 'Taxa de engajamento', 'Situação'],
    rows: pts.map((p) => [fmtDateBR(p.data), fmtInt(p.alcance), fmtInt(p.interacoes), fmtPct(p.taxa, 2), p.provisorio ? 'Provisório' : 'Final']),
  };
  return (
    <ChartFrame title="Alcance e interações por dia" summary={summary} height={CHART_H + 28} table={table}>
      {(width) => <DailyPanels width={width} pts={pts} />}
    </ChartFrame>
  );
}

function DailySection({ state }: { state: ApiState }) {
  return (
    <Card title="Alcance e interações por dia" subtitle={state.data?.periodo.label}>
      <DataGate state={state} loadingVariant="chart" isEmpty={(d) => d.serieDiaria.length === 0}>
        {(d) => <DailyChart serie={d.serieDiaria} periodo={d.periodo} />}
      </DataGate>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 5. Por formato (real totals) + FormatComparison
// ---------------------------------------------------------------------------

/** n = 0 → every value is "—" (never a fabricated 0). */
function v(f: FormatoTotais, val: number | null, fmt: (n: number | null) => string = fmtInt): string {
  return f.n === 0 ? DASH : fmt(val);
}

const FORMAT_COLS: Array<{ header: string; get: (f: FormatoTotais) => string }> = [
  { header: 'Posts', get: (f) => fmtInt(f.n) },
  { header: 'Alcance somado', get: (f) => v(f, f.alcanceSomado) },
  { header: 'Visualizações somadas', get: (f) => v(f, f.viewsSomadas) },
  { header: 'Interações somadas', get: (f) => v(f, f.interacoesSomadas) },
  { header: 'Salvamentos', get: (f) => v(f, f.salvosSomados) },
  { header: 'Compartilhamentos', get: (f) => v(f, f.compartilhamentosSomados) },
  { header: 'Alcance mediano por post', get: (f) => v(f, f.medianaAlcance) },
  { header: 'Salvos + compartilhamentos por mil (mediana)', get: (f) => v(f, f.medianaIntencaoPorMil, (n) => fmtDec(n, 1)) },
];

function Swatch({ f }: { f: FormatoTotais }) {
  return <span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: FORMAT_COLORS[f.tipo], marginRight: 6, flexShrink: 0 }} />;
}

function FormatTotals({ formatos }: { formatos: FormatoTotais[] }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const wide = width >= 620; // transposed table (metric rows × 5 formats) needs ~600 px; below that, cards
  return (
    <div ref={ref}>
      {wide ? (
        <div className="o-table-wrap" role="region" aria-label="Totais por formato" tabIndex={0}>
          <table className="o-table">
            <caption className="o-sr-only">Totais por formato (alcance somado dos posts)</caption>
            <thead>
              <tr>
                <th scope="col">Métrica</th>
                {formatos.map((f) => (
                  <th key={f.tipo} scope="col" style={{ textAlign: 'right' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center' }}><Swatch f={f} />{f.rotulo}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {FORMAT_COLS.map((c) => (
                <tr key={c.header}>
                  <th scope="row" style={{ textAlign: 'left', whiteSpace: 'normal', textTransform: 'none', letterSpacing: 'normal', fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--o-text)' }}>
                    {c.header}
                  </th>
                  {formatos.map((f) => (
                    <td key={f.tipo} style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{c.get(f)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--o-s3)' }}>
          {formatos.map((f) => (
            <li key={f.tipo} style={{ background: 'var(--o-card-inset)', border: '1px solid var(--o-border)', borderRadius: 'var(--o-r-card)', padding: 'var(--o-s3)' }}>
              <div style={{ display: 'flex', alignItems: 'center', fontWeight: 600, fontSize: 'var(--fs-md)', color: 'var(--o-text)', marginBottom: 'var(--o-s2)' }}>
                <Swatch f={f} />{f.rotulo}
              </div>
              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '1fr auto', gap: '4px var(--o-s3)', fontSize: 'var(--fs-sm)' }}>
                {FORMAT_COLS.map((c) => (
                  <div key={c.header} style={{ display: 'contents' }}>
                    <dt style={{ color: 'var(--o-text-2)' }}>{c.header}</dt>
                    <dd style={{ margin: 0, textAlign: 'right', color: 'var(--o-text)', fontVariantNumeric: 'tabular-nums' }}>{c.get(f)}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
      <p className="o-muted" style={{ margin: 'var(--o-s3) 0 0', fontSize: 'var(--fs-xs)' }}>
        Alcance somado dos posts: cada publicação conta o próprio alcance (de vida inteira), então a mesma conta pode aparecer em mais de uma. Não é o total de contas alcançadas.
      </p>
    </div>
  );
}

function FormatSection({ state }: { state: ApiState }) {
  return (
    <Card title="Por formato" subtitle="Alcance somado dos posts">
      <DataGate state={state} loadingVariant="block" isEmpty={(d) => d.formatos.every((f) => f.n === 0)}>
        {(d) => <FormatTotals formatos={d.formatos} />}
      </DataGate>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 6. Top 3
// ---------------------------------------------------------------------------

function Top3Section({ state, onNavigateTab }: { state: ApiState; onNavigateTab: (t: OrganicTabKey) => void }) {
  const lbl = GLOSSARY.intencaoPorMil.label;
  return (
    <Card
      title="Melhores publicações do período"
      subtitle={`Por ${lbl.toLowerCase()}`}
      actions={
        <button type="button" className="o-btn o-btn--ghost" onClick={() => onNavigateTab('ranking')}>
          Ver ranking completo <ChevronRight size={14} aria-hidden="true" />
        </button>
      }
    >
      <DataGate
        state={state}
        loadingVariant="list"
        isEmpty={(d) => d.top3.length === 0}
        empty={<EmptyState title="Nenhuma publicação elegível no período" description={GLOSSARY.maturando.tooltip} />}
      >
        {(d) => (
          <div className="o-grid">
            {d.top3.map((p: PostDTO, i) => <PostCard key={p.id} post={p} rank={i + 1} destaque="intencao" compact />)}
          </div>
        )}
      </DataGate>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Tab
// ---------------------------------------------------------------------------

export function OrganicOverview({ onNavigateTab, onOpenDiagnostic }: {
  onNavigateTab: (t: OrganicTabKey) => void;
  onOpenDiagnostic: () => void;
}) {
  const state = useOrganicApi<VisaoGeralResponse>('visao-geral');

  if (state.error && !state.data) {
    return <ErrorState error={state.error} onRetry={state.reload} />;
  }
  if (state.data && !state.data.sincronizado) {
    return (
      <EmptyState
        title="Ainda não sincronizado"
        description="Os dados do Instagram aparecem aqui depois da primeira sincronização."
        action={{ label: 'Ver diagnóstico', onClick: onOpenDiagnostic }}
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 'var(--o-s4)', minWidth: 0 }}>
      <ActionsSection state={state} onNavigateTab={onNavigateTab} onOpenDiagnostic={onOpenDiagnostic} />
      <KpiSection state={state} />
      <div className="o-grid-2">
        <FollowerCurve />
        <DailySection state={state} />
      </div>
      <FormatSection state={state} />
      <FormatComparison />
      <Top3Section state={state} onNavigateTab={onNavigateTab} />
    </div>
  );
}

export default OrganicOverview;
