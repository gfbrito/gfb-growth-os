import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ExternalLink, Download } from 'lucide-react';
import type { ReelDTO, ReelsResponse, StoriesResponse, StoryDTO } from './organic.types';
import { useOrganicApi } from './ui/api';
import { Card } from './ui/Card';
import { DataGate, EmptyState, PartialBadge } from './ui/StateViews';
import { KpiCard } from './ui/KpiCard';
import { ChipGroup } from './ui/ChipGroup';
import { PostThumb } from './ui/PostCard';
import { kpiLabel } from './ui/glossary';
import { downloadCsv } from './ui/csv';
import { useElementWidth } from './ui/charts';
import {
  fmtInt, fmtDec, fmtPct, fmtDateBR, fmtDayMonth, fmtDateTimeBRT, fmtRelative, fmtDuracaoMin, safeUrl, DASH,
} from './ui/format';
import { StoryRetention } from './features/StoryRetention';

function fmtSeg(s: number | null | undefined): string {
  return s == null ? DASH : `${fmtDec(s, 1)} s`;
}

function fmtTempoTotal(s: number | null | undefined): string {
  if (s == null) return DASH;
  if (s < 60) return `${fmtInt(Math.round(s))} s`;
  return fmtDuracaoMin(Math.round(s / 60));
}

function LinkInstagram({ url }: { url: string | null }) {
  const href = safeUrl(url);
  if (!href) return <span className="o-muted">{DASH}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label="Ver no Instagram (abre em nova aba)"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)', color: 'var(--o-info)' }}>
      <ExternalLink size={13} aria-hidden="true" /> Ver
    </a>
  );
}

const COMPACT_BELOW = 640;

/**
 * Tabela larga que rola só dentro do próprio bloco: o wrapper externo (width 0 / min-width 100%)
 * não contribui com largura mínima para os ancestrais, então a página nunca estoura.
 */
export function ScrollTable({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setOverflow(el.scrollWidth - el.clientWidth > 2);
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  return (
    <div style={{ width: 0, minWidth: '100%' }}>
      {overflow && (
        <p className="o-muted" style={{ margin: '0 0 6px', fontSize: 'var(--fs-xs)' }}>
          Deslize a tabela para o lado para ver todas as colunas →
        </p>
      )}
      <div
        ref={ref}
        className="o-table-wrap"
        role="region"
        aria-label={label}
        tabIndex={0}
        style={{
          position: 'relative', // contém o .o-sr-only (absolute) dentro da área rolável
          maxWidth: '100%',
          overflowX: 'auto',
          backgroundImage: overflow
            ? 'linear-gradient(to left, rgba(0,0,0,0.35), rgba(0,0,0,0) 24px)'
            : undefined,
          backgroundAttachment: 'scroll',
        }}
      >
        {children}
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div style={{ minWidth: 0 }}>
      <dt style={{ fontSize: 'var(--fs-xs)', color: 'var(--o-text-2)' }}>{label}</dt>
      <dd style={{ margin: 0, fontSize: 'var(--fs-md)', color: 'var(--o-text)', fontWeight: 600 }}>{value}</dd>
    </div>
  );
}

const METRIC_GRID = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 120px), 1fr))', gap: 'var(--space-2) var(--space-3)', margin: 'var(--space-2) 0 0' } as const;
const ROW_ITEM = { borderTop: '1px solid var(--o-border)', padding: 'var(--space-3) 0', minWidth: 0 } as const;

/* ================================ Reels ================================ */

type ReelSort = 'recentes' | 'alcance' | 'intencao' | 'tempo';

