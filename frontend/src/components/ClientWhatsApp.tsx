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
import { LeadRadarTab } from './whatsapp/LeadRadarTab';
import { useLaunchGroups } from './whatsapp/useLaunchGroups';
import { useChats, useChatTarget, useChatMessages } from './whatsapp/useChats';
import { useLeads } from './whatsapp/useLeads';
import { useInstances } from './whatsapp/useInstances';
import { findConversationByPhone } from './whatsapp/helpers';
import { useChipActions } from './whatsapp/useChipActions';
import { useSpintaxPreview } from './whatsapp/useSpintaxPreview';
import { useLeadRadar } from './whatsapp/useLeadRadar';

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
  const { canManage } = useCapabilities();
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
  const { reloadGroups } = useLaunchGroups(clientId);
  const chat = useChats(clientId);
  const { instances, activeInstanceKey, setActiveInstanceKey, reloadInstances } = useInstances(clientId);
  const spintax = useSpintaxPreview(activeInstanceKey);
  const radar = useLeadRadar(clientId);

  const loadData = () => {
    reloadGroups();
    chat.reloadChats();
    reloadInstances();
  };

  const chips = useChipActions({ reloadAll: loadData, setActiveInstanceKey });

  // O LeadRadar só busca quando o usuário clica em Buscar (nada de chamada no carregamento da tela)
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

  useChatMessages(chat);

  const openChatWithPhone = (phone: string) => {
    setWaSubTab('chat');
    const found = findConversationByPhone(chat.conversations, phone);
    if (found) {
      chat.setActiveChatId(found.id);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {clientId && <WhatsAppSendBanner clientId={clientId} />}

      <WhatsAppHeader waSubTab={waSubTab} instances={instances} />

      {/* SUBTAB 1: LANÇAMENTOS & GRUPOS VIP */}
      {waSubTab === 'groups' && <GroupsTab clientId={clientId} onOpenChatWithPhone={openChatWithPhone} />}

      {/* SUBTAB 2: CHAT OMNICHANNEL */}
      {waSubTab === 'chat' && (
        <ChatTab chat={chat} allLeads={allLeads} onNavigateToCrmLead={onNavigateToCrmLead} />
      )}

      {/* SUBTAB 3: CHIPS & ANTI-BAN SENDGATE */}
      {waSubTab === 'heater' && (
        <ChipsTab instances={instances} canManage={canManage} chips={chips} spintax={spintax} />
      )}

      {/* SUBTAB 5: LEADRADAR B2B */}
      {waSubTab === 'radar' && <LeadRadarTab radar={radar} />}

      {/* Modais dos chips (QR Code e nova instância) */}
      <ChipModals chips={chips} activeInstanceKey={activeInstanceKey} />
    </div>
  );
}
