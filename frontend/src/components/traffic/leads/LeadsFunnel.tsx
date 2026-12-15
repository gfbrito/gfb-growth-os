import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiFailure } from '../../organic/ui/api';
import { DataGate, EmptyState } from '../../organic/ui/StateViews';
import { DASH, fmtDateBR, fmtInt, fmtRelative } from '../../organic/ui/format';
import type { LeadDTO, LeadStage, LeadsFunilResponse } from '../traffic.types';
import { fmtMoney, useTraffic, useTrafficApi } from '../ui/api';
import { getTrafficJson } from './leadsApi';
import { LEAD_STAGES, STAGE_LABEL, STAGE_TONE } from './stages';
import { StageChanger, useStageChange } from './StageChanger';
import { listaCelularLigada, modoFunil } from './funilModo';

type Coluna = LeadsFunilResponse['colunas'][number];
type Cols = Record<LeadStage, Coluna>;

const LISTA_CELULAR = listaCelularLigada();

const CSS = `
.t-funil-board{display:grid;grid-template-columns:repeat(5,minmax(220px,1fr));gap:var(--o-s3);overflow-x:auto;align-items:start;padding-bottom:4px}
.t-funil-col{background:var(--o-card-inset);border:1px solid var(--o-border);border-radius:var(--o-r-card,10px);display:flex;flex-direction:column;min-width:0;min-height:120px}
.t-funil-col[data-over="true"]{outline:2px dashed var(--o-info);outline-offset:-2px}
.t-funil-head{padding:10px 12px;border-bottom:1px solid var(--o-border);display:flex;flex-direction:column;gap:2px}
.t-funil-list{list-style:none;margin:0;padding:8px;display:flex;flex-direction:column;gap:8px}
.t-funil-card{background:var(--o-card,#fff);border:1px solid var(--o-border);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:4px;cursor:grab;min-width:0}
.t-funil-card[data-busy="true"]{opacity:.55}
.t-funil-card[data-drag="true"]{opacity:.4}
.t-funil-name{background:none;border:0;padding:0;font:inherit;font-weight:600;color:var(--o-text);text-align:left;cursor:pointer;text-decoration:underline;text-decoration-color:transparent;overflow-wrap:anywhere}
.t-funil-name:hover,.t-funil-name:focus-visible{text-decoration-color:currentColor}
.t-funil-tabs{display:none;gap:6px;overflow-x:auto;padding-bottom:6px}
.t-funil-tab{flex:0 0 auto;min-height:40px;padding:6px 12px;border-radius:999px;border:1px solid var(--o-border-strong);background:var(--o-card-inset);color:var(--o-text);font:inherit;cursor:pointer;white-space:nowrap}
.t-funil-tab[aria-selected="true"]{background:var(--o-text);color:var(--o-card,#fff);border-color:var(--o-text)}
@media (max-width:719px){
  .t-funil-tabs{display:flex}
  .t-funil-board{display:block;overflow:visible}
  .t-funil-col[data-hidden="true"]{display:none}
  .t-funil-card{cursor:default}
}
`;

