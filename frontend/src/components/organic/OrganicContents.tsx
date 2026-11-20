import { useEffect, useId, useMemo, useState } from 'react';
import { Download, ExternalLink, Plus, Settings2, Trash2 } from 'lucide-react';
import { organicRequest, useOrganic, useOrganicApi } from './ui/api';
import { Card } from './ui/Card';
import { DataGate, EmptyState, ErrorState, LoadingState, PartialBadge } from './ui/StateViews';
import { ChipGroup } from './ui/ChipGroup';
import { Modal } from './ui/Modal';
import { PostCard, PostThumb } from './ui/PostCard';
import { InfoTip } from './ui/InfoTip';
import { downloadCsv } from './ui/csv';
import { GLOSSARY } from './ui/glossary';
import {
  CATEGORY_LABELS,
  DASH,
  FORMAT_LABELS,
  fmtDateTimeBRT,
  fmtDec,
  fmtInt,
  fmtPct,
  safeUrl,
} from './ui/format';
import type {
  ConteudoDetalheResponse,
  ConteudosResponse,
  FormatoKey,
  PeriodoInfo,
  PostDTO,
  PreferenciasTemasRequest,
  PreferenciasTemasResponse,
  TemaConfigDTO,
} from './organic.types';

type FiltroFormato = 'TODOS' | FormatoKey;
type Ordenacao = 'recentes' | 'alcance' | 'intencao' | 'taxa' | 'salvos';

/** Stories não entram em /conteudos (têm aba própria). */
const FORMATOS: FormatoKey[] = ['REELS', 'CAROUSEL', 'IMAGE', 'FEED_VIDEO'];

const ORDENACOES: Array<{ value: Ordenacao; label: string }> = [
  { value: 'recentes', label: 'Mais recentes' },
  { value: 'alcance', label: 'Alcance' },
  { value: 'intencao', label: 'Salvos + compartilhamentos por mil' },
  { value: 'taxa', label: 'Taxa de engajamento' },
  { value: 'salvos', label: 'Salvamentos' },
];

const TEMA_TODOS = '__todos__';

export const inputStyle: React.CSSProperties = {
  background: 'var(--o-card-inset, #0B0F19)',
  border: '1px solid var(--o-border, rgba(255,255,255,0.12))',
  borderRadius: 'var(--o-r-btn, 6px)',
  color: 'var(--o-text, #F8FAFC)',
  fontSize: 'var(--fs-md)',
  padding: '8px 10px',
  minHeight: 36,
  maxWidth: '100%',
};

