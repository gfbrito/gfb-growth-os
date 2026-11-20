import { ArrowDownRight, ArrowRight, ArrowUpRight, Gauge, Layers, Target } from 'lucide-react';
import { Card } from '../../organic/ui/Card';
import { InfoTip } from '../../organic/ui/InfoTip';
import { EmptyState, PartialBadge } from '../../organic/ui/StateViews';
import { fmtDec, fmtSigned } from '../../organic/ui/format';
import { CHART_COLORS } from '../../organic/ui/charts';
import { fmtMoney, useTraffic } from '../ui/api';
import { cardInfo } from '../ui/glossary';
import type { DecomposicaoDTO, MesAtualDTO, MetasDTO, ResultadoInfo, RitmoDTO } from '../traffic.types';
import { fmtCount, fmtPctPlain, fmtRatioPct, pctChange } from './fmt';

const clamp = (v: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));

/**
 * Escala da barra de ritmo: 0–100% normalmente; acima do orçamento a escala cresce
 * (com 5% de folga) para o excesso aparecer, com a marca de 100% visível (P1-15).
 */
export function pacingScale(pctGasto: number): { max: number; fill: number; limite: number | null; excesso: number | null } {
  const v = Math.max(0, pctGasto);
  const max = v > 100 ? v * 1.05 : 100;
  return { max, fill: (v / max) * 100, limite: v > 100 ? (100 / max) * 100 : null, excesso: v > 100 ? v - 100 : null };
}

// ---------------------------------------------------------------------------
// Ritmo
// ---------------------------------------------------------------------------

const RITMO_LABEL: Record<RitmoDTO['status'], { txt: string; cls: string }> = {
  no_ritmo: { txt: 'No ritmo', cls: 'o-badge--pos' },
  adiantado: { txt: 'Gasto adiantado', cls: 'o-badge--warn' },
  atrasado: { txt: 'Entrega atrasada', cls: 'o-badge--warn' },
  sem_orcamento: { txt: 'Sem orçamento diário', cls: '' },
};

