import { useCallback } from 'react';
import { fmtMoney, fmtMoneyCompact, useTraffic, useTrafficApi } from './ui/api';
import { Modal } from '../organic/ui/Modal';
import { Card } from '../organic/ui/Card';
import { KpiCard } from '../organic/ui/KpiCard';
import { InfoTip } from '../organic/ui/InfoTip';
import { EmptyState } from '../organic/ui/StateViews';
import { CHART_COLORS } from '../organic/ui/charts';
import { DASH, fmtDateBR, fmtDec, fmtInt, fmtSigned } from '../organic/ui/format';
import type { CriativoDetalheResponse } from './traffic.types';
import {
  CreativeThumb, FadigaBadge, StatusPill, TIPS, TrafficGate, fmtCount, fmtFreq, fmtRate, fmtRoas,
} from './campaigns/common';
import { DynamicBadge, TIPO_LABEL, TipoIcon, UsageText, creativeTitle } from './creatives/CreativeCard';
import { PanelsChart } from './creatives/PanelsChart';
import { StatusToggle, avisoPai } from './campaigns/StatusToggle';
import './campaigns/campaigns.css';

const CTA_LABELS: Record<string, string> = {
  LEARN_MORE: 'Saiba mais', SIGN_UP: 'Cadastre-se', SHOP_NOW: 'Comprar agora', BUY_NOW: 'Comprar agora', CONTACT_US: 'Fale conosco',
  SEND_MESSAGE: 'Enviar mensagem', WHATSAPP_MESSAGE: 'Enviar mensagem pelo WhatsApp', MESSAGE_PAGE: 'Enviar mensagem', APPLY_NOW: 'Inscreva-se',
  GET_QUOTE: 'Solicitar orçamento', SUBSCRIBE: 'Assinar', DOWNLOAD: 'Baixar', BOOK_TRAVEL: 'Reservar', GET_OFFER: 'Obter oferta',
  CALL_NOW: 'Ligar agora', ORDER_NOW: 'Pedir agora', WATCH_MORE: 'Assistir mais', NO_BUTTON: 'Sem botão', INSTAGRAM_MESSAGE: 'Enviar mensagem no Instagram',
  SEE_DETAILS: 'Ver detalhes', SEE_MORE: 'Ver mais', LISTEN_NOW: 'Ouvir agora', GET_DIRECTIONS: 'Como chegar', BOOK_NOW: 'Reservar agora', REQUEST_TIME: 'Solicitar horário', VIEW_INSTAGRAM_PROFILE: 'Ver perfil do Instagram', WATCH_VIDEO: 'Assistir vídeo',
};
function ctaLabel(c: string | null): string {
  if (!c) return DASH;
  return CTA_LABELS[c] ?? c.replace(/_/g, ' ').toLowerCase();
}

function fmtDuracao(s: number | null): string {
  if (s === null || !Number.isFinite(s)) return DASH;
  const t = Math.round(s);
  return t < 60 ? `${t} s` : `${Math.floor(t / 60)} min ${String(t % 60).padStart(2, '0')} s`;
}

function Retencao(p: { r: NonNullable<CriativoDetalheResponse['retencao']> }) {
  const rows: Array<[string, number | null]> = [['25%', p.r.p25], ['50%', p.r.p50], ['75%', p.r.p75], ['100%', p.r.p100]];
  if (rows.every(([, v]) => v === null)) return <p className="o-small o-muted">A Meta não informou retenção para este vídeo no período.</p>;
  return (
    <div className="tf-ret" role="list" aria-label="Retenção do vídeo">
      {rows.map(([lbl, v]) => (
        <div key={lbl} className="tf-ret-row" role="listitem" aria-label={`Assistiram até ${lbl}: ${fmtRate(v, 1)} das reproduções`}>
          <span className="o-muted">{lbl}</span>
          <div className="o-bar-track" style={{ height: 14 }} aria-hidden="true">
            {v !== null && <div className="tf-ret-bar" style={{ width: `${Math.max(0, Math.min(100, v))}%` }} />}
          </div>
          <span className="o-num" style={{ textAlign: 'right', fontWeight: 700 }}>{fmtRate(v, 1)}</span>
        </div>
      ))}
    </div>
  );
}

