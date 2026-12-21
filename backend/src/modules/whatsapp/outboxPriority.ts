/**
 * Prioridade da fila whatsapp_outbox por tipo de origem (V3.7). Menor sai primeiro.
 * Pura. Quem grava e ordena é a V3.7-a.
 */
export const OUTBOX_PRIORITY = {
  RESPOSTA: 0,
  AUTOMACAO: 1,
  MASSA: 2,
} as const;

export type OutboxPriority = (typeof OUTBOX_PRIORITY)[keyof typeof OUTBOX_PRIORITY];

export const PRIORITY_BY_SOURCE: Readonly<Record<string, OutboxPriority>> = {
  CHAT: OUTBOX_PRIORITY.RESPOSTA,
  LAUNCH_INBOX: OUTBOX_PRIORITY.RESPOSTA,
  LEAD_NOTIFY: OUTBOX_PRIORITY.RESPOSTA,
  UTILITY_TEMPLATE: OUTBOX_PRIORITY.AUTOMACAO,
  // 1.10b-1: pergunta e confirmação do descadastro respondem ao contato (descadastroConfirmacao.ts)
  OPTOUT_ASK: OUTBOX_PRIORITY.RESPOSTA,
  OPTOUT_DONE: OUTBOX_PRIORITY.RESPOSTA,
  // 6.8/2: resposta da IA aprovada por uma pessoa (ai/whatsappReply.ts)
  AI_REPLY: OUTBOX_PRIORITY.RESPOSTA,
  AUTOMATION: OUTBOX_PRIORITY.AUTOMACAO,
  LAUNCH_MESSAGE: OUTBOX_PRIORITY.MASSA,
  CRM_BROADCAST: OUTBOX_PRIORITY.MASSA,
};

/** Tipo desconhecido vale MASSA: nunca fura a fila. */
export function priorityForSource(sourceType: string): OutboxPriority {
  return Object.hasOwn(PRIORITY_BY_SOURCE, sourceType) ? PRIORITY_BY_SOURCE[sourceType] : OUTBOX_PRIORITY.MASSA;
}

export function outboxPriorityEnabled(): boolean {
  return process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED === "1";
}

export function outboxPriorityData(sourceType: string): { priority?: OutboxPriority } {
  return outboxPriorityEnabled() ? { priority: priorityForSource(sourceType) } : {};
}
