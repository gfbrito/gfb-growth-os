import { Info } from 'lucide-react';
import { KpiCard } from '../../organic/ui/KpiCard';
import { fmtCompact, fmtInt } from '../../organic/ui/format';
import { fmtMoney } from '../ui/api';
import { kpiInfo } from '../ui/glossary';
import type { TrafficKpiId } from '../ui/glossary';
import type { KpisDTO, MetasDTO, Metric, PeriodoDTO, ResultadoInfo } from '../traffic.types';
import { fmtCount, fmtFreq, fmtRatioPct, fmtRoas, metricVar } from './fmt';

type Kind = 'money' | 'count' | 'int' | 'ratio' | 'freq' | 'roas';

function fmtValue(kind: Kind, v: number | null, moeda: string): string {
  switch (kind) {
    case 'money': return fmtMoney(v, moeda);
    case 'count': return fmtCount(v);
    case 'int': return v !== null && Math.abs(v) >= 1_000_000 ? fmtCompact(v) : fmtInt(v);
    case 'ratio': return fmtRatioPct(v, 2);
    case 'freq': return fmtFreq(v);
    case 'roas': return fmtRoas(v);
  }
}

/** Previous value, formatted the same way, for the card's sub line. */
function anteriorSub(m: Metric, kind: Kind, moeda: string, cmpLabel: string | null) {
  if (m.anterior === null || !cmpLabel) return undefined;
  return <span className="o-dim">Antes: <span className="o-num">{fmtValue(kind, m.anterior, moeda)}</span></span>;
}

export function TrafficKpis(p: { kpis: KpisDTO; periodo: PeriodoDTO; r: ResultadoInfo; moeda: string; metas: MetasDTO }) {
  const { kpis, periodo, r, moeda, metas } = p;
  const cmp = periodo.comparacao?.label ?? null;
  const cards: Array<{ id: TrafficKpiId; m: Metric; kind: Kind; extra?: React.ReactNode }> = [
    { id: 'investimento', m: kpis.investimento, kind: 'money' },
    { id: 'resultados', m: kpis.resultados, kind: 'count' },
    {
      id: 'custo_por_resultado', m: kpis.custo_por_resultado, kind: 'money',
      extra: metas.custo_meta !== null
        ? <span className="o-dim">Meta: <span className="o-num">{fmtMoney(metas.custo_meta, moeda)}</span>{kpis.custo_por_resultado.valor !== null ? (kpis.custo_por_resultado.valor <= metas.custo_meta ? ' · dentro da meta' : ' · acima da meta') : ''}</span>
        : undefined,
    },
    { id: 'ctr', m: kpis.ctr, kind: 'ratio' },
    { id: 'impressoes', m: kpis.impressoes, kind: 'int' },
    { id: 'alcance', m: kpis.alcance, kind: 'int' },
    { id: 'frequencia', m: kpis.frequencia, kind: 'freq' },
    { id: 'cliques_link', m: kpis.cliques_link, kind: 'int' },
    { id: 'cpc', m: kpis.cpc, kind: 'money' },
    { id: 'cpm', m: kpis.cpm, kind: 'money' },
  ];
  if (kpis.resultados_site) cards.push({ id: 'resultados_site', m: kpis.resultados_site, kind: 'count' });
  if (kpis.custo_site) cards.push({ id: 'custo_site', m: kpis.custo_site, kind: 'money' });
  if (kpis.receita) cards.push({ id: 'receita', m: kpis.receita, kind: 'money' });
  if (kpis.roas) cards.push({ id: 'roas', m: kpis.roas, kind: 'roas' });

  return (
    <div className="o-stack" style={{ gap: 8 }}>
      <div className="t-kpis">
        {cards.map((c) => {
          const info = kpiInfo(c.id, r);
          const sub = c.extra ?? anteriorSub(c.m, c.kind, moeda, cmp);
          return (
            <KpiCard
              key={c.id}
              label={info.label}
              tooltip={info.tooltip}
              value={fmtValue(c.kind, c.m.valor, moeda)}
              variacao={cmp ? metricVar(c.m) : null}
              positiveIsGood={c.m.melhor !== 'menor'}
              neutral={c.m.melhor === 'neutro'}
              comparadoCom={cmp}
              sub={sub}
            />
          );
        })}
      </div>
      {kpis.escopo_resultado && (
        <p className="o-small o-muted" style={{ margin: 0, display: 'flex', gap: 6, alignItems: 'flex-start' }}>
          <Info size={14} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{kpis.escopo_resultado}</span>
        </p>
      )}
    </div>
  );
}