function Body(p: { d: CriativoDetalheResponse }) {
  const { d } = p;
  const { moeda } = useTraffic();
  const money = useCallback((v: number | null) => fmtMoney(v, moeda), [moeda]);
  const moneyTick = useCallback((v: number) => fmtMoneyCompact(v, moeda), [moeda]);
  const c = d.criativo;
  const m = c.metricas;
  const r = d.resultado;
  const title = creativeTitle(c);
  const isVideo = c.tipo === 'video';
  const vida = d.vida;
  const fad = vida.fadiga;

  return (
    <div className="o-stack" style={{ gap: 'var(--space-4)' }}>
      <div className="tf-det-top">
        <div className="o-stack" style={{ gap: 'var(--space-2)' }}>
          <div className="tf-det-media">
            {c.video ? (
              <video controls preload="metadata" src={c.video} poster={c.thumb ?? undefined} aria-label={`Vídeo do criativo: ${title}`}>
                Seu navegador não reproduz este vídeo.
              </video>
            ) : (
              <CreativeThumb src={c.thumb} alt={`Imagem do criativo: ${title}`} width="100%" height="auto" style={{ minHeight: 160, objectFit: 'contain' }} />
            )}
          </div>
          {isVideo && !c.video && <p className="o-xs o-muted" style={{ margin: 0 }}>O vídeo não está disponível agora (a Meta não forneceu o arquivo); mostramos a capa.</p>}
          <div className="o-row" style={{ gap: 'var(--space-2)' }}>
            <span className="o-badge"><TipoIcon tipo={c.tipo} />{TIPO_LABEL[c.tipo]}</span>
            {c.dinamico && <DynamicBadge n={c.ativos_no_criativo} />}
            <span className={c.ativo ? 'o-badge o-badge--pos' : 'o-badge'}>{c.ativo ? 'Veiculando' : 'Parado'}</span>
            {isVideo && <span className="o-badge">Duração: {fmtDuracao(c.duracao_s)}</span>}
          </div>
          <div className="o-xs o-muted">
            <UsageText anuncios={c.anuncios} campanhas={c.campanhas} /> · usado de {fmtDateBR(c.primeira_vez)} a {fmtDateBR(c.ultima_vez)}
          </div>
          {c.dinamico && c.ativos_no_criativo > 1 && (
            <p className="o-xs o-muted" style={{ margin: 0 }}>
              Anúncio dinâmico: a Meta mistura {c.ativos_no_criativo} vídeos/imagens; os números abaixo somam todos e não separam cada arquivo.
            </p>
          )}
        </div>
        <div className="o-stack" style={{ gap: 'var(--space-3)' }}>
          <div className="tf-tiles">
            <KpiCard label={r.label} tooltip={TIPS.resultados(r)} value={fmtCount(m.resultados)} />
            <KpiCard label={r.custo_label} tooltip={TIPS.custo(r)} value={money(m.custo)} />
            <KpiCard label="Investimento" tooltip={TIPS.investimento} value={money(m.investimento)} />
            <KpiCard label="CTR" tooltip={TIPS.ctr} value={fmtRate(m.ctr)} />
            <KpiCard label="Impressões" tooltip={TIPS.impressoes} value={fmtInt(m.impressoes)} />
            <KpiCard label="Frequência" tooltip={TIPS.frequencia} value={fmtFreq(m.frequencia)} />
            {isVideo && <KpiCard label="Gancho" tooltip={TIPS.gancho} value={fmtRate(m.gancho, 1)} />}
            {isVideo && <KpiCard label="ThruPlays" tooltip={TIPS.thruplays} value={fmtCount(m.thruplays)} />}
            {m.receita !== null && <KpiCard label="Receita" tooltip={TIPS.receita} value={money(m.receita)} />}
            {m.roas !== null && <KpiCard label="ROAS" tooltip={TIPS.roas} value={fmtRoas(m.roas)} />}
          </div>
          {isVideo && (
            <section aria-labelledby="tf-ret-title" className="o-stack" style={{ gap: 'var(--space-2)' }}>
              <h3 id="tf-ret-title" className="o-card-title" style={{ margin: 0 }}>
                Retenção <InfoTip label="Como a retenção é calculada?" text={TIPS.retencao} />
              </h3>
              {d.retencao ? <Retencao r={d.retencao} /> : <p className="o-small o-muted" style={{ margin: 0 }}>Sem reproduções no período.</p>}
            </section>
          )}
        </div>
      </div>

      <Card title={<>Dia a dia no período <InfoTip label="Como ler o gráfico diário?" text={`Barras: investimento do dia. Linha: ${r.custo_label} do dia (investimento ÷ ${r.label.toLowerCase()}); dias sem ${r.label.toLowerCase()} ficam sem ponto.`} /></>} subtitle={d.periodo.label}>
        {d.diario.length === 0 ? <EmptyState description="Sem veiculação deste criativo no período." /> : (
          <PanelsChart
            title={`Investimento e ${r.custo_label} por dia`}
            summary={`${d.diario.length} dias; investimento total ${money(m.investimento)}, ${r.custo_label} ${money(m.custo)}.`}
            dias={d.diario.map((x) => x.data)}
            parcial={d.diario.map((x) => x.parcial)}
            panels={[
              { label: 'Investimento', kind: 'bar', color: CHART_COLORS.primaryStrong, values: d.diario.map((x) => x.investimento), fmt: money, tick: moneyTick },
              { label: r.custo_label, kind: 'line', color: CHART_COLORS.negative, values: d.diario.map((x) => x.custo), fmt: money, tick: moneyTick },
            ]}
            extraColumns={[{ label: r.label, values: d.diario.map((x) => fmtInt(x.resultados)) }]}
          />
        )}
      </Card>

      <Card
        title={<>Vida do criativo <InfoTip label="Como a fadiga é avaliada?" text={TIPS.fadiga} /></>}
        subtitle="Desde o primeiro dia de veiculação, independente do período escolhido."
        badge={<span style={{ marginLeft: 'var(--space-2)' }}><FadigaBadge status={fad.status} motivo={fad.motivo} withTip={false} /></span>}
      >
        <div className="o-stack">
          <div className="o-row" style={{ gap: 'var(--space-2) var(--space-5)', alignItems: 'baseline' }}>
            <span className="o-small">CTR no início (7 primeiros dias ativos): <b className="o-num">{fmtRate(fad.ctr_inicio)}</b></span>
            <span className="o-small">CTR recente (últimos 7 dias): <b className="o-num">{fmtRate(fad.ctr_recente)}</b></span>
            {fad.ctr_inicio !== null && fad.ctr_recente !== null && fad.ctr_inicio > 0 && (
              <span className="o-small o-muted">variação: <span className="o-num">{fmtSigned(((fad.ctr_recente - fad.ctr_inicio) / fad.ctr_inicio) * 100, 0)}%</span></span>
            )}
          </div>
          <p className="o-small" style={{ margin: 0 }}>{fad.motivo}</p>
          {vida.dias.length < 2 ? <p className="o-small o-muted">Mais dias de veiculação são necessários para desenhar a vida do criativo.</p> : (
            <PanelsChart
              title="CTR, custo e frequência ao longo da vida do criativo"
              summary={`${vida.dias.length} dias desde ${fmtDateBR(vida.dias[0].data)}. ${fad.motivo}`}
              dias={vida.dias.map((x) => x.data)}
              panels={[
                { label: 'CTR', kind: 'line', color: CHART_COLORS.primary, values: vida.dias.map((x) => x.ctr), fmt: (v) => fmtRate(v), tick: (v) => fmtRate(v, 1), height: 84 },
                { label: r.custo_label, kind: 'line', color: CHART_COLORS.negative, values: vida.dias.map((x) => x.custo), fmt: money, tick: moneyTick, height: 84 },
                { label: 'Frequência', kind: 'line', color: CHART_COLORS.tertiary, values: vida.dias.map((x) => x.frequencia), fmt: fmtFreq, tick: (v) => fmtDec(v, 1), height: 70 },
              ]}
              extraColumns={[{ label: 'Investimento', values: vida.dias.map((x) => money(x.investimento)) }]}
            />
          )}
        </div>
      </Card>

      <Card title="Textos" subtitle={c.textos.length > 1 ? `${c.textos.length} variações usadas nos anúncios` : undefined}>
        {c.textos.length === 0 ? <p className="o-small o-muted" style={{ margin: 0 }}>Sem textos registrados para este criativo.</p> : (
          <ul className="tf-texts">
            {c.textos.map((t, i) => (
              <li key={i} className="tf-text-card">
                {c.textos.length > 1 && <span className="o-label">Variação {i + 1}</span>}
                <div><span className="o-label">Título</span><div style={{ fontWeight: 600 }}>{t.titulo || DASH}</div></div>
                <div><span className="o-label">Texto</span><div className="tf-text-body o-small">{t.corpo || DASH}</div></div>
                <div><span className="o-label">Botão</span><div className="o-small">{ctaLabel(t.cta)}</div></div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={`Anúncios que usam este criativo (${d.anuncios.length})`} padded={d.anuncios.length === 0}>
        {d.anuncios.length === 0 ? <p className="o-small o-muted" style={{ margin: 0 }}>Nenhum anúncio encontrado.</p> : (
          <div className="o-table-wrap" role="region" aria-label="Anúncios que usam este criativo" tabIndex={0}>
            <table className="o-table" style={{ minWidth: 820 }}>
              <thead>
                <tr>
                  <th scope="col">Anúncio</th>
                  <th scope="col">Campanha / conjunto</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="o-r">Investimento</th>
                  <th scope="col" className="o-r">{r.label}</th>
                  <th scope="col" className="o-r">{r.custo_label}</th>
                  <th scope="col" className="o-r">CTR</th>
                  <th scope="col" className="o-r">CPM</th>
                </tr>
              </thead>
              <tbody>
                {[...d.anuncios].sort((a, b) => b.metricas.investimento - a.metricas.investimento).map((a) => (
                  <tr key={a.id}>
                    <th scope="row" style={{ minWidth: 160, textTransform: 'none', letterSpacing: 'normal', fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--o-text)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{a.nome}</th>
                    <td style={{ overflowWrap: 'anywhere' }}><div>{a.campanha}</div><div className="o-xs o-muted">{a.conjunto}</div></td>
                    <td>
                      <span className="o-row" style={{ gap: 'var(--space-2)', display: 'inline-flex', flexWrap: 'wrap' }}>
                        <StatusToggle nivel="anuncio" id={a.id} nome={a.nome} statusConfig={a.status_config} statusMeta={a.status_meta} compact />
                        <StatusPill status={a.status} statusMeta={a.status_meta} />
                        {avisoPai(a.status_meta) && (a.status_config ?? '').toUpperCase() === 'ACTIVE' && <span className="o-badge">{avisoPai(a.status_meta)}</span>}
                      </span>
                    </td>
                    <td className="o-r o-num">{money(a.metricas.investimento)}</td>
                    <td className="o-r o-num">{fmtCount(a.metricas.resultados)}</td>
                    <td className="o-r o-num">{money(a.metricas.custo)}</td>
                    <td className="o-r o-num">{fmtRate(a.metricas.ctr)}</td>
                    <td className="o-r o-num">{money(a.metricas.cpm)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

/** Detail modal of one unique creative (opened via useTraffic().openCreative). */
export function TrafficCreativeDetail(p: { creativeKey: string; onClose: () => void }) {
  const st = useTrafficApi<CriativoDetalheResponse>(`criativos/${encodeURIComponent(p.creativeKey)}`);
  const titulo = st.data ? creativeTitle(st.data.criativo) : 'Criativo';
  return (
    <Modal open onClose={p.onClose} title={titulo} description={st.data ? `${st.data.periodo.label} · ${st.data.resultado.label}` : undefined} size="xl">
      <TrafficGate state={st} loadingVariant="chart">
        {(d) => <Body d={d} />}
      </TrafficGate>
    </Modal>
  );
}
