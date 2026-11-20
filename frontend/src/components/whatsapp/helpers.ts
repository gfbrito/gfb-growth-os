import type { WhatsAppSubTab } from '../../types/crm';
import type { ChatFilter, Conversation, CrmLead } from './types';

/** Só os dígitos de um telefone ('' quando vazio). */
export function onlyDigits(value: string | null | undefined): string {
  return (value || '').replace(/\D/g, '');
}

/** Telefone de uma conversa, na ordem de preferência usada pelo inbox. */
export function conversationPhone(conv: Conversation): string {
  return onlyDigits(conv.phone || conv.contactPhone || '');
}

/** Conversa cujo telefone (só dígitos) é igual ao informado. */
export function findConversationByPhone(conversations: Conversation[], phone: string): Conversation | undefined {
  const digits = onlyDigits(phone);
  return conversations.find((c: Conversation) => conversationPhone(c) === digits);
}

/**
 * Lead do CRM ligado à conversa: primeiro pelo leadId, depois pelo telefone.
 * Retorna null sem conversa e undefined quando nada casa (como antes).
 */
export function findLinkedLead(conversation: Conversation | undefined, leads: CrmLead[]): CrmLead | null | undefined {
  if (!conversation) return null;
  return (
    leads.find((l) => l.id === conversation.leadId) ||
    leads.find((l) => {
      const cPhone = conversationPhone(conversation);
      const lPhone = onlyDigits(l.phone || '');
      return cPhone && lPhone && cPhone === lPhone;
    })
  );
}

/** Rótulo curto (linha de cima) do cabeçalho de cada sub-aba. */
export const SUBTAB_EYEBROW: Partial<Record<WhatsAppSubTab, string>> = {
  groups: 'Grupos VIP & Lançamentos',
  chat: 'Inbox Omnichannel de Atendimento',
  heater: 'Chips (Instâncias WhatsApp)',
  radar: 'LeadRadar Prospecção B2B',
};

/** Título do cabeçalho de cada sub-aba. */
export const SUBTAB_TITLE: Partial<Record<WhatsAppSubTab, string>> = {
  groups: 'Gestão de Grupos VIP & Link Rotativo',
  chat: 'Inbox WhatsApp & Atendimento em Tempo Real',
  heater: 'Chips & Limites de Envio',
  radar: 'LeadRadar B2B — Radar de Prospecção',
};

/** Quantas conversas têm mensagens não lidas (campo unreadCount da API). */
export function countUnread(conversations: Conversation[]): number {
  return conversations.filter((c) => Number(c.unreadCount) > 0).length;
}

/** Aplica o filtro Todas/Não Lidas e a busca por nome, telefone ou última mensagem. */
export function filterConversations(conversations: Conversation[], filter: ChatFilter, search: string): Conversation[] {
  const term = search.trim().toLowerCase();
  const termDigits = onlyDigits(term);
  return conversations.filter((c) => {
    if (filter === 'UNREAD' && !(Number(c.unreadCount) > 0)) return false;
    if (!term) return true;
    if (String(c.contactName || '').toLowerCase().includes(term)) return true;
    if (String(c.lastMessage || '').toLowerCase().includes(term)) return true;
    return termDigits.length > 0 && conversationPhone(c).includes(termDigits);
  });
}
