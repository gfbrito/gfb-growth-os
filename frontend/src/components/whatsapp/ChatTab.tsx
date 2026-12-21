import { lazy, Suspense } from 'react';
import { MessageSquare, Search, Send, Zap, CheckCheck, Flame, Snowflake, AlertTriangle } from 'lucide-react';
import { sendStatusLabel } from '../launches/shared/sendStatus';
import { activateOnKey } from '../ui/clickable';
import type { CrmLead, WhatsAppInstance } from './types';
import type { ChatState } from './useChats';
import { countUnread, filterConversations, findLinkedLead } from './helpers';
import { AGENT_BUBBLE_BG, AGENT_BUBBLE_TEXT } from './chatBubble';
import { Button } from '../ui/Button';
import { usePresenca } from './usePresenca';
import { caixa31aLigada } from '../inbox/inboxModo';

// Só entra no build quando VITE_INBOX_31A_ENABLED=1; sem a chave, o bundle e a tela ficam iguais aos de hoje.
const LazyInboxPanel =
  import.meta.env.VITE_INBOX_31A_ENABLED === '1' && caixa31aLigada()
    ? lazy(() => import('../inbox/InboxPanel').then((m) => ({ default: m.InboxPanel })))
    : null;

interface ChatTabProps {
  chat: ChatState;
  allLeads: CrmLead[];
  instances?: WhatsAppInstance[];
  onNavigateToCrmLead?: (leadId?: string, crmSubTab?: string) => void;
  /** Cliente da conversa, para o aviso "está vendo" (3.2d); sem ele, nada aparece. */
  clientId?: string;
}

// Sub-aba "Chat" (inbox omnichannel): sem VITE_INBOX_31A_ENABLED=1 mantém a tela
// atual; com a chave ligada, carrega a caixa de entrada da 3.1a sob demanda.
export function ChatTab({ chat, allLeads, clientId = '', instances = [], onNavigateToCrmLead }: ChatTabProps) {
  if (LazyInboxPanel) {
    return (
      <Suspense
        fallback={
          <div className="glass-panel" style={{ padding: 'var(--space-6)', textAlign: 'center', color: 'var(--text-muted)' }}>
            Carregando conversas
          </div>
        }
      >
        <LazyInboxPanel
          clientId={clientId}
          chat={chat}
          allLeads={allLeads}
          instances={instances}
          onNavigateToCrmLead={onNavigateToCrmLead}
        />
      </Suspense>
    );
  }
  return <ChatTabAntigo chat={chat} allLeads={allLeads} onNavigateToCrmLead={onNavigateToCrmLead} clientId={clientId} />;
}

