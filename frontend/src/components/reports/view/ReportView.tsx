// STUB do report-shell, só para compilar. No merge vale a versão real do report-view (mesma assinatura).
import type React from 'react';
import { SECOES, type ReportPayload, type SecaoKey } from '../report.types';

export default function ReportView(props: {
  payload: ReportPayload;
  thumbUrl: (key: string) => string;
  renderNote?: (secao: SecaoKey | 'geral') => React.ReactNode;
}): React.JSX.Element {
  const { payload, renderNote } = props;
  return (
    <div>
      <h3>{payload.cliente.nome} · {payload.rotulo_mes}</h3>
      {renderNote?.('geral')}
      {SECOES.filter((s) => payload.secoes_visiveis.includes(s)).map((s) => (
        <section key={s}>
          <h4>{s}</h4>
          {renderNote?.(s)}
        </section>
      ))}
    </div>
  );
}
