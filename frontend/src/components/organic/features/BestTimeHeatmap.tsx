import { useEffect, useId, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import type { MelhorHorarioCelula, MelhorHorarioResponse } from '../organic.types';
import { useOrganicApi } from '../ui/api';
import { Card } from '../ui/Card';
import { ChipGroup } from '../ui/ChipGroup';
import { DataGate, EmptyState, PartialBadge } from '../ui/StateViews';
import { InfoTip } from '../ui/InfoTip';
import { GLOSSARY } from '../ui/glossary';
import { DASH, fmtDayMonth, fmtDec, fmtInt } from '../ui/format';
import { contrastText, mixHex } from '../ui/charts';

type Formato = 'TODOS' | 'REELS' | 'CAROUSEL' | 'IMAGE';
const FORMATO_OPTS: Array<{ value: Formato; label: string }> = [
  { value: 'TODOS', label: 'Todos' },
  { value: 'REELS', label: 'Reels' },
  { value: 'CAROUSEL', label: 'Carrossel' },
  { value: 'IMAGE', label: 'Foto' },
];
const FORMATO_NORMAL: Record<Formato, string> = {
  TODOS: 'do próprio formato', REELS: 'dos Reels', CAROUSEL: 'dos carrosséis', IMAGE: 'das fotos',
};
const DIA_LONGO: Record<string, string> = {
  Seg: 'Segunda', Ter: 'Terça', Qua: 'Quarta', Qui: 'Quinta', Sex: 'Sexta', 'Sáb': 'Sábado', Dom: 'Domingo',
};

/** Single-hue sequential scale (dark navy → bright sky), fixed log2 domain 0,5× … 2×. */
const STOPS = ['#123049', '#2A79B0', '#A9DDF8'];
function colorFor(indice: number): string {
  const t = Math.max(0, Math.min(1, (Math.log2(Math.max(indice, 1e-6)) + 1) / 2));
  return t <= 0.5 ? mixHex(STOPS[0], STOPS[1], t * 2) : mixHex(STOPS[1], STOPS[2], (t - 0.5) * 2);
}

function fmtIndice(v: number | null | undefined): string {
  return v === null || v === undefined ? DASH : `${fmtDec(v, 1)}×`;
}

function Heatmap(p: { d: MelhorHorarioResponse; formato: Formato }) {
  const { d } = p;
  const faixas = [...d.faixas].sort((a, b) => a.id - b.id);
  const byKey = new Map<string, MelhorHorarioCelula>();
  for (const c of d.celulas) byKey.set(`${c.dia}|${c.faixa}`, c);
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [focusPos, setFocusPos] = useState<{ r: number; c: number }>(() =>
    d.melhor ? { r: d.melhor.dia, c: Math.max(0, faixas.findIndex((f) => f.id === d.melhor!.faixa)) } : { r: 0, c: 0 });
  const btnRefs = useRef(new Map<string, HTMLButtonElement>());
  const detailId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const check = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(check) : null;
    ro?.observe(el);
    return () => { el.removeEventListener('scroll', check); ro?.disconnect(); };
  }, []);

  const describe = (r: number, ci: number): string => {
    const f = faixas[ci];
    const cell = byKey.get(`${r}|${f.id}`);
    const dia = DIA_LONGO[d.dias[r]] ?? d.dias[r];
    if (!cell || cell.n === 0) return `${dia}, ${f.rotulo}: nenhum post nesta janela.`;
    const base = `${dia}, ${f.rotulo}: ${cell.n} ${cell.n === 1 ? 'post' : 'posts'}`;
    if (!cell.suficiente) return `${base}. Poucos dados (menos de 3 posts).${cell.medianaIndice !== null ? ` Mediana ${fmtIndice(cell.medianaIndice)} o normal.` : ''}`;
    return `${base}. Mediana ${fmtIndice(cell.medianaIndice)} o alcance normal ${FORMATO_NORMAL[p.formato]}` +
      (cell.medianaAlcance !== null ? ` (${fmtInt(cell.medianaAlcance)} contas alcançadas).` : '.');
  };

  const move = (r: number, c: number) => {
    const nr = Math.max(0, Math.min(d.dias.length - 1, r));
    const nc = Math.max(0, Math.min(faixas.length - 1, c));
    setFocusPos({ r: nr, c: nc });
    setSel({ r: nr, c: nc });
    btnRefs.current.get(`${nr}|${nc}`)?.focus();
  };

  const onKey = (e: React.KeyboardEvent, r: number, c: number) => {
    const map: Record<string, [number, number]> = {
      ArrowRight: [r, c + 1], ArrowLeft: [r, c - 1], ArrowDown: [r + 1, c], ArrowUp: [r - 1, c],
      Home: [r, 0], End: [r, faixas.length - 1],
    };
    const t = map[e.key];
    if (t) { e.preventDefault(); move(t[0], t[1]); }
    else if (e.key === 'Escape') setSel(null);
  };

  const cols = `56px repeat(${faixas.length}, minmax(48px, 1fr))`;

  return (
    <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
      {more && <div className="o-scroll-hint" aria-hidden="true">Deslize para ver mais horários →</div>}
      <div className="o-scroll-fade" data-more={more}>
      <div ref={wrapRef} className="o-table-wrap" role="region" aria-label="Mapa de calor: dia da semana por faixa de horário" tabIndex={0}>
        <div className="o-heat" style={{ gridTemplateColumns: cols }} onMouseLeave={() => setSel(null)}>
          <div aria-hidden="true" />
          {faixas.map((f) => <div key={f.id} className="o-heat-head" aria-hidden="true">{f.rotulo}</div>)}
          {d.dias.map((dia, r) => (
            <div key={dia} style={{ display: 'contents' }}>
              <div className="o-heat-row-head" aria-hidden="true">{dia}</div>
              {faixas.map((f, ci) => {
                const cell = byKey.get(`${r}|${f.id}`);
                const n = cell?.n ?? 0;
                const ok = !!cell && cell.suficiente && cell.medianaIndice !== null;
                const isBest = !!d.melhor && d.melhor.dia === r && d.melhor.faixa === f.id;
                const bg = ok ? colorFor(cell!.medianaIndice as number) : undefined;
                const isFocus = focusPos.r === r && focusPos.c === ci;
                return (
                  <button
                    key={f.id}
                    type="button"
                    ref={(el) => { const k = `${r}|${ci}`; if (el) btnRefs.current.set(k, el); else btnRefs.current.delete(k); }}
                    className={`o-heat-cell${ok ? '' : ' o-hatch'}`}
                    data-best={isBest || undefined}
                    tabIndex={isFocus ? 0 : -1}
                    aria-label={describe(r, ci) + (isBest ? ' Melhor janela.' : '')}
                    aria-describedby={detailId}
                    style={ok ? { background: bg, color: contrastText(bg as string) } : { border: '1px solid var(--o-border)' }}
                    onMouseEnter={() => setSel({ r, c: ci })}
                    onFocus={() => { setFocusPos({ r, c: ci }); setSel({ r, c: ci }); }}
                    onClick={() => setSel({ r, c: ci })}
                    onKeyDown={(e) => onKey(e, r, ci)}
                  >
                    {ok ? fmtIndice(cell!.medianaIndice) : n > 0 ? <span className="o-xs" style={{ fontWeight: 600 }}>poucos</span> : ''}
                    {n > 0 && <span className="o-heat-n" aria-hidden="true">n={n}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      </div>

      <div id={detailId} className="o-small" aria-live="polite" style={{ minHeight: 20, color: 'var(--o-text)' }}>
        {sel ? describe(sel.r, sel.c) : <span className="o-muted">Toque ou passe o mouse numa célula para ver o detalhe.</span>}
      </div>

      <div className="o-legend" aria-hidden="true">
        <span>Alcance vs. normal</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <span className="o-xs">0,5×</span>
          <span style={{ width: 120, height: 10, borderRadius: 3, background: `linear-gradient(90deg, ${STOPS[0]}, ${STOPS[1]}, ${STOPS[2]})` }} />
          <span className="o-xs">2×</span>
        </span>
        <span className="o-xs">1,0× = normal</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <span className="o-hatch" style={{ width: 16, height: 12, borderRadius: 3, border: '1px solid var(--o-border)' }} />
          <span className="o-xs">poucos dados (menos de 3 posts)</span>
        </span>
      </div>
    </div>
  );
}

/** GET melhor-horario (withPeriodo:false): 7 days × 8 three-hour bands, last 90 days, BRT. */
export function BestTimeHeatmap(p: { defaultFormato?: Formato }) {
  const [formato, setFormato] = useState<Formato>(p.defaultFormato ?? 'TODOS');
  const st = useOrganicApi<MelhorHorarioResponse>('melhor-horario', { withPeriodo: false, params: { formato } });
  const d = st.data;
  const melhorTxt = (() => {
    if (!d || !d.melhor) return null;
    const faixa = d.faixas.find((f) => f.id === d.melhor!.faixa);
    const dia = d.dias[d.melhor.dia];
    if (!faixa || !dia) return null;
    return `Melhor janela: ${dia} ${faixa.rotulo} (n=${d.melhor.n}, ${fmtDec(d.melhor.medianaIndice, 1)}× o normal)`;
  })();

  return (
    <Card
      title={<><Clock size={16} aria-hidden="true" /> {GLOSSARY.melhorHorario.label} <InfoTip text={GLOSSARY.melhorHorario.tooltip} /></>}
      subtitle={d
        ? `Baseado em ${fmtInt(d.nPosts)} ${d.nPosts === 1 ? 'post' : 'posts'} de ${fmtDayMonth(d.janela.de)} a ${fmtDayMonth(d.janela.ate)} (últimos 90 dias, horário de Brasília). Correlação, não causa.`
        : 'Últimos 90 dias, horário de Brasília.'}
      actions={<ChipGroup options={FORMATO_OPTS} value={formato} onChange={setFormato} ariaLabel="Formato" size="sm" />}
    >
      <DataGate
        state={st}
        loadingVariant="chart"
        isEmpty={(x) => x.nPosts === 0}
        empty={<EmptyState title="Sem posts nos últimos 90 dias" description="O mapa usa posts com alcance e fora da maturação publicados nos últimos 90 dias." />}
      >
        {(x) => (
          <div className="o-stack">
            {(melhorTxt || x.aviso) && (
              <div className="o-row">
                {melhorTxt ? (
                  <div className="o-badge o-badge--info" style={{ whiteSpace: 'normal', fontSize: 'var(--fs-sm)', padding: '4px 10px' }}>{melhorTxt}</div>
                ) : null}
                {x.aviso && <PartialBadge>{x.aviso}</PartialBadge>}
              </div>
            )}
            {!x.melhor && (
              <p className="o-small o-muted">Nenhuma janela tem 3 ou mais posts ainda; não há janela recomendada.</p>
            )}
            <Heatmap key={formato} d={x} formato={formato} />
          </div>
        )}
      </DataGate>
    </Card>
  );
}
