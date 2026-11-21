/**
 * Seções padrão do relatório (quando payload.layout é null) e o conteúdo de cada seção,
 * reaproveitado pelo bloco "secao" do construtor.
 */
import type { ReportPayload, SecaoKey } from '../report.types';
import {
  AvisoReprocessamento, Destaques, Entregas, Funil, GradeCriativos, GraficoVendas, InstagramConta, LinhaDoTempo,
  Metas, MetricGrid, NotaSlot, Pendentes, TabelaCampanhas, TabelaProdutos,
} from './parts';
import { QUEBRA_PAGINA, TITULO_SECAO, estadoSecao, temNota, type NotaFn } from './model';
import { GraficoTrafego } from './charts';

function H4(p: { children: React.ReactNode }) {
  return <h4 className="rv-h4">{p.children}</h4>;
}

/** Conteúdo de uma seção (sem título nem nota). Retorna null se a fonte é null. */
export function SecaoConteudo(p: { payload: ReportPayload; secao: SecaoKey; thumbUrl: (key: string) => string }) {
  const { payload: d, secao } = p;
  switch (secao) {
    case 'resumo':
      return (
        <>
          <MetricGrid metricas={d.resumo.metricas} mes={d.mes} />
          {d.resumo.destaques.length > 0 && (
            <div className="rv-sub">
              <H4>Destaques</H4>
              <Destaques itens={d.resumo.destaques} />
            </div>
          )}
        </>
      );
    case 'metas':
      return <Metas itens={d.metas.itens} />;
    case 'vendas': {
      const v = d.vendas;
      if (!v) return null;
      return (
        <>
          <MetricGrid metricas={v.metricas} mes={d.mes} />
          <Pendentes n={v.pendentes} />
          <div className="rv-sub"><H4>Faturamento por dia</H4><GraficoVendas vendas={v} /></div>
          <div className="rv-sub"><H4>Produtos mais vendidos</H4><TabelaProdutos vendas={v} /></div>
        </>
      );
    }
    case 'trafego': {
      const t = d.trafego;
      if (!t) return null;
      return (
        <>
          {t.contas.length > 0 && (
            <p className="rv-hint">{t.contas.length === 1 ? 'Conta de anúncios' : 'Contas de anúncios'}: {t.contas.map((c) => c.nome || c.id).join(', ')} · resultado considerado: {t.tipo_resultado.toLocaleLowerCase('pt-BR')}.</p>
          )}
          {t.aviso_reprocessamento && <AvisoReprocessamento texto={t.aviso_reprocessamento} />}
          <MetricGrid metricas={t.metricas} mes={d.mes} />
          <div className="rv-sub"><H4>Investimento e resultados por dia</H4><GraficoTrafego trafego={t} marcos={d.linha_do_tempo} /></div>
          <div className="rv-sub"><H4>Campanhas</H4><TabelaCampanhas trafego={t} /></div>
          <div className="rv-sub"><H4>Criativos em destaque</H4><GradeCriativos trafego={t} thumbUrl={p.thumbUrl} /></div>
        </>
      );
    }
    case 'funil':
      return d.funil ? <Funil funil={d.funil} /> : null;
    case 'instagram': {
      const ig = d.instagram;
      if (!ig) return null;
      if (ig.contas.length === 0) return <p className="rv-empty">Nenhuma conta do Instagram com dados neste mês.</p>;
      return (
        <div className="rv-ig-list">
          {ig.contas.map((c) => <InstagramConta key={c.id} conta={c} clientName={d.cliente.nome} />)}
        </div>
      );
    }
    case 'linha_do_tempo':
      return <LinhaDoTempo itens={d.linha_do_tempo} />;
    case 'entregas':
      return <Entregas itens={d.entregas} />;
  }
}

/** Seção completa do relatório padrão: título, conteúdo e nota. Some quando não há o que mostrar. */
export function Secao(p: { payload: ReportPayload; secao: SecaoKey; thumbUrl: (key: string) => string; renderNote?: NotaFn }) {
  const { payload, secao } = p;
  const estado = estadoSecao(payload, secao);
  if (estado === null) return null;
  // Seção vazia: só aparece se há comentário salvo ou o editor de notas (aba interna) está ativo.
  if (estado === false && !p.renderNote && !temNota(payload, secao)) return null;
  const id = `rv-sec-${secao}`;
  return (
    <section className={`rv-section${QUEBRA_PAGINA[secao] ? ' rv-section--break' : ''}`} aria-labelledby={id} data-secao={secao}>
      <h3 id={id} className="rv-h3">{TITULO_SECAO[secao]}</h3>
      <SecaoConteudo payload={payload} secao={secao} thumbUrl={p.thumbUrl} />
      <NotaSlot payload={payload} secao={secao} renderNote={p.renderNote} />
    </section>
  );
}
