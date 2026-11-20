import { useEffect, useId, useMemo, useState } from 'react';
import { AlertTriangle, AtSign, Clock, Download, ExternalLink, MessageCircleReply, Target } from 'lucide-react';
import { organicRequest, useOrganic, useOrganicApi, type ApiFailure } from './ui/api';
import { Card } from './ui/Card';
import { DataGate, EmptyState, ErrorState } from './ui/StateViews';
import { ChipGroup } from './ui/ChipGroup';
import { KpiCard } from './ui/KpiCard';
import { PostThumb } from './ui/PostCard';
import { CommentActions } from './ui/CommentActions';
import { downloadCsv } from './ui/csv';
import { kpiLabel } from './ui/glossary';
import { CATEGORY_LABELS, fmtDateTimeBRT, fmtDuracaoMin, fmtInt, fmtRelative, fmtPct, safeUrl } from './ui/format';
import { CommentQueue } from './features/CommentQueue';
import { inputStyle } from './OrganicContents';
import type { CategoriaComentario, ComentarioDTO, ComentarioStatus, ComentariosResponse, ComentariosResumo } from './organic.types';

type FiltroCategoria = 'todas' | CategoriaComentario;
type FiltroStatus = 'todos' | 'pendente' | 'respondido' | 'ignorado';

const CATEGORIAS: CategoriaComentario[] = ['possivel_lead', 'pergunta', 'critica', 'elogio', 'marcou_alguem', 'outros'];
const STATUS_OPCOES: Array<{ value: FiltroStatus; label: string }> = [
  { value: 'todos', label: 'Todos' },
  { value: 'pendente', label: 'Pendentes' },
  { value: 'respondido', label: 'Respondidos' },
  { value: 'ignorado', label: 'Ignorados' },
];
const STATUS_LABEL: Record<ComentarioStatus, string> = { PENDENTE: 'Pendente', RESPONDIDO: 'Respondido', IGNORADO: 'Ignorado' };
const STATUS_TONE: Record<ComentarioStatus, string> = { PENDENTE: 'o-badge--warn', RESPONDIDO: 'o-badge--pos', IGNORADO: '' };

const PAGE = 50;
const MAX_LIMIT = 200;
const META_RESPOSTA_PCT = 90;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

function ResumoCards({ r }: { r: ComentariosResumo }) {
  const resp = kpiLabel('pctRespondidos');
  const tempo = kpiLabel('medianaPrimeiraResposta');
  const em2h = kpiLabel('pctRespondidosEm2h');
  const noAlvo = r.pctRespondidos !== null && r.pctRespondidos >= META_RESPOSTA_PCT;
  return (
    <div className="o-grid">
      <KpiCard
        label={resp.label}
        tooltip={resp.tooltip}
        value={fmtPct(r.pctRespondidos)}
        neutral
        sub={`${fmtInt(r.respondidos)} de ${fmtInt(r.base)} comentários · meta: ${META_RESPOSTA_PCT}%`}
        badge={
          r.pctRespondidos === null ? undefined : (
            <span className={`o-badge ${noAlvo ? 'o-badge--pos' : 'o-badge--warn'}`}>
              <Target size={12} aria-hidden="true" /> {noAlvo ? 'Na meta' : 'Abaixo da meta'}
            </span>
          )
        }
      />
      <KpiCard
        label={tempo.label}
        tooltip={tempo.tooltip}
        value={fmtDuracaoMin(r.medianaPrimeiraRespostaMin)}
        neutral
        sub={`n = ${fmtInt(r.nAmostraTempo)} respostas`}
      />
      <KpiCard label={em2h.label} tooltip={em2h.tooltip} value={fmtPct(r.pctRespondidosEm2h)} neutral />
      <KpiCard
        label="Pendentes"
        tooltip="Comentários de outras pessoas ainda sem resposta. Abaixo, quantos são possíveis leads e críticas."
        value={fmtInt(r.pendentes)}
        neutral
        sub={`${fmtInt(r.pendentesLeads)} ${r.pendentesLeads === 1 ? 'possível lead' : 'possíveis leads'} · ${fmtInt(r.pendentesCriticas)} ${r.pendentesCriticas === 1 ? 'crítica' : 'críticas'}`}
      />
    </div>
  );
}

