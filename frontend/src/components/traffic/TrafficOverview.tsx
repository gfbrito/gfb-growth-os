import { AlertTriangle, BarChart3, CalendarRange, Info, Radio } from 'lucide-react';
import { Card } from '../organic/ui/Card';
import { InfoTip } from '../organic/ui/InfoTip';
import { EmptyState, ErrorState, LoadingState } from '../organic/ui/StateViews';
import { fmtDateBR, fmtDateTimeBRT, fmtDayMonth, fmtInt, fmtTimeBRT } from '../organic/ui/format';
import { fmtMoney as fmtMoneyLocal, useTraffic, useTrafficApi } from './ui/api';
import { cardInfo } from './ui/glossary';
import type { LacunaDTO, PeriodoDTO, ResultadoInfo, VisaoGeralResponse } from './traffic.types';
import { AttentionNow } from './features/AttentionNow';
import { TrafficKpis } from './features/TrafficKpis';
import { SpendCostChart } from './features/SpendCostChart';
import type { SpendCostMarker, SpendCostPoint } from './features/SpendCostChart';
import { DecompositionCard, MonthGoalsCard, PacingCard } from './features/PacingCards';
import { ResultsHeatmap } from './features/ResultsHeatmap';
import { fmtMesCurto, fmtMesLongo, midSentence } from './features/fmt';

function PeriodHeader(p: { d: VisaoGeralResponse }) {
  const { periodo, resultado } = p.d;
  return (
    <div className="o-row" style={{ justifyContent: 'space-between', gap: 'var(--space-2) var(--space-4)' }}>
      <div className="o-row" style={{ gap: 'var(--space-1) var(--space-3)' }}>
        <span style={{ fontWeight: 700, color: 'var(--o-text)' }}>{periodo.label}</span>
        <span className="o-muted o-small">
          {periodo.inicio === periodo.fim ? fmtDateBR(periodo.inicio) : `${fmtDateBR(periodo.inicio)} a ${fmtDateBR(periodo.fim)}`}
          {periodo.comparacao ? ` · comparado com ${periodo.comparacao.label}` : ' · sem comparação'}
        </span>
      </div>
      <div className="o-row" style={{ gap: 'var(--space-1) var(--space-3)' }}>
        <span className="o-badge o-badge--info" style={{ whiteSpace: 'normal' }}>
          Resultado: {resultado.label}{resultado.auto ? ' (automático)' : ''}
        </span>
        {resultado.motivo && <InfoTip text={resultado.motivo} label="Por que este resultado?" />}
        {p.d.ao_vivo_em && periodo.inclui_hoje && (
          <span className="o-small o-muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
            <Radio size={14} aria-hidden="true" /> hoje ao vivo às {fmtTimeBRT(p.d.ao_vivo_em)}
          </span>
        )}
      </div>
    </div>
  );
}

function GapsNotice(p: { lacunas: LacunaDTO[]; r: ResultadoInfo }) {
  if (p.lacunas.length === 0) return null;
  const dias = p.lacunas.reduce((s, l) => s + l.dias, 0);
  const lista = p.lacunas.slice(0, 4).map((l) => (l.inicio === l.fim ? fmtDayMonth(l.inicio) : `${fmtDayMonth(l.inicio)}–${fmtDayMonth(l.fim)}`)).join(', ');
  return (
    <div className="t-banner t-banner--warn" role="note">
      <AlertTriangle size={16} aria-hidden="true" />
      <div>
        <strong>Faltam dados em {fmtInt(dias)} {dias === 1 ? 'dia' : 'dias'} do período</strong>{' '}
        <span className="o-muted">({lista}{p.lacunas.length > 4 ? ` e mais ${p.lacunas.length - 4}` : ''}). Os totais desses dias ficam de fora até a sincronização completar.</span>{' '}
        <InfoTip text={cardInfo(p.r).lacunas} label="O que é uma lacuna?" />
      </div>
    </div>
  );
}

/** A Meta reprocessa conversões atrasadas: os últimos N dias ainda podem mudar (RESTATE_DAYS no backend). */
function RestateNotice(p: { dias: number }) {
  return (
    <div className="t-banner t-banner--info" role="note">
      <Info size={16} aria-hidden="true" />
      <div>
        <strong>Os últimos {p.dias} dias ainda podem mudar.</strong>{' '}
        <span className="o-muted">A Meta reprocessa conversões atrasadas (leads, conversas e compras) por cerca de {p.dias} dias, então os números recentes, nos gráficos e nos indicadores, podem ser ajustados nas próximas sincronizações.</span>
      </div>
    </div>
  );
}