function normalizar(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Nulos sempre no fim, qualquer que seja a ordem. */
function cmpDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function valorOrdenacao(p: PostDTO, o: Ordenacao): number | null {
  switch (o) {
    case 'alcance': return p.reach;
    case 'intencao': return p.intencaoPorMil;
    case 'taxa': return p.taxaEngajamento;
    case 'salvos': return p.saved;
    default: return Date.parse(p.timestamp) || null;
  }
}

export function PeriodoLinha({ periodo }: { periodo: PeriodoInfo | null | undefined }) {
  if (!periodo) return null;
  const parcial = periodo.cobertura.diasComDados < periodo.cobertura.diasNoPeriodo;
  return (
    <p className="o-muted" style={{ margin: 0, display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
      <span>
        <strong style={{ color: 'var(--o-text)' }}>{periodo.label}</strong>
        {periodo.comparacao ? <> · comparado com {periodo.comparacao.label}</> : null}
      </span>
      {parcial && (
        <PartialBadge>
          Dados parciais: {periodo.cobertura.diasComDados} de {periodo.cobertura.diasNoPeriodo} dias
        </PartialBadge>
      )}
    </p>
  );
}

export function OrganicContents() {
  const { canEditPreferences } = useOrganic();
  const state = useOrganicApi<ConteudosResponse>('conteudos');

  const [formato, setFormato] = useState<FiltroFormato>('TODOS');
  const [tema, setTema] = useState<string>(TEMA_TODOS);
  const [busca, setBusca] = useState('');
  const [ordem, setOrdem] = useState<Ordenacao>('recentes');
  const [aberto, setAberto] = useState<PostDTO | null>(null);
  const [editorTemas, setEditorTemas] = useState(false);
  const buscaId = useId();
  const ordemId = useId();
  const temaId = useId();

  const data = state.data;
  const temas = data?.temasDisponiveis ?? [];

  // Tema escolhido que deixou de existir (preferências mudaram) volta para "Todos".
  useEffect(() => {
    if (tema !== TEMA_TODOS && !temas.includes(tema)) setTema(TEMA_TODOS);
  }, [temas, tema]);

  const filtrados = useMemo(() => {
    if (!data) return [];
    const q = normalizar(busca.trim());
    const lista = data.posts.filter((p) => {
      if (formato !== 'TODOS' && p.formato !== formato) return false;
      if (tema !== TEMA_TODOS && p.tema !== tema) return false;
      if (q && !normalizar(p.legenda ?? '').includes(q)) return false;
      return true;
    });
    return [...lista].sort((a, b) => cmpDesc(valorOrdenacao(a, ordem), valorOrdenacao(b, ordem)));
  }, [data, formato, tema, busca, ordem]);

  const filtroAtivo = formato !== 'TODOS' || tema !== TEMA_TODOS || busca.trim() !== '';

  const exportarCsv = () => {
    downloadCsv<PostDTO>(`conteudos-${data?.periodo.de ?? ''}-${data?.periodo.ate ?? ''}.csv`, filtrados, [
      { header: 'Data (BRT)', value: (p) => fmtDateTimeBRT(p.timestamp) },
      { header: 'Formato', value: (p) => FORMAT_LABELS[p.formato] },
      { header: 'Tema', value: (p) => p.tema },
      { header: 'Legenda', value: (p) => p.legenda },
      { header: 'Alcance', value: (p) => p.reach },
      { header: 'Visualizações', value: (p) => p.views },
      { header: 'Curtidas', value: (p) => p.likes },
      { header: 'Comentários', value: (p) => p.comments },
      { header: 'Salvamentos', value: (p) => p.saved },
      { header: 'Compartilhamentos', value: (p) => p.shares },
      { header: 'Interações', value: (p) => p.totalInteractions },
      { header: 'Visitas ao perfil', value: (p) => p.profileVisits },
      { header: 'Seguidores', value: (p) => p.follows },
      { header: 'Taxa de engajamento (%)', value: (p) => p.taxaEngajamento },
      { header: 'Salvos + compartilhamentos por mil', value: (p) => p.intencaoPorMil },
      { header: 'Em maturação', value: (p) => (p.maturando ? 'Sim' : 'Não') },
      { header: 'Link', value: (p) => safeUrl(p.permalink) },
    ]);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4, 16px)' }}>
      <Card
        title="Conteúdos do período"
        subtitle={data ? <PeriodoLinha periodo={data.periodo} /> : undefined}
        actions={
          <div className="no-print" style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            {canEditPreferences && (
              <button type="button" className="o-btn o-btn--ghost" onClick={() => setEditorTemas(true)}>
                <Settings2 size={14} aria-hidden="true" />
                Temas
              </button>
            )}
            <button type="button" className="o-btn o-btn--ghost" onClick={exportarCsv} disabled={filtrados.length === 0}>
              <Download size={14} aria-hidden="true" />
              Exportar CSV
            </button>
          </div>
        }
      >
        <div role="search" aria-label="Filtrar conteúdos" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
            <span className="o-label">Formato</span>
            <ChipGroup<FiltroFormato>
              ariaLabel="Formato"
              size="sm"
              options={[{ value: 'TODOS', label: 'Todos' }, ...FORMATOS.map((f) => ({ value: f as FiltroFormato, label: FORMAT_LABELS[f] }))]}
              value={formato}
              onChange={setFormato}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'flex-end' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', flex: '1 1 200px', minWidth: 0 }}>
              <label htmlFor={buscaId} className="o-label">Buscar na legenda</label>
              <input
                id={buscaId}
                type="search"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Palavra da legenda"
                style={inputStyle}
              />
            </div>
            {temas.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', flex: '0 1 200px', minWidth: 0 }}>
                <label htmlFor={temaId} className="o-label">Tema</label>
                <select id={temaId} value={tema} onChange={(e) => setTema(e.target.value)} style={inputStyle}>
                  <option value={TEMA_TODOS}>Todos os temas</option>
                  {temas.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', flex: '0 1 240px', minWidth: 0 }}>
              <label htmlFor={ordemId} className="o-label">Ordenar por</label>
              <select id={ordemId} value={ordem} onChange={(e) => setOrdem(e.target.value as Ordenacao)} style={inputStyle}>
                {ORDENACOES.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
          </div>
          {data && (
            <p className="o-muted" style={{ margin: 0 }}>
              Mediana do período: taxa de engajamento {fmtPct(data.referencia.medianaTaxaEngajamento, 2)} · salvos + compartilhamentos por mil{' '}
              {fmtDec(data.referencia.medianaIntencaoPorMil)} · alcance {fmtInt(data.referencia.medianaAlcance)} (n = {fmtInt(data.referencia.n)})
            </p>
          )}
        </div>
      </Card>

      <DataGate<ConteudosResponse>
        state={state}
        loadingVariant="list"
        isEmpty={(d) => d.posts.length === 0}
        empty={<EmptyState description="Não há publicações neste período. Tente ampliar o período." />}
      >
        {(d) =>
          filtrados.length === 0 ? (
            <EmptyState
              title="Nenhuma publicação com esses filtros"
              description={`${fmtInt(d.posts.length)} publicações no período, nenhuma corresponde aos filtros.`}
              action={
                filtroAtivo
                  ? {
                      label: 'Limpar filtros',
                      onClick: () => {
                        setFormato('TODOS');
                        setTema(TEMA_TODOS);
                        setBusca('');
                      },
                    }
                  : undefined
              }
            />
          ) : (
            <section aria-label="Publicações" aria-busy={state.stale || undefined} style={{ opacity: state.stale ? 0.6 : 1 }}>
              <p className="o-muted" style={{ margin: '0 0 var(--space-2)' }} aria-live="polite">
                {fmtInt(filtrados.length)} de {fmtInt(d.total)} publicações
              </p>
              <div className="o-grid">
                {filtrados.map((p) => (
                  <PostCard
                    key={p.id}
                    post={p}
                    destaque={ordem === 'taxa' ? 'engajamento' : ordem === 'alcance' ? 'alcance' : 'intencao'}
                    referencia={d.referencia}
                    onOpen={setAberto}
                  />
                ))}
              </div>
            </section>
          )
        }
      </DataGate>

      {aberto && <PostDetalheModal post={aberto} onClose={() => setAberto(null)} />}
      {editorTemas && <TemasEditorModal onClose={() => setEditorTemas(false)} />}
    </div>
  );
}

function Metrica({ label, valor, tip }: { label: string; valor: string; tip?: string }) {
  return (
    <div className="o-kpi" style={{ minWidth: 0 }}>
      <div className="o-label" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }}>
        {label}
        {tip && <InfoTip text={tip} />}
      </div>
      <div className="o-kpi-value" style={{ fontSize: 'var(--fs-lg)' }}>{valor}</div>
    </div>
  );
}

function PostDetalheModal({ post, onClose }: { post: PostDTO; onClose: () => void }) {
  const state = useOrganicApi<ConteudoDetalheResponse>(`conteudos/${encodeURIComponent(post.id)}`, { withPeriodo: false });
  const p = state.data?.post ?? post;
  const link = safeUrl(p.permalink);
  const titulo = `${FORMAT_LABELS[p.formato]} de ${fmtDateTimeBRT(p.timestamp)}`;

  return (
    <Modal open onClose={onClose} title={titulo} size="lg">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <PostThumb src={p.thumbnailUrl} alt={p.legenda ? `Miniatura: ${p.legenda.slice(0, 80)}` : 'Miniatura da publicação'} size={96} />
          <div style={{ flex: '1 1 220px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            <p style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: 'var(--o-text-2)' }}>
              {p.legenda || 'Sem legenda'}
            </p>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              {p.maturando && <span className="o-badge o-badge--info">Em maturação</span>}
              {p.tema && <span className="o-badge">{p.tema}</span>}
              {p.impulsionado === true && <span className="o-badge o-badge--warn">Impulsionado</span>}
            </div>
            {link && (
              <a href={link} target="_blank" rel="noopener noreferrer" className="o-btn o-btn--ghost" style={{ alignSelf: 'flex-start' }}>
                <ExternalLink size={14} aria-hidden="true" />
                Ver no Instagram
              </a>
            )}
          </div>
        </div>

        {p.avisosPtPt.length > 0 && (
          <div role="note" className="o-state" style={{ padding: 'var(--space-3)' }}>
            <strong>Revise a legenda (português de Portugal):</strong>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {p.avisosPtPt.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 130px), 1fr))', gap: 'var(--space-3)' }}>
          <Metrica label="Alcance" valor={fmtInt(p.reach)} />
          <Metrica label="Visualizações" valor={fmtInt(p.views)} />
          <Metrica label="Curtidas" valor={fmtInt(p.likes)} />
          <Metrica label="Comentários" valor={fmtInt(p.comments)} />
          <Metrica label="Salvamentos" valor={fmtInt(p.saved)} />
          <Metrica label="Compartilhamentos" valor={fmtInt(p.shares)} />
          <Metrica label="Interações" valor={fmtInt(p.totalInteractions)} />
          <Metrica label={GLOSSARY.taxaEngajamentoPost.label} tip={GLOSSARY.taxaEngajamentoPost.tooltip} valor={fmtPct(p.taxaEngajamento, 2)} />
          <Metrica label={GLOSSARY.intencaoPorMil.label} tip={GLOSSARY.intencaoPorMil.tooltip} valor={fmtDec(p.intencaoPorMil)} />
          <Metrica label="Seguidores ganhos" valor={p.follows === null ? (p.formato === 'REELS' ? 'n/d (Reels)' : DASH) : fmtInt(p.follows)} />
          <Metrica label="Visitas ao perfil" valor={p.profileVisits === null ? (p.formato === 'REELS' ? 'n/d (Reels)' : DASH) : fmtInt(p.profileVisits)} />
          <Metrica label={GLOSSARY.visitasPerfilPorMil.label} tip={GLOSSARY.visitasPerfilPorMil.tooltip} valor={fmtDec(p.visitasPerfilPorMil)} />
          <Metrica label={GLOSSARY.seguidoresPorMil.label} tip={GLOSSARY.seguidoresPorMil.tooltip} valor={fmtDec(p.seguidoresPorMil)} />
          {p.formato === 'REELS' && (
            <Metrica label={GLOSSARY.avgWatch.label} tip={GLOSSARY.avgWatch.tooltip} valor={p.avgWatchTimeS === null ? DASH : `${fmtDec(p.avgWatchTimeS)} s`} />
          )}
        </div>

        <section aria-labelledby="detalhe-comentarios-titulo" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <h3 id="detalhe-comentarios-titulo" className="o-card-title" style={{ margin: 0 }}>Comentários desta publicação</h3>
          {state.loading && !state.data ? (
            <LoadingState variant="list" label="Carregando comentários…" />
          ) : state.error ? (
            <ErrorState title="Não foi possível carregar os comentários." error={state.error} onRetry={state.reload} />
          ) : !state.data || state.data.comentarios.length === 0 ? (
            <EmptyState title="Sem comentários" description="Nenhum comentário armazenado para esta publicação." />
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              {state.data.comentarios.map((c) => (
                <li key={c.id} style={{ borderBottom: '1px solid var(--o-border)', paddingBottom: 'var(--space-2)', marginLeft: c.parentId ? 16 : 0 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center', fontSize: 'var(--fs-sm)' }}>
                    <strong style={{ color: 'var(--o-text)' }}>@{c.usuario}</strong>
                    <span className="o-muted">{fmtDateTimeBRT(c.timestamp)}</span>
                    {c.doPerfil ? <span className="o-badge o-badge--info">Resposta do perfil</span> : <span className="o-badge">{CATEGORY_LABELS[c.categoria]}</span>}
                  </div>
                  <p style={{ margin: 'var(--space-1) 0 0', overflowWrap: 'anywhere', color: 'var(--o-text-2)' }}>{c.texto ?? ''}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Modal>
  );
}

const MAX_TEMAS = 20;

interface TemaRascunho {
  nome: string;
  palavras: string;
}

function validarTemas(lista: TemaRascunho[]): { temas: TemaConfigDTO[]; erro: string | null } {
  if (lista.length > MAX_TEMAS) return { temas: [], erro: `Máximo de ${MAX_TEMAS} temas.` };
  const temas: TemaConfigDTO[] = [];
  for (const [i, t] of lista.entries()) {
    const nome = t.nome.trim();
    const palavras = Array.from(new Set(t.palavras.split(/[,;\n]/).map((w) => w.trim()).filter(Boolean)));
    if (nome.length < 1 || nome.length > 40) return { temas: [], erro: `Tema ${i + 1}: o nome deve ter de 1 a 40 caracteres.` };
    if (palavras.length < 1 || palavras.length > 30) return { temas: [], erro: `Tema "${nome}": informe de 1 a 30 palavras-chave.` };
    const invalida = palavras.find((w) => w.length < 2 || w.length > 30);
    if (invalida) return { temas: [], erro: `Tema "${nome}": "${invalida}" deve ter de 2 a 30 caracteres.` };
    temas.push({ nome, palavras });
  }
  return { temas, erro: null };
}

function TemasEditorModal({ onClose }: { onClose: () => void }) {
  const ctx = useOrganic();
  const state = useOrganicApi<PreferenciasTemasResponse>('preferencias/temas', { withPeriodo: false });
  const [rascunho, setRascunho] = useState<TemaRascunho[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const baseId = useId();

  useEffect(() => {
    if (rascunho === null && state.data) {
      setRascunho(state.data.temas.map((t) => ({ nome: t.nome, palavras: t.palavras.join(', ') })));
    }
  }, [state.data, rascunho]);

  const salvar = async () => {
    if (!rascunho) return;
    const v = validarTemas(rascunho);
    if (v.erro) {
      setErro(v.erro);
      return;
    }
    setErro(null);
    setSalvando(true);
    const body: PreferenciasTemasRequest = { temas: v.temas };
    const r = await organicRequest<PreferenciasTemasResponse>(ctx, 'preferencias/temas', { method: 'PUT', body });
    setSalvando(false);
    if (!r.ok) {
      setErro(r.error.message);
      return;
    }
    ctx.requestRefresh();
    onClose();
  };

  const atualizar = (i: number, campo: keyof TemaRascunho, valor: string) =>
    setRascunho((r) => (r ? r.map((t, j) => (j === i ? { ...t, [campo]: valor } : t)) : r));

  return (
    <Modal
      open
      onClose={onClose}
      title="Temas dos conteúdos"
      description="Cada publicação recebe o primeiro tema cuja palavra-chave aparece na legenda ou nas hashtags."
      size="md"
      footer={
        <div style={{ display: 'flex', gap: 'var(--space-2)', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" className="o-btn o-btn--ghost" onClick={onClose}>Cancelar</button>
          <button type="button" className="o-btn o-btn--primary" onClick={salvar} disabled={salvando || rascunho === null}>
            {salvando ? 'Salvando…' : 'Salvar temas'}
          </button>
        </div>
      }
    >
      {state.error && !state.data ? (
        <ErrorState title="Não foi possível carregar os temas." error={state.error} onRetry={state.reload} />
      ) : rascunho === null ? (
        <LoadingState variant="list" label="Carregando temas…" />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {rascunho.length === 0 && <p className="o-muted" style={{ margin: 0 }}>Nenhum tema configurado.</p>}
          {rascunho.map((t, i) => (
            <fieldset key={i} style={{ border: '1px solid var(--o-border)', borderRadius: 'var(--o-r-card, 10px)', padding: 'var(--space-3)', margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <legend className="o-label" style={{ padding: '0 var(--space-1)' }}>Tema {i + 1}</legend>
              <label htmlFor={`${baseId}-nome-${i}`} className="o-label">Nome</label>
              <input id={`${baseId}-nome-${i}`} value={t.nome} maxLength={40} onChange={(e) => atualizar(i, 'nome', e.target.value)} style={inputStyle} />
              <label htmlFor={`${baseId}-pal-${i}`} className="o-label">Palavras-chave (separadas por vírgula)</label>
              <textarea id={`${baseId}-pal-${i}`} value={t.palavras} rows={2} onChange={(e) => atualizar(i, 'palavras', e.target.value)} style={{ ...inputStyle, resize: 'vertical' }} />
              <button
                type="button"
                className="o-btn o-btn--ghost"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => setRascunho((r) => (r ? r.filter((_, j) => j !== i) : r))}
              >
                <Trash2 size={14} aria-hidden="true" />
                Remover tema
              </button>
            </fieldset>
          ))}
          <button
            type="button"
            className="o-btn o-btn--ghost"
            style={{ alignSelf: 'flex-start' }}
            disabled={rascunho.length >= MAX_TEMAS}
            onClick={() => setRascunho((r) => [...(r ?? []), { nome: '', palavras: '' }])}
          >
            <Plus size={14} aria-hidden="true" />
            Adicionar tema
          </button>
          {erro && (
            <p role="alert" style={{ margin: 0, color: 'var(--o-neg)' }}>{erro}</p>
          )}
        </div>
      )}
    </Modal>
  );
}

export default OrganicContents;
