import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { useOrganicApi } from './ui/api';
import { Card } from './ui/Card';
import { DataGate, EmptyState } from './ui/StateViews';
import { ChipGroup } from './ui/ChipGroup';
import { PostCard } from './ui/PostCard';
import { InfoTip } from './ui/InfoTip';
import { downloadCsv } from './ui/csv';
import { GLOSSARY } from './ui/glossary';
import { FORMAT_LABELS, fmtDateBR, fmtDateTimeBRT, fmtDec, fmtHoras, fmtInt, fmtPct, safeUrl } from './ui/format';
import { PeriodoLinha } from './OrganicContents';
import type { PostDTO, RankingItem, RankingResponse } from './organic.types';

type Criterio = 'intencaoPorMil' | 'reach' | 'taxaEngajamento' | 'saved' | 'visitasPerfilPorMil';

const CRITERIOS: Array<{ value: Criterio; label: string }> = [
  { value: 'intencaoPorMil', label: 'Salvos + compartilhamentos por mil' },
  { value: 'reach', label: 'Alcance' },
  { value: 'taxaEngajamento', label: 'Taxa de engajamento' },
  { value: 'saved', label: 'Salvamentos' },
  { value: 'visitasPerfilPorMil', label: 'Visitas ao perfil por mil' },
];

const TOP_N = 10;
const MIN_PARA_PIORES = 20;

function destaqueDe(c: Criterio): 'intencao' | 'engajamento' | 'alcance' {
  if (c === 'reach') return 'alcance';
  if (c === 'taxaEngajamento') return 'engajamento';
  return 'intencao';
}

/**
 * Ordena pelo critério. Posts sem valor para o critério (a Meta não informou) não são descartados:
 * vão para o fim, na ordem original, e a interface avisa quantos são.
 */
function ordenar(itens: RankingItem[], c: Criterio, dir: 'desc' | 'asc'): { itens: RankingItem[]; semValor: number } {
  const com = itens.filter((p) => p[c] !== null);
  const sem = itens.filter((p) => p[c] === null);
  com.sort((a, b) => {
    const d = (a[c] as number) - (b[c] as number);
    return dir === 'desc' ? -d : d;
  });
  return { itens: dir === 'desc' ? [...com, ...sem] : com, semValor: sem.length };
}

function NotaSemValor({ n, criterioLabel }: { n: number; criterioLabel: string }) {
  if (n === 0) return null;
  return (
    <p className="o-muted" role="note" style={{ margin: '0 0 var(--space-2)' }}>
      {n === 1 ? '1 post não tem' : `${fmtInt(n)} posts não têm`} valor de {criterioLabel.toLowerCase()} (a Meta não informou) e {n === 1 ? 'aparece' : 'aparecem'} no fim da lista.
    </p>
  );
}

function IndiceAlcance({ v }: { v: number | null }) {
  return (
    <p className="o-muted" style={{ margin: 'var(--space-1) 0 0', fontSize: 'var(--fs-sm)' }}>
      {GLOSSARY.indiceAlcance.label}: {v === null ? '—' : `${fmtDec(v, 2)}×`}
    </p>
  );
}

function ListaPosts({ itens, criterio, onOpenLabel, numerar = true }: { itens: RankingItem[]; criterio: Criterio; onOpenLabel?: string; numerar?: boolean }) {
  return (
    <ol className="o-grid" style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label={onOpenLabel}>
      {itens.map((p, i) => (
        <li key={p.id} style={{ minWidth: 0 }}>
          <PostCard post={p as PostDTO} rank={numerar ? i + 1 : undefined} destaque={destaqueDe(criterio)} />
          <IndiceAlcance v={p.indiceAlcance} />
        </li>
      ))}
    </ol>
  );
}

