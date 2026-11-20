import { TrendingDown } from 'lucide-react';
import type { StoryDTO, StorySequencia } from '../organic.types';
import { DASH, fmtDateBR, fmtInt, fmtPct } from '../ui/format';
import { PostThumb } from '../ui/PostCard';
import { CHART_COLORS, contrastText } from '../ui/charts';
import { GLOSSARY } from '../ui/glossary';
import { InfoTip } from '../ui/InfoTip';

const DROP_FLAG = 25; // % lost vs previous story

const NAV_SEGMENTS: Array<{ key: 'tapForward' | 'tapBack' | 'swipeForward' | 'tapExit'; label: string; color: string }> = [
  { key: 'tapForward', label: 'Avançou', color: CHART_COLORS.primary },
  { key: 'tapBack', label: 'Voltou', color: CHART_COLORS.tertiary },
  { key: 'swipeForward', label: 'Pulou conta', color: '#CC79A7' },
  { key: 'tapExit', label: 'Saiu', color: CHART_COLORS.critical },
];

function NavBar(p: { s: StoryDTO }) {
  const n = p.s.navegacao;
  const vals = NAV_SEGMENTS.map((seg) => ({ ...seg, v: n[seg.key] }));
  const known = vals.filter((x) => x.v !== null) as Array<(typeof vals)[number] & { v: number }>;
  const sum = known.reduce((a, x) => a + x.v, 0);
  if (known.length === 0 || sum <= 0) {
    return <div className="o-xs o-dim">Navegação: sem dado</div>;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
      <div
        aria-hidden="true"
        style={{ display: 'flex', height: 14, borderRadius: 4, overflow: 'hidden', background: 'var(--o-card-inset)' }}
      >
        {known.map((x) => {
          const pct = (x.v / sum) * 100;
          if (pct <= 0) return null;
          return (
            <div
              key={x.key}
              style={{
                width: `${pct}%`, background: x.color, color: contrastText(x.color),
                fontSize: 'var(--fs-xs)', fontWeight: 700, lineHeight: '14px', textAlign: 'center', overflow: 'hidden', whiteSpace: 'nowrap',
                borderRight: '1px solid #0F1524',
              }}
            >
              {pct >= 14 ? `${Math.round(pct)}%` : ''}
            </div>
          );
        })}
      </div>
      <ul className="o-legend" style={{ listStyle: 'none', gap: '2px 12px', fontSize: 'var(--fs-xs)' }}>
        {vals.map((x) => (
          <li key={x.key}>
            <span className="o-legend-swatch" style={{ background: x.color, width: 9, height: 9 }} aria-hidden="true" />
            {x.label}: <span className="o-num" style={{ color: 'var(--o-text)' }}>{x.v === null ? 'sem dado' : `${fmtInt(x.v)} (${fmtPct((x.v / sum) * 100, 0)})`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Presentational funnel of one day's story sequence. */
export function StoryRetention(p: { sequencia: StorySequencia }) {
  const seq = p.sequencia;
  const stories = [...seq.stories].sort((a, b) => a.ordem - b.ordem);
  const reaches = stories.map((s) => s.reach).filter((r): r is number => r !== null);
  const max = reaches.length ? Math.max(...reaches) : 0;
  const allZero = reaches.length > 0 && max === 0;
  const algumParcial = stories.some((s) => !s.metricasFinais);

  const resumo = stories.length < 2
    ? 'Retenção precisa de 2 ou mais stories.'
    : `${fmtInt(seq.reachPrimeiro)} contas no 1º story → ${fmtInt(seq.reachUltimo)} no último` +
      (seq.retencaoFinalPct !== null ? ` (${fmtPct(seq.retencaoFinalPct, 0)} chegaram ao fim)` : '') +
      (seq.maiorQueda ? `. Maior queda no story ${seq.maiorQueda.ordem}: −${fmtPct(seq.maiorQueda.pct, 0)}.` : '.');

  return (
    <div className="o-stack" style={{ gap: 'var(--space-3)' }}>
      <div className="o-row" style={{ justifyContent: 'space-between' }}>
        <div className="o-small" style={{ fontWeight: 700 }}>
          {fmtDateBR(seq.data)} · {stories.length} {stories.length === 1 ? 'story' : 'stories'}
        </div>
        <div className="o-row" style={{ gap: 'var(--space-2)' }}>
          {algumParcial && <span className="o-badge o-badge--warn">Métricas parciais: o story ainda pode mudar</span>}
          <span className="o-xs o-muted">{GLOSSARY.retencaoStory.label}</span>
          <InfoTip text={`${GLOSSARY.retencaoStory.tooltip} Barras = contas alcançadas por story (base zero).`} />
        </div>
      </div>
      <p className="o-small o-muted">{resumo}</p>
      {allZero && <p className="o-small" style={{ color: 'var(--o-warn)' }}>Todos os stories desta sequência têm alcance 0.</p>}

      <ol style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }} aria-label={`Stories de ${fmtDateBR(seq.data)}`}>
        {stories.map((s, i) => {
          const pctBar = s.reach !== null && max > 0 ? (s.reach / max) * 100 : 0;
          const perda = s.retencaoVsAnteriorPct !== null ? 100 - s.retencaoVsAnteriorPct : null;
          const flagged = i > 0 && perda !== null && perda > DROP_FLAG;
          return (
            <li key={s.id} style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-start' }}>
              <PostThumb src={s.thumbnailUrl} alt={`Story ${s.ordem} às ${s.horaBRT}`} size={32} />
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                <div className="o-row" style={{ justifyContent: 'space-between', gap: 'var(--space-2)' }}>
                  <span className="o-small" style={{ fontWeight: 700 }}>
                    #{s.ordem} <span className="o-muted" style={{ fontWeight: 500 }}>· {s.horaBRT}</span>
                  </span>
                  <span className="o-small o-num">
                    {s.reach === null ? <span className="o-dim">alcance: sem dado</span> : <>{fmtInt(s.reach)} <span className="o-muted">contas</span></>}
                  </span>
                </div>
                <div className="o-bar-track" aria-hidden="true">
                  {s.reach !== null && s.reach > 0 && (
                    <div style={{ width: `${pctBar}%`, height: '100%', background: flagged ? CHART_COLORS.negative : CHART_COLORS.primaryStrong, borderRadius: 4 }} />
                  )}
                </div>
                <div className="o-row o-xs" style={{ gap: '2px 12px' }}>
                  {i === 0 ? (
                    <span className="o-muted">Primeiro story da sequência</span>
                  ) : (
                    <>
                      <span className={flagged ? undefined : 'o-muted'} style={flagged ? { color: '#F5B841', fontWeight: 700 } : undefined}>
                        {flagged && <TrendingDown size={12} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 3 }} />}
                        {perda === null ? `vs anterior: ${DASH}` : perda >= 0 ? `−${fmtPct(perda, 0)} vs anterior` : `+${fmtPct(-perda, 0)} vs anterior`}
                        {flagged && ' (queda forte)'}
                      </span>
                      <span className="o-muted">{s.retencaoVsPrimeiroPct === null ? `do primeiro: ${DASH}` : `${fmtPct(s.retencaoVsPrimeiroPct, 0)} do primeiro`}</span>
                    </>
                  )}
                  <span className="o-muted">{GLOSSARY.taxaSaidaStory.label}: {s.taxaSaidaPct === null ? DASH : fmtPct(s.taxaSaidaPct, 1)}</span>
                  {s.replies !== null && <span className="o-muted">Respostas: {fmtInt(s.replies)}</span>}
                </div>
                {s.menosDe5 ? (
                  <div className="o-xs o-dim">Menos de 5 visualizações: a Meta não informa as métricas.</div>
                ) : (
                  <NavBar s={s} />
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