export function OrganicReels() {
  const state = useOrganicApi<ReelsResponse>('reels');
  const [sort, setSort] = useState<ReelSort>('recentes');

  const intLbl = kpiLabel('intencaoPorMil');
  const taxaLbl = kpiLabel('taxaEngajamentoPost');
  const watchLbl = kpiLabel('avgWatch');
  const medLbl = kpiLabel('medianaPorPost');

  return (
    <DataGate
      state={state}
      loadingVariant="list"
      isEmpty={(d) => d.reels.length === 0}
      empty={<EmptyState title="Nenhum Reel no período" description="Publique um Reel ou escolha um período maior." />}
    >
      {(d) => {
        const r = d.resumo;
        const ordenados = sortReels(d.reels, sort);
        const exportar = () =>
          downloadCsv<ReelDTO>(`reels-${d.periodo.de}-a-${d.periodo.ate}.csv`, ordenados, [
            { header: 'Data (Brasília)', value: (x) => fmtDateTimeBRT(x.timestamp) },
            { header: 'Legenda', value: (x) => x.legenda },
            { header: 'Contas alcançadas', value: (x) => x.reach },
            { header: 'Visualizações', value: (x) => x.views },
            { header: 'Tempo médio assistido (s)', value: (x) => x.avgWatchTimeS },
            { header: 'Tempo total assistido (s)', value: (x) => x.totalWatchTimeS },
            { header: 'Salvamentos', value: (x) => x.saved },
            { header: 'Compartilhamentos', value: (x) => x.shares },
            { header: 'Salvos + compartilhamentos por mil', value: (x) => x.intencaoPorMil },
            { header: 'Taxa de engajamento do post (%)', value: (x) => x.taxaEngajamento },
            { header: 'Em maturação', value: (x) => (x.maturando ? 'sim' : 'não') },
            { header: 'Link', value: (x) => x.permalink },
          ]);
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4)', minWidth: 0, maxWidth: '100%' }}>
            <div className="o-grid">
              <KpiCard label="Reels no período" tooltip="Quantidade de Reels publicados no período selecionado." value={fmtInt(r.n)} sub={d.periodo.label} />
              <KpiCard
                label={`${watchLbl.label} (mediana)`}
                tooltip={watchLbl.tooltip}
                value={fmtSeg(r.medianaAvgWatchS)}
                sub={`${fmtInt(r.nComTempo)} de ${fmtInt(r.n)} com dado`}
              />
              <KpiCard label={`${medLbl.label} (Reels)`} tooltip={medLbl.tooltip} value={fmtInt(r.medianaAlcance)} sub="Contas alcançadas por Reel" />
              <KpiCard label={`${intLbl.label} (mediana)`} tooltip={intLbl.tooltip} value={fmtDec(r.medianaIntencaoPorMil, 1)} />
              <KpiCard label={`${taxaLbl.label} (mediana)`} tooltip={taxaLbl.tooltip} value={fmtPct(r.medianaTaxaEngajamento, 2)} />
            </div>

            <Card
              title="Reels do período"
              subtitle="A Meta não informa a duração dos vídeos nem a taxa de pulo pela API."
              actions={
                <button type="button" className="o-btn o-btn--ghost" onClick={exportar}>
                  <Download size={13} aria-hidden="true" /> Exportar CSV
                </button>
              }
            >
              <div style={{ marginBottom: 'var(--o-s3)' }}>
                <ChipGroup<ReelSort>
                  ariaLabel="Ordenar Reels"
                  size="sm"
                  value={sort}
                  onChange={setSort}
                  options={[
                    { value: 'recentes', label: 'Mais recentes' },
                    { value: 'alcance', label: 'Maior alcance' },
                    { value: 'intencao', label: 'Maior intenção' },
                    { value: 'tempo', label: 'Maior tempo assistido' },
                  ]}
                />
              </div>
              <ReelsList reels={ordenados} />
            </Card>
          </div>
        );
      }}
    </DataGate>
  );
}