function DailyCard(p: { d: VisaoGeralResponse; moeda: string }) {
  const { diario, resultado: r, marcos, periodo } = p.d;
  const info = cardInfo(r);
  const pontos: SpendCostPoint[] = diario.map((x) => ({
    tick: fmtDayMonth(x.data), label: fmtDateBR(x.data), investimento: x.investimento,
    resultados: x.resultados, custo: x.custo, faixa: x.faixa, parcial: x.parcial,
  }));
  const idxByDate = new Map(diario.map((x, i) => [x.data, i]));
  const ms: SpendCostMarker[] = [...marcos]
    .sort((a, b) => a.data.localeCompare(b.data))
    .filter((m) => idxByDate.has(m.data))
    .map((m, i) => ({ index: idxByDate.get(m.data) as number, num: i + 1, texto: m.texto, data: m.data }));
  const temGasto = diario.some((x) => x.investimento > 0);
  return (
    <Card
      title={<><BarChart3 size={16} aria-hidden="true" /> Investimento e {midSentence(r.custo_label)} por dia <InfoTip text={info.diario} label="Como ler o gráfico diário?" /></>}
      subtitle={periodo.label}
    >
      {diario.length === 0 || !temGasto ? (
        <EmptyState title="Sem investimento no período" description="Nenhum anúncio gastou nos dias escolhidos. Tente um período maior." />
      ) : diario.length < 2 ? (
        <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
          <p className="o-small o-muted" style={{ margin: 0 }}>O gráfico precisa de 2 dias ou mais. Escolha “7 dias” ou maior para ver a evolução.</p>
          <ul className="t-marcos">
            {pontos.map((q) => (
              <li key={q.label}>{q.label}{q.parcial ? ' (parcial)' : ''}: investimento <b className="o-num">{fmtMoneyLocal(q.investimento, p.moeda)}</b> · {r.label}: <b className="o-num">{fmtInt(q.resultados)}</b> · {r.custo_label}: <b className="o-num">{fmtMoneyLocal(q.custo, p.moeda)}</b></li>
            ))}
          </ul>
        </div>
      ) : (
        <SpendCostChart title={`Investimento e ${midSentence(r.custo_label)} por dia`} pontos={pontos} marcos={ms} r={r} moeda={p.moeda} unidade="dia" />
      )}
    </Card>
  );
}

function MonthlyCard(p: { d: VisaoGeralResponse; moeda: string }) {
  const { mensal, resultado: r } = p.d;
  const info = cardInfo(r);
  const atual = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7); // BRT (UTC−3)
  const sorted = [...mensal].sort((a, b) => a.mes.localeCompare(b.mes));
  // Meta's monthly history omits months without delivery: keep the time axis continuous and show them as gaps.
  const pontos: SpendCostPoint[] = [];
  const byMes = new Map(sorted.map((m) => [m.mes.slice(0, 7), m]));
  if (sorted.length) {
    let [y, mo] = sorted[0].mes.slice(0, 7).split('-').map(Number);
    const last = sorted[sorted.length - 1].mes.slice(0, 7);
    for (let guard = 0; guard < 400; guard++) {
      const key = `${y}-${String(mo).padStart(2, '0')}`;
      const m = byMes.get(key);
      pontos.push(m
        ? { tick: fmtMesCurto(key), label: fmtMesLongo(key), investimento: m.investimento, resultados: m.resultados, custo: m.custo, faixa: null, parcial: key === atual }
        : { tick: fmtMesCurto(key), label: fmtMesLongo(key), investimento: 0, resultados: null, custo: null, faixa: null, parcial: false, semRegistro: true });
      if (key >= last) break;
      mo += 1; if (mo > 12) { mo = 1; y += 1; }
    }
  }
  return (
    <Card
      title={<><CalendarRange size={16} aria-hidden="true" /> Histórico mensal <InfoTip text={info.mensal} label="Sobre o histórico mensal" /></>}
      subtitle={pontos.length ? `${pontos.length} ${pontos.length === 1 ? 'mês' : 'meses'} · não depende do período escolhido` : undefined}
    >
      {pontos.length < 2 ? (
        <EmptyState title="Histórico ainda curto" description={pontos.length === 1 ? 'Só há dados de um mês até agora.' : 'O histórico mensal aparece depois da primeira sincronização completa.'} />
      ) : (
        <SpendCostChart title="Investimento e custo por mês" pontos={pontos} r={r} moeda={p.moeda} unidade="mês" showBand={false} />
      )}
      <MonthlyOrigin d={p.d} moeda={p.moeda} />
    </Card>
  );
}

