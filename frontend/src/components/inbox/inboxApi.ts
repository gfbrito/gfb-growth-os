import { apiFetch } from '../../api.ts';
import {
  RECURSOS_DESLIGADOS,
  type InboxConversation,
  type InboxMessage,
  type InboxNote,
  type InboxUser,
  type RecursosInbox,
  type SituacaoConversa,
} from './inboxRegras.ts';
import type { ModeloEscolha } from './inboxJanela.ts';

export interface AssignResult {
  conversation: {
    id: string;
    assignedUserId: string | null;
    assignedAt: string | null;
  };
}

export interface SituationResult {
  conversation: {
    id: string;
    situation: SituacaoConversa;
  };
}

interface ChatsResponse {
  conversations?: InboxConversation[];
}

interface MessagesResponse {
  messages?: InboxMessage[];
}

interface SendMessageResponse {
  message?: InboxMessage;
}

interface LinkLeadResponse {
  conversation?: { leadId?: string | null };
}

interface UsersResponse {
  users?: Array<{ id?: unknown; name?: unknown; role?: unknown }>;
}

interface NotesResponse {
  notes?: InboxNote[];
}

interface CreateNoteResponse {
  note: InboxNote;
}

interface RecursosResponse {
  assign?: unknown;
  situation?: unknown;
}

/** Lê os recursos ligados da 2.1 no backend uma vez ao abrir; falha devolve tudo desligado. */
export async function obterRecursosInbox(clientId?: string, signal?: AbortSignal): Promise<RecursosInbox> {
  try {
    const query = clientId ? `?clientId=${encodeURIComponent(clientId)}` : '';
    const data = await apiFetch<RecursosResponse>(`/api/whatsapp/inbox-recursos${query}`, { signal });
    return {
      assign: data?.assign === true,
      situation: data?.situation === true,
    };
  } catch {
    return RECURSOS_DESLIGADOS;
  }
}

export async function listarConversasInbox(clientId: string, signal?: AbortSignal): Promise<InboxConversation[]> {
  const data = await apiFetch<ChatsResponse>(`/api/whatsapp/chats?clientId=${encodeURIComponent(clientId)}`, {
    signal,
  });
  return Array.isArray(data?.conversations) ? data.conversations : [];
}

export async function listarMensagensInbox(conversationId: string, signal?: AbortSignal): Promise<InboxMessage[]> {
  const data = await apiFetch<MessagesResponse>(
    `/api/whatsapp/chats/${encodeURIComponent(conversationId)}/messages`,
    { signal },
  );
  return Array.isArray(data?.messages) ? data.messages : [];
}

export function enviarMensagemInbox(
  conversationId: string,
  text: string,
  clientRequestId: string,
): Promise<SendMessageResponse> {
  return apiFetch<SendMessageResponse>('/api/whatsapp/chats/send', {
    method: 'POST',
    body: { conversationId, text, clientRequestId },
  });
}

export function vincularLeadInbox(conversationId: string, leadId: string): Promise<LinkLeadResponse> {
  return apiFetch<LinkLeadResponse>(`/api/whatsapp/chats/${encodeURIComponent(conversationId)}`, {
    method: 'PATCH',
    body: { leadId },
  });
}

/** Lista usuários atribuíveis da organização (GET /api/users?assignable=true); 403/404 vira lista vazia. */
export async function listarUsuariosTransferencia(signal?: AbortSignal): Promise<InboxUser[]> {
  try {
    const data = await apiFetch<UsersResponse>('/api/users?assignable=true', { signal });
    const raw = Array.isArray(data?.users) ? data.users : [];
    const out: InboxUser[] = [];
    for (const item of raw) {
      if (typeof item?.id === 'string' && typeof item?.name === 'string') {
        out.push({
          id: item.id,
          name: item.name,
          role: typeof item.role === 'string' ? item.role : undefined,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function assumirConversaApi(conversationId: string): Promise<AssignResult> {
  return apiFetch<AssignResult>(`/api/whatsapp/chats/${encodeURIComponent(conversationId)}/assign`, {
    method: 'POST',
  });
}

export function soltarConversaApi(conversationId: string): Promise<AssignResult> {
  return apiFetch<AssignResult>(`/api/whatsapp/chats/${encodeURIComponent(conversationId)}/release`, {
    method: 'POST',
  });
}

export function transferirConversaApi(
  conversationId: string,
  toUserId: string,
  expectedAssignedUserId: string | null,
): Promise<AssignResult> {
  return apiFetch<AssignResult>(`/api/whatsapp/chats/${encodeURIComponent(conversationId)}/transfer`, {
    method: 'POST',
    body: { toUserId, expectedAssignedUserId },
  });
}

export function alterarSituacaoApi(
  conversationId: string,
  situation: SituacaoConversa,
): Promise<SituationResult> {
  return apiFetch<SituationResult>(`/api/whatsapp/chats/${encodeURIComponent(conversationId)}/situation`, {
    method: 'POST',
    body: { situation },
  });
}

export async function listarNotasApi(conversationId: string, signal?: AbortSignal): Promise<InboxNote[]> {
  const data = await apiFetch<NotesResponse>(`/api/whatsapp/chats/${encodeURIComponent(conversationId)}/notes`, {
    signal,
  });
  return Array.isArray(data?.notes) ? data.notes : [];
}

export async function criarNotaApi(conversationId: string, text: string): Promise<InboxNote> {
  const data = await apiFetch<CreateNoteResponse>(`/api/whatsapp/chats/${encodeURIComponent(conversationId)}/notes`, {
    method: 'POST',
    body: { text },
  });
  return data.note;
}

export interface JanelaConversa {
  official: boolean;
  lastInboundAt: string | null;
  /** hora do servidor na resposta, para o relógio da tela não depender do relógio local */
  serverNow: number | null;
  templates: ModeloEscolha[];
}

/**
 * 3.1c: janela de 24 h e modelos da conversa. 404 (chave do backend desligada) vira "não oficial";
 * qualquer outra falha (rede, servidor) é lançada, para a tela mostrar o erro e tentar de novo.
 */
export async function lerJanelaConversa(conversationId: string, signal?: AbortSignal): Promise<JanelaConversa> {
  const nao: JanelaConversa = { official: false, lastInboundAt: null, serverNow: null, templates: [] };
  try {
    const data = await apiFetch<{ official?: unknown; lastInboundAt?: unknown; now?: unknown; templates?: unknown }>(
      `/api/whatsapp/chats/${encodeURIComponent(conversationId)}/janela`,
      { signal },
    );
    if (data?.official !== true) return nao;
    const agora = typeof data.now === 'string' ? Date.parse(data.now) : NaN;
    return {
      official: true,
      lastInboundAt: typeof data.lastInboundAt === 'string' ? data.lastInboundAt : null,
      serverNow: Number.isFinite(agora) ? agora : null,
      templates: Array.isArray(data.templates) ? (data.templates as ModeloEscolha[]) : [],
    };
  } catch (err) {
    if (err && typeof err === 'object' && (err as { status?: unknown }).status === 404) return nao;
    throw err;
  }
}

export function enviarModeloInbox(
  conversationId: string,
  modelo: Pick<ModeloEscolha, 'name' | 'language'>,
  valores: readonly string[],
  clientRequestId: string,
): Promise<SendMessageResponse> {
  return apiFetch<SendMessageResponse>(`/api/whatsapp/chats/${encodeURIComponent(conversationId)}/modelo`, {
    method: 'POST',
    body: { templateName: modelo.name, languageCode: modelo.language, valores, clientRequestId },
  });
}
