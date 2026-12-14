import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { ChatFilter, ChatMessage, Conversation, ReturnToInfo, WhatsAppChatTarget } from './types';
import { findConversationByPhone } from './helpers';

// Estado do inbox (conversas, conversa aberta, composer e filtros). Fica no
// contêiner para sobreviver à troca de sub-aba e porque a aba de Grupos também
// abre conversas. Os efeitos ficam em hooks separados (useChatTarget e
// useChatMessages) para o contêiner manter a mesma ordem de efeitos de antes.
export function useChats(clientId: string) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeChatId, setActiveChatId] = useState<string>('');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);
  const [messageInput, setMessageInput] = useState('');
  const [chatSearch, setChatSearch] = useState('');
  const [chatFilter, setChatFilter] = useState<ChatFilter>('ALL');
  const [returnToInfo, setReturnToInfo] = useState<ReturnToInfo | null>(null);
  const [isLinkingOpen, setIsLinkingOpen] = useState(false);
  // Id do envio em andamento: o segundo clique no mesmo texto reusa o id e o servidor não duplica
  const pendingSend = useRef<{ key: string; id: string } | null>(null);

  const reloadChats = () => {
    fetch(`/api/whatsapp/chats?clientId=${encodeURIComponent(clientId)}`)
      .then((res) => res.json())
      .then((data) => setConversations(data.conversations || []))
      .catch((err) => console.error(err));
  };

  const activeConversation: Conversation | undefined =
    conversations.find((c) => c.id === activeChatId) || conversations[0];

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageInput.trim() || !activeConversation) return;

    const text = messageInput;
    const key = `${activeConversation.id}\n${text}`;
    if (pendingSend.current?.key !== key) pendingSend.current = { key, id: crypto.randomUUID() };
    const clientRequestId = pendingSend.current.id;
    setChatError(null);
    // O status vem do servidor: "na fila" até o gateway confirmar; sem gateway, "não enviada" com o motivo
    fetch('/api/whatsapp/chats/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: activeConversation.id, text, clientRequestId }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha ao registrar a mensagem');
        // clique duplo: o servidor devolve a mesma mensagem duas vezes; não repetir o balão
        setChatMessages((prev) => (prev.some((m) => m.id === data.message?.id) ? prev : [...prev, data.message]));
        setConversations((prev) =>
          prev.map((c) => (c.id === activeConversation.id ? { ...c, lastMessage: text, lastMessageTime: data.message?.time } : c))
        );
        setMessageInput('');
        if (pendingSend.current?.id === clientRequestId) pendingSend.current = null;
      })
      .catch((err) => setChatError(err.message));
  };

  // Vincula a conversa aberta a um lead do CRM pela API e só então atualiza o estado
  const handleLinkLead = (leadId: string) => {
    if (!activeConversation) return;
    const convId = activeConversation.id;
    setChatError(null);
    fetch(`/api/whatsapp/chats/${encodeURIComponent(convId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leadId }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha ao vincular o lead');
        setConversations((prev) => prev.map((c) => (c.id === convId ? { ...c, leadId: data.conversation?.leadId ?? leadId } : c)));
        setIsLinkingOpen(false);
      })
      .catch((err) => setChatError(err.message));
  };

  const handleSuggestAiReply = () => {
    const aiSuggestion = 'Olá! O acesso às aulas já está liberado na plataforma. Quer que eu reenvie seu login?';
    setMessageInput(aiSuggestion);
  };

  return {
    conversations,
    setConversations,
    activeChatId,
    setActiveChatId,
    activeConversation,
    chatMessages,
    setChatMessages,
    chatError,
    setChatError,
    messageInput,
    setMessageInput,
    chatSearch,
    setChatSearch,
    chatFilter,
    setChatFilter,
    returnToInfo,
    setReturnToInfo,
    isLinkingOpen,
    setIsLinkingOpen,
    reloadChats,
    handleSendMessage,
    handleLinkLead,
    handleSuggestAiReply,
  };
}

export type ChatState = ReturnType<typeof useChats>;

interface ChatTargetDeps {
  chatTarget: WhatsAppChatTarget | null | undefined;
  clientId: string;
  chat: ChatState;
  /** Leva a navegação para a sub-aba de chat. */
  openChatTab: () => void;
  onChatTargetConsumed?: () => void;
}

// Abre o inbox numa conversa pedida por outra tela (CRM): muda de sub-aba,
// guarda o "voltar para o lead", preenche o texto e seleciona a conversa.
export function useChatTarget({ chatTarget, clientId, chat, openChatTab, onChatTargetConsumed }: ChatTargetDeps) {
  const { setReturnToInfo, setMessageInput, setConversations, setActiveChatId } = chat;
  useEffect(() => {
    if (chatTarget) {
      openChatTab();
      if (chatTarget.returnTo) {
        setReturnToInfo(chatTarget.returnTo);
      }
      if (chatTarget.prefillText) {
        setMessageInput(chatTarget.prefillText);
      }

      fetch(`/api/whatsapp/chats?clientId=${encodeURIComponent(clientId)}`)
        .then((res) => res.json())
        .then((data) => {
          if (data.conversations) {
            setConversations(data.conversations);
            if (chatTarget.conversationId) {
              setActiveChatId(chatTarget.conversationId);
            } else if (chatTarget.phone) {
              const found = findConversationByPhone(data.conversations, chatTarget.phone);
              if (found) setActiveChatId(found.id);
            }
          }
        })
        .catch(console.error);

      onChatTargetConsumed?.();
    }
  }, [chatTarget, clientId]);
}

// Histórico da conversa aberta (a lista de conversas não traz as mensagens)
export function useChatMessages(chat: ChatState) {
  const { setChatMessages, setChatError } = chat;
  const activeConversationId = chat.activeConversation?.id;
  const loadChatMessages = (convId: string) =>
    fetch(`/api/whatsapp/chats/${encodeURIComponent(convId)}/messages`)
      .then((res) => (res.ok ? res.json() : { messages: [] }))
      .then((data) => setChatMessages(data.messages || []))
      .catch(() => setChatMessages([]));
  useEffect(() => {
    setChatMessages([]);
    setChatError(null);
    if (!activeConversationId) return;
    loadChatMessages(activeConversationId);
    // Mensagens na fila mudam de estado quando o executor envia: relê a cada 15 s
    const iv = setInterval(() => loadChatMessages(activeConversationId), 15_000);
    return () => clearInterval(iv);
  }, [activeConversationId]);
}