function MonthlyOrigin(p: { d: VisaoGeralResponse; moeda: string }) {
  const { mensal, resultado: r, mensal_campanhas_desde: desde } = p.d;
  const comTipo = [...mensal].filter((m) => m.fonte === 'campanhas' && m.por_tipo && m.por_tipo.length > 0).sort((a, b) => b.mes.localeCompare(a.mes));
  const nConta = mensal.filter((m) => m.fonte === 'conta').length;
  if (mensal.length === 0) return null;
  return (
    <div className="o-stack" style={{ gap: 'var(--o-s2)', marginTop: 'var(--o-s3)' }}>
      <p className="o-xs o-dim" style={{ margin: 0 }}>
        {desde
          ? <>De onde vem cada número: a partir de {fmtMesLongo(desde)} o {r.custo_label} do mês usa só as campanhas de {r.label.toLowerCase()} (insights diários por campanha, mesma base dos indicadores).{nConta > 0 ? ` Nos ${nConta} ${nConta === 1 ? 'mês anterior' : 'meses anteriores'}, só existe o total da conta (a Meta não guarda o histórico por campanha aqui): o custo é o investimento da conta toda ÷ ${r.label.toLowerCase()}, e pode ficar acima do real.` : ''}</>
          : <>Ainda não há insights diários por campanha: o custo de todos os meses é o investimento da conta toda ÷ {r.label.toLowerCase()} da conta.</>}
        {' '}As barras sempre mostram o investimento da conta inteira.
      </p>
      {comTipo.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className="o-table" style={{ minWidth: 560 }}>
            <caption className="o-sr-only">Investimento e custo por tipo de resultado, por mês (dados por campanha)</caption>
            <thead>
              <tr><th scope="col">Mês</th><th scope="col">Tipo de resultado</th><th scope="col">Campanhas</th><th scope="col">Investimento</th><th scope="col">Resultados</th><th scope="col">Custo</th></tr>
            </thead>
            <tbody>
              {comTipo.flatMap((m) => (m.por_tipo ?? []).map((t, i) => (
                <tr key={`${m.mes}-${t.tipo}`}>
                  <td>{i === 0 ? `${fmtMesLongo(m.mes.slice(0, 7))}${m.mes.slice(0, 7) === new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7) ? ' (em andamento)' : ''}` : ''}</td>
                  <td>{t.label}{t.tipo === 'alcance' ? ' (soma dos dias)' : ''}</td>
                  <td>{fmtInt(t.campanhas)}</td>
                  <td>{fmtMoneyLocal(t.investimento, p.moeda)}</td>
                  <td>{fmtInt(t.resultados)}</td>
                  <td>{t.custo == null ? '—' : `${fmtMoneyLocal(t.custo, p.moeda)}${t.tipo === 'alcance' ? ' /mil' : ''}`}</td>
                </tr>
              )))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function periodNote(periodo: PeriodoDTO): string | null {
  if (periodo.key === 'hoje' && periodo.hora_corte !== null) return `Hoje é comparado com ontem até as ${String(periodo.hora_corte).padStart(2, '0')}h, não com o dia inteiro.`;
  if (!periodo.inclui_hoje && periodo.key !== 'ontem' && periodo.key !== 'mes_passado') return 'Janelas móveis terminam ontem; hoje fica de fora porque ainda está incompleto.';
  return null;
}

/** Visão geral tab: GET visao-geral (period) + alertas. */
export function TrafficOverview() {
  const { moeda } = useTraffic();
  const st = useTrafficApi<VisaoGeralResponse>('visao-geral');
  const d = st.data;

  return (
    <div className="o-stack" style={{ gap: 'var(--o-s4)' }}>
      <AttentionNow />
      {st.error && !st.loading ? (
        <ErrorState title="Não foi possível carregar a visão geral." error={st.error} onRetry={st.reload} />
      ) : !d ? (
        <>
          <LoadingState variant="kpis" label="Carregando a visão geral…" />
          <LoadingState variant="chart" label="Carregando o gráfico diário…" />
        </>
      ) : (
        <div className={st.stale ? 'o-stale o-stack' : 'o-stack'} aria-busy={st.stale || undefined} style={{ gap: 'var(--o-s4)' }}>
          {st.stale && <span role="status" className="o-sr-only">Atualizando…</span>}
          <PeriodHeader d={d} />
          <GapsNotice lacunas={d.lacunas} r={d.resultado} />
          <RestateNotice dias={d.restate_dias ?? 28} />
          <TrafficKpis kpis={d.kpis} periodo={d.periodo} r={d.resultado} moeda={moeda} metas={d.metas} avisoMoedaCrm={d.aviso_moeda_crm ?? (d.kpis as { aviso_moeda_crm?: string | null }).aviso_moeda_crm ?? null} />
          {periodNote(d.periodo) && <p className="o-xs o-dim" style={{ margin: 0 }}>{periodNote(d.periodo)}{d.atualizado_em ? ` Dados salvos atualizados em ${fmtDateTimeBRT(d.atualizado_em)}.` : ''}</p>}
          <DailyCard d={d} moeda={moeda} />
          <div className="t-two">
            <PacingCard ritmo={d.ritmo} r={d.resultado} aoVivoEm={d.ao_vivo_em} />
            <DecompositionCard dec={d.decomposicao} r={d.resultado} comparacao={d.periodo.comparacao?.label ?? null} />
          </div>
          <div className="t-two">
            <ResultsHeatmap mapa={d.mapa_calor} r={d.resultado} periodo={d.periodo} />
            <MonthGoalsCard mes={d.mes_atual} metas={d.metas} r={d.resultado} />
          </div>
          <MonthlyCard d={d} moeda={moeda} />
        </div>
      )}
    </div>
  );
}

export default TrafficOverview;
