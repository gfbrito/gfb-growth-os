import React, { useState, useEffect } from 'react';
import {
  Users,
  MessageSquare,
  Flame,
  Radio,
  Copy,
  Check,
  ExternalLink,
  Search,
  Send,
  Zap,
  Mic,
  Paperclip,
  CheckCheck,
  AlertTriangle,
  QrCode,
  ShieldCheck,
  Plus,
  Play,
  Pause,
  MapPin,
  Building2,
  Compass,
  Star,
  UserPlus,
  RefreshCw,
  PhoneCall,
  Power,
  CheckCircle2,
} from 'lucide-react';

import type { WhatsAppSubTab } from '../types/crm';
import { sendStatusLabel } from './launches/shared/sendStatus';
import WhatsAppSendBanner from './launches/shared/WhatsAppSendBanner';
import { LaunchList } from './launches/LaunchList';
import { LaunchDetail } from './launches/LaunchDetail';
import { useCapabilities, ATTENDANT_HINT } from '../auth';
import { activateOnKey } from './ui/clickable';
import { useLeadRadar } from './whatsapp/useLeadRadar';
import { LeadRadarTab } from './whatsapp/LeadRadarTab';
import { useInstances } from './whatsapp/useInstances';
import { useChipActions } from './whatsapp/useChipActions';
import { useSpintaxPreview } from './whatsapp/useSpintaxPreview';
import { ChipsTab } from './whatsapp/ChipsTab';
import { ChipModals } from './whatsapp/ChipModals';
import { useChats, useChatTarget, useChatMessages } from './whatsapp/useChats';
import { useLeads } from './whatsapp/useLeads';
import { ChatTab } from './whatsapp/ChatTab';

export interface ClientWhatsAppProps {
  subTab?: WhatsAppSubTab;
  onChangeSubTab?: (tab: WhatsAppSubTab) => void;
  chatTarget?: {
    leadId?: string;
    conversationId?: string;
    name?: string;
    phone?: string;
    prefillText?: string;
    returnTo?: {
      crmSubTab: string;
      leadId?: string;
    };
  } | null;
  onChatTargetConsumed?: () => void;
  onNavigateToCrmLead?: (leadId?: string, crmSubTab?: string) => void;
  clientId?: string;
}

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

  // Groups & Launches state (Bloco B)
  const [selectedLaunchId, setSelectedLaunchId] = useState<string | null>(() => {
    return sessionStorage.getItem('growth_selected_launch_id') || null;
  });

  const handleSelectLaunch = (id: string | null) => {
    setSelectedLaunchId(id);
    if (id) {
      sessionStorage.setItem('growth_selected_launch_id', id);
    } else {
      sessionStorage.removeItem('growth_selected_launch_id');
    }
  };

  const [groups, setGroups] = useState<any[]>([]);

  // Chat state (inbox)
  const chat = useChats();

  // Chips (instâncias) e simulador de SendGate
  const { instances, activeInstanceKey, setActiveInstanceKey, reloadInstances } = useInstances();
  const spintax = useSpintaxPreview(activeInstanceKey);

  // LeadRadar state
  const radar = useLeadRadar(clientId);

  const loadData = () => {
    fetch(`/api/launches/groups?clientId=${encodeURIComponent(clientId)}`)
      .then((res) => res.json())
      .then((data) => setGroups(data.groups || []))
      .catch((err) => console.error(err));

    chat.reloadChats();

    reloadInstances();
  };

  const chips = useChipActions({ reloadAll: loadData, setActiveInstanceKey });

  // O LeadRadar só busca quando o usuário clica em Buscar (nada de chamada no carregamento da tela)
  useEffect(() => {
    loadData();
  }, []);

  const allLeads = useLeads(clientId);

  useChatTarget({
    chatTarget,
    clientId,
    chat,
    openChatTab: () => setWaSubTab('chat'),
    onChatTargetConsumed,
  });

  useChatMessages(chat);

  const handleToggleGroup = (groupId: string, currentStatus: string) => {
    const nextStatus = currentStatus === 'RECEIVING' ? 'PAUSED' : 'RECEIVING';
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, status: nextStatus } : g))
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {clientId && <WhatsAppSendBanner clientId={clientId} />}

      {/* Sub-view Header (navegação orientada pelo Sidebar) */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          paddingBottom: '14px',
          borderBottom: '1px solid var(--border-subtle)',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className="badge badge-green">WHATSAPP</span>
            <span style={{ color: 'var(--text-dim)', fontSize: '0.8rem' }}>•</span>
            <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: 600 }}>
              {waSubTab === 'groups' && 'Grupos VIP & Lançamentos'}
              {waSubTab === 'chat' && 'Inbox Omnichannel de Atendimento'}
              {waSubTab === 'heater' && 'Chips (Instâncias WhatsApp)'}
              {waSubTab === 'radar' && 'LeadRadar Prospecção B2B'}
            </span>
          </div>
          <h2 style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--white)', marginTop: '4px', letterSpacing: '-0.02em' }}>
            {waSubTab === 'groups' && 'Gestão de Grupos VIP & Link Rotativo'}
            {waSubTab === 'chat' && 'Inbox WhatsApp & Atendimento em Tempo Real'}
            {waSubTab === 'heater' && 'Chips & Limites de Envio'}
            {waSubTab === 'radar' && 'LeadRadar B2B — Radar de Prospecção'}
          </h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div className="badge badge-green" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Radio size={12} className="animate-pulse" />
            {instances.filter((i) => i.status === 'CONNECTED').length} Chip(s) Conectado(s)
          </div>
          <div className="badge badge-cyan" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <ShieldCheck size={12} />
            SendGate Protegido
          </div>
        </div>
      </div>

      {/* SUBTAB 1: LANÇAMENTOS & GRUPOS VIP */}
      {waSubTab === 'groups' && (
        selectedLaunchId ? (
          <LaunchDetail
            launchId={selectedLaunchId}
            onBack={() => handleSelectLaunch(null)}
            onOpenChatWithPhone={(phone) => {
              setWaSubTab('chat');
              const found = chat.conversations.find((c) => c.phone === phone);
              if (found) {
                chat.setActiveChatId(found.id);
              }
            }}
          />
        ) : (
          <LaunchList
            clientId={clientId}
            onSelectLaunch={(id) => handleSelectLaunch(id)}
          />
        )
      )}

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
