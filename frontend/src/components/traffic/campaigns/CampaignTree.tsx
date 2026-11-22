import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight } from 'lucide-react';
import { useTraffic, useTrafficApi } from '../ui/api';
import { InfoTip } from '../../organic/ui/InfoTip';
import { DASH } from '../../organic/ui/format';
import type { CampanhasResponse, EntidadeLinha, MetricasLinha } from '../traffic.types';
import { BUDGET_TIP, CreativeThumb, LearningBadge, ProblemsBadge, StatusPill, budgetText } from './common';
import { CHILD_NIVEL, NIVEL_LABEL, sortLinhas } from './columns';
import { StatusToggle, avisoPai } from './StatusToggle';
import type { ColumnCtx, MetricColumn, SortKey, SortState } from './columns';

export interface TreeCommon {
  cols: MetricColumn[];
  ctx: ColumnCtx;
  sort: SortState;
  status: 'ativos' | 'todos';
  expanded: Set<string>;
  toggle: (id: string) => void;
}

// ---------- header ----------

function SortIcon(p: { active: boolean; dir: 'asc' | 'desc' }) {
  if (!p.active) return <ArrowUpDown size={14} aria-hidden="true" style={{ opacity: 0.5 }} />;
  return p.dir === 'asc' ? <ArrowUp size={14} aria-hidden="true" /> : <ArrowDown size={14} aria-hidden="true" />;
}

