import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Download, Search, Send } from 'lucide-react';
import type { ApiFailure } from '../organic/ui/api';
import { Card } from '../organic/ui/Card';
import { InfoTip } from '../organic/ui/InfoTip';
import { useElementWidth } from '../organic/ui/charts';
import { DataGate, EmptyState, ErrorState, PartialBadge } from '../organic/ui/StateViews';
import { DASH, fmtDateTimeBRT, fmtInt, fmtTimeBRT } from '../organic/ui/format';
import type { LeadsCampanhasResponse, LeadDTO, LeadStage, LeadsResponse } from './traffic.types';
import { trafficUrl, useTraffic, useTrafficApi } from './ui/api';
import { LeadDetail } from './leads/LeadDetail';
import { LeadsFunnel } from './leads/LeadsFunnel';
import { asFailure, getTrafficJson, LoteParcialError, moverLeadsEmLote, plataformaLabel, reenviarAvisos, type LeadsAvisosStatus } from './leads/leadsApi';
import { LEAD_STAGES, STAGE_LABEL } from './leads/stages';
import { StageChanger, useStageChange } from './leads/StageChanger';
import { confirmDialog } from '../ui/ConfirmDialog';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

const fieldStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', flex: '1 1 200px', minWidth: 0 };
const controlStyle: React.CSSProperties = {
  width: '100%', minHeight: 36, background: 'var(--o-card-inset)', border: '1px solid var(--o-border-strong)',
  borderRadius: 'var(--o-r-btn)', color: 'var(--o-text)', fontSize: 'var(--fs-md)', padding: '7px 10px',
};

const VISAO_KEY = 'traffic.leads.visao';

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

