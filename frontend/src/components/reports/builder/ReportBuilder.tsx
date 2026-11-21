// STUB do report-shell, só para compilar. No merge vale a versão real do report-builder (mesma assinatura).
import type React from 'react';

export default function ReportBuilder(props: {
  mode: 'cliente' | 'modelo';
  clientId?: string;
  templateId?: string | null;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <div role="region" aria-label="Construtor de relatório">
      <p>Construtor de relatório ({props.mode}) ainda não disponível.</p>
      <button type="button" onClick={props.onClose}>Voltar</button>
    </div>
  );
}