function Sinais({ c }: { c: ComentarioDTO }) {
  const itens: React.ReactNode[] = [];
  if (c.sinais.lead) {
    itens.push(
      <span key="lead" className="o-badge o-badge--pos">
        <Target size={12} aria-hidden="true" /> Sinal de compra{c.sinais.termosLead.length > 0 ? `: ${c.sinais.termosLead.join(', ')}` : ''}
      </span>,
    );
  }
  if (c.sinais.critica) {
    itens.push(
      <span key="critica" className="o-badge o-badge--neg">
        <AlertTriangle size={12} aria-hidden="true" /> Crítica
      </span>,
    );
  }
  if (c.sinais.marcouAlguem) {
    itens.push(
      <span key="marcou" className="o-badge o-badge--info">
        <AtSign size={12} aria-hidden="true" /> Marcou alguém
      </span>,
    );
  }
  return itens.length > 0 ? <>{itens}</> : null;
}

function ComentarioLinha({ c, podeResponder, onChanged }: { c: ComentarioDTO; podeResponder: boolean; onChanged: (c: ComentarioDTO) => void }) {
  const link = safeUrl(c.midiaPermalink);
  return (
    <li className="o-card" style={{ padding: 'var(--o-s3, 12px)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
      <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-start', minWidth: 0 }}>
        <PostThumb src={c.midiaThumbnail} alt={c.midiaLegenda ? `Publicação: ${c.midiaLegenda}` : 'Publicação comentada'} size={44} />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center', fontSize: 'var(--fs-sm)', overflowWrap: 'anywhere', minWidth: 0 }}>
            <strong style={{ color: 'var(--o-text)' }}>@{c.usuario}</strong>
            <span className="o-muted">{fmtDateTimeBRT(c.timestamp)}</span>
            <span className="o-badge">{CATEGORY_LABELS[c.categoria]}</span>
            {c.doPerfil ? (
              <span className="o-badge o-badge--info">Resposta do perfil</span>
            ) : (
              <span className={`o-badge ${STATUS_TONE[c.status]}`}>{STATUS_LABEL[c.status]}</span>
            )}
            {c.status === 'RESPONDIDO' && c.fonteResposta === 'meta' && (
              <span className="o-muted">
                <MessageCircleReply size={12} aria-hidden="true" /> Respondido pelo perfil no Instagram{c.respondidoEm ? ` em ${fmtDateTimeBRT(c.respondidoEm)}` : ''}
              </span>
            )}
            {c.status === 'RESPONDIDO' && c.fonteResposta !== 'meta' && c.respondidoEm && (
              <span className="o-muted">Marcado em {fmtDateTimeBRT(c.respondidoEm)}</span>
            )}
            {c.status === 'PENDENTE' && c.sla && (
              <span className={`o-badge ${c.sla === 'atrasado' ? 'o-badge--neg' : c.sla === 'atencao' ? 'o-badge--warn' : ''}`}>
                <Clock size={12} aria-hidden="true" /> {fmtRelative(c.timestamp)}
                {c.sla === 'atrasado' ? ' (atrasado)' : c.sla === 'atencao' ? ' (atenção)' : ''}
              </span>
            )}
          </div>
          <p style={{ margin: 0, overflowWrap: 'anywhere', color: 'var(--o-text)' }}>{c.texto ?? ''}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center', fontSize: 'var(--fs-sm)', overflowWrap: 'anywhere', minWidth: 0 }}>
            <Sinais c={c} />
            {c.likeCount > 0 && <span className="o-muted">{fmtInt(c.likeCount)} curtidas</span>}
          </div>
          <p className="o-muted" style={{ margin: 0, fontSize: 'var(--fs-sm)', overflowWrap: 'anywhere' }}>
            Em: {c.midiaLegenda || 'publicação sem legenda'}
            {link && (
              <>
                {' · '}
                <a href={link} target="_blank" rel="noopener noreferrer">
                  Ver publicação <ExternalLink size={11} aria-hidden="true" />
                  <span className="o-sr-only"> (abre em nova aba)</span>
                </a>
              </>
            )}
          </p>
        </div>
      </div>
      {!c.doPerfil && <CommentActions comentario={c} podeResponderPeloPainel={podeResponder} onChanged={onChanged} compact />}
    </li>
  );
}

export function OrganicComments() {
  const ctx = useOrganic();
  const [categoria, setCategoria] = useState<FiltroCategoria>('todas');
  const [status, setStatus] = useState<FiltroStatus>('todos');
  const [busca, setBusca] = useState('');
  const buscaDebounced = useDebounced(busca.trim(), 300);
  const [paginas, setPaginas] = useState(1);
  const buscaId = useId();

  // Até 200 itens o "Carregar mais" só aumenta o limit (o recarregamento após uma ação mantém tudo);
  // além disso, páginas extras vêm por offset.
  const limit = Math.min(MAX_LIMIT, PAGE * paginas);
  const params = useMemo(
    () => ({
      categoria: categoria === 'todas' ? undefined : categoria,
      status,
      busca: buscaDebounced || undefined,
      limit,
      offset: 0,
    }),
    [categoria, status, buscaDebounced, limit],
  );
  const state = useOrganicApi<ComentariosResponse>('comentarios', { params, withPeriodo: false });

  const filtroKey = `${categoria}|${status}|${buscaDebounced}`;
  const [extras, setExtras] = useState<ComentarioDTO[]>([]);
  const [carregandoExtra, setCarregandoExtra] = useState(false);
  const [erroExtra, setErroExtra] = useState<ApiFailure | null>(null);
  const [alterados, setAlterados] = useState<Record<string, ComentarioDTO>>({});

  // Filtro novo: volta para a primeira página.
  useEffect(() => {
    setPaginas(1);
    setExtras([]);
    setErroExtra(null);
  }, [filtroKey]);

  // Dados novos do servidor (refresh após ação/sync) substituem as alterações locais e descartam
  // as páginas extras por offset, que ficariam desatualizadas; o "Carregar mais" as busca de novo.
  // As páginas até 200 vêm no próprio refetch (limit), então não precisam ser resetadas.
  useEffect(() => {
    setAlterados({});
    setExtras([]);
    setErroExtra(null);
  }, [state.data]);

  const base = state.data?.comentarios ?? [];
  const lista = useMemo(() => {
    const vistos = new Set<string>();
    const out: ComentarioDTO[] = [];
    for (const c of [...base, ...extras]) {
      if (vistos.has(c.id)) continue;
      vistos.add(c.id);
      out.push(alterados[c.id] ?? c);
    }
    return out;
  }, [base, extras, alterados]);

  const total = state.data?.total ?? 0;
  const temMais = lista.length < total;

  const carregarMais = async () => {
    if (limit < MAX_LIMIT) {
      setPaginas((p) => p + 1);
      return;
    }
    setCarregandoExtra(true);
    setErroExtra(null);
    const r = await organicRequest<ComentariosResponse>(ctx, 'comentarios', {
      params: { ...params, limit: PAGE, offset: MAX_LIMIT + extras.length },
    });
    setCarregandoExtra(false);
    if (r.ok) setExtras((e) => [...e, ...r.data.comentarios]);
    else setErroExtra(r.error);
  };

  const onChanged = (c: ComentarioDTO) => setAlterados((m) => ({ ...m, [c.id]: c }));

  const exportarCsv = () => {
    downloadCsv<ComentarioDTO>('comentarios.csv', lista, [
      { header: 'Data (BRT)', value: (c) => fmtDateTimeBRT(c.timestamp) },
      { header: 'Usuário', value: (c) => `@${c.usuario}` },
      { header: 'Comentário', value: (c) => c.texto ?? '' },
      { header: 'Categoria', value: (c) => CATEGORY_LABELS[c.categoria] },
      { header: 'Termos de compra', value: (c) => c.sinais.termosLead.join(', ') },
      { header: 'Status', value: (c) => STATUS_LABEL[c.status] },
      { header: 'Respondido em (BRT)', value: (c) => (c.respondidoEm ? fmtDateTimeBRT(c.respondidoEm) : null) },
      { header: 'Curtidas', value: (c) => c.likeCount },
      { header: 'Publicação', value: (c) => c.midiaLegenda },
      { header: 'Link da publicação', value: (c) => safeUrl(c.midiaPermalink) },
    ]);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4, 16px)' }}>
      <CommentQueue />

      {state.data && <ResumoCards r={state.data.resumo} />}

      <Card
        title="Todos os comentários"
        subtitle="Comentários de outras pessoas nas publicações, do mais recente ao mais antigo."
        actions={
          <button type="button" className="o-btn o-btn--ghost no-print" onClick={exportarCsv} disabled={lista.length === 0}>
            <Download size={14} aria-hidden="true" />
            Exportar CSV
          </button>
        }
      >
        <div role="search" aria-label="Filtrar comentários" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginBottom: 'var(--space-3)' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
            <span className="o-label">Categoria</span>
            <ChipGroup<FiltroCategoria>
              ariaLabel="Categoria"
              size="sm"
              options={[{ value: 'todas', label: 'Todas' }, ...CATEGORIAS.map((k) => ({ value: k as FiltroCategoria, label: CATEGORY_LABELS[k] }))]}
              value={categoria}
              onChange={setCategoria}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
            <span className="o-label">Status</span>
            <ChipGroup<FiltroStatus> ariaLabel="Status" size="sm" options={STATUS_OPCOES} value={status} onChange={setStatus} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', maxWidth: 340, width: '100%' }}>
            <label htmlFor={buscaId} className="o-label">Buscar</label>
            <input
              id={buscaId}
              type="search"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Texto ou usuário"
              style={inputStyle}
            />
          </div>
        </div>

        <DataGate<ComentariosResponse>
          state={state}
          loadingVariant="list"
          isEmpty={(d) => d.comentarios.length === 0}
          empty={
            <EmptyState
              title="Nenhum comentário encontrado"
              description={
                categoria !== 'todas' || status !== 'todos' || buscaDebounced
                  ? 'Nenhum comentário corresponde aos filtros.'
                  : 'Ainda não há comentários de outras pessoas armazenados para esta conta.'
              }
            />
          }
        >
          {(d) => (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', opacity: state.stale ? 0.6 : 1 }} aria-busy={state.stale || undefined}>
              <p className="o-muted" style={{ margin: 0 }} aria-live="polite">
                Mostrando {fmtInt(lista.length)} de {fmtInt(d.total)}
                {!d.podeResponderPeloPainel && ' · respostas são feitas no Instagram e marcadas aqui'}
              </p>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                {lista.map((c) => (
                  <ComentarioLinha key={c.id} c={c} podeResponder={d.podeResponderPeloPainel} onChanged={onChanged} />
                ))}
              </ul>
              {erroExtra && <ErrorState title="Não foi possível carregar mais comentários." error={erroExtra} onRetry={carregarMais} />}
              {temMais && (
                <button
                  type="button"
                  className="o-btn o-btn--ghost no-print"
                  style={{ alignSelf: 'center' }}
                  onClick={carregarMais}
                  disabled={carregandoExtra || state.loading}
                >
                  {carregandoExtra || state.loading ? 'Carregando…' : `Carregar mais (${fmtInt(total - lista.length)} restantes)`}
                </button>
              )}
            </div>
          )}
        </DataGate>
      </Card>
    </div>
  );
}

export default OrganicComments;