export function TreeHead(p: { common: TreeCommon; onSort: (k: SortKey) => void }) {
  const { cols, ctx, sort } = p.common;
  const ariaSort = (k: SortKey) => (sort.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
  return (
    <thead>
      <tr>
        <th scope="col" className="tf-name-cell" aria-sort={ariaSort('nome')}>
          <button type="button" className="tf-sort-btn" onClick={() => p.onSort('nome')}>
            Nome <SortIcon active={sort.key === 'nome'} dir={sort.dir} />
          </button>
        </th>
        {cols.map((c) => (
          <th key={c.key} scope="col" className="o-r" aria-sort={ariaSort(c.key)}>
            <span className="tf-th-inner">
              <button type="button" className="tf-sort-btn" onClick={() => p.onSort(c.key)}>
                {c.label(ctx)} <SortIcon active={sort.key === c.key} dir={sort.dir} />
              </button>
              <InfoTip label={`O que é ${c.label(ctx)}?`} text={c.tip(ctx)} />
            </span>
          </th>
        ))}
      </tr>
    </thead>
  );
}

// ---------- name cell (shared by table and cards) ----------

function EntityName(p: { linha: EntidadeLinha; common: TreeCommon; showTipo: boolean }) {
  const { linha } = p;
  const { openCreative } = useTraffic();
  const childNivel = CHILD_NIVEL[linha.nivel];
  const expandable = childNivel !== null && linha.filhos > 0;
  const open = p.common.expanded.has(linha.id);
  const childLabel = childNivel ? NIVEL_LABEL[childNivel] : null;
  const money = p.common.ctx.money;
  const canOpen = linha.nivel === 'anuncio' && !!linha.criativo_key;
  const pai = avisoPai(linha.status_meta);
  return (
    <div className="tf-name">
      <span className="tf-toggle-slot">
        <StatusToggle nivel={linha.nivel} id={linha.id} nome={linha.nome} statusConfig={linha.status_config} statusMeta={linha.status_meta} compact />
      </span>
      {expandable ? (
        <button
          type="button"
          className="tf-expand"
          aria-expanded={open}
          aria-label={`${open ? 'Ocultar' : 'Mostrar'} ${linha.filhos} ${linha.filhos === 1 ? childLabel?.um : childLabel?.varios} de ${linha.nome}`}
          onClick={() => p.common.toggle(linha.id)}
        >
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      ) : (
        <span className="tf-expand-spacer" aria-hidden="true" />
      )}
      {linha.nivel === 'anuncio' && (
        canOpen ? (
          <button type="button" className="tf-link-btn" style={{ flex: '0 0 auto', textDecoration: 'none' }} onClick={() => openCreative(linha.criativo_key as string)} aria-label={`Abrir criativo do anúncio ${linha.nome}`}>
            <CreativeThumb src={linha.thumb} alt="" size={40} />
          </button>
        ) : (
          <CreativeThumb src={linha.thumb} alt={`Miniatura de ${linha.nome}`} size={40} />
        )
      )}
      <div className="tf-name-text">
        {canOpen ? (
          <button type="button" className="tf-link-btn" style={{ textAlign: 'left' }} onClick={() => openCreative(linha.criativo_key as string)}>
            {linha.nome}<span className="o-sr-only"> (abrir criativo)</span>
          </button>
        ) : (
          <span className="tf-name-title">{linha.nome}</span>
        )}
        <span className="tf-name-meta">
          <span className="o-sr-only">{NIVEL_LABEL[linha.nivel].um}: </span>
          <StatusPill status={linha.status} statusMeta={linha.status_meta} entregando={linha.entregando} />
          {pai && (linha.status_config ?? '').toUpperCase() === 'ACTIVE' && <span className="o-badge" title="Este item está ligado, mas não roda enquanto o nível de cima estiver pausado.">{pai}</span>}
          {linha.orcamento && (
            <span className="o-row" style={{ gap: 2, display: 'inline-flex' }}>
              <span>Orçamento: <span className="o-num" style={{ color: 'var(--o-text)' }}>{budgetText(linha.orcamento, money)}</span></span>
              {linha.nivel === 'campanha' && <InfoTip label="Como ler o orçamento?" text={BUDGET_TIP} />}
            </span>
          )}
          {linha.objetivo_label && linha.nivel === 'campanha' && <span>{linha.objetivo_label}</span>}
          {p.showTipo && linha.nivel === 'campanha' && <span className="o-badge">Resultado: {linha.resultado.label.toLowerCase()}</span>}
          <LearningBadge aprendizado={linha.aprendizado} />
          <ProblemsBadge problemas={linha.problemas} />
        </span>
      </div>
    </div>
  );
}

// ---------- table rows ----------

function MetricCells(p: { m: MetricasLinha; row: EntidadeLinha | null; common: TreeCommon }) {
  return (
    <>
      {p.common.cols.map((c) => {
        const hint = p.row && c.hint ? c.hint(p.row, p.common.ctx) : null;
        const text = c.fmt(p.m, p.common.ctx, p.row);
        return (
          <td key={c.key} className="o-r o-num">
            {text}
            {hint && text !== DASH && <span className="tf-hint">{hint}</span>}
          </td>
        );
      })}
    </>
  );
}

function TableRow(p: { linha: EntidadeLinha; depth: number; common: TreeCommon; showTipo: boolean }) {
  const { linha, depth } = p;
  const childNivel = CHILD_NIVEL[linha.nivel];
  const open = p.common.expanded.has(linha.id) && childNivel !== null;
  return (
    <>
      <tr data-nivel={linha.nivel}>
        <td className="tf-name-cell" style={{ paddingLeft: 10 + depth * 22 }}>
          <EntityName linha={linha} common={p.common} showTipo={p.showTipo} />
        </td>
        <MetricCells m={linha.metricas} row={linha} common={p.common} />
      </tr>
      {open && childNivel && <TableChildren nivel={childNivel} pai={linha.id} paiNome={linha.nome} depth={depth + 1} common={p.common} />}
    </>
  );
}

export function TableRows(p: { linhas: EntidadeLinha[]; depth: number; common: TreeCommon; showTipo: boolean }) {
  const sorted = sortLinhas(p.linhas, p.common.sort);
  return <>{sorted.map((l) => <TableRow key={l.id} linha={l} depth={p.depth} common={p.common} showTipo={p.showTipo} />)}</>;
}

function TableChildren(p: { nivel: 'conjunto' | 'anuncio'; pai: string; paiNome: string; depth: number; common: TreeCommon }) {
  const st = useTrafficApi<CampanhasResponse>('campanhas', { nivel: p.nivel, pai: p.pai, status: p.common.status });
  const span = p.common.cols.length + 1;
  const lbl = NIVEL_LABEL[p.nivel];
  const msg = (content: React.ReactNode, role?: 'status' | 'alert') => (
    <tr data-nivel={p.nivel} aria-busy={role === 'status' || undefined}>
      <td className="tf-name-cell" style={{ paddingLeft: 10 + p.depth * 22 + 32 }}>
        <div className="tf-level-msg" role={role}>{content}</div>
      </td>
      <td colSpan={span - 1} />
    </tr>
  );
  if (st.error && !st.loading) {
    return msg(<span>Não foi possível carregar os {lbl.varios} de “{p.paiNome}”. <button type="button" className="o-btn o-btn--ghost" onClick={st.reload}>Tentar novamente</button></span>, 'alert');
  }
  if (!st.data) return msg(`Carregando ${lbl.varios}…`, 'status');
  if (st.data.linhas.length === 0) {
    return msg(p.common.status === 'ativos' ? `Nenhum ${lbl.um} ativo ou com gasto no período. Use “Todos” para ver os demais.` : `Nenhum ${lbl.um} encontrado.`);
  }
  return <TableRows linhas={st.data.linhas} depth={p.depth} common={p.common} showTipo={false} />;
}

export function TotalsRow(p: { totais: MetricasLinha; n: number; common: TreeCommon }) {
  const mixed = p.common.ctx.comum === null;
  return (
    <tfoot>
      <tr>
        <th scope="row" className="tf-name-cell" style={{ textTransform: 'none', letterSpacing: 'normal', fontSize: 'var(--fs-sm)', color: 'var(--o-text)' }}>
          Total ({p.n} {p.n === 1 ? 'campanha' : 'campanhas'})
        </th>
        {p.common.cols.map((c) => {
          const hideMixed = mixed && (c.key === 'resultados' || c.key === 'custo');
          return (
            <td key={c.key} className="o-r o-num">
              {hideMixed ? (
                <span title="As campanhas têm tipos de resultado diferentes (ex.: leads e mensagens); somar não faria sentido.">
                  {DASH}<span className="tf-hint">tipos diferentes</span>
                </span>
              ) : c.fmt(p.totais, p.common.ctx, null)}
            </td>
          );
        })}
      </tr>
    </tfoot>
  );
}

// ---------- stacked cards (mobile) ----------

function CardItem(p: { linha: EntidadeLinha; common: TreeCommon; showTipo: boolean }) {
  const { linha } = p;
  const childNivel = CHILD_NIVEL[linha.nivel];
  const open = p.common.expanded.has(linha.id) && childNivel !== null;
  return (
    <li>
      <article className="tf-card" data-nivel={linha.nivel} aria-label={`${NIVEL_LABEL[linha.nivel].um}: ${linha.nome}`}>
        <EntityName linha={linha} common={p.common} showTipo={p.showTipo} />
        <dl className="tf-card-metrics">
          {p.common.cols.map((c) => {
            if (c.revenue && linha.resultado.tipo !== 'compras' && linha.metricas.receita === null) return null;
            if (c.funil && linha.metricas.qualificados === undefined) return null;
            const label = c.key === 'resultados' ? linha.resultado.label : c.key === 'custo' ? linha.resultado.custo_label : c.label(p.common.ctx);
            return (
              <div key={c.key}>
                <dt>{label}</dt>
                <dd>{c.fmt(linha.metricas, p.common.ctx, linha)}</dd>
              </div>
            );
          })}
        </dl>
        {open && childNivel && <CardChildren nivel={childNivel} pai={linha.id} paiNome={linha.nome} common={p.common} />}
      </article>
    </li>
  );
}

export function CardList(p: { linhas: EntidadeLinha[]; common: TreeCommon; showTipo: boolean; label: string }) {
  const sorted = sortLinhas(p.linhas, p.common.sort);
  return (
    <ul className="tf-cards" aria-label={p.label}>
      {sorted.map((l) => <CardItem key={l.id} linha={l} common={p.common} showTipo={p.showTipo} />)}
    </ul>
  );
}

function CardChildren(p: { nivel: 'conjunto' | 'anuncio'; pai: string; paiNome: string; common: TreeCommon }) {
  const st = useTrafficApi<CampanhasResponse>('campanhas', { nivel: p.nivel, pai: p.pai, status: p.common.status });
  const lbl = NIVEL_LABEL[p.nivel];
  if (st.error && !st.loading) {
    return (
      <div className="tf-level-msg" role="alert">
        Não foi possível carregar os {lbl.varios}. <button type="button" className="o-btn o-btn--ghost" onClick={st.reload}>Tentar novamente</button>
      </div>
    );
  }
  if (!st.data) return <div className="tf-level-msg" role="status" aria-busy="true">Carregando {lbl.varios}…</div>;
  if (st.data.linhas.length === 0) {
    return <div className="tf-level-msg">{p.common.status === 'ativos' ? `Nenhum ${lbl.um} ativo ou com gasto no período.` : `Nenhum ${lbl.um} encontrado.`}</div>;
  }
  return <CardList linhas={st.data.linhas} common={p.common} showTipo={false} label={`${lbl.varios} de ${p.paiNome}`} />;
}