function useNarrow(): boolean {
  const q = '(max-width: 719px)';
  const [n, setN] = useState(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(q).matches : false));
  useEffect(() => {
    if (!window.matchMedia) return;
    const m = window.matchMedia(q);
    const f = () => setN(m.matches);
    f();
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return n;
}

function toCols(r: LeadsFunilResponse): Cols {
  const out = {} as Cols;
  for (const e of LEAD_STAGES) out[e] = r.colunas.find((c) => c.etapa === e) ?? { etapa: e, total: 0, valor_total: null, leads: [], proximo: null };
  return out;
}

function Cartao(p: {
  lead: LeadDTO; busy: boolean; dragging: boolean; moeda: string | null; narrow: boolean;
  onOpen: (id: string) => void; onChanged: (l: LeadDTO) => void;
  onDragStart: (l: LeadDTO, e: React.DragEvent) => void; onDragEnd: () => void;
}) {
  const { lead } = p;
  const desde = lead.etapa_em ?? lead.criado_em;
  const camp = [lead.campanha, lead.conjunto].filter(Boolean).join(' · ');
  return (
    <li
      className="t-funil-card"
      draggable={!p.busy && !p.narrow}
      data-busy={p.busy}
      data-drag={p.dragging}
      onDragStart={(e) => p.onDragStart(lead, e)}
      onDragEnd={p.onDragEnd}
    >
      <button type="button" className="t-funil-name" onClick={() => p.onOpen(lead.id)}>{lead.nome ?? 'Sem nome'}</button>
      <span className="o-xs o-muted">{fmtDateBR(lead.criado_em.slice(0, 10))}</span>
      {camp && <span className="o-xs o-muted" style={{ overflowWrap: 'anywhere' }}>{camp}</span>}
      {lead.etapa === 'VENDA' && lead.valor_venda !== null && (
        <span className="o-xs o-num">{fmtMoney(lead.valor_venda, lead.moeda_venda ?? p.moeda ?? 'BRL')}</span>
      )}
      <span className="o-xs o-muted">{fmtRelative(desde).replace(/^há /, 'há ')} nesta etapa</span>
      <div>
        <StageChanger lead={lead} disabled={p.busy} onChanged={p.onChanged} moeda={p.moeda} />
      </div>
    </li>
  );
}

function Funil(p: {
  data: LeadsFunilResponse; filtros: { q?: string; formulario?: string; campanha?: string };
  onOpen: (id: string) => void; onChanged: () => void;
}) {
  const ctx = useTraffic();
  const narrow = useNarrow();
  const modo = modoFunil(narrow, LISTA_CELULAR);
  const { mudar, dialogs } = useStageChange();
  const [cols, setCols] = useState<Cols>(() => toCols(p.data));
  const [tab, setTab] = useState<LeadStage>('NOVO');
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<LeadStage | null>(null);
  const [more, setMore] = useState<LeadStage | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [live, setLive] = useState('');
  const dragRef = useRef<LeadDTO | null>(null);
  const moeda = p.data.moeda ?? ctx.moeda;

  useEffect(() => { setCols(toCols(p.data)); }, [p.data]);

  const aplicar = useCallback((antes: LeadDTO, depois: LeadDTO) => {
    setCols((c) => {
      const n = { ...c };
      const from = n[antes.etapa];
      const sai = antes.etapa === 'VENDA' ? antes.valor_venda ?? 0 : 0;
      const entra = depois.etapa === 'VENDA' ? depois.valor_venda ?? 0 : 0;
      const ajusta = (col: Coluna, delta: number): number | null =>
        col.etapa === 'VENDA' && delta !== 0 ? Math.max(0, (col.valor_total ?? 0) + delta) : col.valor_total;
      n[antes.etapa] = { ...from, total: Math.max(0, from.total - 1), valor_total: ajusta(from, -sai), leads: from.leads.filter((l) => l.id !== antes.id) };
      const to = n[depois.etapa];
      n[depois.etapa] = { ...to, total: to.total + 1, valor_total: ajusta(to, entra), leads: [depois, ...to.leads.filter((l) => l.id !== depois.id)] };
      return n;
    });
  }, []);

  const mover = async (lead: LeadDTO, etapa: LeadStage) => {
    if (lead.etapa === etapa || busy.has(lead.id)) return;
    setAviso(null);
    setBusy((s) => new Set(s).add(lead.id));
    try {
      const novo = await mudar(lead, etapa); // null: cancelou ou falhou, nada muda na tela
      if (novo) {
        aplicar(lead, novo);
        setLive(`${novo.nome ?? 'Lead'} movido para ${STAGE_LABEL[novo.etapa]}.`);
        p.onChanged();
      }
    } catch {
      setAviso('Não foi possível mover o lead. Tente novamente.');
    } finally {
      setBusy((s) => { const n = new Set(s); n.delete(lead.id); return n; });
    }
  };

  const mudouPorMenu = (antes: LeadDTO) => (depois: LeadDTO) => {
    if (antes.etapa !== depois.etapa) {
      aplicar(antes, depois);
      setLive(`${depois.nome ?? 'Lead'} movido para ${STAGE_LABEL[depois.etapa]}.`);
    }
    p.onChanged();
  };

  const carregarMais = async (etapa: LeadStage) => {
    const cursor = cols[etapa].proximo;
    if (!cursor || more) return;
    setMore(etapa);
    setAviso(null);
    try {
      const r = await getTrafficJson<LeadsFunilResponse>(ctx.clientId, 'leads/funil', {
        conta: ctx.conta, periodo: ctx.periodo, q: p.filtros.q, formulario: p.filtros.formulario, campanha: p.filtros.campanha, etapa, cursor,
      });
      const nova = r.colunas.find((c) => c.etapa === etapa);
      if (nova) {
        setCols((c) => {
          const ids = new Set(c[etapa].leads.map((l) => l.id));
          return { ...c, [etapa]: { ...c[etapa], proximo: nova.proximo, leads: [...c[etapa].leads, ...nova.leads.filter((l) => !ids.has(l.id))] } };
        });
      }
    } catch (e) {
      setAviso((e as ApiFailure)?.message ?? 'Não foi possível carregar mais leads.');
    } finally {
      setMore(null);
    }
  };

  const vazio = LEAD_STAGES.every((e) => cols[e].total === 0);
  if (vazio) return <EmptyState title="Nenhum lead encontrado" description="Ajuste os filtros ou o período para ver os leads no funil." />;

  return (
    <div className="o-stack" style={{ gap: 'var(--o-s3)' }}>
      <style>{CSS}</style>
      <div role="status" aria-live="polite" className="o-sr-only">{live}</div>
      {aviso && <p role="alert" className="o-small" style={{ margin: 0, color: 'var(--o-neg)' }}>{aviso}</p>}
      {modo !== 'lista' && <div className="t-funil-tabs" role="tablist" aria-label="Etapas do funil">
        {LEAD_STAGES.map((e) => (
          <button
            key={e} type="button" role="tab" id={`t-funil-tab-${e}`} className="t-funil-tab"
            aria-selected={tab === e} aria-controls={`t-funil-col-${e}`} onClick={() => setTab(e)}
          >
            {STAGE_LABEL[e]} ({fmtInt(cols[e].total)})
          </button>
        ))}
      </div>}
      {/* lista: as 5 etapas empilhadas, sem abas */}
      <div className="t-funil-board" style={modo === 'lista' ? { display: 'flex', flexDirection: 'column' } : undefined}>
        {LEAD_STAGES.map((e) => {
          const c = cols[e];
          const tone = STAGE_TONE[e];
          return (
            <section
              key={e}
              id={`t-funil-col-${e}`}
              className="t-funil-col"
              role={modo === 'abas' ? 'tabpanel' : undefined}
              aria-labelledby={modo === 'abas' ? `t-funil-tab-${e}` : `t-funil-h-${e}`}
              data-hidden={modo === 'abas' && tab !== e}
              data-over={over === e}
              onDragOver={(ev) => { if (dragRef.current && dragRef.current.etapa !== e) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'move'; setOver(e); } }}
              onDragLeave={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setOver((o) => (o === e ? null : o)); }}
              onDrop={(ev) => {
                ev.preventDefault();
                const l = dragRef.current;
                dragRef.current = null; setDrag(null); setOver(null);
                if (l) void mover(l, e);
              }}
            >
              <header className="t-funil-head">
                <h4 id={`t-funil-h-${e}`} className="o-label" style={{ margin: 0, color: tone.fg }}>{STAGE_LABEL[e]}</h4>
                <span className="o-num" style={{ fontWeight: 600 }}>{fmtInt(c.total)} {c.total === 1 ? 'lead' : 'leads'}</span>
                {e === 'VENDA' && <span className="o-xs o-muted o-num">Total: {c.valor_total === null ? DASH : fmtMoney(c.valor_total, moeda)}</span>}
              </header>
              {c.leads.length === 0 ? (
                <p className="o-small o-muted" style={{ margin: 0, padding: 'var(--space-3)' }}>Nenhum lead nesta etapa.</p>
              ) : (
                <ul className="t-funil-list" aria-label={`Leads em ${STAGE_LABEL[e]}`}>
                  {c.leads.map((l) => (
                    <Cartao
                      key={l.id} lead={l} busy={busy.has(l.id)} dragging={drag === l.id} moeda={moeda} narrow={narrow}
                      onOpen={p.onOpen} onChanged={mudouPorMenu(l)}
                      onDragStart={(lead, ev) => { dragRef.current = lead; setDrag(lead.id); ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', lead.id); }}
                      onDragEnd={() => { dragRef.current = null; setDrag(null); setOver(null); }}
                    />
                  ))}
                </ul>
              )}
              {c.proximo && (
                <div style={{ padding: '0 var(--space-2) var(--space-2)' }}>
                  <button type="button" className="o-btn" style={{ width: '100%' }} disabled={more !== null} onClick={() => void carregarMais(e)}>
                    {more === e ? 'Carregando…' : `Carregar mais (${fmtInt(c.total - c.leads.length)})`}
                  </button>
                </div>
              )}
            </section>
          );
        })}
      </div>
      {dialogs}
    </div>
  );
}

export function LeadsFunnel(props: {
  filtros: { q?: string; formulario?: string; campanha?: string };
  onOpen: (leadId: string) => void; refreshKey: number; onChanged: () => void;
}) {
  const { q, formulario, campanha } = props.filtros;
  const state = useTrafficApi<LeadsFunilResponse>('leads/funil', { q, formulario, campanha, rk: props.refreshKey });
  return (
    <DataGate<LeadsFunilResponse> state={state} loadingVariant="list">
      {(d) => <Funil data={d} filtros={props.filtros} onOpen={props.onOpen} onChanged={props.onChanged} />}
    </DataGate>
  );
}

export default LeadsFunnel;