export function PacingCard(p: { ritmo: RitmoDTO | null; r: ResultadoInfo; aoVivoEm: string | null }) {
  const { moeda } = useTraffic();
  const info = cardInfo(p.r);
  const rt = p.ritmo;
  return (
    <Card
      title={<><Gauge size={16} aria-hidden="true" /> Ritmo de hoje <InfoTip text={info.ritmo} label="Como o ritmo é calculado?" /></>}
      badge={rt ? <span className={`o-badge ${RITMO_LABEL[rt.status].cls}`}>{RITMO_LABEL[rt.status].txt}</span> : undefined}
      subtitle={rt ? `Até ${String(rt.hora).padStart(2, '0')}h (horário de Brasília), dados ao vivo da Meta` : 'Gasto de hoje contra o orçamento diário ativo'}
    >
      {!rt ? (
        <EmptyState title="Ritmo indisponível" description="Os dados ao vivo de hoje não puderam ser lidos da Meta agora. Tente atualizar em alguns minutos." />
      ) : (
        <div className="o-stack">
          <dl className="t-dl">
            <div><dt>Gasto hoje</dt><dd>{fmtMoney(rt.gasto_hoje, moeda)}</dd></div>
            <div><dt>Orçamento diário ativo</dt><dd>{fmtMoney(rt.orcamento_diario_ativo, moeda)}</dd></div>
            <div><dt>Do orçamento</dt><dd>{fmtPctPlain(rt.pct_gasto, 0)}</dd></div>
          </dl>
          {rt.pct_gasto !== null && (() => {
            const sc = pacingScale(rt.pct_gasto);
            const pos = (v: number) => clamp((Math.max(0, v) / sc.max) * 100);
            return (
              <div>
                <div
                  className="t-meter"
                  role="img"
                  aria-label={`${fmtPctPlain(rt.pct_gasto, 0)} do orçamento diário gasto${sc.excesso !== null ? ` (${fmtPctPlain(sc.excesso, 0)} acima do orçamento)` : ''}, com ${fmtPctPlain(rt.pct_dia_decorrido, 0)} do dia decorrido.`}
                >
                  <div className="t-meter-fill" style={{ width: `${sc.fill}%`, background: rt.status === 'no_ritmo' ? CHART_COLORS.primary : CHART_COLORS.negative }} />
                  {sc.limite !== null && <div className="t-meter-limit" style={{ left: `calc(${sc.limite}% - 1px)` }} title="100% do orçamento diário" />}
                  <div className="t-meter-tick" style={{ left: `calc(${pos(rt.pct_dia_decorrido)}% - 1px)` }} />
                </div>
                <div className="t-meter-scale" aria-hidden="true">
                  <span>0%</span>
                  <span>marca branca = {fmtPctPlain(rt.pct_dia_decorrido, 0)} do dia{sc.limite !== null ? ' · tracejado = 100%' : ''}</span>
                  <span>{sc.excesso !== null ? `${fmtPctPlain(rt.pct_gasto, 0)} (+${fmtPctPlain(sc.excesso, 0)} acima)` : '100%'}</span>
                </div>
              </div>
            );
          })()}
          <p className="o-small" style={{ margin: 0 }}>{rt.texto}</p>
          {p.aoVivoEm === null && <PartialBadge tone="info">Hoje sem leitura ao vivo recente</PartialBadge>}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Decomposição
// ---------------------------------------------------------------------------

type FactorKey = 'cpm' | 'ctr' | 'conversao';

function Arrow(p: { atual: number | null; anterior: number | null; maiorEhBom: boolean }) {
  const ch = pctChange(p.atual, p.anterior);
  if (ch === null) return <span className="o-var o-var--none">sem comparação</span>;
  const r = Number(ch.toFixed(1));
  const dir = r > 0 ? 'up' : r < 0 ? 'down' : 'flat';
  const good = dir === 'flat' ? null : (dir === 'up') === p.maiorEhBom;
  const Icon = dir === 'up' ? ArrowUpRight : dir === 'down' ? ArrowDownRight : ArrowRight;
  return (
    <span className={`o-var ${good === null ? 'o-var--neutral' : good ? 'o-var--good' : 'o-var--bad'}`}>
      <Icon size={14} aria-hidden="true" />
      <span className="o-sr-only">{dir === 'up' ? 'aumento' : dir === 'down' ? 'queda' : 'estável'}: </span>
      <span className="o-num">{fmtSigned(ch, 1)}%</span>
    </span>
  );
}

export function DecompositionCard(p: { dec: DecomposicaoDTO | null; r: ResultadoInfo; comparacao: string | null }) {
  const { moeda } = useTraffic();
  const info = cardInfo(p.r);
  const d = p.dec;
  const convLabel = `Conversão (clique → ${p.r.label_singular})`;
  const factors: Array<{ key: FactorKey; label: string; tip: string; fmt: (v: number | null) => string; maiorEhBom: boolean }> = [
    { key: 'cpm', label: 'CPM', tip: 'Quanto custa aparecer mil vezes. Subir encarece o resultado.', fmt: (v) => fmtMoney(v, moeda), maiorEhBom: false },
    { key: 'ctr', label: 'CTR', tip: 'Cliques no link ÷ impressões. Subir barateia o resultado.', fmt: (v) => fmtRatioPct(v, 2), maiorEhBom: true },
    { key: 'conversao', label: convLabel, tip: `${p.r.label} ÷ cliques no link. Subir barateia o resultado.`, fmt: (v) => fmtRatioPct(v, 1), maiorEhBom: true },
  ];
  return (
    <Card
      title={<><Layers size={16} aria-hidden="true" /> Decomposição do {p.r.custo_label} <InfoTip text={info.decomposicao} label="Como a decomposição é calculada?" /></>}
      subtitle={p.comparacao ? `Comparado com ${p.comparacao}` : 'Sem período de comparação'}
    >
      {!d || (d.atual.custo === null && d.anterior.custo === null) ? (
        <EmptyState title="Decomposição indisponível" description={`É preciso ter ${p.r.label.toLocaleLowerCase('pt-BR')}, cliques e impressões neste período e no anterior.`} />
      ) : (
        <div className="o-stack">
          <div className="o-row" style={{ alignItems: 'baseline', gap: 'var(--space-1) var(--space-3)' }}>
            <span className="o-label">{p.r.custo_label}</span>
            <span className="o-num" style={{ fontSize: 'var(--fs-lg)', fontWeight: 700 }}>
              {fmtMoney(d.anterior.custo, moeda)} → {fmtMoney(d.atual.custo, moeda)}
            </span>
            <Arrow atual={d.atual.custo} anterior={d.anterior.custo} maiorEhBom={false} />
          </div>
          <div className="t-factors">
            {factors.map((f, _i, all) => {
              // contribuições podem passar de 100% quando um fator compensa outro: escala pelo maior
              const contribMax = Math.max(100, ...all.map((x) => Math.abs((d.contribuicao ? d.contribuicao[x.key] : null) ?? 0)));
              const c = d.contribuicao ? d.contribuicao[f.key] : null;
              const main = d.principal === f.key;
              return (
                <div key={f.key} className="t-factor" data-main={main || undefined}>
                  <div className="t-factor-name">
                    {f.label}
                    <InfoTip text={f.tip} label={`O que é ${f.label}?`} />
                    {main && <span className="o-badge o-badge--info" style={{ textTransform: 'none', letterSpacing: 'normal' }}>principal</span>}
                  </div>
                  <div className="t-factor-vals">{f.fmt(d.anterior[f.key])} → <b>{f.fmt(d.atual[f.key])}</b></div>
                  <Arrow atual={d.atual[f.key]} anterior={d.anterior[f.key]} maiorEhBom={f.maiorEhBom} />
                  {c !== null && (
                    <>
                      <div className="t-contrib" aria-hidden="true">
                        <span style={{ width: `${clamp((Math.abs(c) / contribMax) * 100)}%`, background: c > 0 ? CHART_COLORS.negative : CHART_COLORS.primary }} />
                      </div>
                      <div className="o-xs o-muted">
                        {Math.abs(c) < 0.5 ? 'Quase não mexeu no custo' : `${c > 0 ? 'Encareceu' : 'Barateou'}: ${fmtDec(Math.abs(c), 0)}% da variação`}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <p className="o-small" style={{ margin: 0 }}>{d.texto}</p>
          {d.contribuicao && (
            <div className="o-legend o-xs">
              <span><span className="o-legend-swatch" style={{ background: CHART_COLORS.negative }} aria-hidden="true" />empurrou o custo para cima</span>
              <span><span className="o-legend-swatch" style={{ background: CHART_COLORS.primary }} aria-hidden="true" />empurrou o custo para baixo</span>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Mês atual
// ---------------------------------------------------------------------------

function GoalMeter(p: {
  label: string; atual: number; alvo: number | null; projecao: number | null; fmt: (v: number | null) => string;
  ritmoIdeal: number; maisEhBom: boolean; semAlvo: React.ReactNode;
}) {
  const { atual, alvo, projecao } = p;
  if (alvo === null || alvo <= 0) {
    return (
      <div className="o-stack" style={{ gap: 'var(--space-1)' }}>
        <div className="o-row" style={{ justifyContent: 'space-between' }}>
          <span className="o-label">{p.label}</span>
          <span className="o-num" style={{ fontWeight: 700 }}>{p.fmt(atual)}</span>
        </div>
        <div className="o-small o-muted">Projeção para o mês: <span className="o-num">{p.fmt(projecao)}</span></div>
        <div className="o-xs o-dim">{p.semAlvo}</div>
      </div>
    );
  }
  const scaleMax = Math.max(alvo, projecao ?? 0, atual) * 1.05;
  const pct = (v: number) => clamp((v / scaleMax) * 100);
  const projPct = projecao !== null ? (projecao / alvo) * 100 : null;
  const ok = projPct === null ? null : p.maisEhBom ? projPct >= 90 : projPct >= 85 && projPct <= 105;
  return (
    <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
      <div className="o-row" style={{ justifyContent: 'space-between' }}>
        <span className="o-label">{p.label}</span>
        <span className="o-small"><b className="o-num">{p.fmt(atual)}</b> <span className="o-muted">de {p.fmt(alvo)}</span></span>
      </div>
      <div
        className="t-meter"
        role="img"
        aria-label={`${p.label}: ${p.fmt(atual)} de ${p.fmt(alvo)}; projeção ${p.fmt(projecao)}${projPct !== null ? ` (${fmtDec(projPct, 0)}% do alvo)` : ''}.`}
      >
        {projecao !== null && <div className="t-meter-proj" style={{ left: 0, width: `${pct(projecao)}%` }} />}
        <div className="t-meter-fill" style={{ width: `${pct(atual)}%`, background: CHART_COLORS.primary }} />
        <div className="t-meter-tick" style={{ left: `calc(${pct(alvo)}% - 1px)` }} />
      </div>
      <div className="o-small">
        Projeção: <b className="o-num">{p.fmt(projecao)}</b>
        {projPct !== null && (
          <span style={{ color: ok === null ? undefined : ok ? 'var(--o-pos)' : 'var(--o-warn)', fontWeight: 600 }}>
            {' '}({fmtDec(projPct, 0)}% do alvo{ok === false ? (p.maisEhBom ? ' · abaixo' : projPct > 105 ? ' · vai passar' : ' · abaixo') : ''})
          </span>
        )}
        <span className="o-dim"> · no ritmo ideal hoje: {p.fmt(alvo * p.ritmoIdeal)}</span>
      </div>
    </div>
  );
}

export function MonthGoalsCard(p: { mes: MesAtualDTO; metas: MetasDTO; r: ResultadoInfo }) {
  const { moeda, podeEditar, setTab } = useTraffic();
  const { mes, metas, r } = p;
  const info = cardInfo(r);
  const ritmoIdeal = mes.dias_no_mes > 0 ? mes.dias_passados / mes.dias_no_mes : 0;
  const linkMetas = podeEditar
    ? <>Defina em <button type="button" className="o-link" onClick={() => setTab('configuracoes')}>Configurações</button>.</>
    : <>A agência pode definir em Configurações.</>;
  return (
    <Card
      title={<><Target size={16} aria-hidden="true" /> Mês atual <InfoTip text={info.mesAtual} label="Como a projeção é calculada?" /></>}
      subtitle={`Hoje é dia ${Math.min(mes.dias_passados + 1, mes.dias_no_mes)} de ${mes.dias_no_mes} · ritmo calculado até ontem${metas.origem === 'cadastro_cliente' ? ' · metas do cadastro do cliente' : metas.origem === 'painel' ? ' · metas definidas no painel' : ''}`}
    >
      <div className="o-stack" style={{ gap: 'var(--space-4)' }}>
        <GoalMeter
          label="Investimento" atual={mes.investido} alvo={mes.verba_mes} projecao={mes.projecao_gasto}
          fmt={(v) => fmtMoney(v, moeda)} ritmoIdeal={ritmoIdeal} maisEhBom={false}
          semAlvo={<>Sem verba do mês definida. {linkMetas}</>}
        />
        <GoalMeter
          label={r.label} atual={mes.resultados} alvo={mes.meta_resultados} projecao={mes.projecao_resultados}
          fmt={fmtCount} ritmoIdeal={ritmoIdeal} maisEhBom
          semAlvo={<>Sem meta de {r.label.toLocaleLowerCase('pt-BR')} do mês. {linkMetas}</>}
        />
        {(mes.verba_mes !== null || mes.meta_resultados !== null) && (
          <div className="o-legend o-xs" aria-hidden="true">
            <span><span className="o-legend-swatch" style={{ background: CHART_COLORS.primary }} />Até agora</span>
            <span><span className="o-legend-swatch t-meter-proj" style={{ position: 'static', display: 'inline-block' }} />Projeção</span>
            <span><span className="o-legend-swatch" style={{ background: '#F8FAFC', width: 3 }} />Alvo do mês</span>
          </div>
        )}
      </div>
    </Card>
  );
}
