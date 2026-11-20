import { useCallback, useMemo, useState } from 'react';
import { Clapperboard } from 'lucide-react';
import { fmtMoney, useTraffic, useTrafficApi } from './ui/api';
import { Card } from '../organic/ui/Card';
import { ChipGroup } from '../organic/ui/ChipGroup';
import { EmptyState } from '../organic/ui/StateViews';
import { InfoTip } from '../organic/ui/InfoTip';
import type { CriativoCard, CriativosResponse } from './traffic.types';
import { TIPS, TrafficGate } from './campaigns/common';
import { CreativeCardView } from './creatives/CreativeCard';
import './campaigns/campaigns.css';

type Ordem = 'investimento' | 'resultados' | 'custo' | 'ctr' | 'gancho';

const ORDEM_GET: Record<Ordem, { get: (c: CriativoCard) => number | null; dir: 'asc' | 'desc' }> = {
  investimento: { get: (c) => c.metricas.investimento, dir: 'desc' },
  resultados: { get: (c) => c.metricas.resultados, dir: 'desc' },
  custo: { get: (c) => c.metricas.custo, dir: 'asc' },
  ctr: { get: (c) => c.metricas.ctr, dir: 'desc' },
  gancho: { get: (c) => c.metricas.gancho, dir: 'desc' },
};

function ordenar(list: CriativoCard[], o: Ordem): CriativoCard[] {
  const { get, dir } = ORDEM_GET[o];
  return [...list].sort((a, b) => {
    const va = get(a);
    const vb = get(b);
    if (va === null && vb === null) return (b.metricas.investimento ?? 0) - (a.metricas.investimento ?? 0);
    if (va === null) return 1;
    if (vb === null) return -1;
    return dir === 'asc' ? va - vb : vb - va;
  });
}

/** Criativos: one card per unique file (same video/image summed across campaigns). */
export function TrafficCreatives() {
  const { moeda, openCreative } = useTraffic();
  const st = useTrafficApi<CriativosResponse>('criativos');
  const [ordem, setOrdem] = useState<Ordem>('investimento');
  const money = useCallback((v: number | null) => fmtMoney(v, moeda), [moeda]);
  const data = st.data;

  const opcoes = useMemo(() => {
    const r = data?.resultado;
    return [
      { value: 'investimento' as Ordem, label: 'Investimento' },
      { value: 'resultados' as Ordem, label: r ? r.label : 'Resultados' },
      { value: 'custo' as Ordem, label: r ? `${r.custo_label} (menor)` : 'Custo (menor)' },
      { value: 'ctr' as Ordem, label: 'CTR' },
      { value: 'gancho' as Ordem, label: 'Gancho' },
    ];
  }, [data]);

  const lista = useMemo(() => (data ? ordenar(data.criativos, ordem) : []), [data, ordem]);
  const pouco = useMemo(() => (data ? ordenar(data.pouco_volume, ordem) : []), [data, ordem]);
  const semGancho = ordem === 'gancho' ? lista.filter((c) => c.metricas.gancho === null).length : 0;

  return (
    <Card
      title={<><Clapperboard size={16} aria-hidden="true" /> Criativos</>}
      subtitle={data
        ? `${data.periodo.label} · cada cartão é um arquivo único, somado em todas as campanhas e conjuntos onde foi usado.`
        : 'Cada cartão é um arquivo único, somado em todas as campanhas e conjuntos onde foi usado.'}
    >
      <TrafficGate
        state={st}
        loadingVariant="list"
        isEmpty={(d) => d.criativos.length === 0 && d.pouco_volume.length === 0}
        empty={<EmptyState title="Nenhum criativo com veiculação no período" description="Escolha um período maior ou aguarde a próxima sincronização." />}
      >
        {(d) => (
          <div className="o-stack">
            <div className="tf-toolbar">
              <div className="o-row" style={{ gap: 'var(--space-2)' }}>
                <span className="o-label">Ordenar por</span>
                <ChipGroup<Ordem> ariaLabel="Ordenar criativos" size="sm" options={opcoes} value={ordem} onChange={setOrdem} />
              </div>
              <div className="o-row o-xs o-muted" style={{ gap: 'var(--space-3)' }}>
                <span className="o-row" style={{ gap: 2 }}>{d.resultado.custo_label}<InfoTip label={`Como é calculado o ${d.resultado.custo_label}?`} text={TIPS.custo(d.resultado)} /></span>
                <span className="o-row" style={{ gap: 2 }}>CTR<InfoTip label="Como é calculado o CTR?" text={TIPS.ctr} /></span>
                <span className="o-row" style={{ gap: 2 }}>Gancho<InfoTip label="O que é gancho?" text={TIPS.gancho} /></span>
                <span className="o-row" style={{ gap: 2 }}>Fadiga<InfoTip label="Como a fadiga é avaliada?" text={TIPS.fadiga} /></span>
              </div>
            </div>
            <p className="o-xs o-muted" style={{ margin: 0 }}>
              {d.resultado.label} e {d.resultado.custo_label} consideram o resultado principal da conta ({d.resultado.label.toLowerCase()}). {d.resultado.motivo}
            </p>
            {semGancho > 0 && (
              <p className="o-xs o-muted" role="note" style={{ margin: 0 }}>
                {semGancho} {semGancho === 1 ? 'criativo não tem' : 'criativos não têm'} gancho (imagens e carrosséis não têm visualização de 3 s) e {semGancho === 1 ? 'aparece' : 'aparecem'} no fim.
              </p>
            )}
            {lista.length === 0 ? (
              <EmptyState title="Todos os criativos do período têm pouco volume" description="Abra a seção abaixo para vê-los." />
            ) : (
              <ul className="tf-cr-grid" aria-label={`Criativos ordenados por ${opcoes.find((o) => o.value === ordem)?.label.toLowerCase()}`}>
                {lista.map((c) => (
                  <li key={c.key} style={{ minWidth: 0 }}>
                    <CreativeCardView c={c} resultado={d.resultado} money={money} onOpen={openCreative} />
                  </li>
                ))}
              </ul>
            )}
            {pouco.length > 0 && (
              <details className="o-chart-data">
                <summary>Pouco volume ({pouco.length} {pouco.length === 1 ? 'criativo' : 'criativos'})</summary>
                <div className="o-stack" style={{ marginTop: 'var(--space-2)' }}>
                  <p className="o-xs o-muted" style={{ margin: 0 }}>{d.criterio_volume}</p>
                  <ul className="tf-cr-grid" aria-label="Criativos com pouco volume">
                    {pouco.map((c) => (
                      <li key={c.key} style={{ minWidth: 0 }}>
                        <CreativeCardView c={c} resultado={d.resultado} money={money} onOpen={openCreative} compact />
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            )}
          </div>
        )}
      </TrafficGate>
    </Card>
  );
}
