import React, { useState, useEffect } from 'react';
import type { Launch, LaunchGroup, LaunchMessage } from '../launchTypes';
import { fetchLaunchMessages, cancelLaunchMessage, fetchLaunchGroups } from '../launchApi';
import { ScheduleMessageModal } from '../modals/ScheduleMessageModal';
import { sendStatusLabel, isCancelable } from '../shared/sendStatus';
import {
  MessageSquare,
  Plus,
  Clock,
  CheckCircle2,
  AlertCircle,
  Trash2,
  FileText,
  Image as ImageIcon,
  Video as VideoIcon,
  Mic,
  FileCheck,
  BarChart2,
} from 'lucide-react';
import { toast } from '../../ui/Toast';
import { confirmDialog } from '../../ui/ConfirmDialog';
import { Button } from '../../ui/Button';

interface MessagesTabProps {
  launch: Launch;
}

export function MessagesTab({ launch }: MessagesTabProps) {
  const [messages, setMessages] = useState<LaunchMessage[]>([]);
  const [groups, setGroups] = useState<LaunchGroup[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);

  const loadData = async () => {
    try {
      setLoading(true);
      const [msgs, grps] = await Promise.all([
        fetchLaunchMessages(launch.id),
        fetchLaunchGroups(launch.id),
      ]);
      setMessages(msgs);
      setGroups(grps);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [launch.id]);

  const handleCancel = async (msgId: string) => {
    if (await confirmDialog({ title: 'Cancelar envio?', message: 'Cancelar o envio desta mensagem?', confirmLabel: 'Cancelar envio', cancelLabel: 'Manter', tone: 'danger' })) {
      try {
        await cancelLaunchMessage(launch.id, msgId);
        loadData();
      } catch (e: any) {
        toast.error(e.message || 'Erro ao cancelar mensagem');
      }
    }
  };

  const getTypeIcon = (type: LaunchMessage['type']) => {
    switch (type) {
      case 'TEXT': return <FileText size={16} color="var(--accent-cyan)" />;
      case 'IMAGE': return <ImageIcon size={16} color="var(--accent-green)" />;
      case 'VIDEO': return <VideoIcon size={16} color="var(--accent-purple)" />;
      case 'AUDIO': return <Mic size={16} color="var(--accent-amber)" />;
      case 'DOCUMENT': return <FileCheck size={16} color="var(--accent-cyan)" />;
      case 'POLL': return <BarChart2 size={16} color="var(--accent-rose)" />;
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {/* Header */}
      <div
        className="glass-panel"
        style={{
          padding: '18px 24px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 'var(--space-4)',
        }}
      >
        <div>
          <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)' }}>Mensagens para os Grupos</h3>
          <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)' }}>
            Envios em massa e agendamentos com intervalo anti-ban SendGate ({messages.length} mensagens no histórico).
          </p>
        </div>

        <Button
          onClick={() => setIsModalOpen(true)}
          variant="primary"
          style={{ display: 'flex' }}
        >
          <Plus size={16} /> Nova Mensagem para os Grupos
        </Button>
      </div>

      {/* Messages List */}
      {loading ? (
        <div style={{ padding: 'var(--space-8) 0', textAlign: 'center', color: 'var(--text-muted)' }}>
          Carregando histórico de mensagens...
        </div>
      ) : messages.length === 0 ? (
        <div className="glass-panel" style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--text-muted)' }}>
          Nenhuma mensagem disparada ou agendada para os grupos deste lançamento.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {messages.map((msg) => {
            const isSent = msg.status === 'SENT';
            const isScheduled = msg.status === 'SCHEDULED';
            const st = sendStatusLabel(msg.status);
            const sentCount = (msg.deliveries || []).filter((d) => d.status === 'SENT').length;
            const totalCount = (msg.deliveries || []).length;

            return (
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
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-4)', flex: 1, minWidth: '260px' }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: 'var(--radius-md)',
                      background: 'rgba(255,255,255,0.05)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      marginTop: '2px',
                    }}
                  >
                    {getTypeIcon(msg.type)}
                  </div>

                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-1)' }}>
                      <span className={st.className} style={{ fontSize: 'var(--fs-xs)' }}>
                        {st.label}
                      </span>
                      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                        {msg.targetType === 'SELECTED_GROUPS'
                          ? `${(msg.selectedGroupIds || []).length} grupo(s)`
                          : `Todos os grupos (${groups.length})`}
                        {totalCount > 0 && ` · ${sentCount} de ${totalCount} enviados`}
                      </span>
                    </div>

                    <div style={{ fontSize: 'var(--fs-base)', color: '#e2e8f0', lineHeight: 1.4, maxHeight: '60px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {msg.content || msg.caption || `[Arquivo ${msg.type}]`}
                    </div>

                    {msg.statusReason && (
                      <div style={{ fontSize: 'var(--fs-xs)', color: isSent ? 'var(--text-dim)' : 'var(--accent-rose)', marginTop: 'var(--space-1)' }}>
                        {msg.statusReason}
                      </div>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--white)', fontWeight: 600 }}>
                      {msg.scheduledAt
                        ? new Date(msg.scheduledAt).toLocaleDateString('pt-BR') + ' ' + new Date(msg.scheduledAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
                        : new Date(msg.createdAt).toLocaleDateString('pt-BR')}
                    </div>
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                      {isScheduled ? 'Programado' : msg.scheduledAt ? 'Agendado para' : 'Data de criação'}
                    </div>
                  </div>

                  {isCancelable(msg.status) && (
                    <Button
                      onClick={() => handleCancel(msg.id)}
                      variant="ghost" iconOnly
                      title="Cancelar envio"
                      aria-label="Cancelar envio"
                      style={{ background: 'transparent', color: 'var(--accent-rose)' }}
                    >
                      <Trash2 size={16} />
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal */}
      <ScheduleMessageModal
        launch={launch}
        groups={groups}
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadData}
      />
    </div>
  );
}
