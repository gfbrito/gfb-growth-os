import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Download, Search } from 'lucide-react';
import type { ApiFailure } from '../organic/ui/api';
import { Card } from '../organic/ui/Card';
import { InfoTip } from '../organic/ui/InfoTip';
import { useElementWidth } from '../organic/ui/charts';
import { DataGate, EmptyState, ErrorState, PartialBadge } from '../organic/ui/StateViews';
import { DASH, fmtDateTimeBRT, fmtInt } from '../organic/ui/format';
import type { CampanhasResponse, LeadDTO, LeadsResponse } from './traffic.types';
import { trafficUrl, useTraffic, useTrafficApi } from './ui/api';
import { LeadDetail } from './leads/LeadDetail';
import { asFailure, getTrafficJson, plataformaLabel } from './leads/leadsApi';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

const fieldStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 200px', minWidth: 0 };
const controlStyle: React.CSSProperties = {
  width: '100%', minHeight: 36, background: 'var(--o-card-inset)', border: '1px solid var(--o-border-strong)',
  borderRadius: 'var(--o-r-btn)', color: 'var(--o-text)', fontSize: 'var(--o-fs-md)', padding: '7px 10px',
};

const dash = (s: string | null | undefined) => (s && s.trim() ? s : DASH);

function OrigemBadge({ organico }: { organico: boolean }) {
  return organico ? <PartialBadge tone="info">Orgânico</PartialBadge> : <span className="o-muted o-small">Pago</span>;
}

function Contato({ l }: { l: LeadDTO }) {
  if (!l.email && !l.telefone) return <span className="o-muted">{DASH}</span>;
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, overflowWrap: 'anywhere' }}>
      {l.telefone && <span className="o-num">{l.telefone}</span>}
      {l.email && <span className="o-muted">{l.email}</span>}
    </span>
  );
}

function NomeBtn({ l, onOpen }: { l: LeadDTO; onOpen: (id: string) => void }) {
  return (
    <button type="button" className="o-link" style={{ textAlign: 'left', fontWeight: 600, overflowWrap: 'anywhere' }} onClick={() => onOpen(l.id)}>
      {l.nome && l.nome.trim() ? l.nome : 'Sem nome'}
      <span className="o-sr-only"> — ver detalhes</span>
    </button>
  );
}

