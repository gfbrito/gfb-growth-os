/**
 * Rótulos honestos dos estados de envio de WhatsApp. "Enviada" só aparece quando o gateway confirmou.
 */
export interface StatusLabel {
  label: string;
  className: string;
}

const MAP: Record<string, StatusLabel> = {
  SCHEDULED: { label: 'Agendada', className: 'badge badge-cyan' },
  QUEUED: { label: 'Na fila de envio', className: 'badge badge-cyan' },
  PENDING: { label: 'Pendente', className: 'badge badge-cyan' },
  SENDING: { label: 'Enviando', className: 'badge badge-amber' },
  RUNNING: { label: 'Aplicando', className: 'badge badge-amber' },
  SENT: { label: 'Enviada', className: 'badge badge-green' },
  EXECUTED: { label: 'Aplicada', className: 'badge badge-green' },
  PARTIAL: { label: 'Envio parcial', className: 'badge badge-amber' },
  FAILED: { label: 'Falhou', className: 'badge badge-rose' },
  NOT_SENT: { label: 'Não enviada', className: 'badge badge-rose' },
  SKIPPED: { label: 'Não enviada (opt-out)', className: 'badge badge-gray' },
  CANCELED: { label: 'Cancelada', className: 'badge badge-gray' },
  REJECTED: { label: 'Rejeitada', className: 'badge badge-gray' },
  IGNORED: { label: 'Ignorada', className: 'badge badge-gray' },
  RECEIVED: { label: 'Recebida', className: 'badge badge-gray' },
};

export function sendStatusLabel(status: string | null | undefined): StatusLabel {
  return MAP[status || ''] ?? { label: status || '—', className: 'badge badge-gray' };
}

/** Ainda pode ser cancelada (nada saiu ou ainda está saindo). */
export const isCancelable = (status: string) => status === 'SCHEDULED' || status === 'SENDING';
