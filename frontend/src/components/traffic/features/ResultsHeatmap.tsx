import { useId, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import { Card } from '../../organic/ui/Card';
import { InfoTip } from '../../organic/ui/InfoTip';
import { EmptyState } from '../../organic/ui/StateViews';
import { fmtDec } from '../../organic/ui/format';
import { contrastText, mixHex } from '../../organic/ui/charts';
import { cardInfo, DIAS_CURTOS, DIAS_LONGOS, FAIXAS_3H } from '../ui/glossary';
import type { MapaCalorDTO, PeriodoDTO, ResultadoInfo } from '../traffic.types';
import { daysBetween, fmtCount } from './fmt';

/** Monday first, as people read a week. dow: 0 = domingo. */
const ROWS = [1, 2, 3, 4, 5, 6, 0];
const STOPS = ['#123049', '#2A79B0', '#A9DDF8'];

function colorFor(t: number): string {
  const x = Math.max(0, Math.min(1, t));
  return x <= 0.5 ? mixHex(STOPS[0], STOPS[1], x * 2) : mixHex(STOPS[1], STOPS[2], (x - 0.5) * 2);
}

function Grid(p: { mapa: MapaCalorDTO; r: ResultadoInfo; unidade: string }) {
  const { mapa, r } = p;
  const byKey = new Map<string, number>();
  for (const c of mapa.celulas) byKey.set(`${c.dow}|${c.faixa}`, (byKey.get(`${c.dow}|${c.faixa}`) ?? 0) + c.valor);
  const max = Math.max(0, ...byKey.values());
  const total = mapa.total;
  let best: { dow: number; faixa: number } | null = null;
  for (const [k, v] of byKey) {
    if (v > 0 && v === max) { const [dow, faixa] = k.split('|').map(Number); best = { dow, faixa }; break; }
  }
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [focusPos, setFocusPos] = useState<{ r: number; c: number }>(() =>
    best ? { r: ROWS.indexOf(best.dow), c: best.faixa } : { r: 0, c: 0 });
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const detailId = useId();

  const label = r.label.toLocaleLowerCase('pt-BR');
  const describe = (ri: number, ci: number) => {
    const dow = ROWS[ri];
    const v = byKey.get(`${dow}|${ci}`) ?? 0;
    const share = total > 0 ? ` (${fmtDec((v / total) * 100, 1)}% do total)` : '';
    return `${DIAS_LONGOS[dow]}, ${FAIXAS_3H[ci]}: ${fmtCount(v)} ${v === 1 ? r.label_singular : label}${share}.`;
  };
  const move = (ri: number, ci: number) => {
    const nr = Math.max(0, Math.min(6, ri));
    const nc = Math.max(0, Math.min(7, ci));
    setFocusPos({ r: nr, c: nc });
    setSel({ r: nr, c: nc });
    refs.current.get(`${nr}|${nc}`)?.focus();
  };
  const onKey = (e: React.KeyboardEvent, ri: number, ci: number) => {
    const map: Record<string, [number, number]> = {
      ArrowRight: [ri, ci + 1], ArrowLeft: [ri, ci - 1], ArrowDown: [ri + 1, ci], ArrowUp: [ri - 1, ci], Home: [ri, 0], End: [ri, 7],
    };
    const t = map[e.key];
    if (t) { e.preventDefault(); move(t[0], t[1]); } else if (e.key === 'Escape') setSel(null);
  };

  return (
    <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
      <div role="group" aria-label={`Mapa de calor de ${label}: dia da semana por faixa de 3 horas. Use as setas para navegar.`}>
        <div className="t-heat" onMouseLeave={() => setSel(null)}>
          <div aria-hidden="true" />
          {FAIXAS_3H.map((f) => <div key={f} className="o-heat-head" aria-hidden="true">{f.replace('–', '–​')}</div>)}
          {ROWS.map((dow, ri) => (
            <div key={dow} style={{ display: 'contents' }}>
              <div className="o-heat-row-head" aria-hidden="true">{DIAS_CURTOS[dow]}</div>
              {FAIXAS_3H.map((_, ci) => {
                const v = byKey.get(`${dow}|${ci}`) ?? 0;
                const bg = v > 0 && max > 0 ? colorFor(Math.sqrt(v / max)) : undefined;
                const isBest = !!best && best.dow === dow && best.faixa === ci;
                return (
                  <button
                    key={ci}
                    type="button"
                    ref={(el) => { const k = `${ri}|${ci}`; if (el) refs.current.set(k, el); else refs.current.delete(k); }}
                    className="o-heat-cell"
                    data-best={isBest || undefined}
                    tabIndex={focusPos.r === ri && focusPos.c === ci ? 0 : -1}
                    aria-label={describe(ri, ci) + (isBest ? ' Faixa com mais resultados.' : '')}
                    aria-describedby={detailId}
                    style={bg ? { background: bg, color: contrastText(bg) } : { background: 'var(--o-card-inset)', border: '1px solid var(--o-border)', color: 'var(--o-text-3)' }}
                    onMouseEnter={() => setSel({ r: ri, c: ci })}
                    onFocus={() => { setFocusPos({ r: ri, c: ci }); setSel({ r: ri, c: ci }); }}
                    onClick={() => setSel({ r: ri, c: ci })}
                    onKeyDown={(e) => onKey(e, ri, ci)}
                  >
                    {v > 0 ? fmtCount(v) : '·'}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div id={detailId} className="o-small" aria-live="polite" style={{ minHeight: 20 }}>
        {sel ? describe(sel.r, sel.c) : <span className="o-muted">Toque ou passe o mouse numa célula para ver o detalhe.</span>}
      </div>
      <div className="o-legend" aria-hidden="true">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <span className="o-xs">0</span>
          <span style={{ width: 110, height: 10, borderRadius: 3, background: `linear-gradient(90deg, ${STOPS[0]}, ${STOPS[1]}, ${STOPS[2]})` }} />
          <span className="o-xs">{fmtCount(max)} {label}</span>
        </span>
        <span className="o-xs">borda branca = faixa com mais {label}</span>
      </div>
      <details className="o-chart-data">
        <summary>Ver dados</summary>
        <div className="o-table-wrap" role="region" aria-label={`Dados: ${label} por dia e faixa`} tabIndex={0}>
          <table className="o-table">
            <caption className="o-sr-only">{r.label} por dia da semana e faixa de 3 horas</caption>
            <thead><tr><th scope="col">Dia</th>{FAIXAS_3H.map((f) => <th key={f} scope="col" className="o-r">{f}</th>)}</tr></thead>
            <tbody>
              {ROWS.map((dow) => (
                <tr key={dow}>
                  <th scope="row">{DIAS_LONGOS[dow]}</th>
                  {FAIXAS_3H.map((_, ci) => <td key={ci} className="o-r">{fmtCount(byKey.get(`${dow}|${ci}`) ?? 0)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

export function ResultsHeatmap(p: { mapa: MapaCalorDTO | null; r: ResultadoInfo; periodo: PeriodoDTO }) {
  const info = cardInfo(p.r);
  const curto = daysBetween(p.periodo.inicio, p.periodo.fim) < 14;
  const fonte = p.mapa?.fonte === 'formularios'
    ? 'Leads de formulário, pela hora de criação'
    : p.mapa?.fonte === 'insights_hora' ? 'Recorte por hora da Meta' : null;
  return (
    <Card
      title={<><Clock size={16} aria-hidden="true" /> Mapa de calor <InfoTip text={info.mapaCalor} label="Como o mapa de calor é calculado?" /></>}
      subtitle={[
        fonte,
        curto ? 'período curto: usa os últimos 28 dias' : p.periodo.label,
        'horário de Brasília',
        p.mapa ? `${fmtCount(p.mapa.total)} no total` : null,
      ].filter(Boolean).join(' · ')}
    >
      {!p.mapa || p.mapa.total === 0 ? (
        <EmptyState
          title={`Sem ${p.r.label.toLocaleLowerCase('pt-BR')} para mapear`}
          description={p.mapa ? 'Não houve resultados no período usado pelo mapa.' : 'O recorte por horário não está disponível para esta conta agora.'}
        />
      ) : (
        <Grid mapa={p.mapa} r={p.r} unidade={p.r.label} />
      )}
    </Card>
  );
}
