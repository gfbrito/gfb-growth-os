import { useState, useEffect } from 'react';

import type { WhatsAppSubTab } from '../types/crm';
import WhatsAppSendBanner from './launches/shared/WhatsAppSendBanner';
import { useCapabilities } from '../auth';
import type { WhatsAppChatTarget } from './whatsapp/types';
import { WhatsAppHeader } from './whatsapp/WhatsAppHeader';
import { GroupsTab } from './whatsapp/GroupsTab';
import { ChatTab } from './whatsapp/ChatTab';
import { ChipsTab } from './whatsapp/ChipsTab';
import { ChipModals } from './whatsapp/ChipModals';
import { useChats, useChatTarget, useChatMessages } from './whatsapp/useChats';
import { useLeads } from './whatsapp/useLeads';
import { useInstances } from './whatsapp/useInstances';
import { findConversationByPhone } from './whatsapp/helpers';
import { useChipActions } from './whatsapp/useChipActions';
import { useSpintaxPreview } from './whatsapp/useSpintaxPreview';
import { avisoPainel, linhaDoQr } from './whatsapp/posse';
import { caixa31aLigada, telaAntigaBusca } from './inbox/inboxModo';

// Com VITE_INBOX_31A_ENABLED=1 o InboxPanel busca lista e mensagens; a tela antiga não repete as requisições.
const BUSCA_TELA_ANTIGA = telaAntigaBusca(caixa31aLigada());

export interface ClientWhatsAppProps {
  subTab?: WhatsAppSubTab;
  onChangeSubTab?: (tab: WhatsAppSubTab) => void;
  chatTarget?: WhatsAppChatTarget | null;
  onChatTargetConsumed?: () => void;
  onNavigateToCrmLead?: (leadId?: string, crmSubTab?: string) => void;
  clientId?: string;
}

// Contêiner do módulo WhatsApp: guarda a sub-aba atual e o estado que precisa
// sobreviver à troca de sub-aba (hooks em ./whatsapp), e compõe as sub-abas.
export function ClientWhatsApp({
  subTab,
  onChangeSubTab,
  chatTarget,
  onChatTargetConsumed,
  onNavigateToCrmLead,
  clientId = '',
}: ClientWhatsAppProps = {}) {
  const { canManage, isClientUser } = useCapabilities();
  const [waSubTab, setWaSubTabState] = useState<WhatsAppSubTab>(subTab || 'groups');

  useEffect(() => {
    if (subTab && subTab !== waSubTab) {
      setWaSubTabState(subTab);
    }
  }, [subTab]);

  const setWaSubTab = (tab: WhatsAppSubTab) => {
    setWaSubTabState(tab);
    onChangeSubTab?.(tab);
  };

  // Dados e estado de cada sub-aba
  const chat = useChats(clientId);
  const { instances, activeInstanceKey, setActiveInstanceKey, reloadInstances } = useInstances(clientId);
  const spintax = useSpintaxPreview(instances);

  const loadData = () => {
    if (BUSCA_TELA_ANTIGA.lista) chat.reloadChats();
    reloadInstances();
  };

  const chips = useChipActions({ reloadAll: loadData, setActiveInstanceKey });

  useEffect(() => {
    loadData();
  }, [clientId]);

  const allLeads = useLeads(clientId);

  useChatTarget({
    chatTarget,
    clientId,
    chat,
    openChatTab: () => setWaSubTab('chat'),
    onChatTargetConsumed,
  });

  // Sem conversa ativa, useChatMessages não consulta nada (useChats.ts fica igual ao de origin/main).
  useChatMessages(BUSCA_TELA_ANTIGA.mensagens ? chat : { ...chat, activeConversation: undefined });

  const openChatWithPhone = (phone: string) => {
    setWaSubTab('chat');
    const found = findConversationByPhone(chat.conversations, phone);
    if (found) {
      chat.setActiveChatId(found.id);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {clientId && <WhatsAppSendBanner clientId={clientId} />}

      <WhatsAppHeader waSubTab={waSubTab} instances={instances} />

      {/* SUBTAB 1: LANÇAMENTOS & GRUPOS VIP */}
      {waSubTab === 'groups' && <GroupsTab clientId={clientId} onOpenChatWithPhone={openChatWithPhone} />}

      {/* SUBTAB 2: CHAT OMNICHANNEL */}
      {waSubTab === 'chat' && (
        <ChatTab chat={chat} allLeads={allLeads} clientId={clientId} instances={instances} onNavigateToCrmLead={onNavigateToCrmLead} />
      )}

      {/* SUBTAB 3: CHIPS & ANTI-BAN SENDGATE */}
      {waSubTab === 'heater' && (
        <ChipsTab
          instances={instances}
          canManage={canManage}
          chips={chips}
          spintax={spintax}
          posse={avisoPainel({ clientId, leitorCliente: isClientUser, instances })}
        />
      )}

      {/* Modais dos chips (QR Code e nova instância) */}
      <ChipModals
        chips={chips}
        activeInstanceKey={activeInstanceKey}
        linhaPosse={linhaDoQr({ clientId, leitorCliente: isClientUser, chipClientId: instances.find((i) => i.instanceKey === activeInstanceKey)?.clientId })}
      />
    </div>
  );
}