// Tela atual (inclui a presença "está vendo" da 3.2d), idêntica à do main.
function ChatTabAntigo({ chat, allLeads, onNavigateToCrmLead, clientId = '' }: ChatTabProps) {
  const {
    conversations,
    setActiveChatId,
    activeConversation,
    chatMessages,
    chatError,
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
    handleSendMessage,
    handleLinkLead,
    handleSuggestAiReply,
  } = chat;

  const presenca = usePresenca(clientId, activeConversation?.id);
  const linkedLead = findLinkedLead(activeConversation, allLeads);
  const unreadCount = countUnread(conversations);
  const visibleConversations = filterConversations(conversations, chatFilter, chatSearch);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      {returnToInfo && (
        <div
          style={{
            background: 'rgba(6, 182, 212, 0.1)',
            border: '1px solid rgba(6, 182, 212, 0.3)',
            borderRadius: 'var(--radius-md)',
            padding: '10px 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 'var(--fs-md)',
          }}
        >
          <span style={{ color: 'var(--white)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <MessageSquare size={14} color="var(--accent-cyan)" /> Conversando via CRM com <strong>{activeConversation?.contactName || 'contato'}</strong>
          </span>
          <Button
            type="button"
            onClick={() => {
              const info = returnToInfo;
              setReturnToInfo(null);
              onNavigateToCrmLead?.(info.leadId, info.crmSubTab);
            }}
            size="sm"
            style={{ borderColor: 'var(--accent-cyan)', color: 'var(--accent-cyan)' }}
          >
            ← Voltar para o lead no CRM
          </Button>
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
              className="gfb-input" style={{ paddingLeft: 'var(--space-7)' }}
            />
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <Button
              onClick={() => setChatFilter('ALL')}
              variant={chatFilter === 'ALL' ? 'primary' : 'secondary'} size="sm"
              style={{ flex: 1 }}
            >
              Todas ({conversations.length})
            </Button>
            <Button
              onClick={() => setChatFilter('UNREAD')}
              variant={chatFilter === 'UNREAD' ? 'primary' : 'secondary'} size="sm"
              style={{ flex: 1 }}
            >
              Não Lidas ({unreadCount})
            </Button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto' }}>
          {visibleConversations.length === 0 && (
            <div style={{ padding: '20px 14px', fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', textAlign: 'center' }}>
              {conversations.length === 0
                ? 'Nenhuma conversa ainda. Elas aparecem quando um número conectado receber mensagem.'
                : 'Nada encontrado com esse filtro.'}
            </div>
          )}
          {visibleConversations.map((conv) => {
            const isSelected = conv.id === activeConversation?.id;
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
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-1)' }}>
                  <span style={{ fontWeight: 700, fontSize: 'var(--fs-base)' }}>{conv.contactName}</span>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>{conv.lastMessageTime}</span>
                </div>
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {conv.lastMessage}
                </div>
                <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: '6px' }}>
                  <span className="badge badge-green" style={{ fontSize: 'var(--fs-xs)', padding: '1px 5px' }}>{conv.chipKey}</span>
                  <span className="badge badge-cyan" style={{ fontSize: 'var(--fs-xs)', padding: '1px 5px' }}>{conv.stage}</span>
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
              <div style={{ fontWeight: 800, fontSize: 'var(--fs-lg)' }}>{activeConversation.contactName}</div>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                {activeConversation.contactPhone} • Número ativo: <span style={{ color: 'var(--accent-green)' }}>{activeConversation.chipKey}</span>
              </div>
              {presenca && (
                <div role="status" aria-live="polite" style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: 'var(--space-1)' }}>
                  {presenca}
                </div>
              )}
            </div>
            <Button onClick={handleSuggestAiReply} size="sm">
              <Zap size={14} color="var(--accent-cyan)" /> Sugestão de Resposta
            </Button>
          </div>

          <div style={{ flex: 1, padding: 'var(--space-4)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            {chatMessages.map((m: any) => {
              const isAgent = m.sender === 'AGENT' || m.sender === 'AI'; // 6.8/2: resposta da IA aprovada é nossa
              return (
                <div
                  key={m.id}
                  style={{
                    alignSelf: isAgent ? 'flex-end' : 'flex-start',
                    maxWidth: '70%',
                    background: isAgent ? AGENT_BUBBLE_BG : 'rgba(255, 255, 255, 0.08)',
                    color: isAgent ? AGENT_BUBBLE_TEXT : 'var(--white)',
                    padding: '10px 14px',
                    borderRadius: isAgent ? '14px 14px 2px 14px' : '14px 14px 14px 2px',
                    fontSize: 'var(--fs-base)',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
                  }}
                >
                  <div>{m.text}</div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 'var(--space-1)', marginTop: 'var(--space-1)', fontSize: 'var(--fs-xs)', opacity: 0.8 }}>
                    <span>{m.time}</span>
                    {isAgent && m.status === 'SENT' && <CheckCheck size={14} aria-label="Enviada" />}
                    {isAgent && m.status !== 'SENT' && <span>· {sendStatusLabel(m.status).label}</span>}
                  </div>
                  {isAgent && m.statusReason && m.status !== 'SENT' && (
                    <div style={{ fontSize: 'var(--fs-xs)', opacity: 0.9, marginTop: '2px' }}>{m.statusReason}</div>
                  )}
                </div>
              );
            })}
          </div>

          {chatError && (
            <div role="alert" style={{ padding: '6px 12px', fontSize: 'var(--fs-sm)', color: 'var(--accent-rose)' }}>{chatError}</div>
          )}
          <form onSubmit={handleSendMessage} style={{ padding: 'var(--space-3)', borderTop: '1px solid var(--border-subtle)', display: 'flex', gap: 'var(--space-2)', background: 'rgba(255,255,255,0.02)' }}>
            <input
              type="text"
              placeholder="Digite uma mensagem com SendGate Anti-Ban..."
              value={messageInput}
              onChange={(e) => setMessageInput(e.target.value)}
              style={{ flex: 1 }}
            />
            <Button type="submit" variant="primary" size="sm">
              <Send size={16} />
            </Button>
          </form>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', padding: 'var(--space-8)', textAlign: 'center', color: 'var(--text-muted)' }}>
          <MessageSquare size={44} color="var(--text-dim)" style={{ marginBottom: '14px', opacity: 0.5 }} />
          <div style={{ fontWeight: 700, color: 'var(--white)', fontSize: 'var(--fs-lg)', marginBottom: '6px' }}>Nenhuma conversa selecionada</div>
          <div style={{ fontSize: 'var(--fs-md)', maxWidth: '300px', lineHeight: 1.5 }}>
            Selecione uma conversa na lista ou inicie um atendimento pelo CRM.
          </div>
        </div>
      )}

      {/* COLUMN 3: CRM DETAILS PANEL */}
      <div style={{ borderLeft: '1px solid var(--border-subtle)', padding: '18px', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
          <h4 style={{ fontSize: 'var(--fs-base)', fontWeight: 800 }}>Ficha 360° do Lead</h4>
          {linkedLead && (
            <Button
              type="button"
              onClick={() => onNavigateToCrmLead?.(linkedLead.id, 'leads')}
              size="sm"
              style={{ color: 'var(--accent-cyan)' }}
              title="Abrir detalhes no CRM"
            >
              Ver no CRM ↗
            </Button>
          )}
        </div>

        {linkedLead ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', fontSize: 'var(--fs-md)' }}>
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
              <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-1)' }}>
                {linkedLead.temperature === 'HOT' && <span className="badge badge-rose"><Flame size={14} aria-hidden="true" /> Quente</span>}
                {linkedLead.temperature === 'WARM' && <span className="badge badge-amber"><Zap size={14} aria-hidden="true" /> Morno</span>}
                {linkedLead.temperature === 'COLD' && <span className="badge badge-cyan"><Snowflake size={14} aria-hidden="true" /> Frio</span>}
                {linkedLead.temperature === 'INACTIVE' && <span className="badge" style={{ background: 'rgba(255,255,255,0.06)' }}>Inativo</span>}
                <span className="badge badge-green">{linkedLead.stage}</span>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-2)', background: 'rgba(255,255,255,0.02)', padding: '10px', borderRadius: 'var(--radius-md)' }}>
              <div>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Pontos RFM</div>
                <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--accent-green)' }}>{linkedLead.rfmPoints || 0} pts</div>
              </div>
              <div>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>Total Gasto</div>
                <div style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)' }}>
                  R$ {Number(linkedLead.totalSpent || (linkedLead.totalSpentCents ? Number(linkedLead.totalSpentCents) / 100 : 0)).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </div>
              </div>
            </div>
            {linkedLead.tags && linkedLead.tags.length > 0 && (
              <div>
                <span style={{ color: 'var(--text-dim)' }}>Tags:</span>
                <div style={{ display: 'flex', gap: 'var(--space-1)', marginTop: 'var(--space-1)', flexWrap: 'wrap' }}>
                  {linkedLead.tags.map((t: string) => (
                    <span key={t} className="badge badge-cyan">{t}</span>
                  ))}
                </div>
              </div>
            )}
            {linkedLead.attributionSource && (
              <div>
                <span style={{ color: 'var(--text-dim)' }}>Atribuição:</span>
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>{linkedLead.attributionSource}</div>
              </div>
            )}
          </div>
        ) : activeConversation ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', fontSize: 'var(--fs-md)' }}>
            <div style={{ background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.2)', padding: 'var(--space-3)', borderRadius: 'var(--radius-md)', color: 'var(--accent-amber)' }}>
              <AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Contato não vinculado a um lead existente no CRM.
            </div>
            <div>
              <span style={{ color: 'var(--text-dim)' }}>Contato:</span>
              <div style={{ fontWeight: 700 }}>{activeConversation.contactName}</div>
              <div style={{ color: 'var(--text-muted)' }}>{activeConversation.contactPhone || activeConversation.phone}</div>
            </div>
            {!isLinkingOpen ? (
              <Button
                type="button"
                onClick={() => setIsLinkingOpen(true)}
                style={{ justifyContent: 'center' }}
              >
                + Vincular a um Lead
              </Button>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', background: 'rgba(255,255,255,0.03)', padding: '10px', borderRadius: 'var(--radius-md)' }}>
                <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600 }}>Selecione um lead da base:</div>
                <select
                  onChange={(e) => {
                    const leadId = e.target.value;
                    if (!leadId) return;
                    handleLinkLead(leadId);
                  }}
                >
                  <option value="">Selecione um lead...</option>
                  {allLeads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.phone || l.email})
                    </option>
                  ))}
                </select>
                <Button type="button" variant="ghost" size="sm" onClick={() => setIsLinkingOpen(false)} style={{ alignSelf: 'flex-end' }}>
                  Cancelar
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div style={{ color: 'var(--text-dim)', fontSize: 'var(--fs-md)', textAlign: 'center', marginTop: '30px' }}>
            Nenhum lead selecionado.
          </div>
        )}
      </div>
    </div>
    </div>
  );
}
