import { useCallback, useEffect, useMemo, useState } from 'react';
import { ListTree } from 'lucide-react';
import { fmtMoney, useTraffic, useTrafficApi } from './ui/api';
import { Card } from '../organic/ui/Card';
import { ChipGroup } from '../organic/ui/ChipGroup';
import { EmptyState } from '../organic/ui/StateViews';
import type { CampanhasResponse } from './traffic.types';
import { TrafficGate, hasQualificados, hasRevenue, useIsNarrow } from './campaigns/common';
import { METRIC_COLUMNS, sameTipo, visibleColumns } from './campaigns/columns';
import type { ColumnCtx, SortKey, SortState } from './campaigns/columns';
import { CardList, TableRows, TotalsRow, TreeHead } from './campaigns/CampaignTree';
import type { TreeCommon } from './campaigns/CampaignTree';
import './campaigns/campaigns.css';

type Filtro = 'ativos' | 'todos';

const FILTROS: Array<{ value: Filtro; label: string }> = [
  { value: 'ativos', label: 'Ativos ou com gasto' },
  { value: 'todos', label: 'Todos' },
];

/** Campanhas: tree campaign → conjunto → anúncio, children loaded on expand. */
export function TrafficCampaigns() {
  const { moeda, conta } = useTraffic();
  const [filtro, setFiltro] = useState<Filtro>('ativos');
  const [sort, setSort] = useState<SortState>({ key: 'investimento', dir: 'desc' });
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const narrow = useIsNarrow();
  const st = useTrafficApi<CampanhasResponse>('campanhas', { nivel: 'campanha', status: filtro });

  // a different account has different ids
  useEffect(() => { setExpanded(new Set()); }, [conta]);

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const onSort = useCallback((k: SortKey) => {
    setSort((s) => {
      if (s.key === k) return { key: k, dir: s.dir === 'asc' ? 'desc' : 'asc' };
      const col = METRIC_COLUMNS.find((c) => c.key === k);
      return { key: k, dir: col ? col.firstDir : 'asc' };
    });
  }, []);

  const money = useCallback((v: number | null) => fmtMoney(v, moeda), [moeda]);
  const data = st.data;
  const ctx: ColumnCtx = useMemo(() => ({ comum: data ? sameTipo(data.linhas) : null, money }), [data, money]);
  const cols = useMemo(() => visibleColumns(data ? hasRevenue(data.linhas, data.totais) : false, data ? hasQualificados(data.linhas, data.totais) : false), [data]);
  const common: TreeCommon = { cols, ctx, sort, status: filtro, expanded, toggle };

  const sortOptions = useMemo(
    () => [{ key: 'nome' as SortKey, label: 'Nome' }, ...cols.map((c) => ({ key: c.key as SortKey, label: c.label(ctx) }))],
    [cols, ctx],
  );

  return (
    <Card
      title={<><ListTree size={16} aria-hidden="true" /> Campanhas</>}
      subtitle={data
        ? `${data.periodo.label} · clique em ▸ para abrir conjuntos e anúncios.`
        : 'Campanhas, conjuntos e anúncios com as métricas do período.'}
      actions={<ChipGroup<Filtro> ariaLabel="Filtrar campanhas" size="sm" options={FILTROS} value={filtro} onChange={setFiltro} />}
    >
      <TrafficGate
        state={st}
        loadingVariant="list"
        isEmpty={(d) => d.linhas.length === 0}
        empty={
          <EmptyState
            title={filtro === 'ativos' ? 'Nenhuma campanha ativa ou com gasto no período' : 'Nenhuma campanha nesta conta'}
            description={filtro === 'ativos' ? 'Veja todas as campanhas, inclusive pausadas e arquivadas.' : 'Quando houver campanhas sincronizadas, elas aparecem aqui.'}
            action={filtro === 'ativos' ? { label: 'Ver todas', onClick: () => setFiltro('todos') } : undefined}
          />
        }
      >
        {(d) => {
          const mixed = ctx.comum === null;
          return (
            <div className="o-stack">
              <div className="tf-toolbar">
                <p className="o-small o-muted" style={{ margin: 0 }}>
                  {d.linhas.length} {d.linhas.length === 1 ? 'campanha' : 'campanhas'}
                  {filtro === 'ativos' ? (d.linhas.length === 1 ? ' ativa ou com gasto no período' : ' ativas ou com gasto no período') : ''}
                  {mixed ? ' · cada campanha mostra o próprio tipo de resultado (leads, mensagens, compras…).' : ` · resultado: ${ctx.comum?.label.toLowerCase()}.`}
                </p>
                {narrow && (
                  <label className="o-row o-small" style={{ gap: 'var(--space-2)' }}>
                    <span className="o-label">Ordenar por</span>
                    <select
                      className="tf-select"
                      value={`${sort.key}:${sort.dir}`}
                      onChange={(e) => { const [k, dir] = e.target.value.split(':'); setSort({ key: k as SortKey, dir: dir as 'asc' | 'desc' }); }}
                    >
                      {sortOptions.flatMap((o) => [
                        <option key={`${o.key}:desc`} value={`${o.key}:desc`}>{o.label} (maior primeiro)</option>,
                        <option key={`${o.key}:asc`} value={`${o.key}:asc`}>{o.label} (menor primeiro)</option>,
                      ])}
                    </select>
                  </label>
                )}
              </div>
              {narrow ? (
                <>
                  <CardList linhas={d.linhas} common={common} showTipo={mixed} label="Campanhas" />
                  <TotalsCard d={d} common={common} />
                </>
              ) : (
                <div className="o-table-wrap" role="region" aria-label="Tabela de campanhas (role para os lados para ver todas as colunas)" tabIndex={0}>
                  <table className="o-table tf-tree">
                    <caption className="o-sr-only">
                      Campanhas, conjuntos e anúncios no período. Use os botões de seta para abrir os níveis e os cabeçalhos para ordenar.
                    </caption>
                    <TreeHead common={common} onSort={onSort} />
                    <tbody>
                      <TableRows linhas={d.linhas} depth={0} common={common} showTipo={mixed} />
                    </tbody>
                    <TotalsRow totais={d.totais} n={d.linhas.length} common={common} />
                  </table>
                </div>
              )}
            </div>
          );
        }}
      </TrafficGate>
    </Card>
  );
}

function TotalsCard(p: { d: CampanhasResponse; common: TreeCommon }) {
  const mixed = p.common.ctx.comum === null;
  return (
    <section className="tf-card" aria-label="Totais do período">
      <div className="tf-name-title">Total ({p.d.linhas.length} {p.d.linhas.length === 1 ? 'campanha' : 'campanhas'})</div>
      <dl className="tf-card-metrics">
        {p.common.cols.map((c) => {
          if (mixed && (c.key === 'resultados' || c.key === 'custo')) return null;
          return (
            <div key={c.key}>
              <dt>{c.label(p.common.ctx)}</dt>
              <dd>{c.fmt(p.d.totais, p.common.ctx, null)}</dd>
            </div>
          );
        })}
      </dl>
      {mixed && <p className="o-xs o-muted" style={{ margin: 0 }}>Resultados e custo não são somados porque as campanhas têm tipos de resultado diferentes.</p>}
    </section>
  );
}