function sortReels(reels: ReelDTO[], sort: ReelSort): ReelDTO[] {
  if (sort === 'recentes') return reels;
  const key: (r: ReelDTO) => number | null =
    sort === 'alcance' ? (r) => r.reach : sort === 'intencao' ? (r) => r.intencaoPorMil : (r) => r.avgWatchTimeS;
  return [...reels].sort((a, b) => {
    const va = key(a);
    const vb = key(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return vb - va;
  });
}

/* =============================== Stories =============================== */

export function OrganicStories() {
  const state = useOrganicApi<StoriesResponse>('stories');
  const [diaSel, setDiaSel] = useState<string | null>(null);
  const saidaLbl = kpiLabel('taxaSaidaStory');
  const retLbl = kpiLabel('retencaoStory');

  return (
    <DataGate state={state} loadingVariant="list">
      {(d) => <StoriesBody d={d} diaSel={diaSel} setDiaSel={setDiaSel} saidaTooltip={saidaLbl.tooltip} retLabel={retLbl.label} retTooltip={retLbl.tooltip} />}
    </DataGate>
  );
}

function StoriesBody({
  d, diaSel, setDiaSel, saidaTooltip, retLabel, retTooltip,
}: {
  d: StoriesResponse; diaSel: string | null; setDiaSel: (v: string) => void;
  saidaTooltip: string; retLabel: string; retTooltip: string;
}) {
  const seq = useMemo(
    () => d.sequencias.find((s) => s.data === diaSel) ?? d.sequencias[0] ?? null,
    [d.sequencias, diaSel],
  );

  const meta = (
    <p className="o-muted" style={{ margin: 0, fontSize: 'var(--fs-sm)' }}>
      {d.historicoDesde ? `Histórico desde ${fmtDateBR(d.historicoDesde)}` : 'Sem histórico de stories guardado'}
      {d.ultimaColeta ? ` · Atualizado ${fmtRelative(d.ultimaColeta)}` : ''}
      {` · ${fmtInt(d.total)} ${d.total === 1 ? 'story' : 'stories'} no período, ${fmtInt(d.comMetricas)} com métricas`}
      {d.retencaoMediaPct != null ? ` · retenção média ${fmtPct(d.retencaoMediaPct, 0)} (último ÷ primeiro story, em ${fmtInt(d.sequenciasRetencao)} ${d.sequenciasRetencao === 1 ? 'dia' : 'dias'} com 2+ stories)` : ''}
    </p>
  );

  if (!seq) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s3)', minWidth: 0 }}>
        {meta}
        <EmptyState
          title="Nenhum story no período"
          description="A Meta só disponibiliza cada story por 24 h. O painel guarda o histórico a partir da primeira coleta, feita a cada 15 min."
        />
      </div>
    );
  }

  const opcoes = d.sequencias.map((s) => ({ value: s.data, label: `${fmtDayMonth(s.data)} (${s.stories.length})` }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4)', minWidth: 0, maxWidth: '100%' }}>
      {meta}

      <div>
        {opcoes.length <= 7 ? (
          <ChipGroup<string> ariaLabel="Dia da sequência de stories" value={seq.data} onChange={setDiaSel} options={opcoes} size="sm" />
        ) : (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: 'var(--o-text-2)' }}>
            Dia
            <select
              value={seq.data}
              onChange={(e) => setDiaSel(e.target.value)}
              style={{ minHeight: 36, background: 'var(--o-card-inset)', color: 'var(--o-text)', border: '1px solid var(--o-border)', borderRadius: 'var(--o-r-btn)', padding: 'var(--space-1) var(--space-2)' }}
            >
              {opcoes.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        )}
      </div>

      <div className="o-grid">
        <KpiCard label="Contas alcançadas no 1º story" tooltip="Contas alcançadas pelo primeiro story do dia." value={fmtInt(seq.reachPrimeiro)} />
        <KpiCard label="Contas alcançadas no último story" tooltip="Contas alcançadas pelo último story do dia." value={fmtInt(seq.reachUltimo)} />
        <KpiCard label={`${retLabel} (final)`} tooltip={`${retTooltip} Aqui: último story ÷ primeiro.`} value={fmtPct(seq.retencaoFinalPct, 0)} />
        <KpiCard
          label="Maior queda"
          tooltip="Story que mais perdeu contas em relação ao anterior."
          value={seq.maiorQueda ? `−${fmtDec(seq.maiorQueda.pct, 0)}%` : DASH}
          sub={seq.maiorQueda ? `No story #${seq.maiorQueda.ordem}` : 'Precisa de 2 ou mais stories com dados'}
        />
      </div>

      <Card title={`Retenção da sequência de ${fmtDateBR(seq.data)}`} subtitle="Horário de Brasília">
        <StoryRetention sequencia={seq} />
      </Card>

      <Card title="Stories do dia" subtitle={`Saídas: ${saidaTooltip}`}>
        <StoriesList stories={seq.stories} />
        {seq.stories.some((s) => !s.metricasFinais) && (
          <p className="o-muted" style={{ margin: 'var(--space-2) 0 0', fontSize: 'var(--fs-sm)' }}>
            "Parcial": story ainda no ar ou coletado antes de 24 h; os números podem mudar.
          </p>
        )}
      </Card>
    </div>
  );
}

