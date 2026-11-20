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
import { Modal } from './organic/ui/Modal';
import { LaunchList } from './launches/LaunchList';
import { LaunchDetail } from './launches/LaunchDetail';
import { useCapabilities, ATTENDANT_HINT } from '../auth';
import { activateOnKey } from './ui/clickable';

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

  // Chat state
  const [conversations, setConversations] = useState<any[]>([]);
  const [activeChatId, setActiveChatId] = useState<string>('');
  const [chatMessages, setChatMessages] = useState<any[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);
  const [messageInput, setMessageInput] = useState('');
  const [chatSearch, setChatSearch] = useState('');
  const [chatFilter, setChatFilter] = useState<'ALL' | 'UNREAD'>('ALL');
  const [returnToInfo, setReturnToInfo] = useState<{ crmSubTab: string; leadId?: string } | null>(null);
  const [allLeads, setAllLeads] = useState<any[]>([]);
  const [isLinkingOpen, setIsLinkingOpen] = useState(false);

  // SendGate Spintax & Pacing Tester state
  const [spintaxInput, setSpintaxInput] = useState('{Olá|Oi|Tudo bem}, {nome}! Seu {acesso exclusivo|desconto especial} foi {liberado|ativado}.');
  const [spintaxResult, setSpintaxResult] = useState<any>(null);
  const [isTestingSpintax, setIsTestingSpintax] = useState(false);

  // Instances state
  const [instances, setInstances] = useState<any[]>([]);
  const [showQrModal, setShowQrModal] = useState(false);
  const [qrCodeData, setQrCodeData] = useState<string>('');
  const [activeInstanceKey, setActiveInstanceKey] = useState<string>('');
  const [qrError, setQrError] = useState<string | null>(null);
  const [showAddInstanceModal, setShowAddInstanceModal] = useState(false);
  const [newInstanceName, setNewInstanceName] = useState('');
  const [newInstancePhone, setNewInstancePhone] = useState('');
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);


  // LeadRadar state
  const [radarNiche, setRadarNiche] = useState('');
  const [radarLocation, setRadarLocation] = useState('');
  const [radarMessage, setRadarMessage] = useState<string | null>(null);
  const [radarConfigured, setRadarConfigured] = useState(false);
  const [radarOnlyWpp, setRadarOnlyWpp] = useState(true);
  const [radarResults, setRadarResults] = useState<any[]>([]);
  const [isSearchingRadar, setIsSearchingRadar] = useState(false);
  const [importedRadarIds, setImportedRadarIds] = useState<Set<string>>(new Set());
  const [radarFeedback, setRadarFeedback] = useState<string | null>(null);

  const loadData = () => {
    fetch(`/api/launches/groups?clientId=${encodeURIComponent(clientId)}`)
      .then((res) => res.json())
      .then((data) => setGroups(data.groups || []))
      .catch((err) => console.error(err));

    fetch('/api/whatsapp/chats')
      .then((res) => res.json())
      .then((data) => setConversations(data.conversations || []))
      .catch((err) => console.error(err));

    fetch('/api/whatsapp/instances')
      .then((res) => res.json())
      .then((data) => {
        const list = data.instances || [];
        setInstances(list);
        // Chip padrão do teste de SendGate: o primeiro chip real deste cliente (sem chave fixa)
        setActiveInstanceKey((cur) => cur || list[0]?.instanceKey || '');
      })
      .catch((err) => console.error(err));
  };

  // O LeadRadar só busca quando o usuário clica em Buscar (nada de chamada no carregamento da tela)
  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    fetch(`/api/crm/leads?clientId=${clientId}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.leads) setAllLeads(data.leads);
      })
      .catch(console.error);
  }, [clientId]);

  useEffect(() => {
    if (chatTarget) {
      setWaSubTab('chat');
      if (chatTarget.returnTo) {
        setReturnToInfo(chatTarget.returnTo);
      }
      if (chatTarget.prefillText) {
        setMessageInput(chatTarget.prefillText);
      }

      fetch(`/api/whatsapp/chats?clientId=${clientId}`)
        .then((res) => res.json())
        .then((data) => {
          if (data.conversations) {
            setConversations(data.conversations);
            if (chatTarget.conversationId) {
              setActiveChatId(chatTarget.conversationId);
            } else if (chatTarget.phone) {
              const digits = chatTarget.phone.replace(/\D/g, '');
              const found = data.conversations.find(
                (c: any) => (c.phone || c.contactPhone || '').replace(/\D/g, '') === digits
              );
              if (found) setActiveChatId(found.id);
            }
          }
        })
        .catch(console.error);

      onChatTargetConsumed?.();
    }
  }, [chatTarget, clientId]);

  const activeConversation = conversations.find((c) => c.id === activeChatId) || conversations[0];

  // Histórico da conversa aberta (a lista de conversas não traz as mensagens)
  const activeConversationId = activeConversation?.id;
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

  const linkedLead = activeConversation
    ? allLeads.find((l) => l.id === activeConversation.leadId) ||
      allLeads.find((l) => {
        const cPhone = (activeConversation.phone || activeConversation.contactPhone || '').replace(/\D/g, '');
        const lPhone = (l.phone || '').replace(/\D/g, '');
        return cPhone && lPhone && cPhone === lPhone;
      })
    : null;

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageInput.trim() || !activeConversation) return;

    const text = messageInput;
    setChatError(null);
    // O status vem do servidor: "na fila" até o gateway confirmar; sem gateway, "não enviada" com o motivo
    fetch('/api/whatsapp/chats/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: activeConversation.id, text }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha ao registrar a mensagem');
        setChatMessages((prev) => [...prev, data.message]);
        setConversations((prev) =>
          prev.map((c) => (c.id === activeConversation.id ? { ...c, lastMessage: text, lastMessageTime: data.message?.time } : c))
        );
        setMessageInput('');
      })
      .catch((err) => setChatError(err.message));
  };

  const handleSuggestAiReply = () => {
    const aiSuggestion = 'Olá! O acesso às aulas já está liberado na plataforma. Quer que eu reenvie seu login?';
    setMessageInput(aiSuggestion);
  };

  const handleToggleGroup = (groupId: string, currentStatus: string) => {
    const nextStatus = currentStatus === 'RECEIVING' ? 'PAUSED' : 'RECEIVING';
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, status: nextStatus } : g))
    );
  };

  const handleTestSpintax = () => {
    setIsTestingSpintax(true);
    fetch('/api/whatsapp/sendgate/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: spintaxInput,
        leadName: 'Beatriz',
        instanceKey: activeInstanceKey,
      }),
    })
      .then((res) => res.json())
      .then((data) => setSpintaxResult(data))
      .catch((err) => console.error(err))
      .finally(() => setIsTestingSpintax(false));
  };

  // Instance QR Connect
  const handleOpenQrModal = (instanceKey: string) => {
    setActiveInstanceKey(instanceKey);
    setQrCodeData('');
    setQrError(null);
    fetch(`/api/whatsapp/connect/${encodeURIComponent(instanceKey)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.qrCodeBase64) setQrError(data.error || 'Não foi possível gerar o QR Code agora.');
        else setQrCodeData(data.qrCodeBase64);
        setShowQrModal(true);
      })
      .catch(() => {
        setQrError('Não foi possível gerar o QR Code agora.');
        setShowQrModal(true);
      });
  };

  // Atualizar status: consulta o gateway agora (o mesmo trabalho do job de 5 min)
  const handleRefreshStatus = () => {
    setRefreshingStatus(true);
    setStatusMsg(null);
    fetch('/api/whatsapp/instances/refresh-status', { method: 'POST' })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Não foi possível atualizar o status agora.');
        setStatusMsg(
          data.failed > 0
            ? `O gateway não respondeu para ${data.failed} chip(s); o status anterior foi mantido.`
            : data.gatewayReported
              ? 'Status atualizado pelo gateway.'
              : 'O gateway não informa o status destes chips: use os botões manuais.',
        );
        loadData();
      })
      .catch((err) => setStatusMsg(err?.message || 'Não foi possível atualizar o status agora.'))
      .finally(() => setRefreshingStatus(false));
  };

  // Fallback manual (só quando o gateway não informa o status do chip): Connected <-> Disconnected
  const handleToggleInstanceStatus = (instanceKey: string) => {
    fetch(`/api/whatsapp/instances/${instanceKey}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
      .then((res) => res.json())
      .then(() => {
        loadData();
      })
      .catch((err) => console.error(err));
  };

  // Create Instance
  const handleCreateInstance = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newInstanceName.trim()) return;

    fetch('/api/whatsapp/instances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newInstanceName,
        phone: newInstancePhone || undefined,
      }),
    })
      .then((res) => res.json())
      .then(() => {
        setShowAddInstanceModal(false);
        setNewInstanceName('');
        setNewInstancePhone('');
        loadData();
      })
      .catch((err) => console.error(err));
  };


  // LeadRadar Actions
  const handleSearchRadar = () => {
    setIsSearchingRadar(true);
    fetch(`/api/whatsapp/leadradar?niche=${encodeURIComponent(radarNiche)}&location=${encodeURIComponent(radarLocation)}&onlyWithWhatsApp=${radarOnlyWpp}`)
      .then((res) => res.json())
      .then((data) => {
        setRadarResults(data.results || []);
        setRadarConfigured(!!data.configured);
        setRadarMessage(data.message || null);
      })
      .catch((err) => console.error(err))
      .finally(() => setIsSearchingRadar(false));
  };

  const handleImportRadarLead = (item: any) => {
    fetch('/api/whatsapp/leadradar/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: clientId || '',
        items: [item],
      }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha ao importar');
        setImportedRadarIds((prev) => new Set([...prev, item.id]));
        setRadarFeedback(`Lead "${item.contactName || item.businessName}" importado para o CRM!`);
        setTimeout(() => setRadarFeedback(null), 3000);
      })
      .catch((err) => setRadarMessage(err.message));
  };

  const handleImportAllRadar = () => {
    const toImport = radarResults.filter((r) => !importedRadarIds.has(r.id) && !r.isImported);
    if (toImport.length === 0) return;

    fetch('/api/whatsapp/leadradar/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: clientId || '',
        items: toImport,
      }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha ao importar');
        toImport.forEach((i) => setImportedRadarIds((prev) => new Set([...prev, i.id])));
        setRadarFeedback(`${data.importedCount} leads importados para o CRM com sucesso!`);
        setTimeout(() => setRadarFeedback(null), 3500);
      })
      .catch((err) => console.error(err));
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
              const found = conversations.find((c) => c.phone === phone);
              if (found) {
                setActiveChatId(found.id);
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {returnToInfo && (
            <div
              style={{
                background: 'rgba(6, 182, 212, 0.1)',
                border: '1px solid rgba(6, 182, 212, 0.3)',
                borderRadius: '8px',
                padding: '10px 16px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: '0.82rem',
              }}
            >
              <span style={{ color: 'var(--white)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <MessageSquare size={14} color="var(--accent-cyan)" /> Conversando via CRM com <strong>{activeConversation?.contactName || 'contato'}</strong>
              </span>
              <button
                type="button"
                onClick={() => {
                  const info = returnToInfo;
                  setReturnToInfo(null);
                  onNavigateToCrmLead?.(info.leadId, info.crmSubTab);
                }}
                className="btn btn-secondary"
                style={{ padding: '5px 12px', fontSize: '0.78rem', borderColor: 'var(--accent-cyan)', color: 'var(--accent-cyan)' }}
              >
                ← Voltar para o lead no CRM
              </button>
            </div>
          )}

          <div className="glass-panel" style={{ height: '720px', display: 'grid', gridTemplateColumns: '320px 1fr 300px', overflow: 'hidden' }}>
          {/* COLUMN 1: CONVERSATIONS LIST */}
          <div style={{ borderRight: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '14px', borderBottom: '1px solid var(--border-subtle)' }}>
              <div style={{ position: 'relative', marginBottom: '10px' }}>
                <Search size={14} style={{ position: 'absolute', left: '10px', top: '10px', color: 'var(--text-dim)' }} />
                <input
                  type="text"
                  placeholder="Buscar conversa ou telefone..."
                  value={chatSearch}
                  onChange={(e) => setChatSearch(e.target.value)}
                  style={{
                    width: '100%',
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 10px 8px 32px',
                    color: 'var(--white)',
                    fontSize: '0.8rem',
                  }}
                />
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  onClick={() => setChatFilter('ALL')}
                  className={chatFilter === 'ALL' ? 'btn btn-primary' : 'btn btn-secondary'}
                  style={{ flex: 1, padding: '4px 8px', fontSize: '0.72rem' }}
                >
                  Todas ({conversations.length})
                </button>
                <button
                  onClick={() => setChatFilter('UNREAD')}
                  className={chatFilter === 'UNREAD' ? 'btn btn-primary' : 'btn btn-secondary'}
                  style={{ flex: 1, padding: '4px 8px', fontSize: '0.72rem' }}
                >
                  Não Lidas (1)
                </button>
              </div>
            </div>

            <div style={{ flex: 1, overflowY: 'auto' }}>
              {conversations.map((conv) => {
                const isSelected = conv.id === activeChatId;
                return (
                  <div tabIndex={0} onKeyDown={activateOnKey} role="button"
                    key={conv.id}
                    onClick={() => setActiveChatId(conv.id)}
                    style={{
                      padding: '12px 14px',
                      borderBottom: '1px solid var(--border-subtle)',
                      cursor: 'pointer',
                      background: isSelected ? 'rgba(6, 182, 212, 0.1)' : 'transparent',
                      transition: 'background 0.2s',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <span style={{ fontWeight: 700, fontSize: '0.85rem' }}>{conv.contactName}</span>
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>{conv.lastMessageTime}</span>
                    </div>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {conv.lastMessage}
                    </div>
                    <div style={{ display: 'flex', gap: '6px', marginTop: '6px' }}>
                      <span className="badge badge-green" style={{ fontSize: '0.65rem', padding: '1px 5px' }}>{conv.chipKey}</span>
                      <span className="badge badge-cyan" style={{ fontSize: '0.65rem', padding: '1px 5px' }}>{conv.stage}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* COLUMN 2: ACTIVE CHAT & COMPOSER */}
          {activeConversation ? (
            <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
              <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(255,255,255,0.02)' }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: '0.95rem' }}>{activeConversation.contactName}</div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>
                    {activeConversation.contactPhone} • Chip ativo: <span style={{ color: 'var(--accent-green)' }}>{activeConversation.chipKey}</span>
                  </div>
                </div>
                <button onClick={handleSuggestAiReply} className="btn btn-secondary" style={{ padding: '4px 8px', fontSize: '0.72rem' }}>
                  <Zap size={12} color="var(--accent-cyan)" /> Sugestão de Resposta
                </button>
              </div>

              <div style={{ flex: 1, padding: '16px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {chatMessages.map((m: any) => {
                  const isAgent = m.sender === 'AGENT';
                  return (
                    <div
                      key={m.id}
                      style={{
                        alignSelf: isAgent ? 'flex-end' : 'flex-start',
                        maxWidth: '70%',
                        background: isAgent ? 'linear-gradient(135deg, #059669, #10B981)' : 'rgba(255, 255, 255, 0.08)',
                        color: 'var(--white)',
                        padding: '10px 14px',
                        borderRadius: isAgent ? '14px 14px 2px 14px' : '14px 14px 14px 2px',
                        fontSize: '0.84rem',
                        boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
                      }}
                    >
                      <div>{m.text}</div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '4px', marginTop: '4px', fontSize: '0.65rem', opacity: 0.8 }}>
                        <span>{m.time}</span>
                        {isAgent && m.status === 'SENT' && <CheckCheck size={12} aria-label="Enviada" />}
                        {isAgent && m.status !== 'SENT' && <span>· {sendStatusLabel(m.status).label}</span>}
                      </div>
                      {isAgent && m.statusReason && m.status !== 'SENT' && (
                        <div style={{ fontSize: '0.65rem', opacity: 0.9, marginTop: '2px' }}>{m.statusReason}</div>
                      )}
                    </div>
                  );
                })}
              </div>

              {chatError && (
                <div role="alert" style={{ padding: '6px 12px', fontSize: '0.75rem', color: 'var(--accent-rose)' }}>{chatError}</div>
              )}
              <form onSubmit={handleSendMessage} style={{ padding: '12px', borderTop: '1px solid var(--border-subtle)', display: 'flex', gap: '8px', background: 'rgba(255,255,255,0.02)' }}>
                <input
                  type="text"
                  placeholder="Digite uma mensagem com SendGate Anti-Ban..."
                  value={messageInput}
                  onChange={(e) => setMessageInput(e.target.value)}
                  style={{
                    flex: 1,
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '10px',
                    padding: '10px 14px',
                    color: 'var(--white)',
                    fontSize: '0.85rem',
                  }}
                />
                <button type="submit" className="btn btn-primary" style={{ padding: '0 16px' }}>
                  <Send size={16} />
                </button>
              </form>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
              <MessageSquare size={44} color="var(--text-dim)" style={{ marginBottom: '14px', opacity: 0.5 }} />
              <div style={{ fontWeight: 750, color: 'var(--white)', fontSize: '1rem', marginBottom: '6px' }}>Nenhuma conversa selecionada</div>
              <div style={{ fontSize: '0.8rem', maxWidth: '300px', lineHeight: 1.5 }}>
                Selecione uma conversa na lista ou inicie um atendimento pelo CRM.
              </div>
            </div>
          )}

          {/* COLUMN 3: CRM DETAILS PANEL */}
          <div style={{ borderLeft: '1px solid var(--border-subtle)', padding: '18px', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <h4 style={{ fontSize: '0.9rem', fontWeight: 800 }}>Ficha 360° do Lead</h4>
              {linkedLead && (
                <button
                  type="button"
                  onClick={() => onNavigateToCrmLead?.(linkedLead.id, 'leads')}
                  className="btn btn-secondary"
                  style={{ padding: '3px 8px', fontSize: '0.72rem', color: 'var(--accent-cyan)' }}
                  title="Abrir detalhes no CRM"
                >
                  Ver no CRM ↗
                </button>
              )}
            </div>

            {linkedLead ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '0.8rem' }}>
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>Nome:</span>
                  <div style={{ fontWeight: 700, color: 'var(--white)' }}>{linkedLead.name}</div>
                </div>
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>E-mail:</span>
                  <div style={{ color: 'var(--text-muted)' }}>{linkedLead.email}</div>
                </div>
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>Telefone E.164:</span>
                  <div style={{ color: 'var(--accent-cyan)' }}>{linkedLead.phone}</div>
                </div>
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>Temperatura & Estágio:</span>
                  <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                    {linkedLead.temperature === 'HOT' && <span className="badge badge-rose">🔥 Quente</span>}
                    {linkedLead.temperature === 'WARM' && <span className="badge badge-amber">⚡ Morno</span>}
                    {linkedLead.temperature === 'COLD' && <span className="badge badge-cyan">❄️ Frio</span>}
                    {linkedLead.temperature === 'INACTIVE' && <span className="badge" style={{ background: 'rgba(255,255,255,0.06)' }}>Inativo</span>}
                    <span className="badge badge-green">{linkedLead.stage}</span>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', background: 'rgba(255,255,255,0.02)', padding: '10px', borderRadius: '8px' }}>
                  <div>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>Pontos RFM</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--accent-green)' }}>{linkedLead.rfmPoints || 0} pts</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>Total Gasto</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--white)' }}>
                      R$ {Number(linkedLead.totalSpent || (linkedLead.totalSpentCents ? Number(linkedLead.totalSpentCents) / 100 : 0)).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                    </div>
                  </div>
                </div>
                {linkedLead.tags && linkedLead.tags.length > 0 && (
                  <div>
                    <span style={{ color: 'var(--text-dim)' }}>Tags:</span>
                    <div style={{ display: 'flex', gap: '4px', marginTop: '4px', flexWrap: 'wrap' }}>
                      {linkedLead.tags.map((t: string) => (
                        <span key={t} className="badge badge-cyan">{t}</span>
                      ))}
                    </div>
                  </div>
                )}
                {linkedLead.attributionSource && (
                  <div>
                    <span style={{ color: 'var(--text-dim)' }}>Atribuição:</span>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{linkedLead.attributionSource}</div>
                  </div>
                )}
              </div>
            ) : activeConversation ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '0.8rem' }}>
                <div style={{ background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.2)', padding: '12px', borderRadius: '8px', color: 'var(--accent-amber)' }}>
                  ⚠️ Contato não vinculado a um lead existente no CRM.
                </div>
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>Contato:</span>
                  <div style={{ fontWeight: 700 }}>{activeConversation.contactName}</div>
                  <div style={{ color: 'var(--text-muted)' }}>{activeConversation.contactPhone || activeConversation.phone}</div>
                </div>
                {!isLinkingOpen ? (
                  <button
                    type="button"
                    onClick={() => setIsLinkingOpen(true)}
                    className="btn btn-secondary"
                    style={{ fontSize: '0.78rem', justifyContent: 'center' }}
                  >
                    + Vincular a um Lead
                  </button>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', background: 'rgba(255,255,255,0.03)', padding: '10px', borderRadius: '8px' }}>
                    <div style={{ fontSize: '0.75rem', fontWeight: 600 }}>Selecione um lead da base:</div>
                    <select
                      onChange={(e) => {
                        const leadId = e.target.value;
                        if (!leadId) return;
                        if (activeConversation) {
                          activeConversation.leadId = leadId;
                        }
                        setIsLinkingOpen(false);
                      }}
                      style={{
                        background: 'rgba(0,0,0,0.5)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--white)',
                        borderRadius: '6px',
                        padding: '6px 8px',
                        fontSize: '0.78rem',
                      }}
                    >
                      <option value="">Selecione um lead...</option>
                      {allLeads.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name} ({l.phone || l.email})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setIsLinkingOpen(false)}
                      style={{ background: 'none', border: 'none', color: 'var(--text-dim)', fontSize: '0.7rem', cursor: 'pointer', textAlign: 'right' }}
                    >
                      Cancelar
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div style={{ color: 'var(--text-dim)', fontSize: '0.8rem', textAlign: 'center', marginTop: '30px' }}>
                Nenhum lead selecionado.
              </div>
            )}
          </div>
        </div>
      </div>
      )}

      {/* SUBTAB 3: CHIPS & ANTI-BAN SENDGATE */}
      {waSubTab === 'heater' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Header Action Bar */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h3 style={{ fontSize: '1.25rem', fontWeight: 800 }}>Multi-Instância WhatsApp & Reputação Anti-Ban</h3>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                Controle o ciclo de vida dos seus números, conexão por QR Code e pausas preventivas automáticas.
              </p>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              onClick={handleRefreshStatus}
              disabled={!canManage || refreshingStatus}
              title={canManage ? 'Consulta o gateway agora (também roda sozinho a cada 5 minutos)' : `Atualizar status: ${ATTENDANT_HINT}`}
              className="btn btn-secondary"
              style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
            >
              <RefreshCw size={16} /> {refreshingStatus ? 'Atualizando…' : 'Atualizar status'}
            </button>
            <button
              onClick={() => setShowAddInstanceModal(true)}
              disabled={!canManage}
              title={canManage ? undefined : `Cadastrar chips: ${ATTENDANT_HINT}`}
              className="btn btn-primary"
              style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
            >
              <Plus size={16} /> Adicionar Nova Instância
            </button>
            </div>
          </div>
          {statusMsg && (
            <div role="status" style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{statusMsg}</div>
          )}

          {/* Active Chips Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px' }}>
            {instances.map((inst) => {
              const isConnected = inst.status === 'CONNECTED';
              return (
                <div
                  key={inst.id}
                  className="glass-panel"
                  style={{
                    padding: '22px',
                    border: isConnected ? '1px solid var(--border-subtle)' : '1px solid rgba(245, 158, 11, 0.4)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <span className={isConnected ? 'badge badge-green' : 'badge badge-amber'}>
                      {isConnected ? 'Conectado · Ativo' : inst.status}
                    </span>
                    {inst.proxy && <span className="badge badge-cyan">{inst.proxy}</span>}
                  </div>
                  <h4 style={{ fontSize: '1.1rem', fontWeight: 800 }}>{inst.name}</h4>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginBottom: '16px' }}>
                    Instância: {inst.instanceKey} ({inst.phone || 'telefone não informado'})
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '16px' }}>
                    <div style={{ background: 'rgba(255,255,255,0.03)', padding: '10px', borderRadius: '8px' }}>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Risco de Ban</div>
                      <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                        {inst.banRiskScore ?? 0}%
                      </div>
                    </div>
                  </div>

                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '14px' }}>
                    Envios hoje: <strong>{inst.sentTodayCount ?? 0} / {inst.dailySendCap ?? '—'}</strong>
                  </div>

                  <div style={{ display: 'flex', gap: '8px' }}>
                    {!isConnected && (
                      <button
                        onClick={() => handleOpenQrModal(inst.instanceKey)}
                        disabled={!canManage}
                        title={canManage ? undefined : `Conectar chips: ${ATTENDANT_HINT}`}
                        className="btn btn-primary"
                        style={{ flex: 1, fontSize: '0.78rem' }}
                      >
                        <QrCode size={14} /> Ler QR Code
                      </button>
                    )}
                    {inst.statusSource === 'gateway' ? (
                      <button
                        onClick={handleRefreshStatus}
                        disabled={!canManage || refreshingStatus}
                        title={canManage ? 'O status deste chip vem do gateway' : `Atualizar status: ${ATTENDANT_HINT}`}
                        className="btn btn-secondary"
                        style={{ flex: 1, fontSize: '0.78rem' }}
                      >
                        <RefreshCw size={14} /> Atualizar status
                      </button>
                    ) : (
                    <button
                      onClick={() => handleToggleInstanceStatus(inst.instanceKey)}
                      disabled={!canManage}
                      title={canManage ? 'O gateway não informa o status deste chip: marcação manual' : `Alterar chips: ${ATTENDANT_HINT}`}
                      className="btn btn-secondary"
                      style={{
                        flex: 1,
                        fontSize: '0.78rem',
                        color: isConnected ? 'var(--accent-amber)' : 'var(--accent-green)',
                      }}
                    >
                      <Power size={14} /> {isConnected ? 'Marcar como desconectado' : 'Marcar como conectado'}
                    </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* SendGate Interactive Spintax & Gaussian Pacing Simulator */}
          <div className="glass-panel" style={{ padding: '24px', border: '1px solid rgba(6, 182, 212, 0.3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Radio size={18} color="var(--accent-cyan)" />
                <h4 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Simulador de Spintax & Pacing Anti-Ban SendGate</h4>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <span className="badge badge-green">Horário Comercial: 08h-21h</span>
                <span className="badge badge-cyan">Gaussiano: 15s-45s</span>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '14px' }}>
              <label htmlFor="clientwhat-1" style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>
                Template com Spintax aninhado e variáveis:
              </label>
              <textarea id="clientwhat-1"
                value={spintaxInput}
                onChange={(e) => setSpintaxInput(e.target.value)}
                rows={2}
                style={{
                  width: '100%',
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '10px 12px',
                  color: 'var(--white)',
                  fontSize: '0.82rem',
                  fontFamily: 'monospace',
                }}
              />
            </div>

            <button
              onClick={handleTestSpintax}
              disabled={isTestingSpintax}
              className="btn btn-primary"
              style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem', marginBottom: '14px' }}
            >
              <Radio size={14} /> {isTestingSpintax ? 'Processando Pacing...' : 'Testar Resolução & Jitter Gaussiano'}
            </button>

            {spintaxResult && (
              <div
                style={{
                  background: 'rgba(6, 182, 212, 0.06)',
                  border: '1px solid rgba(6, 182, 212, 0.25)',
                  borderRadius: '10px',
                  padding: '14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  fontSize: '0.78rem',
                }}
              >
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>Variação Resolvida:</span>
                  <div style={{ color: 'var(--accent-green)', fontWeight: 700, marginTop: '2px', fontSize: '0.85rem' }}>
                    "{spintaxResult.parsedMessage}"
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', marginTop: '6px' }}>
                  <div style={{ background: 'rgba(255,255,255,0.03)', padding: '8px 10px', borderRadius: '6px' }}>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>Jitter Gaussiano</div>
                    <div style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                      {spintaxResult.gaussianDelaySeconds} segundos
                    </div>
                  </div>
                  <div style={{ background: 'rgba(255,255,255,0.03)', padding: '8px 10px', borderRadius: '6px' }}>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>Diagnóstico Anti-Ban</div>
                    <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--white)' }}>
                      {spintaxResult.diagnostic}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 5: LEADRADAR B2B */}
      {waSubTab === 'radar' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Search Header */}
          <div className="glass-panel" style={{ padding: '24px' }}>
            <div style={{ marginBottom: '14px' }}>
              <span className="badge badge-cyan" style={{ marginBottom: '6px' }}>Prospecção B2B Outbound</span>
              <h3 style={{ fontSize: '1.25rem', fontWeight: 800 }}>LeadRadar: Busca de Empresas & Enriquecimento WhatsApp</h3>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                Encontre clínicas, médicos e profissionais no OpenStreetMap com validação de número de WhatsApp para disparo seguro.
              </p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', alignItems: 'flex-end' }}>
              <div>
                <label htmlFor="clientwhat-2" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>Nicho / Especialidade</label>
                <input id="clientwhat-2"
                  type="text"
                  value={radarNiche}
                  onChange={(e) => setRadarNiche(e.target.value)}
                  placeholder="Ex: Acupuntura, Fisioterapia, Nutrologia"
                  style={{
                    width: '100%',
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    color: 'var(--white)',
                    fontSize: '0.85rem',
                  }}
                />
              </div>

              <div>
                <label htmlFor="clientwhat-3" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>Cidade / Região</label>
                <input id="clientwhat-3"
                  type="text"
                  value={radarLocation}
                  onChange={(e) => setRadarLocation(e.target.value)}
                  placeholder="Ex: São Paulo, Curitiba, Belo Horizonte"
                  style={{
                    width: '100%',
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    color: 'var(--white)',
                    fontSize: '0.85rem',
                  }}
                />
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  onClick={handleSearchRadar}
                  disabled={isSearchingRadar}
                  className="btn btn-primary"
                  style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', fontSize: '0.85rem' }}
                >
                  <Search size={15} /> {isSearchingRadar ? 'Varrendo Radar...' : 'Buscar no Radar'}
                </button>
                <button
                  onClick={handleImportAllRadar}
                  disabled={!radarConfigured || radarResults.length === 0}
                  className="btn btn-secondary"
                  style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
                >
                  <UserPlus size={15} /> Importar Todos
                </button>
              </div>
            </div>

            {radarMessage && (
              <div role="status" style={{ marginTop: '12px', padding: '10px', border: '1px solid var(--accent-amber)', borderRadius: '8px', color: 'var(--accent-amber)', fontSize: '0.8rem' }}>
                {radarMessage}
              </div>
            )}

            {radarFeedback && (
              <div style={{ marginTop: '12px', padding: '10px', background: 'rgba(16, 185, 129, 0.1)', border: '1px solid var(--accent-green)', borderRadius: '8px', color: 'var(--accent-green)', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <CheckCircle2 size={16} /> {radarFeedback}
              </div>
            )}
          </div>

          {/* Results Table */}
          <div className="glass-panel" style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <h4 style={{ fontSize: '1rem', fontWeight: 800 }}>Resultados Encontrados ({radarResults.length})</h4>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{radarConfigured ? 'Fonte de prospecção ativa' : 'Fonte de prospecção não configurada'}</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {radarResults.map((item) => {
                const isImported = item.isImported || importedRadarIds.has(item.id);
                return (
                  <div
                    key={item.id}
                    style={{
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: '10px',
                      padding: '16px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '12px',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontWeight: 800, fontSize: '0.95rem' }}>{item.businessName}</span>
                        {item.hasWhatsApp && <span className="badge badge-green">✓ WhatsApp Válido</span>}
                        <span style={{ fontSize: '0.75rem', color: 'var(--accent-amber)', display: 'flex', alignItems: 'center', gap: '2px' }}>
                          <Star size={12} fill="currentColor" /> {item.rating} ({item.reviewCount})
                        </span>
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>
                        Contato: <strong>{item.contactName}</strong> • {item.category}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <MapPin size={12} /> {item.address}, {item.city} - {item.state} • {item.formattedPhone}
                      </div>
                    </div>

                    <div>
                      {isImported ? (
                        <span className="badge badge-green" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <Check size={12} /> Importado no CRM
                        </span>
                      ) : (
                        <button
                          onClick={() => handleImportRadarLead(item)}
                          className="btn btn-secondary"
                          style={{ fontSize: '0.78rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                        >
                          <UserPlus size={13} /> Importar para CRM
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* QR Code Reconnect Modal */}
      <Modal open={showQrModal} onClose={() => setShowQrModal(false)} title="Conectar chip do WhatsApp" size="md">
          <div style={{ textAlign: 'center' }}>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '18px' }}>
              Instância: <strong>{activeInstanceKey}</strong>. Abra o WhatsApp &gt; Dispositivos Conectados &gt; Conectar:
            </p>

            <div style={{ background: 'var(--white)', padding: '16px', borderRadius: '12px', display: 'inline-block', marginBottom: '16px' }}>
              {qrCodeData ? (
                <img src={qrCodeData} alt="QR Code para conectar o WhatsApp" style={{ width: '180px', height: '180px', display: 'block' }} />
              ) : (
                <div role="alert" style={{ width: '180px', minHeight: '120px', color: '#7f1d1d', fontSize: '0.78rem', display: 'flex', alignItems: 'center' }}>
                  {qrError || 'QR Code indisponível.'}
                </div>
              )}
            </div>

            {qrCodeData && (
              <div style={{ fontSize: '0.72rem', color: 'var(--accent-green)', marginBottom: '18px' }}>
                Aguardando leitura do QR Code pelo WhatsApp...
              </div>
            )}

            <button className="btn btn-secondary" onClick={() => setShowQrModal(false)} style={{ width: '100%' }}>
              Fechar
            </button>
          </div>
      </Modal>

      {/* Add Instance Modal */}
      <Modal
        open={showAddInstanceModal}
        onClose={() => setShowAddInstanceModal(false)}
        title="Nova instância de WhatsApp"
        description="Cadastre o chip; ele nasce desconectado até ser pareado no gateway."
        size="md"
      >

            <form onSubmit={handleCreateInstance} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label htmlFor="wa-new-instance-name" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>Nome do Chip / Instância</label>
                <input
                  id="wa-new-instance-name"
                  type="text"
                  placeholder="Ex: Atendimento Suporte #03"
                  value={newInstanceName}
                  onChange={(e) => setNewInstanceName(e.target.value)}
                  required
                  style={{
                    width: '100%',
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    color: 'var(--white)',
                    fontSize: '0.85rem',
                  }}
                />
              </div>

              <div>
                <label htmlFor="wa-new-instance-phone" style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px', display: 'block' }}>Telefone Internacional (E.164)</label>
                <input
                  id="wa-new-instance-phone"
                  type="tel"
                  placeholder="+55 11 98888-0003"
                  value={newInstancePhone}
                  onChange={(e) => setNewInstancePhone(e.target.value)}
                  style={{
                    width: '100%',
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    color: 'var(--white)',
                    fontSize: '0.85rem',
                  }}
                />
              </div>

              <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                <button type="button" className="btn btn-secondary" onClick={() => setShowAddInstanceModal(false)} style={{ flex: 1 }}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }}>
                  Criar Instância
                </button>
              </div>
            </form>
      </Modal>
    </div>
  );
}
