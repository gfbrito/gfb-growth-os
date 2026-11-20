import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, ChevronUp, ShieldCheck } from 'lucide-react';
import { Card } from '../../organic/ui/Card';
import { InfoTip } from '../../organic/ui/InfoTip';
import { ErrorState, LoadingState } from '../../organic/ui/StateViews';
import { fmtDateTimeBRT, fmtInt } from '../../organic/ui/format';
import { useTraffic, useTrafficApi } from '../ui/api';
import type { TrafficTabKey } from '../ui/api';
import type { AlertaDTO, AlertasResponse, Gravidade } from '../traffic.types';

const VISIBLE = 5;

const GRAVIDADE_LABEL: Record<Gravidade, string> = { critico: 'Crítico', alto: 'Alto', medio: 'Médio', baixo: 'Baixo' };
const GRAVIDADE_BADGE: Record<Gravidade, string> = { critico: 'o-badge--neg', alto: 'o-badge--warn', medio: 'o-badge--warn', baixo: '' };
const ORDEM: Record<Gravidade, number> = { critico: 0, alto: 1, medio: 2, baixo: 3 };

const TIPOS_STATUS = new Set(['conta_inativa', 'limite_gasto']);
const TIPOS_METAS = new Set(['vai_passar_verba', 'abaixo_verba', 'abaixo_meta_resultados', 'custo_acima_meta']);
const TIPOS_CAMPANHAS = new Set(['entrega_abaixo_hoje', 'campanha_sem_entrega']);
const TIPOS_CRIATIVO = new Set(['fadiga', 'dependencia_criativo', 'criativo_muitos_videos']);

type Destino = { label: string; go: () => void } | null;

function destino(a: AlertaDTO, ctx: { setTab: (t: TrafficTabKey) => void; openCreative: (k: string) => void; podeEditar: boolean }): Destino {
  const e = a.entidade;
  if (e?.nivel === 'criativo') return { label: 'Abrir criativo', go: () => ctx.openCreative(e.id) };
  if (TIPOS_METAS.has(a.tipo) && (!e || e.nivel === 'conta')) {
    return ctx.podeEditar ? { label: 'Ver metas', go: () => ctx.setTab('configuracoes') } : null;
  }
  if (TIPOS_CAMPANHAS.has(a.tipo) && (!e || e.nivel === 'conta')) return { label: 'Ver em Campanhas', go: () => ctx.setTab('campanhas') };
  if (TIPOS_STATUS.has(a.tipo) || e?.nivel === 'conta') return { label: 'Ver status da conta', go: () => ctx.setTab('status') };
  if (e && (e.nivel === 'campanha' || e.nivel === 'conjunto' || e.nivel === 'anuncio')) return { label: 'Ver em Campanhas', go: () => ctx.setTab('campanhas') };
  if (TIPOS_CRIATIVO.has(a.tipo)) return { label: 'Ver Criativos', go: () => ctx.setTab('criativos') };
  if (TIPOS_METAS.has(a.tipo)) {
    return ctx.podeEditar ? { label: 'Ver metas', go: () => ctx.setTab('configuracoes') } : null;
  }
  return null;
}

function AlertItem({ a, dest }: { a: AlertaDTO; dest: Destino }) {
  return (
    <li className="t-alert">
      <span className={`t-alert-sev t-alert-sev--${a.gravidade}`} aria-hidden="true" />
      <div className="t-alert-body">
        <div className="o-row" style={{ gap: 'var(--space-2)' }}>
          <span className={`o-badge ${GRAVIDADE_BADGE[a.gravidade]}`}>
            {a.gravidade === 'critico' && <AlertTriangle size={11} aria-hidden="true" />}
            {GRAVIDADE_LABEL[a.gravidade]}
          </span>
          <span className="t-alert-title">{a.titulo}</span>
          {a.valor && <span className="o-badge o-num">{a.valor}</span>}
        </div>
        {a.descricao && <div className="t-alert-desc">{a.descricao}</div>}
        {a.entidade && a.entidade.nivel !== 'conta' && (
          <div className="t-alert-desc"><span className="o-dim">{NIVEL_LABEL[a.entidade.nivel]}:</span> {a.entidade.nome}</div>
        )}
        {a.acao && <div className="t-alert-acao"><b>O que fazer:</b> {a.acao}</div>}
      </div>
      {dest && (
        <button type="button" className="o-btn o-btn--ghost t-alert-go" onClick={dest.go}>
          {dest.label}
          <ChevronRight size={15} aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

const NIVEL_LABEL: Record<string, string> = { conta: 'Conta', campanha: 'Campanha', conjunto: 'Conjunto', anuncio: 'Anúncio', criativo: 'Criativo' };

/** Atenção agora: GET alertas (not period-dependent: rules look at the last 7 days, today and the month). */
export function AttentionNow() {
  const ctx = useTraffic();
  const st = useTrafficApi<AlertasResponse>('alertas', undefined, { withPeriod: false });
  const [expanded, setExpanded] = useState(false);
  const d = st.data;
  const alertas = d ? [...d.alertas].sort((a, b) => ORDEM[a.gravidade] - ORDEM[b.gravidade]) : [];
  const criticos = alertas.filter((a) => a.gravidade === 'critico' || a.gravidade === 'alto').length;
  const shown = expanded ? alertas : alertas.slice(0, VISIBLE);

  return (
    <Card
      title={<>Atenção agora <InfoTip text="O que pede ação agora, do mais grave para o mais leve. As regras olham os últimos 7 dias, o ritmo de hoje e as metas do mês; não dependem do período escolhido acima." /></>}
      badge={d && alertas.length > 0 ? <span className={`o-badge ${criticos > 0 ? 'o-badge--warn' : 'o-badge--info'}`}>{fmtInt(alertas.length)}</span> : undefined}
      subtitle={d ? `Avaliado em ${fmtDateTimeBRT(d.avaliado_em)}` : undefined}
    >
      {st.error && !st.loading ? (
        <ErrorState title="Não foi possível avaliar os alertas." error={st.error} onRetry={st.reload} />
      ) : !d ? (
        <LoadingState variant="list" label="Avaliando alertas…" />
      ) : (
        <div className={st.stale ? 'o-stale' : undefined} aria-busy={st.stale || undefined}>
          {alertas.length === 0 ? (
            <div className="o-state o-state--empty" role="status">
              <ShieldCheck size={20} aria-hidden="true" color="var(--o-pos)" />
              <div className="o-state-title">Nada pede ação agora</div>
              <div>Nenhuma das regras disparou com os dados atuais.</div>
            </div>
          ) : (
            <>
              <ul className="t-alerts">
                {shown.map((a) => <AlertItem key={a.id} a={a} dest={destino(a, ctx)} />)}
              </ul>
              {alertas.length > VISIBLE && (
                <button type="button" className="o-btn o-btn--ghost" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} style={{ alignSelf: 'flex-start', marginTop: 'var(--space-1)' }}>
                  {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                  {expanded ? 'Mostrar menos' : `Mostrar mais ${alertas.length - VISIBLE}`}
                </button>
              )}
            </>
          )}
          {d.regras_puladas.length > 0 && (
            <details className="o-chart-data" style={{ marginTop: 'var(--space-2)' }}>
              <summary>Regras não avaliadas ({d.regras_puladas.length})</summary>
              <ul className="t-marcos" style={{ paddingLeft: 'var(--space-4)', listStyle: 'disc' }}>
                {d.regras_puladas.map((r) => <li key={r.tipo}>{r.motivo}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}
    </Card>
  );
}
