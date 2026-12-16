// Lista dos avisos de push e regras puras das preferências (sem import, testável com node --test).

export type PushEventKey =
  | 'lead_novo'
  | 'alerta_conta'
  | 'metrica_ruim'
  | 'tarefa_atribuida'
  | 'aprovacao_pendente'
  | 'relatorio_disponivel'
  | 'mensagem_recebida';

export const EVENT_KEYS: PushEventKey[] = [
  'lead_novo',
  'alerta_conta',
  'metrica_ruim',
  'tarefa_atribuida',
  'aprovacao_pendente',
  'relatorio_disponivel',
  'mensagem_recebida',
];

/**
 * Avisos atrás de chave no servidor (3.5: PUSH_MENSAGEM_RECEBIDA_ENABLED). Só aparecem e só vão no
 * PUT quando o backend os devolve em `available`; nunca entram na lista de reserva.
 */
export const GATED_EVENT_KEYS: PushEventKey[] = ['mensagem_recebida'];

const gated = (k: PushEventKey) => GATED_EVENT_KEYS.includes(k);

/** Reserva da equipe quando o backend não manda `available`. */
export const TEAM_FALLBACK_KEYS: PushEventKey[] = EVENT_KEYS.filter((k) => !gated(k));

/** Avisos de quem é do cliente (dono/atendente) quando o backend não manda `available`. */
export const CLIENT_EVENT_KEYS: PushEventKey[] = ['lead_novo', 'tarefa_atribuida', 'aprovacao_pendente', 'relatorio_disponivel'];

export const isEventKey = (k: unknown): k is PushEventKey => typeof k === 'string' && (EVENT_KEYS as string[]).includes(k);

/** Corpo do PUT: aviso atrás de chave só vai se o backend o liberou (servidor antigo recusa evento desconhecido). */
export function eventsForSave(events: Record<PushEventKey, boolean>, available: PushEventKey[]): Partial<Record<PushEventKey, boolean>> {
  const out: Partial<Record<PushEventKey, boolean>> = {};
  for (const k of EVENT_KEYS) {
    if (gated(k) && !available.includes(k)) continue;
    out[k] = events[k];
  }
  return out;
}
