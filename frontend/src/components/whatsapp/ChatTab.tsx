import { MessageSquare, Search, Send, Zap, CheckCheck } from 'lucide-react';
import { sendStatusLabel } from '../launches/shared/sendStatus';
import { activateOnKey } from '../ui/clickable';
import type { CrmLead } from './types';
import type { ChatState } from './useChats';
import { countUnread, filterConversations, findLinkedLead } from './helpers';

interface ChatTabProps {
  chat: ChatState;
  allLeads: CrmLead[];
  onNavigateToCrmLead?: (leadId?: string, crmSubTab?: string) => void;
}

// Sub-aba "Chat" (inbox omnichannel): lista de conversas, conversa aberta com
// o composer e a ficha 360° do lead ligado à conversa.
export function ChatTab({ chat, allLeads, onNavigateToCrmLead }: ChatTabProps) {
  const {
    conversations,
    activeChatId,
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
    handleSuggestAiReply,
  } = chat;

  const linkedLead = findLinkedLead(activeConversation, allLeads);
  const unreadCount = countUnread(conversations);
  const visibleConversations = filterConversations(conversations, chatFilter, chatSearch);

  return (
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
              Não Lidas ({unreadCount})
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto' }}>
          {visibleConversations.length === 0 && (
            <div style={{ padding: '20px 14px', fontSize: '0.78rem', color: 'var(--text-dim)', textAlign: 'center' }}>
              Nenhuma conversa encontrada.
            </div>
          )}
          {visibleConversations.map((conv) => {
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
  );
}
