import React, { useState, useEffect } from 'react';
import type { Launch, LaunchGroup, LaunchParticipant } from '../launchTypes';
import {
  fetchLaunchGroups,
  syncGroups,
  updateGroup,
  removeGroup,
  fetchGroupParticipants,
  fetchGroupQueue,
  type GroupQueueItem,
} from '../launchApi';
import { CreateGroupsModal } from '../modals/CreateGroupsModal';
import { useCapabilities } from '../../../auth';
import { LinkGroupModal } from '../modals/LinkGroupModal';
import {
  Plus,
  Link2,
  RefreshCw,
  Users,
  Copy,
  ExternalLink,
  Check,
  ChevronDown,
  ChevronUp,
  Trash2,
  ToggleLeft,
  ToggleRight,
  ShieldAlert,
} from 'lucide-react';
import { toast } from '../../ui/Toast';
import { confirmDialog } from '../../ui/ConfirmDialog';
import { Button } from '../../ui/Button';

interface GroupsTabProps {
  launch: Launch;
  onRefreshStats?: () => void;
}

export function GroupsTab({ launch, onRefreshStats }: GroupsTabProps) {
  const { canManage } = useCapabilities();
  const [groups, setGroups] = useState<LaunchGroup[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false);
  const [isLinkOpen, setIsLinkOpen] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [queue, setQueue] = useState<GroupQueueItem[]>([]);

  // Group participants drawer/expansion state
  const [expandedGroupId, setExpandedGroupId] = useState<string | null>(null);
  const [participants, setParticipants] = useState<LaunchParticipant[]>([]);
  const [loadingParticipants, setLoadingParticipants] = useState<boolean>(false);

  const loadGroups = async () => {
    try {
      setLoading(true);
      const [data, q] = await Promise.all([fetchLaunchGroups(launch.id), fetchGroupQueue(launch.id)]);
      setGroups(data);
      setQueue(q);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadGroups();
  }, [launch.id]);

  const handleSync = async () => {
    try {
      setSyncing(true);
      const updated = await syncGroups(launch.id);
      setGroups(updated);
      if (onRefreshStats) onRefreshStats();
    } catch (e: any) {
      toast.error(e.message || 'Erro ao sincronizar grupos');
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleStatus = async (group: LaunchGroup) => {
    try {
      const nextStatus = group.status === 'RECEIVING' ? 'PAUSED' : 'RECEIVING';
      const updated = await updateGroup(launch.id, group.id, { status: nextStatus });
      setGroups((prev) => prev.map((g) => (g.id === group.id ? updated : g)));
    } catch (e: any) {
      toast.error(e.message || 'Erro ao atualizar status');
    }
  };

  const handleRemove = async (group: LaunchGroup) => {
    if (await confirmDialog({ title: 'Desvincular grupo?', message: `Desvincular o grupo "${group.name}" deste lançamento? O grupo continuará existindo no WhatsApp.`, confirmLabel: 'Desvincular', tone: 'danger' })) {
      try {
        await removeGroup(launch.id, group.id);
        setGroups((prev) => prev.filter((g) => g.id !== group.id));
        if (expandedGroupId === group.id) setExpandedGroupId(null);
      } catch (e: any) {
        toast.error(e.message || 'Erro ao desvincular grupo');
      }
    }
  };

  const handleCopyInvite = (group: LaunchGroup) => {
    if (!group.inviteUrl) return;
    navigator.clipboard.writeText(group.inviteUrl);
    setCopiedId(group.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleToggleExpand = async (groupId: string) => {
    if (expandedGroupId === groupId) {
      setExpandedGroupId(null);
      setParticipants([]);
    } else {
      setExpandedGroupId(groupId);
      setLoadingParticipants(true);
      try {
        const parts = await fetchGroupParticipants(launch.id, groupId);
        setParticipants(parts);
      } catch (e) {
        console.error(e);
      } finally {
        setLoadingParticipants(false);
      }
    }
  };

  const totalMembers = groups.reduce((acc, g) => acc + g.memberCount, 0);
  const totalCapacity = groups.reduce((acc, g) => acc + g.maxMembers, 0);
  const receivingCount = groups.filter((g) => g.status === 'RECEIVING').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {/* Action Header */}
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Grupos Vinculados</div>
            <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--white)' }}>
              {groups.length} <span style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', fontWeight: 500 }}>({receivingCount} recebendo)</span>
            </div>
          </div>
          <div style={{ height: '32px', width: '1px', background: 'var(--border-subtle)' }} />
          <div>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', textTransform: 'uppercase' }}>Total de Membros</div>
            <div style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--accent-green)' }}>
              {totalMembers.toLocaleString('pt-BR')} <span style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', fontWeight: 500 }}>/ {totalCapacity.toLocaleString('pt-BR')} vagas</span>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
          <Button
            onClick={handleSync}
            disabled={syncing}
            style={{ display: 'flex' }}
          >
            <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />
            {syncing ? 'Sincronizando...' : 'Sincronizar'}
          </Button>
          <Button
            onClick={() => setIsLinkOpen(true)}
            style={{ display: 'flex' }}
          >
            <Link2 size={14} /> Vincular Existente
          </Button>
          <Button
            onClick={() => setIsCreateOpen(true)}
            variant="primary"
            style={{ display: 'flex' }}
          >
            <Plus size={14} /> Criar Grupos em Lote
          </Button>
        </div>
      </div>

      {/* Fila de criação: grupos pedidos que ainda não existem no WhatsApp (com o motivo) */}
      {queue.some((q) => q.status !== 'DONE') && (
        <div className="glass-panel" role="status" style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <strong style={{ fontSize: 'var(--fs-base)' }}>Grupos na fila de criação</strong>
          {queue
            .filter((q) => q.status !== 'DONE')
            .map((q) => (
              <div key={q.id} style={{ fontSize: 'var(--fs-sm)', color: q.status === 'FAILED' ? 'var(--accent-rose)' : 'var(--text-muted)' }}>
                Grupo {q.groupNumber}: {q.status === 'CREATING' ? 'criando no WhatsApp…' : q.status === 'FAILED' ? 'falhou' : 'pendente'}
                {q.error ? ` — ${q.error}` : ''}
              </div>
            ))}
        </div>
      )}

      {/* Groups List / Table */}
      {loading ? (
        <div style={{ padding: 'var(--space-8) 0', textAlign: 'center', color: 'var(--text-muted)' }}>
          Carregando grupos do lançamento...
        </div>
      ) : groups.length === 0 ? (
        <div
          className="glass-panel"
          style={{
            padding: '48px 24px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 'var(--space-3)',
          }}
        >
          <Users size={36} color="var(--text-dim)" />
          <h4 style={{ fontSize: 'var(--fs-xl)', fontWeight: 700 }}>Nenhum grupo vinculado</h4>
          <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', maxWidth: '400px' }}>
            Crie grupos novos em lote ou vincule grupos já existentes do WhatsApp conectados na sua instância.
          </p>
          <div style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-2)' }}>
            <Button onClick={() => setIsCreateOpen(true)} variant="primary">
              <Plus size={14} /> Criar Grupos
            </Button>
            <Button onClick={() => setIsLinkOpen(true)}>
              <Link2 size={14} /> Vincular Existente
            </Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {groups.map((group, index) => {
            const isExpanded = expandedGroupId === group.id;
            const pct = Math.round((group.memberCount / group.maxMembers) * 100);
            const isReceiving = group.status === 'RECEIVING';

            return (
              <div
                key={group.id}
                className="glass-panel"
                style={{
                  padding: 'var(--space-4) var(--space-5)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 'var(--space-4)',
                  border: isReceiving ? '1px solid rgba(16, 185, 129, 0.2)' : '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                  {/* Left: Position, Name, Status */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                    <div
                      style={{
                        width: '28px',
                        height: '28px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'rgba(255,255,255,0.06)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 'var(--fs-md)',
                        fontWeight: 800,
                        color: 'var(--accent-cyan)',
                      }}
                    >
                      #{index + 1}
                    </div>

                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                        <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 800, color: 'var(--white)' }}>{group.name}</span>
                        <span
                          className={
                            group.status === 'RECEIVING'
                              ? 'badge badge-green'
                              : group.status === 'FULL'
                              ? 'badge badge-purple'
                              : group.status === 'CLOSED'
                              ? 'badge badge-gray'
                              : 'badge badge-amber'
                          }
                          style={{ fontSize: 'var(--fs-xs)' }}
                        >
                          {group.status === 'RECEIVING'
                            ? 'Recebendo'
                            : group.status === 'FULL'
                            ? 'Cheio'
                            : group.status === 'CLOSED'
                            ? 'Fechado'
                            : 'Pausado'}
                        </span>
                      </div>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '2px' }}>
                        JID: <code>{group.jid || (group as any).whatsappGroupId || 'N/A'}</code>
                      </div>
                    </div>
                  </div>

                  {/* Center: Capacity Bar */}
                  <div style={{ minWidth: '200px', flex: 1, maxWidth: '320px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-sm)', marginBottom: 'var(--space-1)' }}>
                      <span style={{ color: 'var(--text-dim)' }}>
                        {(group.memberCount ?? 0).toLocaleString('pt-BR')} / {(group.maxMembers ?? 0).toLocaleString('pt-BR')} membros
                      </span>
                      <strong style={{ color: pct > 90 ? 'var(--accent-rose)' : 'var(--accent-green)' }}>
                        {pct}%
                      </strong>
                    </div>
                    <div style={{ width: '100%', height: '6px', background: 'rgba(255,255,255,0.06)', borderRadius: '3px', overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          background: pct > 90 ? 'var(--accent-rose)' : 'linear-gradient(90deg, #10B981, #06B6D4)',
                          borderRadius: '3px',
                        }}
                      />
                    </div>
                  </div>

                  {/* Right: Actions */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    {group.inviteUrl && (
                      <>
                        <Button
                          onClick={() => handleCopyInvite(group)}
                          title="Copiar link de convite"
                          aria-label={`Copiar link de convite de ${group.name}`}
                          variant="ghost" iconOnly
                          style={{ background: 'rgba(255,255,255,0.05)', color: 'var(--white)' }}
                        >
                          {copiedId === group.id ? <Check size={14} color="var(--accent-green)" /> : <Copy size={14} />}
                        </Button>
                        <a
                          href={group.inviteUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="Abrir no WhatsApp"
                          aria-label={`Abrir ${group.name} no WhatsApp`}
                          className="o-btn o-btn--ghost o-btn--icon"
                          style={{ background: 'rgba(255,255,255,0.05)', color: 'var(--white)' }}
                        >
                          <ExternalLink size={14} />
                        </a>
                      </>
                    )}

                    <Button
                      onClick={() => handleToggleStatus(group)}
                      style={{ display: 'flex' }}
                    >
                      {isReceiving ? (
                        <>
                          <ToggleRight size={14} color="var(--accent-green)" /> Pausar
                        </>
                      ) : (
                        <>
                          <ToggleLeft size={14} color="var(--accent-amber)" /> Ativar
                        </>
                      )}
                    </Button>

                    <Button
                      onClick={() => handleToggleExpand(group.id)}
                      style={{ display: 'flex' }}
                    >
                      <Users size={14} /> Participantes
                      {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </Button>

                    {canManage && <Button
                      onClick={() => handleRemove(group)}
                      title="Desvincular grupo"
                      aria-label={`Desvincular ${group.name}`}
                      variant="ghost" iconOnly
                      style={{ background: 'transparent', color: 'var(--accent-rose)' }}
                    >
                      <Trash2 size={16} />
                    </Button>}
                  </div>
                </div>

                {/* Expanded Participants Drawer */}
                {isExpanded && (
                  <div
                    style={{
                      background: 'rgba(0,0,0,0.3)',
                      borderRadius: 'var(--radius-md)',
                      padding: 'var(--space-4)',
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 'var(--space-3)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 'var(--fs-md)', fontWeight: 700, color: 'var(--white)' }}>
                        Participantes do Grupo ({participants.length})
                      </span>
                    </div>

                    {loadingParticipants ? (
                      <div style={{ padding: 'var(--space-4) 0', textAlign: 'center', fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>
                        Carregando participantes...
                      </div>
                    ) : participants.length === 0 ? (
                      <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)', textAlign: 'center', padding: '10px 0' }}>
                        Nenhum participante registrado ainda neste grupo.
                      </div>
                    ) : (
                      <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', fontSize: 'var(--fs-sm)', borderCollapse: 'collapse' }}>
<caption className="sr-only">Participantes do grupo</caption>
                          <thead>
                            <tr style={{ borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', textAlign: 'left' }}>
                              <th scope="col" style={{ padding: '6px 8px' }}>Telefone</th>
                              <th scope="col" style={{ padding: '6px 8px' }}>Nome</th>
                              <th scope="col" style={{ padding: '6px 8px' }}>Status</th>
                              <th scope="col" style={{ padding: '6px 8px' }}>Score</th>
                              <th scope="col" style={{ padding: '6px 8px' }}>Entrada</th>
                            </tr>
                          </thead>
                          <tbody>
                            {participants.map((p) => (
                              <tr key={p.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                                <td style={{ padding: 'var(--space-2)', fontWeight: 600, color: 'var(--white)' }}>{p.phone}</td>
                                <td style={{ padding: 'var(--space-2)', color: 'var(--text-muted)' }}>{p.name || '—'}</td>
                                <td style={{ padding: 'var(--space-2)' }}>
                                  <span className={p.status === 'ACTIVE' ? 'badge badge-green' : 'badge badge-rose'} style={{ fontSize: 'var(--fs-xs)' }}>
                                    {p.status === 'ACTIVE' ? 'Ativo' : 'Saiu'}
                                  </span>
                                </td>
                                <td style={{ padding: 'var(--space-2)', color: 'var(--accent-cyan)' }}>{p.engagementScore} pts</td>
                                <td style={{ padding: 'var(--space-2)', color: 'var(--text-dim)' }}>
                                  {new Date(p.joinedAt).toLocaleDateString('pt-BR')}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Modals */}
      <CreateGroupsModal
        launch={launch}
        currentGroupCount={groups.length}
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onSuccess={() => {
          loadGroups();
          if (onRefreshStats) onRefreshStats();
        }}
      />

      <LinkGroupModal
        launch={launch}
        isOpen={isLinkOpen}
        onClose={() => setIsLinkOpen(false)}
        onSuccess={() => {
          loadGroups();
          if (onRefreshStats) onRefreshStats();
        }}
      />
    </div>
  );
}
