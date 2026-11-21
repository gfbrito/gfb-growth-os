/**
 * Relatório mensal do cliente, componente puro: recebe o ReportPayload pronto e só desenha.
 * Usado na aba Relatórios (com renderNote = editor de comentários) e na página pública /r/:token
 * (sem renderNote: notas em leitura). Imprimível: window.print() gera capa + uma página por seção grande.
 *
 * - payload.layout == null → seções padrão, na ordem de SECOES, filtradas por secoes_visiveis.
 * - payload.layout != null → grade de blocos do construtor (4 colunas; 2 no tablet; 1 no celular).
 *
 * Impressão: o CSS (report.css) mostra só o .rv-root. Para o PDF sair certo, não coloque o
 * ReportView dentro de um contêiner com position/overflow próprios na hora de imprimir.
 */
import { useEffect, useRef, useState } from 'react';
import '../../traffic/traffic.css';
import './report.css';
import type { ReportPayload } from '../report.types';
import { SECOES } from '../report.types';
import { ReportBlockView } from './blocks';
import { blocoTemDados, secaoDaNota, type NotaFn } from './model';
import { capitalizar, fmtData, fmtDataHora } from './format';
import { NotaSlot } from './parts';
import { Secao } from './sections';

export { ReportBlockView } from './blocks';

function Capa(p: { payload: ReportPayload }) {
  const d = p.payload;
  // logo_url = foto de perfil do Instagram (URL do CDN que expira): se não carregar, volta para a inicial
  const [logoFalhou, setLogoFalhou] = useState<string | null>(null);
  const logo = d.cliente.logo_url && logoFalhou !== d.cliente.logo_url ? d.cliente.logo_url : null;
  return (
    <header className="rv-cover">
      <div className="rv-cover-brand">
        {logo
          ? <img className="rv-logo" src={logo} alt={`Logo de ${d.cliente.nome}`} referrerPolicy="no-referrer" onError={() => setLogoFalhou(logo)} />
          : <span className="rv-logo rv-logo--initial" aria-hidden="true">{d.cliente.nome.trim().charAt(0).toLocaleUpperCase('pt-BR') || '?'}</span>}
        <div className="rv-cover-text">
          <div className="rv-eyebrow">Relatório mensal</div>
          <h2 className="rv-title">{d.cliente.nome}</h2>
          <div className="rv-month">
            {capitalizar(d.rotulo_mes)}
            {d.parcial && <span className="rv-badge-partial" title="O mês ainda não terminou; os números vão mudar.">parcial · mês em andamento</span>}
          </div>
        </div>
      </div>
      <dl className="rv-cover-meta">
        <div><dt>Período</dt><dd>{fmtData(d.periodo.inicio)} a {fmtData(d.periodo.fim)}</dd></div>
        <div><dt>Emitido em</dt><dd>{fmtDataHora(d.emitido_em)} (Brasília)</dd></div>
      </dl>
    </header>
  );
}

/**
 * Antes de imprimir, dá viewBox aos SVGs que não têm (o gráfico do tráfego) para que encolham
 * na largura da folha A4 em vez de serem cortados; depois devolve como estava.
 */
function usePrintableSvgs(ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const added: SVGSVGElement[] = [];
    const before = () => {
      ref.current?.querySelectorAll('svg').forEach((svg) => {
        if (svg.hasAttribute('viewBox')) return;
        const w = Number(svg.getAttribute('width'));
        const h = Number(svg.getAttribute('height'));
        if (!w || !h) return;
        svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
        added.push(svg);
      });
    };
    const after = () => {
      added.splice(0).forEach((svg) => svg.removeAttribute('viewBox'));
    };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
      after();
    };
  }, [ref]);
}

export default function ReportView(props: {
  payload: ReportPayload;
  thumbUrl: (key: string) => string;
  renderNote?: NotaFn;
}): React.JSX.Element {
  const { payload, thumbUrl, renderNote } = props;
  const ref = useRef<HTMLDivElement>(null);
  usePrintableSvgs(ref);
  const visiveis = new Set(payload.secoes_visiveis);
  const layout = payload.layout;

  return (
    <div ref={ref} className="organic traffic rv-root">
      <Capa payload={payload} />
      {/* Com layout que já tem o bloco do comentário geral, ele aparece só onde o bloco está (sem duplicar no topo) */}
      {!(layout && layout.blocos.some((b) => b.tipo === 'nota' && secaoDaNota(b.ref) === 'geral')) && (
        <NotaSlot payload={payload} secao="geral" renderNote={renderNote} />
      )}

      {layout ? (
        <div className="rv-grid">
          {layout.blocos
            .filter((b) => payload.pode_editar || blocoTemDados(b, payload, renderNote))
            .map((b) => (
              <div key={b.id} className={`rv-cell rv-w${b.largura}${b.tipo === 'titulo' ? ' rv-cell--heading' : ''}`}>
                <ReportBlockView block={b} payload={payload} thumbUrl={thumbUrl} renderNote={renderNote} />
              </div>
            ))}
        </div>
      ) : (
        SECOES.filter((s) => visiveis.has(s)).map((s) => (
          <Secao key={s} payload={payload} secao={s} thumbUrl={thumbUrl} renderNote={renderNote} />
        ))
      )}

      <footer className="rv-footer">
        {payload.cliente.nome} · {capitalizar(payload.rotulo_mes)}{payload.parcial ? ' (parcial)' : ''} · emitido em {fmtDataHora(payload.emitido_em)}
      </footer>
    </div>
  );
}
