import React, { useState } from 'react';
import { Modal } from '../../organic/ui/Modal';
import type { Launch, LaunchGroup, LaunchMessage } from '../launchTypes';
import { createLaunchMessage } from '../launchApi';
import { MessageComposer, type ComposerData } from '../shared/MessageComposer';
import { WhatsAppPreview } from '../shared/WhatsAppPreview';
import { Send, Calendar, Users } from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';

interface ScheduleMessageModalProps {
  launch: Launch;
  groups: LaunchGroup[];
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export function ScheduleMessageModal({
  launch,
  groups,
  isOpen,
  onClose,
  onSuccess,
}: ScheduleMessageModalProps) {
  const [composerData, setComposerData] = useState<ComposerData>({
    type: 'TEXT',
    content: '',
    delayMinSeconds: 8,
    delayMaxSeconds: 25,
  });

  const [targetType, setTargetType] = useState<'ALL' | 'SPECIFIC'>('ALL');
  const [targetGroupIds, setTargetGroupIds] = useState<string[]>([]);
  const [sendNow, setSendNow] = useState<boolean>(true);
  const [scheduledDate, setScheduledDate] = useState<string>(
    new Date(Date.now() + 60 * 60 * 1000).toISOString().slice(0, 16)
  );
  const [submitting, setSubmitting] = useState<boolean>(false);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (composerData.type === 'TEXT' && !composerData.content.trim()) {
      toast('Digite o texto da mensagem');
      return;
    }

    try {
      setSubmitting(true);
      const scheduledAt = sendNow ? null : new Date(scheduledDate).toISOString();

      await createLaunchMessage(launch.id, {
        type: composerData.type,
        content: composerData.content,
        mediaUrl: composerData.mediaUrl,
        mediaType: composerData.mediaUrl
          ? ({ IMAGE: 'image', VIDEO: 'video', DOCUMENT: 'document', AUDIO: 'audio' } as const)[composerData.type as 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'AUDIO']
          : undefined,
        caption: composerData.caption,
        pollOptions: composerData.pollOptions,
        targetGroups: targetType,
        targetGroupIds: targetType === 'SPECIFIC' ? targetGroupIds : undefined,
        scheduledAt,
        delayMinSeconds: composerData.delayMinSeconds,
        delayMaxSeconds: composerData.delayMaxSeconds,
        status: sendNow ? 'SENDING' : 'SCHEDULED',
      });

      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao agendar disparo');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleGroupSelect = (id: string) => {
    setTargetGroupIds((prev) =>
      prev.includes(id) ? prev.filter((gid) => gid !== id) : [...prev, id]
    );
  };

  return (
    <Modal open={isOpen} onClose={onClose} title="Nova Mensagem para os Grupos" description="Disparo humanizado com anti-ban SendGate, Spintax e prévia em tempo real." size="xl">
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
          {/* Main 2-column layout: Form vs Preview */}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(320px, 1fr)', gap: 'var(--space-6)' }}>
            {/* Left: Composer Controls */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <MessageComposer
                initialData={composerData}
                onChange={(data) => setComposerData(data)}
                showDelays={true}
              />

              {/* Group Destination */}
              <div>
                <div id="sm-grp-1" style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', marginBottom: '6px', display: 'block', textTransform: 'uppercase' }}>
                  Grupos de Destino
                </div>
                <div role="group" aria-labelledby="sm-grp-1" style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                  <button
                    type="button"
                    onClick={() => setTargetType('ALL')}
                    style={{
                      flex: 1,
                      padding: 'var(--space-2)',
                      borderRadius: 'var(--radius-sm)',
                      background: targetType === 'ALL' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                      border: targetType === 'ALL' ? '1px solid var(--accent-green)' : '1px solid var(--border-subtle)',
                      color: targetType === 'ALL' ? 'var(--accent-green)' : 'var(--text-dim)',
                      fontSize: 'var(--fs-md)',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Todos os Grupos ({groups.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTargetType('SPECIFIC')}
                    style={{
                      flex: 1,
                      padding: 'var(--space-2)',
                      borderRadius: 'var(--radius-sm)',
                      background: targetType === 'SPECIFIC' ? 'rgba(6, 182, 212, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                      border: targetType === 'SPECIFIC' ? '1px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
                      color: targetType === 'SPECIFIC' ? 'var(--accent-cyan)' : 'var(--text-dim)',
                      fontSize: 'var(--fs-md)',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Selecionar Específicos
                  </button>
                </div>

                {targetType === 'SPECIFIC' && (
                  <div
                    style={{
                      maxHeight: '120px',
                      overflowY: 'auto',
                      background: 'rgba(0,0,0,0.2)',
                      padding: 'var(--space-2)',
                      borderRadius: 'var(--radius-sm)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 'var(--space-1)',
                    }}
                  >
                    {groups.map((g) => (
                      <label key={g.id} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: 'var(--white)', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={targetGroupIds.includes(g.id)}
                          onChange={() => toggleGroupSelect(g.id)}
                        />
                        {g.name} ({g.memberCount} membros)
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* Schedule Timing */}
              <div>
                <div id="sm-grp-2" style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', marginBottom: '6px', display: 'block', textTransform: 'uppercase' }}>
                  Agendamento
                </div>
                <div role="group" aria-labelledby="sm-grp-2" style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                  <button
                    type="button"
                    onClick={() => setSendNow(true)}
                    style={{
                      flex: 1,
                      padding: 'var(--space-2)',
                      borderRadius: 'var(--radius-sm)',
                      background: sendNow ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                      border: sendNow ? '1px solid var(--accent-green)' : '1px solid var(--border-subtle)',
                      color: sendNow ? 'var(--accent-green)' : 'var(--text-dim)',
                      fontSize: 'var(--fs-md)',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Enviar Agora
                  </button>
                  <button
                    type="button"
                    onClick={() => setSendNow(false)}
                    style={{
                      flex: 1,
                      padding: 'var(--space-2)',
                      borderRadius: 'var(--radius-sm)',
                      background: !sendNow ? 'rgba(6, 182, 212, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                      border: !sendNow ? '1px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
                      color: !sendNow ? 'var(--accent-cyan)' : 'var(--text-dim)',
                      fontSize: 'var(--fs-md)',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Agendar Horário
                  </button>
                </div>

                {!sendNow && (
                  <input
                    type="datetime-local"
                    className="gfb-input"
                    value={scheduledDate}
                    onChange={(e) => setScheduledDate(e.target.value)}
                    required
                  />
                )}
              </div>
            </div>

            {/* Right: Realistic WhatsApp Preview */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-2)' }}>
              <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Prévia ao Vivo no WhatsApp
              </span>
              <WhatsAppPreview
                data={composerData}
                senderName="GFB Digital"
                groupName={launch.name}
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)', paddingTop: '10px', borderTop: '1px solid var(--border-subtle)' }}>
            <Button type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={submitting} variant="primary" style={{ display: 'flex' }}>
              <Send size={16} /> {submitting ? 'Processando...' : sendNow ? 'Iniciar Disparo' : 'Agendar Mensagem'}
            </Button>
          </div>
        </form>
    </Modal>
  );
}
