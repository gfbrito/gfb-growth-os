import React, { useState } from 'react';
import { Modal } from '../../organic/ui/Modal';
import type { Launch, LaunchMessage } from '../launchTypes';
import { createPrivateMessage } from '../launchApi';
import { MessageComposer, type ComposerData } from '../shared/MessageComposer';
import { WhatsAppPreview } from '../shared/WhatsAppPreview';
import { Send, ShieldAlert, Sparkles } from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';

interface SendPrivateMessageModalProps {
  launch: Launch;
  totalActiveLeads: number;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export function SendPrivateMessageModal({
  launch,
  totalActiveLeads,
  isOpen,
  onClose,
  onSuccess,
}: SendPrivateMessageModalProps) {
  const [composerData, setComposerData] = useState<ComposerData>({
    type: 'TEXT',
    content: '{Olá|Oi|Opa} {primeiro_nome}! Vi que você está no grupo da {nome_lancamento}. Quer tirar alguma dúvida comigo?',
    delayMinSeconds: 15,
    delayMaxSeconds: 45,
  });

  const [audienceFilter, setAudienceFilter] = useState<'ALL_ACTIVE' | 'HOT_ONLY'>('ALL_ACTIVE');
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
      await createPrivateMessage(launch.id, {
        type: composerData.type,
        content: composerData.content,
        mediaUrl: composerData.mediaUrl,
        caption: composerData.caption,
        delayMinSeconds: composerData.delayMinSeconds,
        delayMaxSeconds: composerData.delayMaxSeconds,
        status: 'SENDING',
      });

      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao iniciar disparo privado');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={isOpen} onClose={onClose} title="Mensagem Privada aos Leads" description="Disparo 1 a 1 para participantes ativos dos grupos do lançamento." size="xl">
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(320px, 1fr)', gap: 'var(--space-6)' }}>
            {/* Left Column */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <div>
                <div id="sp-grp-1" style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', marginBottom: '6px', display: 'block', textTransform: 'uppercase' }}>
                  Segmentação do Público
                </div>
                <div role="group" aria-labelledby="sp-grp-1" style={{ display: 'flex', gap: 'var(--space-2)' }}>
                  <button
                    type="button"
                    onClick={() => setAudienceFilter('ALL_ACTIVE')}
                    style={{
                      flex: 1,
                      padding: 'var(--space-2)',
                      borderRadius: 'var(--radius-sm)',
                      background: audienceFilter === 'ALL_ACTIVE' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                      border: audienceFilter === 'ALL_ACTIVE' ? '1px solid var(--accent-green)' : '1px solid var(--border-subtle)',
                      color: audienceFilter === 'ALL_ACTIVE' ? 'var(--accent-green)' : 'var(--text-dim)',
                      fontSize: 'var(--fs-md)',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Todos os Ativos ({totalActiveLeads})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAudienceFilter('HOT_ONLY')}
                    style={{
                      flex: 1,
                      padding: 'var(--space-2)',
                      borderRadius: 'var(--radius-sm)',
                      background: audienceFilter === 'HOT_ONLY' ? 'rgba(245, 158, 11, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                      border: audienceFilter === 'HOT_ONLY' ? '1px solid var(--accent-amber)' : '1px solid var(--border-subtle)',
                      color: audienceFilter === 'HOT_ONLY' ? 'var(--accent-amber)' : 'var(--text-dim)',
                      fontSize: 'var(--fs-md)',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Apenas Leads Quentes (HOT)
                  </button>
                </div>
              </div>

              <MessageComposer
                initialData={composerData}
                onChange={(data) => setComposerData(data)}
                showDelays={true}
              />
            </div>

            {/* Right Column: Preview */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-2)' }}>
              <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Prévia da Conversa Privada
              </span>
              <WhatsAppPreview
                data={composerData}
                senderName="Equipe Oficial"
                groupName="Atendimento VIP"
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)', paddingTop: '10px', borderTop: '1px solid var(--border-subtle)' }}>
            <Button type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={submitting} variant="primary" style={{ display: 'flex' }}>
              <Send size={16} /> {submitting ? 'Iniciando...' : 'Iniciar Disparo Privado'}
            </Button>
          </div>
        </form>
    </Modal>
  );
}