export function OrganicRanking() {
  const state = useOrganicApi<RankingResponse>('ranking');
  const [criterio, setCriterio] = useState<Criterio>('intencaoPorMil');

  const data = state.data;
  const ord = useMemo(() => (data ? ordenar(data.ranking, criterio, 'desc') : { itens: [], semValor: 0 }), [data, criterio]);
  const ordenado = ord.itens;
  const candOrd = useMemo(
    () => (data ? ordenar(data.candidatosAnuncio.posts, criterio, 'desc') : { itens: [], semValor: 0 }),
    [data, criterio],
  );
  const piores = useMemo(
    () => (data && data.ranking.length >= MIN_PARA_PIORES ? ordenar(data.ranking, criterio, 'asc').itens.slice(0, TOP_N) : []),
    [data, criterio],
  );
  const criterioLabel = CRITERIOS.find((c) => c.value === criterio)?.label ?? '';

  const exportarCsv = () => {
    if (!data) return;
    downloadCsv<RankingItem>(`ranking-${data.periodo.de}-${data.periodo.ate}.csv`, ordenado, [
      { header: 'Posição', value: (p) => ordenado.indexOf(p) + 1 },
      { header: 'Data (BRT)', value: (p) => fmtDateTimeBRT(p.timestamp) },
      { header: 'Formato', value: (p) => FORMAT_LABELS[p.formato] },
      { header: 'Legenda', value: (p) => p.legenda },
      { header: 'Alcance', value: (p) => p.reach },
      { header: 'Salvamentos', value: (p) => p.saved },
      { header: 'Compartilhamentos', value: (p) => p.shares },
      { header: 'Salvos + compartilhamentos por mil', value: (p) => p.intencaoPorMil },
      { header: 'Taxa de engajamento (%)', value: (p) => p.taxaEngajamento },
      { header: 'Visitas ao perfil por mil', value: (p) => p.visitasPerfilPorMil },
      { header: 'Índice de alcance', value: (p) => p.indiceAlcance },
      { header: 'Link', value: (p) => safeUrl(p.permalink) },
    ]);
  };

  return (
    <DataGate<RankingResponse> state={state} loadingVariant="list">
      {(d) => {
        const cand = d.candidatosAnuncio;
        const c = d.contagem;
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--o-s4, 16px)', opacity: state.stale ? 0.6 : 1 }} aria-busy={state.stale || undefined}>
            <div className="no-print" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center', minWidth: 0 }}>
              <span className="o-label">Ordenar por</span>
              <ChipGroup<Criterio> ariaLabel="Critério de ordenação" size="sm" options={CRITERIOS} value={criterio} onChange={setCriterio} />
            </div>
            <Card
              title={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                  {GLOSSARY.candidatosAnuncio.label}
                  <InfoTip text={GLOSSARY.candidatosAnuncio.tooltip} />
                </span>
              }
              subtitle={
                <span>
                  Janela {fmtDateBR(cand.janela.de)} a {fmtDateBR(cand.janela.ate)} (independe do período) · corte (P75):{' '}
                  {cand.corteIntencaoPorMil === null ? '—' : `${fmtDec(cand.corteIntencaoPorMil)} por mil`} · base: {fmtInt(cand.nBase)} posts elegíveis
                </span>
              }
            >
              {cand.posts.length === 0 ? (
                <EmptyState title="Nenhum candidato a anúncio" description={cand.motivoVazio ?? 'Nenhum post passou do corte nesta janela.'} />
              ) : (
                <>
                  <p className="o-muted" style={{ margin: '0 0 var(--space-2)' }}>
                    A seleção usa salvos + compartilhamentos por mil; a ordem abaixo segue o critério escolhido ({criterioLabel.toLowerCase()}).
                  </p>
                  <NotaSemValor n={candOrd.semValor} criterioLabel={criterioLabel} />
                  <ListaPosts itens={candOrd.itens} criterio={criterio} onOpenLabel="Candidatos a anúncio" />
                </>
              )}
            </Card>

            <Card
              title="Ranking do período"
              subtitle={<PeriodoLinha periodo={d.periodo} />}
              actions={
                <button type="button" className="o-btn o-btn--ghost no-print" onClick={exportarCsv} disabled={ordenado.length === 0}>
                  <Download size={14} aria-hidden="true" />
                  Exportar CSV
                </button>
              }
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                <p className="o-muted" style={{ margin: 0 }}>
                  Entram no ranking posts com pelo menos {fmtInt(d.regras.alcanceMinimo)} contas alcançadas e fora da maturação ({fmtHoras(d.regras.idadeMinimaHoras)}; Reels: {fmtHoras(d.regras.idadeMinimaHorasReels)}).
                </p>
                <p className="o-muted" style={{ margin: 0 }}>
                  {fmtInt(c.total)} publicações no período · {fmtInt(c.elegiveis)} elegíveis · {fmtInt(c.maturando)} em maturação · {fmtInt(c.abaixoAlcanceMinimo)} abaixo do alcance mínimo · {fmtInt(c.semMetricas)} sem métricas
                </p>
                <p className="o-muted" style={{ margin: 0 }}>
                  Mediana dos elegíveis: salvos + compartilhamentos por mil {fmtDec(d.referencia.medianaIntencaoPorMil)} · taxa de engajamento{' '}
                  {fmtPct(d.referencia.medianaTaxaEngajamento, 2)}
                </p>
              </div>
            </Card>

            <Card title={`Melhores do período por ${criterioLabel.toLowerCase()}`} subtitle={ordenado.length > 0 ? `${Math.min(TOP_N, ordenado.length)} de ${fmtInt(ordenado.length)} posts` : undefined}>
              {ordenado.length === 0 ? (
                <EmptyState
                  title="Nenhum post elegível no período"
                  description={c.total > 0 ? 'Os posts do período ainda estão em maturação, abaixo do alcance mínimo ou sem métricas.' : 'Não há publicações neste período. Tente ampliar o período.'}
                />
              ) : (
                <>
                  <NotaSemValor n={Math.max(0, Math.min(TOP_N, ordenado.length) - (ordenado.length - ord.semValor))} criterioLabel={criterioLabel} />
                  <ListaPosts itens={ordenado.slice(0, TOP_N)} criterio={criterio} onOpenLabel="Melhores do período" />
                </>
              )}
            </Card>

            {piores.length > 0 && (
              <Card title={`Menor desempenho por ${criterioLabel.toLowerCase()}`} subtitle={`${piores.length} posts com o menor valor entre os elegíveis`}>
                <ListaPosts itens={piores} criterio={criterio} onOpenLabel="Menor desempenho" numerar={false} />
              </Card>
            )}
          </div>
        );
      }}
    </DataGate>
  );
}

export default OrganicRanking;
