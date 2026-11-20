// Tipos compartilhados das sub-abas do WhatsApp.
// As respostas da API ainda chegam sem tipo (eram `any` no componente original);
// os aliases abaixo dão nome a cada forma sem mudar o que o TypeScript aceita.

export type LaunchGroup = any;
export type Conversation = any;
export type ChatMessage = any;
export type WhatsAppInstance = any;
export type CrmLead = any;
export type RadarResult = any;
export type SpintaxPreview = any;

export interface ReturnToInfo {
  crmSubTab: string;
  leadId?: string;
}

export interface WhatsAppChatTarget {
  leadId?: string;
  conversationId?: string;
  name?: string;
  phone?: string;
  prefillText?: string;
  returnTo?: ReturnToInfo;
}

export type ChatFilter = 'ALL' | 'UNREAD';
