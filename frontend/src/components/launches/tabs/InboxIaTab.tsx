import React, { useState, useEffect } from 'react';
import type { Launch, LaunchInboxMessage } from '../launchTypes';
import { sendStatusLabel } from '../shared/sendStatus';
import {
  fetchLaunchInbox,
  sendInboxReply,
  rejectInboxReply,
  ignoreInboxReply,
  updateLaunch,
} from '../launchApi';
import {
  Bot,
  Send,
  XCircle,
  EyeOff,
  CheckCircle2,
  Sparkles,
  ToggleLeft,
  ToggleRight,
  MessageSquare,
  Clock,
} from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';

interface InboxIaTabProps {
  launch: Launch;
  onLaunchUpdated: (launch: Launch) => void;
}

export function InboxIaTab({ launch, onLaunchUpdated }: InboxIaTabProps) {
  const [messages, setMessages] = useState<LaunchInboxMessage[]>([]);
  const [statusFilter, setStatusFilter] = useState<LaunchInboxMessage['status']>('PENDING');
  const [loading, setLoading] = useState<boolean>(true);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [actingId, setActingId] = useState<string | null>(null);

  const loadInbox = async () => {
    try {
      setLoading(true);
      const data = await fetchLaunchInbox(launch.id, statusFilter);
      setMessages(data);
      // Initialize reply drafts
      const initialDrafts: Record<string, string> = {};
      data.forEach((m) => {
        initialDrafts[m.id] = m.suggestedReply || '';
      });
      setReplyDrafts(initialDrafts);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInbox();
  }, [launch.id, statusFilter]);

  const handleToggleAutoReply = async () => {
    try {
      const nextVal = !launch.aiAutoReply;
      const updated = await updateLaunch(launch.id, { aiAutoReply: nextVal });
      onLaunchUpdated(updated);
    } catch (err: any) {
      toast.error(err.message || 'Erro ao alterar auto-resposta');
    }
  };

  const handleSend = async (msgId: string) => {
    try {
      setActingId(msgId);
      const text = replyDrafts[msgId];
      await sendInboxReply(launch.id, msgId, text);
      loadInbox();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao enviar resposta');
    } finally {
      setActingId(null);
    }
  };

  const handleReject = async (msgId: string) => {
    try {
      setActingId(msgId);
      await rejectInboxReply(launch.id, msgId);
      loadInbox();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao rejeitar sugestão');
    } finally {
      setActingId(null);
    }
  };

  const handleIgnore = async (msgId: string) => {
    try {
      setActingId(msgId);
      await ignoreInboxReply(launch.id, msgId);
      loadInbox();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao ignorar');
    } finally {
      setActingId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {/* Top Banner & AI Controls */}
      <div
        className="glass-panel"
        style={{
          padding: 'var(--space-5)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 'var(--space-4)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
          <div
            style={{
              width: '40px',
              height: '40px',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(6, 182, 212, 0.15)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--accent-cyan)',
            }}
          >
            <Bot size={20} />
          </div>
          <div>
            <h4 style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--white)' }}>Central de Atendimento IA</h4>
            <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
              A IA analisa dúvidas frequentes nos grupos ou chat privado e sugere respostas prontas.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 700, color: 'var(--white)' }}>Respostas Automáticas</div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
              {launch.aiAutoReply ? 'Envio automático ativado' : 'Aguardando aprovação manual'}
            </div>
          </div>
          <Button
            onClick={handleToggleAutoReply}
            variant="ghost" size="sm" iconOnly
            aria-label="Resposta automática da IA"
            aria-pressed={launch.aiAutoReply}
            style={{ background: 'none', border: 'none', cursor: 'pointer' }}
          >
            {launch.aiAutoReply ? (
              <ToggleRight size={32} color="var(--accent-green)" />
            ) : (
              <ToggleLeft size={32} color="var(--text-dim)" />
            )}
          </Button>
        </div>
      </div>

      {/* Status Filter Tabs */}
      <div style={{ display: 'flex', gap: 'var(--space-2)', borderBottom: '1px solid var(--border-subtle)', paddingBottom: 'var(--space-2)' }}>
        {[
          { id: 'PENDING', label: 'Pendentes de Aprovação' },
          { id: 'QUEUED', label: 'Na fila' },
          { id: 'SENT', label: 'Enviadas' },
          { id: 'NOT_SENT', label: 'Não enviadas' },
          { id: 'FAILED', label: 'Falharam' },
          { id: 'REJECTED', label: 'Rejeitadas' },
          { id: 'IGNORED', label: 'Ignoradas' },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setStatusFilter(tab.id as any)}
            style={{
              padding: 'var(--space-2) var(--space-4)',
              borderRadius: 'var(--radius-md)',
              fontSize: 'var(--fs-md)',
              fontWeight: statusFilter === tab.id ? 700 : 500,
              background: statusFilter === tab.id ? 'rgba(255, 255, 255, 0.08)' : 'transparent',
              color: statusFilter === tab.id ? 'var(--white)' : 'var(--text-dim)',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Messages List */}
      {loading ? (
        <div style={{ padding: 'var(--space-8) 0', textAlign: 'center', color: 'var(--text-muted)' }}>
          Carregando mensagens da caixa de entrada...
        </div>
      ) : messages.length === 0 ? (
        <div className="glass-panel" style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--text-muted)' }}>
          Nenhuma mensagem encontrada nesta pasta.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          {messages.map((msg) => {
            const draft = replyDrafts[msg.id] ?? msg.suggestedReply ?? '';
            const isActing = actingId === msg.id;

            return (
              <div
                key={msg.id}
                className="glass-panel"
                style={{
                  padding: '18px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 'var(--space-4)',
                  border: msg.status === 'PENDING' ? '1px solid rgba(6, 182, 212, 0.25)' : '1px solid var(--border-subtle)',
                }}
              >
                {/* Header: Sender info & Received Time */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <span style={{ fontWeight: 700, fontSize: 'var(--fs-lg)', color: 'var(--white)' }}>
                      {msg.participantName || msg.participantPhone}
                    </span>
                    {msg.participantName && (
                      <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>({msg.participantPhone})</span>
                    )}
                    <span className={msg.origin === 'GROUP' ? 'badge badge-purple' : 'badge badge-cyan'} style={{ fontSize: 'var(--fs-xs)' }}>
                      {msg.origin === 'GROUP' ? 'No Grupo' : 'Privado'}
                    </span>
                  </div>

                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                    {new Date(msg.receivedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>

                {/* Message Body */}
                <div
                  style={{
                    background: 'rgba(0,0,0,0.25)',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    fontSize: 'var(--fs-base)',
                    color: '#e2e8f0',
                    lineHeight: 1.4,
                  }}
                >
                  &ldquo;{msg.messageText}&rdquo;
                </div>

                {/* AI Suggestion Box */}
                <div
                  style={{
                    background: 'rgba(6, 182, 212, 0.05)',
                    border: '1px solid rgba(6, 182, 212, 0.2)',
                    borderRadius: 'var(--radius-md)',
                    padding: '14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-3)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: 'var(--accent-cyan)', fontWeight: 700 }}>
                      <Sparkles size={14} /> Sugestão da IA
                    </div>
                    {msg.confidencePercent && (
                      <span className="badge badge-green" style={{ fontSize: 'var(--fs-xs)' }}>
                        {msg.confidencePercent}% confiança
                      </span>
                    )}
                  </div>

                  {msg.status === 'PENDING' ? (
                    <textarea
                      className="gfb-input"
                      rows={3}
                      value={draft}
                      onChange={(e) => setReplyDrafts({ ...replyDrafts, [msg.id]: e.target.value })}
                    />
                  ) : (
                    <div style={{ fontSize: 'var(--fs-base)', color: '#cbd5e1', lineHeight: 1.4 }}>
                      {msg.replyText || msg.suggestedReply}
                      <div style={{ marginTop: '6px', display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
                        <span className={sendStatusLabel(msg.status).className} style={{ fontSize: 'var(--fs-xs)' }}>
                          {sendStatusLabel(msg.status).label}
                        </span>
                        {msg.statusReason && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-rose)' }}>{msg.statusReason}</span>}
                      </div>
                    </div>
                  )}

                  {msg.status === 'PENDING' && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)', marginTop: 'var(--space-1)' }}>
                      <Button
                        onClick={() => handleIgnore(msg.id)}
                        disabled={isActing}
                        style={{ display: 'flex' }}
                      >
                        <EyeOff size={14} /> Ignorar
                      </Button>
                      <Button variant="danger"
                        onClick={() => handleReject(msg.id)}
                        disabled={isActing}
                        style={{ display: 'flex' }}
                      >
                        <XCircle size={14} /> Rejeitar
                      </Button>
                      <Button
                        onClick={() => handleSend(msg.id)}
                        disabled={isActing}
                        variant="primary"
                        style={{ display: 'flex' }}
                      >
                        <Send size={14} /> Enviar Resposta
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
