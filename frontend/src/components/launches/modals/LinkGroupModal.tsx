import React, { useState, useEffect } from 'react';
import { Modal } from '../../organic/ui/Modal';
import type { Launch } from '../launchTypes';
import { linkExistingGroup, fetchLinkableGroups } from '../launchApi';
import { Link2, Plus, MessageSquare } from 'lucide-react';
import { toast } from '../../ui/Toast';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';

interface LinkGroupModalProps {
  launch: Launch;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export function LinkGroupModal({ launch, isOpen, onClose, onSuccess }: LinkGroupModalProps) {
  const [availableGroups, setAvailableGroups] = useState<any[]>([]);
  const [loadingAvailable, setLoadingAvailable] = useState<boolean>(true);
  const [selectedJid, setSelectedJid] = useState<string>('');
  const [manualName, setManualName] = useState<string>('');
  const [manualInviteUrl, setManualInviteUrl] = useState<string>('');
  const [isManual, setIsManual] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [linkableReason, setLinkableReason] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setLoadingAvailable(true);
      fetchLinkableGroups(launch.id)
        .then(({ groups, reason }) => {
          setLinkableReason(reason);
          setAvailableGroups(groups);
          if (groups.length > 0) {
            setSelectedJid(groups[0].jid);
            setManualName(groups[0].name);
            setManualInviteUrl('');
          } else {
            setIsManual(true);
          }
        })
        .finally(() => setLoadingAvailable(false));
    }
  }, [isOpen, launch.id]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSubmitting(true);
      let jid = selectedJid;
      let name = manualName;
      let inviteUrl = manualInviteUrl;

      if (!isManual) {
        const found = availableGroups.find((g) => g.jid === selectedJid);
        if (found) {
          name = found.name;
        }
      }

      if (!jid || !name) {
        toast('Por favor informe o JID e nome do grupo');
        return;
      }

      await linkExistingGroup(launch.id, { jid, name, inviteUrl });
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao vincular grupo');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={isOpen} onClose={onClose} title="Vincular Grupo do WhatsApp" size="md">
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          {/* Mode Switcher */}
          <div style={{ display: 'flex', gap: 'var(--space-2)', background: 'rgba(255,255,255,0.04)', padding: 'var(--space-1)', borderRadius: 'var(--radius-md)' }}>
            <button
              type="button"
              onClick={() => setIsManual(false)}
              style={{
                flex: 1,
                padding: '6px',
                borderRadius: 'var(--radius-sm)',
                background: !isManual ? 'rgba(6, 182, 212, 0.2)' : 'transparent',
                border: !isManual ? '1px solid var(--accent-cyan)' : 'none',
                color: !isManual ? 'var(--accent-cyan)' : 'var(--text-dim)',
                fontSize: 'var(--fs-md)',
                cursor: 'pointer',
              }}
            >
              Grupos da Instância ({availableGroups.length})
            </button>
            <button
              type="button"
              onClick={() => setIsManual(true)}
              style={{
                flex: 1,
                padding: '6px',
                borderRadius: 'var(--radius-sm)',
                background: isManual ? 'rgba(6, 182, 212, 0.2)' : 'transparent',
                border: isManual ? '1px solid var(--accent-cyan)' : 'none',
                color: isManual ? 'var(--accent-cyan)' : 'var(--text-dim)',
                fontSize: 'var(--fs-md)',
                cursor: 'pointer',
              }}
            >
              Inserir Manualmente
            </button>
          </div>
          {linkableReason && (
            <p role="status" style={{ fontSize: 'var(--fs-sm)', color: 'var(--accent-amber)', margin: 0 }}>
              {linkableReason}
            </p>
          )}

          {!isManual ? (
            <div>
              <label style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', marginBottom: '6px', display: 'block' }}>
                Selecione o Grupo Detectado
              </label>
              {loadingAvailable ? (
                <div style={{ padding: 'var(--space-5) 0', textAlign: 'center', color: 'var(--text-dim)', fontSize: 'var(--fs-md)' }}>
                  Buscando grupos do WhatsApp...
                </div>
              ) : availableGroups.length === 0 ? (
                <div style={{ padding: 'var(--space-4)', background: 'rgba(255,255,255,0.02)', borderRadius: 'var(--radius-md)', textAlign: 'center', color: 'var(--text-dim)', fontSize: 'var(--fs-md)' }}>
                  Nenhum grupo não vinculado detectado na instância. Alterne para &quot;Inserir Manualmente&quot;.
                </div>
              ) : (
                <select
                  className="gfb-input"
                  value={selectedJid}
                  onChange={(e) => {
                    setSelectedJid(e.target.value);
                    const found = availableGroups.find((g) => g.jid === e.target.value);
                    if (found) {
                      setManualName(found.name);
                      setManualInviteUrl(found.inviteUrl || '');
                    }
                  }}
                >
                  {availableGroups.map((g) => (
                    <option key={g.jid} value={g.jid}>
                      {g.name} ({g.memberCount} membros)
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <>
              <Field label="Nome do Grupo">
                <input id="linkgroupm-1"
                  type="text"
                  className="gfb-input"
                  placeholder="Ex: Grupo VIP - Turma Outubro"
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  required
                />
              </Field>

              <Field label="JID / ID do Grupo">
                <input id="linkgroupm-2"
                  type="text"
                  className="gfb-input"
                  placeholder="1203630...@g.us"
                  value={selectedJid}
                  onChange={(e) => setSelectedJid(e.target.value)}
                  required
                />
              </Field>

              <Field label="Link de Convite do WhatsApp (Opcional)">
                <input id="linkgroupm-3"
                  type="url"
                  className="gfb-input"
                  placeholder="https://chat.whatsapp.com/..."
                  value={manualInviteUrl}
                  onChange={(e) => setManualInviteUrl(e.target.value)}
                />
              </Field>
            </>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)', marginTop: 'var(--space-2)' }}>
            <Button type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={submitting} variant="primary" style={{ display: 'flex' }}>
              <Link2 size={16} /> {submitting ? 'Vinculando...' : 'Vincular ao Lançamento'}
            </Button>
          </div>
        </form>
    </Modal>
  );
}
