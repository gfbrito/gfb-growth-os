// STUB do report-builder, só para compilar. No merge vale a versão real do report-view (mesma assinatura).
import type React from 'react';
import { SECOES, type ReportBlock, type ReportPayload, type SecaoKey } from '../report.types';

export function ReportBlockView(props: {
  block: ReportBlock;
  payload: ReportPayload;
  thumbUrl: (key: string) => string;
  renderNote?: (secao: SecaoKey | 'geral') => React.ReactNode;
}): React.JSX.Element {
  const { block } = props;
  return (
    <div style={{ padding: 'var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
      {block.titulo && <strong style={{ display: 'block', color: 'var(--text-main)' }}>{block.titulo}</strong>}
      {block.tipo}{block.ref ? ` · ${block.ref}` : ''}
      {block.texto ? <p style={{ whiteSpace: 'pre-line', margin: 'var(--space-2) 0 0' }}>{block.texto}</p> : null}
    </div>
  );
}

export default function ReportView(props: {
  payload: ReportPayload;
  thumbUrl: (key: string) => string;
  renderNote?: (secao: SecaoKey | 'geral') => React.ReactNode;
}): React.JSX.Element {
  const { payload } = props;
  return (
    <div>
      <h3>{payload.cliente.nome} · {payload.rotulo_mes}</h3>
      {payload.layout ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 'var(--space-3)' }}>
          {payload.layout.blocos.map((b) => (
            <div key={b.id} style={{ gridColumn: `span ${b.largura}` }}>
              <ReportBlockView block={b} payload={payload} thumbUrl={props.thumbUrl} renderNote={props.renderNote} />
            </div>
          ))}
        </div>
      ) : (
        SECOES.filter((s) => payload.secoes_visiveis.includes(s)).map((s) => <section key={s}><h4>{s}</h4></section>)
      )}
    </div>
  );
}
