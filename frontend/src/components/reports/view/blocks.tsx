/**
 * Render de um bloco do construtor (ReportLayout). O catálogo de blocos é do report-builder
 * (reports/builder/catalog.ts); aqui só se desenha cada bloco a partir do payload.
 *
 * Refs aceitas (ver BlockTipo em report.types.ts):
 *   secao: SecaoKey · metrica: "<resumo|vendas|trafego>.<chave>" · grafico: "trafego.diario" | "vendas.diario" | "instagram.seguidores"
 *   tabela: "trafego.campanhas" | "trafego.criativos" | "vendas.top_produtos" · instagram: id da conta (opcional)
 *   nota: SecaoKey | "geral" · titulo/texto: usam `texto`.
 */
import type { ReportBlock, ReportPayload } from '../report.types';
import { GraficoTrafego } from './charts';
import {
  CurvaSeguidores, Destaques, Entregas, Funil, GradeCriativos, GraficoVendas, InstagramConta, LinhaDoTempo, Metas,
  MetricCard, NotaSlot, TabelaCampanhas, TabelaProdutos,
} from './parts';
import { SecaoConteudo } from './sections';
import { acharMetrica, blocoTemDados, contasIG, isSecao, secaoDaNota, tituloPadrao, type NotaFn } from './model';

function Conteudo(p: { block: ReportBlock; payload: ReportPayload; thumbUrl: (key: string) => string; renderNote?: NotaFn }) {
  const { block, payload: d } = p;
  const r = block.ref;
  switch (block.tipo) {
    case 'secao':
      return isSecao(r) ? <SecaoConteudo payload={d} secao={r} thumbUrl={p.thumbUrl} /> : null;
    case 'metrica': {
      const m = acharMetrica(d, r);
      return m ? <MetricCard m={m} mes={d.mes} destaque /> : null;
    }
    case 'grafico':
      if (r === 'trafego.diario' && d.trafego) return <GraficoTrafego trafego={d.trafego} marcos={d.linha_do_tempo} />;
      if (r === 'vendas.diario' && d.vendas) return <GraficoVendas vendas={d.vendas} />;
      if (r === 'instagram.seguidores') {
        const contas = contasIG(d, undefined);
        return (
          <div className="rv-stack">
            {contas.map((c) => (
              <div key={c.id}>
                {contas.length > 1 && <h4 className="rv-h4">@{c.username}</h4>}
                <CurvaSeguidores conta={c} />
              </div>
            ))}
          </div>
        );
      }
      return null;
    case 'tabela':
      if (r === 'trafego.campanhas' && d.trafego) return <TabelaCampanhas trafego={d.trafego} />;
      if (r === 'trafego.criativos' && d.trafego) return <GradeCriativos trafego={d.trafego} thumbUrl={p.thumbUrl} />;
      if (r === 'vendas.top_produtos' && d.vendas) return <TabelaProdutos vendas={d.vendas} />;
      return null;
    case 'funil': return d.funil ? <Funil funil={d.funil} /> : null;
    case 'metas': return <Metas itens={d.metas.itens} />;
    case 'destaques': return <Destaques itens={d.resumo.destaques} />;
    case 'linha_do_tempo': return <LinhaDoTempo itens={d.linha_do_tempo} />;
    case 'entregas': return <Entregas itens={d.entregas} />;
    case 'instagram':
      return (
        <div className="rv-ig-list">
          {contasIG(d, r).map((c) => <InstagramConta key={c.id} conta={c} clientName={d.cliente.nome} />)}
        </div>
      );
    case 'nota':
      return <NotaSlot payload={d} secao={secaoDaNota(r)} renderNote={p.renderNote} />;
    case 'titulo': return <h3 className="rv-block-heading">{block.texto}</h3>;
    case 'texto': return <p className="rv-block-text">{block.texto}</p>;
    default: return null;
  }
}

/**
 * Um bloco do construtor, sozinho (sem a grade). O construtor usa este componente para a prévia;
 * a grade do ReportView o envolve com a largura (rv-w1..rv-w4).
 * Sem dados: na aba interna (pode_editar) mostra "Sem dados neste mês"; no público/cliente não renderiza nada.
 */
export function ReportBlockView(props: { block: ReportBlock; payload: ReportPayload; thumbUrl: (key: string) => string; renderNote?: NotaFn }): React.JSX.Element {
  const { block, payload } = props;
  const tem = blocoTemDados(block, payload, props.renderNote);
  if (!tem && !payload.pode_editar) return <></>;
  if (block.tipo === 'titulo' || block.tipo === 'texto' || block.tipo === 'nota') {
    return (
      <div className={`rv-block rv-block--${block.tipo}`} data-bloco={block.id}>
        {block.titulo && <h4 className="rv-block-title">{block.titulo}</h4>}
        {tem ? <Conteudo {...props} /> : <p className="rv-empty">{block.tipo === 'nota' ? 'Sem comentário.' : 'Texto vazio.'}</p>}
      </div>
    );
  }
  const titulo = block.titulo?.trim() || tituloPadrao(block, payload);
  return (
    <div className={`rv-block rv-block--${block.tipo}`} data-bloco={block.id}>
      {titulo && block.tipo !== 'metrica' && <h4 className="rv-block-title">{titulo}</h4>}
      {block.tipo === 'metrica' && block.titulo?.trim() && <h4 className="rv-block-title">{block.titulo}</h4>}
      {tem ? <Conteudo {...props} /> : <p className="rv-empty rv-empty--block">Sem dados neste mês.</p>}
    </div>
  );
}