function ReelsList({ reels }: { reels: ReelDTO[] }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const compact = width > 0 && width < COMPACT_BELOW;
  return (
    <div ref={ref} style={{ minWidth: 0 }}>
      {compact ? (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Reels do período">
          {reels.map((x) => (
            <li key={x.id} style={ROW_ITEM}>
              <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-start', minWidth: 0 }}>
                <PostThumb src={x.thumbnailUrl} alt="" size={48} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--o-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={x.legenda}>
                    {x.legenda || 'Sem legenda'}
                  </div>
                  <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap', fontSize: 'var(--fs-xs)', color: 'var(--o-text-2)', marginTop: 2 }}>
                    <span>{fmtDateTimeBRT(x.timestamp)}</span>
                    {x.maturando && <PartialBadge tone="info">Em maturação</PartialBadge>}
                    <LinkInstagram url={x.permalink} />
                  </div>
                </div>
              </div>
              <dl style={METRIC_GRID}>
                <Metric label="Contas alcançadas" value={fmtInt(x.reach)} />
                <Metric label="Visualizações" value={fmtInt(x.views)} />
                <Metric label="Tempo médio assistido" value={fmtSeg(x.avgWatchTimeS)} />
                <Metric label="Tempo total assistido" value={fmtTempoTotal(x.totalWatchTimeS)} />
                <Metric label="Salvos + compartilhamentos por mil" value={fmtDec(x.intencaoPorMil, 1)} />
                <Metric label="Taxa de engajamento" value={fmtPct(x.taxaEngajamento, 2)} />
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <ScrollTable label="Tabela de Reels">
          <table className="o-table">
            <thead>
              <tr>
                <th scope="col">Reel</th>
                <th scope="col">Data</th>
                <th scope="col">Contas alcançadas</th>
                <th scope="col">Visualizações</th>
                <th scope="col">Tempo médio assistido</th>
                <th scope="col">Tempo total assistido</th>
                <th scope="col">Salvos + compartilhamentos por mil</th>
                <th scope="col">Taxa de engajamento</th>
                <th scope="col"><span className="o-sr-only">Link</span></th>
              </tr>
            </thead>
            <tbody>
              {reels.map((x) => (
                <tr key={x.id}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 160 }}>
                      <PostThumb src={x.thumbnailUrl} alt="" size={40} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--o-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 200 }} title={x.legenda}>
                          {x.legenda || 'Sem legenda'}
                        </div>
                        {x.maturando && <PartialBadge tone="info">Em maturação</PartialBadge>}
                      </div>
                    </div>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>{fmtDateTimeBRT(x.timestamp)}</td>
                  <td>{fmtInt(x.reach)}</td>
                  <td>{fmtInt(x.views)}</td>
                  <td>{fmtSeg(x.avgWatchTimeS)}</td>
                  <td>{fmtTempoTotal(x.totalWatchTimeS)}</td>
                  <td>{fmtDec(x.intencaoPorMil, 1)}</td>
                  <td>{fmtPct(x.taxaEngajamento, 2)}</td>
                  <td><LinkInstagram url={x.permalink} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}

function StoriesList({ stories }: { stories: StoryDTO[] }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const compact = width > 0 && width < COMPACT_BELOW;
  return (
    <div ref={ref} style={{ minWidth: 0 }}>
      {compact ? (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Stories do dia">
          {stories.map((s) => (
            <li key={s.id} style={ROW_ITEM}>
              <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
                <strong style={{ color: 'var(--o-text)' }}>#{s.ordem}</strong>
                <PostThumb src={s.thumbnailUrl} alt="" size={32} />
                <span style={{ color: 'var(--o-text-2)', fontSize: 'var(--fs-sm)' }}>{s.horaBRT}</span>
                {!s.metricasFinais && <PartialBadge tone="warn">Parcial</PartialBadge>}
                <LinkInstagram url={s.permalink} />
              </div>
              {s.menosDe5 ? (
                <p className="o-muted" style={{ margin: '6px 0 0', fontSize: 'var(--fs-sm)' }}>Menos de 5 visualizações: a Meta não informa</p>
              ) : (
                <dl style={METRIC_GRID}>
                  <Metric label="Contas alcançadas" value={fmtInt(s.reach)} />
                  <Metric label="Visualizações" value={fmtInt(s.views)} />
                  <Metric label="Respostas" value={fmtInt(s.replies)} />
                  <Metric label="Compartilhamentos" value={fmtInt(s.shares)} />
                  <Metric label="Avançou" value={fmtInt(s.navegacao.tapForward)} />
                  <Metric label="Voltou" value={fmtInt(s.navegacao.tapBack)} />
                  <Metric label="Pulou conta" value={fmtInt(s.navegacao.swipeForward)} />
                  <Metric label="Saiu" value={fmtInt(s.navegacao.tapExit)} />
                  <Metric label="Saídas" value={fmtPct(s.taxaSaidaPct, 1)} />
                </dl>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <ScrollTable label="Tabela de stories do dia">
          <table className="o-table">
            <thead>
              <tr>
                <th scope="col">Story</th>
                <th scope="col">Contas alcançadas</th>
                <th scope="col">Visualizações</th>
                <th scope="col">Respostas</th>
                <th scope="col">Compartilhamentos</th>
                <th scope="col">Avançou</th>
                <th scope="col">Voltou</th>
                <th scope="col">Pulou conta</th>
                <th scope="col">Saiu</th>
                <th scope="col">Saídas</th>
                <th scope="col"><span className="o-sr-only">Situação e link</span></th>
              </tr>
            </thead>
            <tbody>
              {stories.map((s) => {
                const n = s.navegacao;
                return (
                  <tr key={s.id}>
                    <th scope="row" style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                        <span style={{ color: 'var(--o-text)' }}>#{s.ordem}</span>
                        <PostThumb src={s.thumbnailUrl} alt="" size={32} />
                        <span style={{ fontWeight: 400 }}>{s.horaBRT}</span>
                      </div>
                    </th>
                    {s.menosDe5 ? (
                      <td colSpan={9} className="o-muted">Menos de 5 visualizações: a Meta não informa</td>
                    ) : (
                      <>
                        <td>{fmtInt(s.reach)}</td>
                        <td>{fmtInt(s.views)}</td>
                        <td>{fmtInt(s.replies)}</td>
                        <td>{fmtInt(s.shares)}</td>
                        <td>{fmtInt(n.tapForward)}</td>
                        <td>{fmtInt(n.tapBack)}</td>
                        <td>{fmtInt(n.swipeForward)}</td>
                        <td>{fmtInt(n.tapExit)}</td>
                        <td>{fmtPct(s.taxaSaidaPct, 1)}</td>
                      </>
                    )}
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', whiteSpace: 'nowrap' }}>
                        {!s.metricasFinais && <PartialBadge tone="warn">Parcial</PartialBadge>}
                        <LinkInstagram url={s.permalink} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
