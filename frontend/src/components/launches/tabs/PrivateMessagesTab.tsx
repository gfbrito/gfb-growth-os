import React, { useState, useEffect } from 'react';
import type { Launch, LaunchMessage } from '../launchTypes';
import { fetchPrivateMessages } from '../launchApi';
import { SendPrivateMessageModal } from '../modals/SendPrivateMessageModal';
import { sendStatusLabel } from '../shared/sendStatus';
import {
  MessageSquare,
  Plus,
  ShieldAlert,
  Send,
  Clock,
  CheckCircle2,
  AlertCircle,
  Users,
} from 'lucide-react';
import { Button } from '../../ui/Button';

interface PrivateMessagesTabProps {
  launch: Launch;
}

export function PrivateMessagesTab({ launch }: PrivateMessagesTabProps) {
  const [messages, setMessages] = useState<LaunchMessage[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);

  const loadMessages = async () => {
    try {
      setLoading(true);
      const data = await fetchPrivateMessages(launch.id);
      setMessages(data);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMessages();
  }, [launch.id]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {/* Safety Policy Card */}
      <div
        className="glass-panel"
        style={{
          padding: 'var(--space-5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 'var(--space-4)',
          border: '1px solid rgba(245, 158, 11, 0.3)',
          background: 'rgba(245, 158, 11, 0.04)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
          <div
            style={{
              width: '42px',
              height: '42px',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(245, 158, 11, 0.15)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--accent-amber)',
            }}
          >
            <ShieldAlert size={22} />
          </div>
          <div>
            <h4 style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--white)' }}>Políticas de Disparo Privado (1 a 1)</h4>
            <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
              Dispare apenas para quem já entrou voluntariamente nos grupos. Delays inteligentes evitam bloqueios no chip.
            </p>
          </div>
        </div>

        <Button
          onClick={() => setIsModalOpen(true)}
          variant="primary"
          style={{ display: 'flex' }}
        >
          <Plus size={15} /> Nova Mensagem no Privado
        </Button>
      </div>

      {/* Dispatches List */}
      {loading ? (
        <div style={{ padding: 'var(--space-8) 0', textAlign: 'center', color: 'var(--text-muted)' }}>
          Carregando mensagens privadas...
        </div>
      ) : messages.length === 0 ? (
        <div className="glass-panel" style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--text-muted)' }}>
          Nenhum disparo no privado realizado para os leads deste lançamento.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {messages.map((msg) => (
            <div
              key={msg.id}
              className="glass-panel"
              style={{
                padding: 'var(--space-4) var(--space-5)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 'var(--space-4)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-3)', flex: 1 }}>
                <div
                  style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: 'var(--radius-md)',
                    background: 'rgba(255,255,255,0.05)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--accent-cyan)',
                  }}
                >
                  <MessageSquare size={16} />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-1)' }}>
                    <span className={sendStatusLabel(msg.status).className} style={{ fontSize: 'var(--fs-xs)' }}>
                      {sendStatusLabel(msg.status).label}
                    </span>
                    {(msg.deliveries || []).length > 0 && (
                      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                        {(msg.deliveries || []).filter((d) => d.status === 'SENT').length} de {(msg.deliveries || []).length} enviados
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 'var(--fs-base)', color: '#e2e8f0', lineHeight: 1.4 }}>
                    {msg.content}
                  </div>
                  {msg.statusReason && (
                    <div style={{ fontSize: 'var(--fs-xs)', color: msg.status === 'SENT' ? 'var(--text-dim)' : 'var(--accent-rose)', marginTop: 'var(--space-1)' }}>
                      {msg.statusReason}
                    </div>
                  )}
                </div>
              </div>

              <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', textAlign: 'right' }}>
                {new Date(msg.createdAt).toLocaleDateString('pt-BR')}{' '}
                {new Date(msg.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal */}
      <SendPrivateMessageModal
        launch={launch}
        totalActiveLeads={launch.totalLeads || 0}
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadMessages}
      />
    </div>
  );
}
