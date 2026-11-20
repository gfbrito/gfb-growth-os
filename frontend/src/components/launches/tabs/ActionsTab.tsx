import React, { useState, useEffect } from 'react';
import type { Launch, LaunchGroup, LaunchScheduledGroupAction } from '../launchTypes';
import { sendStatusLabel } from '../shared/sendStatus';
import { fetchLaunchActions, cancelLaunchAction, fetchLaunchGroups } from '../launchApi';
import { ScheduleActionModal } from '../modals/ScheduleActionModal';
import {
  Calendar,
  Plus,
  Lock,
  Unlock,
  Type,
  FileText,
  Image as ImageIcon,
  CheckCircle2,
  Clock,
  XCircle,
  Trash2,
} from 'lucide-react';
import { toast } from '../../ui/Toast';
import { confirmDialog } from '../../ui/ConfirmDialog';
import { Button } from '../../ui/Button';

interface ActionsTabProps {
  launch: Launch;
}

export function ActionsTab({ launch }: ActionsTabProps) {
  const [actions, setActions] = useState<LaunchScheduledGroupAction[]>([]);
  const [groups, setGroups] = useState<LaunchGroup[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);

  const loadData = async () => {
    try {
      setLoading(true);
      const [act, grp] = await Promise.all([
        fetchLaunchActions(launch.id),
        fetchLaunchGroups(launch.id),
      ]);
      setActions(act);
      setGroups(grp);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [launch.id]);

  const handleCancel = async (actionId: string) => {
    if (await confirmDialog({ title: 'Cancelar agendamento?', message: 'Deseja realmente cancelar este agendamento?', confirmLabel: 'Cancelar agendamento', cancelLabel: 'Manter', tone: 'danger' })) {
      try {
        await cancelLaunchAction(launch.id, actionId);
        loadData();
      } catch (e: any) {
        toast.error(e.message || 'Erro ao cancelar ação');
      }
    }
  };

  const getActionIcon = (type: LaunchScheduledGroupAction['type']) => {
    switch (type) {
      case 'LOCK_MESSAGES':
        return <Lock size={16} color="var(--accent-rose)" />;
      case 'UNLOCK_MESSAGES':
        return <Unlock size={16} color="var(--accent-green)" />;
      case 'CHANGE_NAME':
        return <Type size={16} color="var(--accent-cyan)" />;
      case 'CHANGE_DESCRIPTION':
        return <FileText size={16} color="var(--accent-amber)" />;
      case 'CHANGE_PHOTO':
        return <ImageIcon size={16} color="var(--accent-purple)" />;
    }
  };

  const getActionLabel = (type: LaunchScheduledGroupAction['type']) => {
    switch (type) {
      case 'LOCK_MESSAGES':
        return 'Silenciar Grupos (Apenas Admins)';
      case 'UNLOCK_MESSAGES':
        return 'Liberar Conversas (Todos)';
      case 'CHANGE_NAME':
        return 'Alterar Nome dos Grupos';
      case 'CHANGE_DESCRIPTION':
        return 'Atualizar Descrição';
      case 'CHANGE_PHOTO':
        return 'Atualizar Foto de Perfil';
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
          <h3 style={{ fontSize: 'var(--fs-xl)', fontWeight: 800, color: 'var(--white)' }}>Ações Agendadas nos Grupos</h3>
          <p style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)' }}>
            Automações sincronizadas: abrir/fechar grupos, alterar links ou descrições no momento exato do lançamento.
          </p>
        </div>

        <Button
          onClick={() => setIsModalOpen(true)}
          variant="primary"
          style={{ display: 'flex' }}
        >
          <Plus size={16} /> Agendar Ação em Massa
        </Button>
      </div>

      {/* Actions List */}
      {loading ? (
        <div style={{ padding: 'var(--space-8) 0', textAlign: 'center', color: 'var(--text-muted)' }}>
          Carregando histórico de ações...
        </div>
      ) : actions.length === 0 ? (
        <div className="glass-panel" style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--text-muted)' }}>
          Nenhuma ação agendada para os grupos deste lançamento.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {actions.map((act) => {
            const isScheduled = act.status === 'SCHEDULED';
            const st = sendStatusLabel(act.status);

            return (
              <div
                key={act.id}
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
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: 'var(--radius-md)',
                      background: 'rgba(255,255,255,0.05)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {getActionIcon(act.type)}
                  </div>

                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                      <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--white)' }}>
                        {getActionLabel(act.type)}
                      </span>
                      <span className={st.className} style={{ fontSize: 'var(--fs-xs)' }}>
                        {st.label}
                      </span>
                    </div>

                    <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', marginTop: '3px' }}>
                      {act.applyToAllGroups
                        ? `Aplicado a todos os grupos (${groups.length})`
                        : `Aplicado a ${(act.selectedGroupIds || []).length} grupo(s)`}
                      {act.applyToFuture && ' · novos grupos: ainda não aplicado automaticamente'}
                    </div>
                    {act.statusReason && (
                      <div style={{ fontSize: 'var(--fs-xs)', color: act.status === 'EXECUTED' ? 'var(--text-dim)' : 'var(--accent-rose)', marginTop: '2px' }}>
                        {act.statusReason}
                      </div>
                    )}

                    {act.payload && (
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-cyan)', marginTop: '2px' }}>
                        Parâmetro: <code>{act.payload}</code>
                      </div>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--white)', fontWeight: 600 }}>
                      {new Date(act.scheduledAt).toLocaleDateString('pt-BR')}{' '}
                      {new Date(act.scheduledAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                    </div>
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                      {act.executedAt ? `Aplicada em ${new Date(act.executedAt).toLocaleString('pt-BR')}` : 'Horário programado'}
                    </div>
                  </div>

                  {isScheduled && (
                    <Button
                      onClick={() => handleCancel(act.id)}
                      variant="ghost" iconOnly
                      title="Cancelar agendamento"
                      aria-label="Cancelar agendamento"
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
      <ScheduleActionModal
        launch={launch}
        groups={groups}
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadData}
      />
    </div>
  );
}