/** Estado do aviso de novo lead (WhatsApp/e-mail): só aparece quando há algo a dizer. */
function AvisoStatus({ l }: { l: LeadDTO }) {
  const a = l.aviso;
  if (!a) return null;
  const erro = a.erro?.trim() || null;
  let texto: string;
  let tone: 'warn' | 'info' = 'warn';
  if (a.status === 'SENDING') { texto = 'Aviso sendo enviado'; tone = 'info'; }
  else if (a.status === 'RETRY') texto = `${erro ?? 'Aviso falhou'} · nova tentativa às ${fmtTimeBRT(a.proxima_em)}`;
  else if (a.status === 'FAILED') texto = `${erro ?? 'Aviso falhou'} · ${a.tentativas} tentativas; use "Reenviar aviso"`;
  else if (a.status === 'SKIPPED') { texto = erro ?? 'Não avisado'; tone = 'info'; }
  else texto = erro ?? 'Aviso com ressalva';
  return (
    <span className="o-xs" style={{ display: 'block', marginTop: 'var(--space-1)', overflowWrap: 'anywhere' }} title={erro ?? undefined}>
      <PartialBadge tone={tone}>{texto}</PartialBadge>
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

interface ListaProps {
  leads: LeadDTO[];
  onOpen: (id: string) => void;
  onChanged: (l: LeadDTO) => void;
  sel: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: () => void;
  moeda: string;
}

function LeadsTable({ leads, onOpen, onChanged, sel, onToggle, onToggleAll, moeda }: ListaProps) {
  const todos = leads.length > 0 && leads.every((l) => sel.has(l.id));
  return (
    <div className="o-table-wrap" role="region" aria-label="Lista de leads" tabIndex={0}>
      <table className="o-table">
        <thead>
          <tr>
            <th scope="col" className="t-lead-checkcell">
              <input
                type="checkbox"
                className="t-lead-check"
                checked={todos}
                onChange={onToggleAll}
                aria-label={todos ? 'Desmarcar todos os leads carregados' : 'Selecionar todos os leads carregados'}
              />
            </th>
            <th scope="col">Data/hora</th>
            <th scope="col">Nome</th>
            <th scope="col">Etapa</th>
            <th scope="col">Contato</th>
            <th scope="col">Formulário</th>
            <th scope="col">Campanha / conjunto / anúncio</th>
            <th scope="col">Origem</th>
            <th scope="col">Plataforma</th>
          </tr>
        </thead>
        <tbody>
          {leads.map((l) => (
            <tr key={l.id} aria-selected={sel.has(l.id) || undefined}>
              <td className="t-lead-checkcell">
                <input type="checkbox" className="t-lead-check" checked={sel.has(l.id)} onChange={() => onToggle(l.id)} aria-label={`Selecionar ${l.nome?.trim() || 'lead sem nome'}`} />
              </td>
              <td className="o-num" style={{ whiteSpace: 'nowrap' }}>{fmtDateTimeBRT(l.criado_em)}</td>
              <td><NomeBtn l={l} onOpen={onOpen} /><AvisoStatus l={l} /></td>
              <td><StageChanger lead={l} onChanged={onChanged} moeda={moeda} /></td>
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

function LeadsCards({ leads, onOpen, onChanged, sel, onToggle, onToggleAll, moeda }: ListaProps) {
  const todos = leads.length > 0 && leads.every((l) => sel.has(l.id));
  return (
    <>
    <label className="o-small" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
      <input type="checkbox" className="t-lead-check" checked={todos} onChange={onToggleAll} />
      Selecionar todos os carregados
    </label>
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }} aria-label="Lista de leads">
      {leads.map((l) => (
        <li key={l.id} style={{ border: '1px solid var(--o-border)', borderRadius: 'var(--o-r-card)', padding: 'var(--space-3)', background: 'var(--o-card-inset)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', alignItems: 'flex-start' }}>
            <span style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-start', minWidth: 0 }}>
              <input type="checkbox" className="t-lead-check" style={{ marginTop: 3 }} checked={sel.has(l.id)} onChange={() => onToggle(l.id)} aria-label={`Selecionar ${l.nome?.trim() || 'lead sem nome'}`} />
              <NomeBtn l={l} onOpen={onOpen} />
            </span>
            <OrigemBadge organico={l.organico} />
          </div>
          <AvisoStatus l={l} />
          <div><StageChanger lead={l} onChanged={onChanged} moeda={moeda} /></div>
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
    </>
  );
}

export function TrafficLeads() {
  const ctx = useTraffic();
  const [busca, setBusca] = useState('');
  const q = useDebounced(busca.trim(), 350);
  const [formulario, setFormulario] = useState('');
  const [campanha, setCampanha] = useState('');
  const [etapa, setEtapa] = useState<LeadStage | ''>('');
  const [aberto, setAberto] = useState<string | null>(null);
  const [visao, setVisao] = useState<'lista' | 'funil'>(() => {
    try { return window.localStorage.getItem(VISAO_KEY) === 'funil' ? 'funil' : 'lista'; } catch { return 'lista'; }
  });
  const [funilKey, setFunilKey] = useState(0);
  const [patches, setPatches] = useState<Record<string, LeadDTO>>({});
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [loteDestino, setLoteDestino] = useState<LeadStage | ''>('');
  const [loteBusy, setLoteBusy] = useState(false);
  const [loteMsg, setLoteMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  const [reenvioBusy, setReenvioBusy] = useState(false);
  const etapaId = useId();
  const loteId = useId();
  const buscaId = useId();
  const formId = useId();
  const campId = useId();
  const [wrapRef, width] = useElementWidth<HTMLDivElement>();
  const compacto = width > 0 && width < 760;

  // Filters reset when the account changes.
  useEffect(() => { setFormulario(''); setCampanha(''); setBusca(''); setEtapa(''); setSel(new Set()); }, [ctx.conta]);
  useEffect(() => { setSel(new Set()); }, [q, formulario, campanha, etapa]);

  const escolherVisao = (v: 'lista' | 'funil') => {
    setVisao(v);
    try { window.localStorage.setItem(VISAO_KEY, v); } catch { /* sem armazenamento: só não lembra */ }
  };

  const filtrosBase = useMemo(
    () => ({ q: q || undefined, formulario: formulario || undefined, campanha: campanha || undefined }),
    [q, formulario, campanha],
  );
  // O filtro de etapa vale só na lista; o funil já separa por etapa.
  const filtros = useMemo(() => (visao === 'lista' && etapa ? { ...filtrosBase, etapa } : filtrosBase), [filtrosBase, etapa, visao]);
  const state = useTrafficApi<LeadsResponse>('leads', filtros);
  const campanhas = useTrafficApi<LeadsCampanhasResponse>('leads/campanhas');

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
    setPatches({});
    setSel(new Set());
  }, [state.data]);
  useEffect(() => () => reqRef.current?.abort(), []);

  const lista = useMemo(() => {
    const vistos = new Set<string>();
    const out: LeadDTO[] = [];
    for (const l of [...(state.data?.leads ?? []), ...extras]) {
      if (vistos.has(l.id)) continue;
      vistos.add(l.id);
      out.push(patches[l.id] ? { ...l, ...patches[l.id] } : l);
    }
    return out;
  }, [state.data, extras, patches]);

  // Contagem por etapa: a do servidor, ajustada pelas trocas feitas aqui desde a última carga.
  const contagem = useMemo(() => {
    const c: Record<LeadStage, number> = { NOVO: 0, CONTATO: 0, QUALIFICADO: 0, VENDA: 0, DESQUALIFICADO: 0, ...(state.data?.contagem_etapas ?? {}) };
    const originais = new Map<string, LeadStage>();
    for (const l of [...(state.data?.leads ?? []), ...extras]) originais.set(l.id, l.etapa);
    for (const [id, nl] of Object.entries(patches)) {
      const antes = originais.get(id);
      if (antes && antes !== nl.etapa) { c[antes] = Math.max(0, c[antes] - 1); c[nl.etapa] += 1; }
    }
    return c;
  }, [state.data, extras, patches]);

  const aplicarMudanca = (l: LeadDTO) => setPatches((m) => ({ ...m, [l.id]: l }));
  const alternar = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const alternarTodos = () => setSel((s) => (lista.length > 0 && lista.every((l) => s.has(l.id)) ? new Set() : new Set(lista.map((l) => l.id))));

  // Reenvio de avisos: o botão só aparece com os avisos do cliente ligados (painel admin → Avisos de leads)
  const avisos = useTrafficApi<LeadsAvisosStatus>('leads/avisos', undefined, { withPeriod: false });
  const podeReenviar = !!(avisos.data?.ativo && avisos.data.podeReenviar);
  const reenviar = async () => {
    if (sel.size === 0 || reenvioBusy || loteBusy) return;
    const ids = [...sel];
    const gap = avisos.data?.intervaloSegundos ?? 10;
    const minutos = Math.ceil(((ids.length - 1) * gap) / 60);
    const ok = await confirmDialog({
      title: 'Reenviar avisos?',
      message:
        `Reenviar o aviso de ${ids.length} ${ids.length === 1 ? 'lead' : 'leads'} para os contatos do cliente?\n` +
        `Os envios saem um a cada ${gap} segundos${ids.length > 1 ? ` (cerca de ${minutos} min no total)` : ''}.`,
      confirmLabel: 'Reenviar',
    });
    if (!ok) return;
    setReenvioBusy(true);
    setLoteMsg(null);
    try {
      const r = await reenviarAvisos(ctx.clientId, ctx.conta, ids);
      const partes = [`${fmtInt(r.enfileirados)} ${r.enfileirados === 1 ? 'aviso entrou' : 'avisos entraram'} na fila de reenvio`];
      if (r.jaNaFila) partes.push(`${fmtInt(r.jaNaFila)} já ${r.jaNaFila === 1 ? 'estava' : 'estavam'} na fila`);
      if (r.ignorados) partes.push(`${fmtInt(r.ignorados)} não ${r.ignorados === 1 ? 'pertence' : 'pertencem'} a esta conta`);
      const fim = r.previsaoSegundos > 0 ? ` Um a cada ${gap} s; o último sai em cerca de ${Math.max(1, Math.ceil(r.previsaoSegundos / 60))} min.` : '';
      setLoteMsg({ ok: true, texto: `${partes.join('; ')}.${fim}` });
      setSel(new Set());
      avisos.reload();
    } catch (e) {
      setLoteMsg({ ok: false, texto: `Não foi possível reenviar os avisos. ${asFailure(e).message}` });
      avisos.reload();
    } finally {
      setReenvioBusy(false);
    }
  };

  const lote = useStageChange(ctx.moeda);
  const moverLote = async () => {
    if (!loteDestino || sel.size === 0 || loteBusy) return;
    const ids = [...sel];
    const extras = await lote.perguntar(loteDestino, ids.length);
    if (!extras) return;
    setLoteBusy(true);
    setLoteMsg(null);
    try {
      const r = await moverLeadsEmLote(ctx.clientId, ctx.conta, ids, loteDestino, extras);
      setLoteMsg({ ok: true, texto: `${fmtInt(r.atualizados)} ${r.atualizados === 1 ? 'lead movido' : 'leads movidos'} para "${STAGE_LABEL[loteDestino]}"${r.ignorados ? `; ${fmtInt(r.ignorados)} não ${r.ignorados === 1 ? 'pôde' : 'puderam'} ser ${r.ignorados === 1 ? 'movido' : 'movidos'} (já estavam nessa etapa, foram alterados por outra pessoa ou não pertencem a esta conta)` : ''}.` });
      setSel(new Set());
      setLoteDestino('');
      state.reload();
      setFunilKey((k) => k + 1);
    } catch (e) {
      if (e instanceof LoteParcialError) {
        setLoteMsg({ ok: false, texto: 'Parte dos leads foi movida; tente de novo para os restantes.' });
        setSel(new Set());
        state.reload();
        setFunilKey((k) => k + 1);
      } else {
        setLoteMsg({ ok: false, texto: `Não foi possível mover os leads. ${asFailure(e).message}` });
      }
    } finally {
      setLoteBusy(false);
    }
  };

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
  const mostraEtapa = visao === 'lista';
  const formularios = state.data?.formularios ?? [];
  const opcoesCampanha = useMemo(
    () => [...(campanhas.data?.linhas ?? [])].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    [campanhas.data],
  );
  const filtrado = !!(q || formulario || campanha || (mostraEtapa && etapa));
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
          <>
          <div className="t-lead-seg no-print" role="group" aria-label="Forma de ver os leads">
            <button type="button" aria-pressed={visao === 'lista'} onClick={() => escolherVisao('lista')}>Lista</button>
            <button type="button" aria-pressed={visao === 'funil'} onClick={() => escolherVisao('funil')}>Funil</button>
          </div>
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
          </>
        }
      >
        <div role="search" aria-label="Filtrar leads" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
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
          {mostraEtapa && (
            <div style={fieldStyle}>
              <label htmlFor={etapaId} className="o-label">Etapa</label>
              <select id={etapaId} value={etapa} onChange={(e) => setEtapa(e.target.value as LeadStage | '')} style={controlStyle}>
                <option value="">Todas as etapas</option>
                {LEAD_STAGES.map((et) => <option key={et} value={et}>{STAGE_LABEL[et]} ({fmtInt(contagem[et])})</option>)}
              </select>
            </div>
          )}
        </div>
        {filtrado && (
          <div>
            <button type="button" className="o-btn o-btn--ghost" onClick={() => { setBusca(''); setFormulario(''); setCampanha(''); setEtapa(''); }}>
              Limpar filtros
            </button>
          </div>
        )}

        {visao === 'funil' ? (
          <LeadsFunnel
            filtros={filtrosBase}
            onOpen={setAberto}
            refreshKey={funilKey}
            onChanged={() => { state.reload(); }}
          />
        ) : (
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
              action={filtrado ? { label: 'Limpar filtros', onClick: () => { setBusca(''); setFormulario(''); setCampanha(''); setEtapa(''); } } : undefined}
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
              {(sel.size > 0 || loteMsg) && (
                <div className="t-lead-bulk" role="region" aria-label="Ações em lote">
                  {sel.size > 0 && (
                    <>
                      <strong className="o-small">{fmtInt(sel.size)} {sel.size === 1 ? 'selecionado' : 'selecionados'}</strong>
                      <label htmlFor={loteId} className="o-sr-only">Mover selecionados para a etapa</label>
                      <select id={loteId} value={loteDestino} onChange={(e) => setLoteDestino(e.target.value as LeadStage | '')} style={{ ...controlStyle, width: 'auto', minWidth: 170 }}>
                        <option value="">Mover {sel.size} {sel.size === 1 ? 'selecionado' : 'selecionados'} para…</option>
                        {LEAD_STAGES.map((et) => <option key={et} value={et}>{STAGE_LABEL[et]}</option>)}
                      </select>
                      <button type="button" className="o-btn o-btn--primary" onClick={moverLote} disabled={!loteDestino || loteBusy} aria-busy={loteBusy || undefined}>
                        {loteBusy ? 'Movendo…' : 'Mover'}
                      </button>
                      {podeReenviar && (
                        <button type="button" className="o-btn o-btn--ghost" onClick={reenviar} disabled={reenvioBusy || loteBusy} aria-busy={reenvioBusy || undefined} title={`Reenvia o aviso de novo lead aos contatos do cliente, um a cada ${avisos.data?.intervaloSegundos ?? 10} segundos`}>
                          <Send size={14} aria-hidden="true" />
                          {reenvioBusy ? 'Enfileirando…' : 'Reenviar aviso'}
                        </button>
                      )}
                      {!podeReenviar && avisos.data && (
                        <span className="o-muted o-small">
                          {avisos.data.ativo
                            ? 'Reenviar aviso indisponível: seu perfil não tem permissão para reenviar.'
                            : 'Reenviar aviso indisponível: o aviso de novo lead não está ativo para este cliente.'}
                        </span>
                      )}
                      <button type="button" className="o-btn o-btn--ghost" onClick={() => setSel(new Set())} disabled={loteBusy || reenvioBusy}>Limpar seleção</button>
                    </>
                  )}
                  {loteMsg && <span className={loteMsg.ok ? 'o-small' : 'o-small t-stage-err'} role={loteMsg.ok ? 'status' : 'alert'} style={{ margin: 0 }}>{loteMsg.texto}</span>}
                </div>
              )}
              {(() => {
                const props: ListaProps = { leads: lista, onOpen: setAberto, onChanged: aplicarMudanca, sel, onToggle: alternar, onToggleAll: alternarTodos, moeda: ctx.moeda };
                return compacto ? <LeadsCards {...props} /> : <LeadsTable {...props} />;
              })()}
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
        )}
      </Card>

      {lote.dialogs}
      <LeadDetail leadId={aberto} onClose={() => setAberto(null)} onChanged={(l) => { aplicarMudanca(l); setFunilKey((k) => k + 1); }} />
    </div>
  );
}

export default TrafficLeads;