function LeadsTable({ leads, onOpen }: { leads: LeadDTO[]; onOpen: (id: string) => void }) {
  return (
    <div className="o-table-wrap" role="region" aria-label="Lista de leads" tabIndex={0}>
      <table className="o-table">
        <thead>
          <tr>
            <th scope="col">Data/hora</th>
            <th scope="col">Nome</th>
            <th scope="col">Contato</th>
            <th scope="col">Formulário</th>
            <th scope="col">Campanha / conjunto / anúncio</th>
            <th scope="col">Origem</th>
            <th scope="col">Plataforma</th>
          </tr>
        </thead>
        <tbody>
          {leads.map((l) => (
            <tr key={l.id}>
              <td className="o-num" style={{ whiteSpace: 'nowrap' }}>{fmtDateTimeBRT(l.criado_em)}</td>
              <td><NomeBtn l={l} onOpen={onOpen} /></td>
              <td><Contato l={l} /></td>
              <td style={{ minWidth: 140 }}>{dash(l.formulario)}</td>
              <td style={{ minWidth: 200 }}>
                <div>{dash(l.campanha)}</div>
                {l.conjunto && <div className="o-muted o-xs">Conjunto: {l.conjunto}</div>}
                {l.anuncio && <div className="o-muted o-xs">Anúncio: {l.anuncio}</div>}
              </td>
              <td><OrigemBadge organico={l.organico} /></td>
              <td style={{ whiteSpace: 'nowrap' }}>{plataformaLabel(l.plataforma)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LeadsCards({ leads, onOpen }: { leads: LeadDTO[]; onOpen: (id: string) => void }) {
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }} aria-label="Lista de leads">
      {leads.map((l) => (
        <li key={l.id} style={{ border: '1px solid var(--o-border)', borderRadius: 'var(--o-r-card)', padding: 12, background: 'var(--o-card-inset)', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
            <NomeBtn l={l} onOpen={onOpen} />
            <OrigemBadge organico={l.organico} />
          </div>
          <div className="o-xs o-muted o-num">{fmtDateTimeBRT(l.criado_em)} · {plataformaLabel(l.plataforma)}</div>
          <div className="o-small"><Contato l={l} /></div>
          <div className="o-xs o-muted" style={{ overflowWrap: 'anywhere' }}>
            {dash(l.formulario)} · {dash(l.campanha)}
            {l.conjunto && <> · Conjunto: {l.conjunto}</>}
            {l.anuncio && <> · Anúncio: {l.anuncio}</>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function TrafficLeads() {
  const ctx = useTraffic();
  const [busca, setBusca] = useState('');
  const q = useDebounced(busca.trim(), 350);
  const [formulario, setFormulario] = useState('');
  const [campanha, setCampanha] = useState('');
  const [aberto, setAberto] = useState<string | null>(null);
  const buscaId = useId();
  const formId = useId();
  const campId = useId();
  const [wrapRef, width] = useElementWidth<HTMLDivElement>();
  const compacto = width > 0 && width < 760;

  // Filters reset when the account changes.
  useEffect(() => { setFormulario(''); setCampanha(''); setBusca(''); }, [ctx.conta]);

  const filtros = useMemo(
    () => ({ q: q || undefined, formulario: formulario || undefined, campanha: campanha || undefined }),
    [q, formulario, campanha],
  );
  const state = useTrafficApi<LeadsResponse>('leads', filtros);
  const campanhas = useTrafficApi<CampanhasResponse>('campanhas', { nivel: 'campanha', status: 'todos' });

  // Extra pages appended by "Carregar mais" (cursor). Reset whenever the first page is refetched.
  const [extras, setExtras] = useState<LeadDTO[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erroExtra, setErroExtra] = useState<ApiFailure | null>(null);
  const reqRef = useRef<AbortController | null>(null);

  useEffect(() => {
    reqRef.current?.abort();
    setExtras([]);
    setCursor(state.data?.proximo ?? null);
    setErroExtra(null);
    setCarregando(false);
  }, [state.data]);
  useEffect(() => () => reqRef.current?.abort(), []);

  const lista = useMemo(() => {
    const vistos = new Set<string>();
    const out: LeadDTO[] = [];
    for (const l of [...(state.data?.leads ?? []), ...extras]) {
      if (vistos.has(l.id)) continue;
      vistos.add(l.id);
      out.push(l);
    }
    return out;
  }, [state.data, extras]);

  const carregarMais = async () => {
    if (!cursor || carregando) return;
    const ctrl = new AbortController();
    reqRef.current?.abort();
    reqRef.current = ctrl;
    setCarregando(true);
    setErroExtra(null);
    try {
      const r = await getTrafficJson<LeadsResponse>(ctx.clientId, 'leads', { ...filtros, conta: ctx.conta, periodo: ctx.periodo, cursor }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setExtras((e) => [...e, ...r.leads]);
      setCursor(r.proximo);
    } catch (e) {
      if (ctrl.signal.aborted) return;
      setErroExtra(asFailure(e));
    } finally {
      if (!ctrl.signal.aborted) setCarregando(false);
    }
  };

  const csvHref = trafficUrl(ctx.clientId, 'leads.csv', { conta: ctx.conta, periodo: ctx.periodo, ...filtros });
  const formularios = state.data?.formularios ?? [];
  const opcoesCampanha = useMemo(
    () => [...(campanhas.data?.linhas ?? [])].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    [campanhas.data],
  );
  const filtrado = !!(q || formulario || campanha);
  const total = state.data?.total ?? 0;

  return (
    <div className="o-stack" style={{ gap: 'var(--o-s4)' }} ref={wrapRef}>
      <Card
        title={
          <>
            Leads dos formulários
            <InfoTip
              label="Sobre os leads"
              text="Leads dos formulários instantâneos da Meta nas Páginas usadas pelos anúncios desta conta, do mais novo para o mais antigo, no período escolhido. Datas no horário de Brasília. 'Orgânico' = o lead preencheu o formulário sem vir de um anúncio pago."
            />
          </>
        }
        subtitle="Dados pessoais: use apenas para atendimento deste cliente."
        actions={
          <a
            className="o-btn o-btn--ghost no-print"
            href={csvHref}
            download
            aria-disabled={total === 0 || undefined}
            onClick={(e) => { if (total === 0) e.preventDefault(); }}
            style={total === 0 ? { opacity: 0.55, pointerEvents: 'none' } : undefined}
          >
            <Download size={14} aria-hidden="true" />
            Exportar CSV{filtrado ? ' (filtrado)' : ''}
          </a>
        }
      >
        <div role="search" aria-label="Filtrar leads" style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <div style={fieldStyle}>
            <label htmlFor={buscaId} className="o-label">Buscar</label>
            <div style={{ position: 'relative' }}>
              <Search size={14} aria-hidden="true" style={{ position: 'absolute', left: 10, top: 11, color: 'var(--o-text-3)' }} />
              <input
                id={buscaId}
                type="search"
                autoComplete="off"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Nome, e-mail ou telefone"
                style={{ ...controlStyle, paddingLeft: 30 }}
              />
            </div>
          </div>
          <div style={fieldStyle}>
            <label htmlFor={formId} className="o-label">Formulário</label>
            <select id={formId} value={formulario} onChange={(e) => setFormulario(e.target.value)} style={controlStyle}>
              <option value="">Todos os formulários</option>
              {formularios.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
            </select>
          </div>
          <div style={fieldStyle}>
            <label htmlFor={campId} className="o-label">Campanha</label>
            <select id={campId} value={campanha} onChange={(e) => setCampanha(e.target.value)} style={controlStyle} disabled={campanhas.loading && !campanhas.data}>
              <option value="">Todas as campanhas</option>
              {opcoesCampanha.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
            </select>
          </div>
        </div>
        {filtrado && (
          <div>
            <button type="button" className="o-btn o-btn--ghost" onClick={() => { setBusca(''); setFormulario(''); setCampanha(''); }}>
              Limpar filtros
            </button>
          </div>
        )}

        <DataGate<LeadsResponse>
          state={state}
          loadingVariant="list"
          isEmpty={(d) => d.leads.length === 0}
          empty={
            <EmptyState
              title="Nenhum lead encontrado"
              description={
                filtrado
                  ? 'Nenhum lead corresponde aos filtros neste período.'
                  : 'Não há leads de formulário neste período. Se a conta usa formulários instantâneos, confira na aba Status se as Páginas estão sendo lidas.'
              }
              action={filtrado ? { label: 'Limpar filtros', onClick: () => { setBusca(''); setFormulario(''); setCampanha(''); } } : undefined}
            />
          }
        >
          {() => (
            <div className="o-stack">
              <p className="o-muted o-small" style={{ margin: 0 }} aria-live="polite">
                Mostrando <strong className="o-num" style={{ color: 'var(--o-text)' }}>{fmtInt(lista.length)}</strong> de{' '}
                <strong className="o-num" style={{ color: 'var(--o-text)' }}>{fmtInt(total)}</strong> {total === 1 ? 'lead' : 'leads'}
                {filtrado ? ' (com filtros)' : ''}
              </p>
              {compacto ? <LeadsCards leads={lista} onOpen={setAberto} /> : <LeadsTable leads={lista} onOpen={setAberto} />}
              {erroExtra && <ErrorState title="Não foi possível carregar mais leads." error={erroExtra} onRetry={carregarMais} />}
              {cursor && !erroExtra && (
                <div style={{ display: 'flex', justifyContent: 'center' }}>
                  <button type="button" className="o-btn" onClick={carregarMais} disabled={carregando} aria-busy={carregando || undefined}>
                    {carregando ? 'Carregando…' : `Carregar mais (${fmtInt(Math.max(0, total - lista.length))} restantes)`}
                  </button>
                </div>
              )}
            </div>
          )}
        </DataGate>
      </Card>

      <LeadDetail leadId={aberto} onClose={() => setAberto(null)} />
    </div>
  );
}

export default TrafficLeads;
