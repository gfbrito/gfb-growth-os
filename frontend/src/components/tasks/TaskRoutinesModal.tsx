import React, { useState, useEffect } from 'react';
import {
  X,
  Layers,
  Users,
  Plus,
  Trash2,
  Edit2,
  Check,
  Calendar,
  AlertCircle,
  Clock,
  Sparkles,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import {
  type TaskRoutine,
  type TaskRoutineTemplate,
  type TaskArea,
  type TaskPriority,
  type TaskRecurrenceFrequency,
  type AssignableUser,
  AREA_CONFIG,
  PRIORITY_CONFIG,
} from './taskTypes';
import {
  fetchTaskRoutines,
  createTaskRoutine,
  updateTaskRoutine,
  deleteTaskRoutine,
  fetchClientRoutines,
  setClientRoutine,
  fetchAgencyRoutines,
  setAgencyRoutine,
  fetchAssignableUsers,
} from './taskApi';
import { toast } from '../ui/Toast';
import { confirmDialog } from '../ui/ConfirmDialog';

/** Valor do seletor de destino que representa a própria agência (rotinas internas). */
const AGENCY_TARGET = '__agency__';

/** O backend não aceita kind nos modelos: remove antes de enviar (inclusive de modelos antigos). */
function sanitizeTemplates(templates: TaskRoutineTemplate[], checklistDrafts: Record<string, string>): TaskRoutineTemplate[] {
  return templates.map((tpl) => {
    const { kind: _kind, ...rest } = tpl;
    const raw = checklistDrafts[tpl.id];
    const defaultChecklists =
      raw !== undefined
        ? raw
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
        : tpl.defaultChecklists || [];
    return { ...rest, descriptionMarkdown: tpl.descriptionMarkdown || '', defaultChecklists };
  });
}

interface TaskRoutinesModalProps {
  isOpen: boolean;
  onClose: () => void;
  clients: Array<{ id: string; name: string }>;
  currentClientId?: string | null;
  /** Escopo da agência: permite ativar rotinas para a própria agência (tarefas internas). */
  allowAgencyTarget?: boolean;
  viewerRole?: string;
  onRoutinesChanged?: () => void;
}

export function TaskRoutinesModal({
  isOpen,
  onClose,
  clients,
  currentClientId,
  allowAgencyTarget = false,
  viewerRole = 'MASTER_AGENCY',
  onRoutinesChanged,
}: TaskRoutinesModalProps) {
  const [activeTab, setActiveTab] = useState<'routines' | 'client_activation'>('routines');
  const [routines, setRoutines] = useState<TaskRoutine[]>([]);
  const [loading, setLoading] = useState(false);
  const [assignableUsers, setAssignableUsers] = useState<AssignableUser[]>([]);

  // Selected client for activation tab
  const [selectedClientId, setSelectedClientId] = useState<string>(
    currentClientId || (allowAgencyTarget ? AGENCY_TARGET : clients[0]?.id || '')
  );
  const [clientSubscriptions, setClientSubscriptions] = useState<any[]>([]);
  const [subscriptionsLoading, setSubscriptionsLoading] = useState(false);
  const [subscriptionsError, setSubscriptionsError] = useState<string | null>(null);
  // Responsável escolhido para ativar cada rotina (routineId -> userId; '' = sem responsável)
  const [activationAssignee, setActivationAssignee] = useState<Record<string, string>>({});
  const [togglingRoutineId, setTogglingRoutineId] = useState<string | null>(null);
  // Texto bruto do checklist de cada modelo (um item por linha), convertido só ao salvar
  const [checklistDrafts, setChecklistDrafts] = useState<Record<string, string>>({});

  // Routine editor modal
  const [isEditingRoutine, setIsEditingRoutine] = useState(false);
  const [routineFormId, setRoutineFormId] = useState<string | null>(null);
  const [routineFormName, setRoutineFormName] = useState('');
  const [routineFormDesc, setRoutineFormDesc] = useState('');
  const [routineTemplates, setRoutineTemplates] = useState<TaskRoutineTemplate[]>([]);

  // Feedback banner
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      loadRoutines();
      fetchAssignableUsers(viewerRole)
        .then((res) => setAssignableUsers(res.users))
        .catch(console.error);
    }
  }, [isOpen, viewerRole]);

  // Ao abrir, sincroniza o destino com o cliente atual (ou o primeiro disponível)
  useEffect(() => {
    if (!isOpen) return;
    setSelectedClientId((prev) => {
      if (currentClientId) return currentClientId;
      if (prev === AGENCY_TARGET && allowAgencyTarget) return prev;
      if (prev && clients.some((c) => c.id === prev)) return prev;
      return allowAgencyTarget ? AGENCY_TARGET : clients[0]?.id || '';
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, currentClientId, allowAgencyTarget, clients.length]);

  useEffect(() => {
    if (isOpen && activeTab === 'client_activation' && selectedClientId) {
      loadClientSubscriptions(selectedClientId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, activeTab, selectedClientId]);

  const loadRoutines = async () => {
    setLoading(true);
    try {
      const res = await fetchTaskRoutines(viewerRole);
      setRoutines(res.routines || []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const loadClientSubscriptions = async (targetId: string) => {
    setSubscriptionsLoading(true);
    setSubscriptionsError(null);
    try {
      const res =
        targetId === AGENCY_TARGET
          ? await fetchAgencyRoutines(viewerRole)
          : await fetchClientRoutines(targetId, viewerRole);
      setClientSubscriptions(res.subscriptions || []);
    } catch (err: any) {
      console.error(err);
      setClientSubscriptions([]);
      setSubscriptionsError(err?.message || 'Erro ao carregar as rotinas ativas.');
    } finally {
      setSubscriptionsLoading(false);
    }
  };

  if (!isOpen) return null;

  // Open Routine Editor
  const handleOpenNewRoutine = () => {
    setRoutineFormId(null);
    setRoutineFormName('');
    setRoutineFormDesc('');
    setRoutineTemplates([
      {
        id: `tpl_${Date.now()}`,
        title: '',
        descriptionMarkdown: '',
        area: 'META_ADS',
        priority: 'NORMAL',
        visibility: 'INTERNAL',
        frequency: 'WEEKLY',
        weekday: 1, // Segunda
        defaultChecklists: ['Verificar métricas do dia anterior'],
      },
    ]);
    setChecklistDrafts({});
    setIsEditingRoutine(true);
  };

  const handleEditRoutine = (rtn: TaskRoutine) => {
    setRoutineFormId(rtn.id);
    setRoutineFormName(rtn.name);
    setRoutineFormDesc(rtn.description || '');
    // Garante id em cada modelo (o rascunho do checklist é indexado por id)
    setRoutineTemplates((rtn.templates || []).map((t, i) => (t.id ? t : { ...t, id: `tpl_${Date.now()}_${i}` })));
    setChecklistDrafts({});
    setIsEditingRoutine(true);
  };

  const handleDeleteRoutine = async (rtnId: string) => {
    if (!(await confirmDialog({ title: 'Excluir rotina?', message: 'Deseja excluir esta rotina padrão?', confirmLabel: 'Excluir', tone: 'danger' }))) return;
    try {
      await deleteTaskRoutine(rtnId, viewerRole);
      await loadRoutines();
      if (onRoutinesChanged) onRoutinesChanged();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao excluir rotina');
    }
  };

  const handleSaveRoutine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!routineFormName.trim()) {
      toast('Nome da rotina é obrigatório');
      return;
    }
    if (routineTemplates.length === 0) {
      toast('A rotina precisa ter ao menos uma tarefa-modelo.');
      return;
    }
    for (const tpl of routineTemplates) {
      if (!tpl.title.trim()) {
        toast('Todas as tarefas-modelo devem ter um título.');
        return;
      }
    }

    const templates = sanitizeTemplates(routineTemplates, checklistDrafts);
    try {
      if (routineFormId) {
        await updateTaskRoutine(
          routineFormId,
          {
            name: routineFormName.trim(),
            description: routineFormDesc.trim(),
            templates,
          },
          viewerRole
        );
      } else {
        await createTaskRoutine(
          {
            name: routineFormName.trim(),
            description: routineFormDesc.trim(),
            templates,
          },
          viewerRole
        );
      }
      setIsEditingRoutine(false);
      await loadRoutines();
      if (onRoutinesChanged) onRoutinesChanged();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao salvar rotina');
    }
  };

  // Add template item in editor
  const handleAddTemplate = () => {
    setRoutineTemplates((prev) => [
      ...prev,
      {
        id: `tpl_${Date.now()}`,
        title: '',
        descriptionMarkdown: '',
        area: 'META_ADS',
        priority: 'NORMAL',
        visibility: 'INTERNAL',
        frequency: 'WEEKLY',
        weekday: 5, // Sexta
        defaultChecklists: [],
      },
    ]);
  };

  const handleUpdateTemplate = (index: number, updates: Partial<TaskRoutineTemplate>) => {
    setRoutineTemplates((prev) => {
      const copy = [...prev];
      copy[index] = { ...copy[index], ...updates };
      return copy;
    });
  };

  const handleRemoveTemplate = (index: number) => {
    setRoutineTemplates((prev) => prev.filter((_, i) => i !== index));
  };

  // Liga/desliga rotina para o cliente selecionado (ou para a agência)
  const handleToggleClientRoutine = async (routineId: string, currentEnabled: boolean) => {
    if (!selectedClientId) return;
    const newEnabled = !currentEnabled;
    if (!newEnabled) {
      const ok = await confirmDialog({
        title: 'Desligar esta rotina?',
        message: 'As séries serão encerradas e as ocorrências ainda não iniciadas (A Fazer) serão removidas.',
        confirmLabel: 'Desligar',
        tone: 'danger',
      });
      if (!ok) return;
    }
    const assigneeToUse = newEnabled ? activationAssignee[routineId] || '' : '';

    try {
      setTogglingRoutineId(routineId);
      const payload = { enabled: newEnabled, assignedUserId: assigneeToUse || undefined };
      const res =
        selectedClientId === AGENCY_TARGET
          ? await setAgencyRoutine(routineId, payload, viewerRole)
          : await setClientRoutine(selectedClientId, routineId, payload, viewerRole);

      let msg = res.enabled ? 'Rotina ativada com sucesso!' : 'Rotina desativada.';
      if (res.enabled && typeof res.createdCount === 'number') {
        msg =
          res.createdCount > 0
            ? `Rotina ativada: ${res.createdCount} tarefa(s) criada(s).`
            : 'Rotina já estava ativa — nenhuma tarefa nova criada.';
      }
      setBannerMessage(msg);
      setTimeout(() => setBannerMessage(null), 4000);
      await loadClientSubscriptions(selectedClientId);
      if (onRoutinesChanged) onRoutinesChanged();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao atualizar rotina');
    } finally {
      setTogglingRoutineId(null);
    }
  };

  const weekdays = [
    { val: 0, label: 'Domingo' },
    { val: 1, label: 'Segunda-feira' },
    { val: 2, label: 'Terça-feira' },
    { val: 3, label: 'Quarta-feira' },
    { val: 4, label: 'Quinta-feira' },
    { val: 5, label: 'Sexta-feira' },
    { val: 6, label: 'Sábado' },
  ];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(0, 0, 0, 0.75)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '860px',
          maxHeight: '90vh',
          background: '#0B0F19',
          border: '1px solid rgba(255, 255, 255, 0.1)',
          borderRadius: '16px',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.6)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '18px 24px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            background: 'rgba(255, 255, 255, 0.02)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '10px',
                background: 'rgba(56, 189, 248, 0.15)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent-blue)',
              }}
            >
              <Layers size={20} />
            </div>
            <div>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 800, color: '#fff', margin: 0 }}>
                Rotinas por Serviço
              </h2>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                Pacotes de tarefas recorrentes padronizadas para clientes
              </div>
            </div>
          </div>

          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              padding: '6px',
              borderRadius: '8px',
            }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Banner Alert */}
        {bannerMessage && (
          <div
            style={{
              background: 'rgba(16, 185, 129, 0.15)',
              borderBottom: '1px solid rgba(16, 185, 129, 0.3)',
              padding: '10px 24px',
              color: '#34D399',
              fontSize: '0.82rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <Check size={16} />
            <span>{bannerMessage}</span>
          </div>
        )}

        {/* Tab Navigation */}
        <div
          style={{
            display: 'flex',
            gap: '8px',
            padding: '12px 24px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
            background: 'rgba(0, 0, 0, 0.2)',
          }}
        >
          <button
            onClick={() => setActiveTab('routines')}
            className={`btn ${activeTab === 'routines' ? 'btn-primary' : 'btn-secondary'}`}
            style={{
              fontSize: '0.82rem',
              padding: '8px 16px',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <Layers size={14} />
            <span>Modelos de Rotinas</span>
          </button>

          <button
            onClick={() => setActiveTab('client_activation')}
            className={`btn ${activeTab === 'client_activation' ? 'btn-primary' : 'btn-secondary'}`}
            style={{
              fontSize: '0.82rem',
              padding: '8px 16px',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <Users size={14} />
            <span>Ativação por Cliente</span>
          </button>
        </div>

        {/* Content Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
          {activeTab === 'routines' && (
            <div>
              {!isEditingRoutine ? (
                <>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: '16px',
                    }}
                  >
                    <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                      Rotinas configuradas na agência ({routines.length}):
                    </div>
                    <button
                      onClick={handleOpenNewRoutine}
                      className="btn btn-primary"
                      style={{
                        fontSize: '0.82rem',
                        padding: '8px 14px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      <Plus size={15} />
                      <span>Nova Rotina</span>
                    </button>
                  </div>

                  {loading ? (
                    <div style={{ padding: '30px', textAlign: 'center', color: 'var(--text-dim)' }}>
                      Carregando rotinas...
                    </div>
                  ) : routines.length === 0 ? (
                    <div
                      style={{
                        padding: '40px',
                        textAlign: 'center',
                        background: 'rgba(255, 255, 255, 0.02)',
                        borderRadius: '12px',
                        border: '1px dashed rgba(255, 255, 255, 0.1)',
                      }}
                    >
                      <Layers size={32} color="var(--text-dim)" style={{ marginBottom: '10px' }} />
                      <div style={{ color: '#fff', fontWeight: 600 }}>Nenhuma rotina cadastrada</div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginTop: '4px' }}>
                        Crie pacotes de tarefas padrão para facilitar a ativação em novos clientes.
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                      {routines.map((rtn) => (
                        <div
                          key={rtn.id}
                          style={{
                            background: 'rgba(255, 255, 255, 0.03)',
                            border: '1px solid rgba(255, 255, 255, 0.08)',
                            borderRadius: '12px',
                            padding: '18px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '12px',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                            <div>
                              <div style={{ fontSize: '1rem', fontWeight: 700, color: '#fff' }}>
                                {rtn.name}
                              </div>
                              {rtn.description && (
                                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                                  {rtn.description}
                                </div>
                              )}
                            </div>

                            <div style={{ display: 'flex', gap: '8px' }}>
                              <button
                                onClick={() => handleEditRoutine(rtn)}
                                className="btn btn-secondary"
                                style={{ padding: '6px 10px', fontSize: '0.76rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                              >
                                <Edit2 size={13} />
                                <span>Editar</span>
                              </button>
                              <button
                                onClick={() => handleDeleteRoutine(rtn.id)}
                                className="btn btn-secondary"
                                style={{
                                  padding: '6px 10px',
                                  fontSize: '0.76rem',
                                  color: '#F43F5E',
                                  borderColor: 'rgba(244, 63, 94, 0.3)',
                                }}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>

                          {/* Templates list */}
                          <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.06)', paddingTop: '10px' }}>
                            <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-dim)', marginBottom: '8px' }}>
                              Tarefas-modelo incluídas ({rtn.templates?.length || 0}):
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                              {rtn.templates?.map((tpl) => {
                                const areaInfo = AREA_CONFIG[tpl.area];
                                const prioInfo = PRIORITY_CONFIG[tpl.priority];
                                const scheduleText =
                                  tpl.frequency === 'WEEKLY'
                                    ? `Semanal (${weekdays.find((w) => w.val === tpl.weekday)?.label || 'Segunda'})`
                                    : tpl.frequency === 'BIWEEKLY'
                                    ? `A cada 15 dias (${weekdays.find((w) => w.val === tpl.weekday)?.label || 'Sexta'})`
                                    : `Mensal (Dia ${tpl.dayOfMonth || 1})`;

                                return (
                                  <div
                                    key={tpl.id}
                                    style={{
                                      background: 'rgba(0, 0, 0, 0.25)',
                                      border: '1px solid rgba(255, 255, 255, 0.05)',
                                      borderRadius: '8px',
                                      padding: '8px 12px',
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      alignItems: 'center',
                                      flexWrap: 'wrap',
                                      gap: '8px',
                                    }}
                                  >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                      <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#fff' }}>
                                        {tpl.title}
                                      </span>
                                      {areaInfo && (
                                        <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                                          {areaInfo.iconEmoji} {areaInfo.label}
                                        </span>
                                      )}
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                      <span
                                        style={{
                                          fontSize: '0.68rem',
                                          color: prioInfo.color,
                                          background: `${prioInfo.color}15`,
                                          padding: '2px 6px',
                                          borderRadius: '4px',
                                          fontWeight: 700,
                                        }}
                                      >
                                        {prioInfo.label}
                                      </span>
                                      <span
                                        style={{
                                          fontSize: '0.7rem',
                                          color: 'var(--accent-blue)',
                                          background: 'rgba(56, 189, 248, 0.1)',
                                          padding: '2px 8px',
                                          borderRadius: '6px',
                                          fontWeight: 600,
                                        }}
                                      >
                                        {scheduleText}
                                      </span>
                                      {tpl.defaultChecklists && tpl.defaultChecklists.length > 0 && (
                                        <span style={{ fontSize: '0.68rem', color: 'var(--text-dim)' }}>
                                          ☑ {tpl.defaultChecklists.length} itens
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                /* Edit Routine Form */
                <form onSubmit={handleSaveRoutine} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ fontSize: '1rem', fontWeight: 800, color: '#fff', margin: 0 }}>
                      {routineFormId ? 'Editar Rotina' : 'Nova Rotina de Serviço'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setIsEditingRoutine(false)}
                      className="btn btn-secondary"
                      style={{ fontSize: '0.78rem', padding: '5px 10px' }}
                    >
                      Voltar à Lista
                    </button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    <div>
                      <label htmlFor="taskroutin-1" style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                        Nome da Rotina *
                      </label>
                      <input id="taskroutin-1"
                        type="text"
                        value={routineFormName}
                        onChange={(e) => setRoutineFormName(e.target.value)}
                        placeholder="Ex: Meta Ads Padrão, SEO Mensal"
                        required
                        style={{
                          width: '100%',
                          background: '#040711',
                          border: '1px solid rgba(255, 255, 255, 0.12)',
                          borderRadius: '8px',
                          padding: '8px 12px',
                          color: '#fff',
                          fontSize: '0.84rem',
                        }}
                      />
                    </div>

                    <div>
                      <label htmlFor="taskroutin-2" style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                        Descrição
                      </label>
                      <input id="taskroutin-2"
                        type="text"
                        value={routineFormDesc}
                        onChange={(e) => setRoutineFormDesc(e.target.value)}
                        placeholder="Ex: Gestão semanal de tráfego pago e relatórios"
                        style={{
                          width: '100%',
                          background: '#040711',
                          border: '1px solid rgba(255, 255, 255, 0.12)',
                          borderRadius: '8px',
                          padding: '8px 12px',
                          color: '#fff',
                          fontSize: '0.84rem',
                        }}
                      />
                    </div>
                  </div>

                  {/* Template Tasks in Routine */}
                  <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.08)', paddingTop: '14px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                      <span style={{ fontSize: '0.85rem', fontWeight: 700, color: '#fff' }}>
                        Tarefas-Modelo da Rotina ({routineTemplates.length})
                      </span>
                      <button
                        type="button"
                        onClick={handleAddTemplate}
                        className="btn btn-secondary"
                        style={{ fontSize: '0.76rem', padding: '5px 10px', display: 'flex', alignItems: 'center', gap: '4px' }}
                      >
                        <Plus size={13} />
                        <span>Adicionar Tarefa-Modelo</span>
                      </button>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      {routineTemplates.map((tpl, idx) => (
                        <div
                          key={tpl.id || idx}
                          style={{
                            background: 'rgba(255, 255, 255, 0.02)',
                            border: '1px solid rgba(255, 255, 255, 0.08)',
                            borderRadius: '10px',
                            padding: '14px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '10px',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--accent-blue)' }}>
                              #{idx + 1} Modelo
                            </span>
                            {routineTemplates.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveTemplate(idx)}
                                style={{ background: 'none', border: 'none', color: '#F43F5E', cursor: 'pointer' }}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: '8px' }}>
                            <div>
                              <label htmlFor="taskroutin-3" style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'block', marginBottom: '3px' }}>
                                Título da Tarefa
                              </label>
                              <input id="taskroutin-3"
                                type="text"
                                value={tpl.title}
                                onChange={(e) => handleUpdateTemplate(idx, { title: e.target.value })}
                                placeholder="Ex: Check diário de campanhas"
                                required
                                style={{
                                  width: '100%',
                                  background: '#040711',
                                  border: '1px solid rgba(255, 255, 255, 0.1)',
                                  borderRadius: '6px',
                                  padding: '6px 10px',
                                  color: '#fff',
                                  fontSize: '0.8rem',
                                }}
                              />
                            </div>

                            <div>
                              <label htmlFor="taskroutin-4" style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'block', marginBottom: '3px' }}>
                                Área
                              </label>
                              <select id="taskroutin-4"
                                value={tpl.area}
                                onChange={(e) => handleUpdateTemplate(idx, { area: e.target.value as TaskArea })}
                                style={{
                                  width: '100%',
                                  background: '#040711',
                                  border: '1px solid rgba(255, 255, 255, 0.1)',
                                  borderRadius: '6px',
                                  padding: '6px 8px',
                                  color: '#fff',
                                  fontSize: '0.8rem',
                                }}
                              >
                                {Object.entries(AREA_CONFIG).map(([k, conf]) => (
                                  <option key={k} value={k}>
                                    {conf.iconEmoji} {conf.label}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div>
                              <label htmlFor="taskroutin-5" style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'block', marginBottom: '3px' }}>
                                Prioridade
                              </label>
                              <select id="taskroutin-5"
                                value={tpl.priority}
                                onChange={(e) => handleUpdateTemplate(idx, { priority: e.target.value as TaskPriority })}
                                style={{
                                  width: '100%',
                                  background: '#040711',
                                  border: '1px solid rgba(255, 255, 255, 0.1)',
                                  borderRadius: '6px',
                                  padding: '6px 8px',
                                  color: '#fff',
                                  fontSize: '0.8rem',
                                }}
                              >
                                {Object.entries(PRIORITY_CONFIG).map(([k, conf]) => (
                                  <option key={k} value={k}>
                                    {conf.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          {/* Recurrence frequency & day */}
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' }}>
                            <div>
                              <label htmlFor="taskroutin-6" style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'block', marginBottom: '3px' }}>
                                Frequência
                              </label>
                              <select id="taskroutin-6"
                                value={tpl.frequency}
                                onChange={(e) =>
                                  handleUpdateTemplate(idx, {
                                    frequency: e.target.value as TaskRecurrenceFrequency,
                                  })
                                }
                                style={{
                                  width: '100%',
                                  background: '#040711',
                                  border: '1px solid rgba(255, 255, 255, 0.1)',
                                  borderRadius: '6px',
                                  padding: '6px 8px',
                                  color: '#fff',
                                  fontSize: '0.8rem',
                                }}
                              >
                                <option value="WEEKLY">Toda semana</option>
                                <option value="BIWEEKLY">A cada 15 dias</option>
                                <option value="MONTHLY">Todo mês</option>
                              </select>
                            </div>

                            {tpl.frequency !== 'MONTHLY' ? (
                              <div>
                                <label htmlFor="taskroutin-7" style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'block', marginBottom: '3px' }}>
                                  Dia da Semana
                                </label>
                                <select id="taskroutin-7"
                                  value={tpl.weekday !== undefined ? tpl.weekday : 1}
                                  onChange={(e) => handleUpdateTemplate(idx, { weekday: Number(e.target.value) })}
                                  style={{
                                    width: '100%',
                                    background: '#040711',
                                    border: '1px solid rgba(255, 255, 255, 0.1)',
                                    borderRadius: '6px',
                                    padding: '6px 8px',
                                    color: '#fff',
                                    fontSize: '0.8rem',
                                  }}
                                >
                                  {weekdays.map((w) => (
                                    <option key={w.val} value={w.val}>
                                      {w.label}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            ) : (
                              <div>
                                <label htmlFor="taskroutin-8" style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'block', marginBottom: '3px' }}>
                                  Dia do Mês (1-31)
                                </label>
                                <input id="taskroutin-8"
                                  type="number"
                                  min={1}
                                  max={31}
                                  value={tpl.dayOfMonth || 1}
                                  onChange={(e) =>
                                    handleUpdateTemplate(idx, { dayOfMonth: Math.max(1, Math.min(31, Number(e.target.value))) })
                                  }
                                  style={{
                                    width: '100%',
                                    background: '#040711',
                                    border: '1px solid rgba(255, 255, 255, 0.1)',
                                    borderRadius: '6px',
                                    padding: '6px 8px',
                                    color: '#fff',
                                    fontSize: '0.8rem',
                                  }}
                                />
                              </div>
                            )}

                            <div>
                              <label htmlFor="taskroutin-9" style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'block', marginBottom: '3px' }}>
                                Visibilidade Padrão
                              </label>
                              <select id="taskroutin-9"
                                value={tpl.visibility}
                                onChange={(e) => handleUpdateTemplate(idx, { visibility: e.target.value as any })}
                                style={{
                                  width: '100%',
                                  background: '#040711',
                                  border: '1px solid rgba(255, 255, 255, 0.1)',
                                  borderRadius: '6px',
                                  padding: '6px 8px',
                                  color: '#fff',
                                  fontSize: '0.8rem',
                                }}
                              >
                                <option value="INTERNAL">🔒 Interna</option>
                                <option value="CLIENT">👥 Visível ao Cliente</option>
                              </select>
                            </div>
                          </div>

                          {/* Descrição (vai para a tarefa gerada) */}
                          <div>
                            <label htmlFor="taskroutin-10" style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'block', marginBottom: '3px' }}>
                              Descrição da Tarefa (Markdown)
                            </label>
                            <textarea id="taskroutin-10"
                              rows={2}
                              value={tpl.descriptionMarkdown || ''}
                              onChange={(e) => handleUpdateTemplate(idx, { descriptionMarkdown: e.target.value })}
                              placeholder="Instruções que aparecerão na tarefa gerada"
                              style={{
                                width: '100%',
                                background: '#040711',
                                border: '1px solid rgba(255, 255, 255, 0.1)',
                                borderRadius: '6px',
                                padding: '6px 10px',
                                color: '#fff',
                                fontSize: '0.78rem',
                                resize: 'vertical',
                              }}
                            />
                          </div>

                          {/* Default checklists: um item por linha */}
                          <div>
                            <label
                              htmlFor={`tpl-checklist-${tpl.id || idx}`}
                              style={{ fontSize: '0.72rem', color: 'var(--text-dim)', display: 'block', marginBottom: '3px' }}
                            >
                              Itens de Checklist Padrão (um por linha)
                            </label>
                            <textarea
                              id={`tpl-checklist-${tpl.id || idx}`}
                              rows={3}
                              value={
                                checklistDrafts[tpl.id] !== undefined
                                  ? checklistDrafts[tpl.id]
                                  : (tpl.defaultChecklists || []).join('\n')
                              }
                              onChange={(e) => {
                                const value = e.target.value;
                                setChecklistDrafts((prev) => ({ ...prev, [tpl.id]: value }));
                              }}
                              placeholder={'Ex:\nVerificar saldo\nAjustar lances\nChecar criativos'}
                              style={{
                                width: '100%',
                                background: '#040711',
                                border: '1px solid rgba(255, 255, 255, 0.1)',
                                borderRadius: '6px',
                                padding: '6px 10px',
                                color: '#fff',
                                fontSize: '0.78rem',
                                resize: 'vertical',
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '10px' }}>
                    <button
                      type="button"
                      onClick={() => setIsEditingRoutine(false)}
                      className="btn btn-secondary"
                      style={{ padding: '8px 16px' }}
                    >
                      Cancelar
                    </button>
                    <button type="submit" className="btn btn-primary" style={{ padding: '8px 20px', fontWeight: 800 }}>
                      Salvar Rotina
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {activeTab === 'client_activation' && (
            <div>
              {/* Client Selection */}
              <div
                style={{
                  background: 'rgba(255, 255, 255, 0.03)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: '12px',
                  padding: '16px',
                  marginBottom: '20px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '14px',
                }}
              >
                <div style={{ flex: 1 }}>
                  <label
                    htmlFor="routine-target-select"
                    style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '6px' }}
                  >
                    {allowAgencyTarget ? 'Selecione a Agência ou um Cliente:' : 'Selecione o Cliente para Gerenciar Rotinas:'}
                  </label>
                  <select
                    id="routine-target-select"
                    value={selectedClientId}
                    onChange={(e) => setSelectedClientId(e.target.value)}
                    style={{
                      width: '100%',
                      maxWidth: '360px',
                      background: '#040711',
                      border: '1px solid rgba(56, 189, 248, 0.3)',
                      borderRadius: '8px',
                      padding: '8px 12px',
                      color: '#fff',
                      fontSize: '0.88rem',
                      fontWeight: 600,
                    }}
                  >
                    {allowAgencyTarget && <option value={AGENCY_TARGET}>Agência (interna)</option>}
                    {!allowAgencyTarget && clients.length === 0 && <option value="">Nenhum cliente disponível</option>}
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', maxWidth: '300px' }}>
                  Ao ligar uma rotina, a 1ª ocorrência das tarefas é gerada automaticamente com a data correta.
                </div>
              </div>

              {selectedClientId === AGENCY_TARGET && (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '12px' }}>
                  Rotinas da agência geram tarefas internas (sem cliente, visíveis só para a equipe).
                </div>
              )}
              {subscriptionsError && (
                <div role="alert" style={{ fontSize: '0.8rem', color: '#F87171', marginBottom: '12px' }}>
                  {subscriptionsError}{' '}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                    onClick={() => loadClientSubscriptions(selectedClientId)}
                  >
                    Tentar novamente
                  </button>
                </div>
              )}
              {subscriptionsLoading && (
                <div role="status" style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginBottom: '12px' }}>
                  Carregando rotinas ativas…
                </div>
              )}

              {/* Routines Grid for this client */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {routines.map((rtn) => {
                  const sub = clientSubscriptions.find((s) => s.routineId === rtn.id);
                  const isEnabled = Boolean(sub?.enabled);

                  return (
                    <div
                      key={rtn.id}
                      style={{
                        background: isEnabled ? 'rgba(56, 189, 248, 0.05)' : 'rgba(255, 255, 255, 0.02)',
                        border: `1px solid ${isEnabled ? 'rgba(56, 189, 248, 0.3)' : 'rgba(255, 255, 255, 0.06)'}`,
                        borderRadius: '12px',
                        padding: '18px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '16px',
                        transition: 'all 0.2s ease',
                      }}
                    >
                      <div style={{ flex: 1, minWidth: '240px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '0.98rem', fontWeight: 800, color: '#fff' }}>
                            {rtn.name}
                          </span>
                          <span
                            style={{
                              fontSize: '0.65rem',
                              fontWeight: 800,
                              color: isEnabled ? '#34D399' : 'var(--text-dim)',
                              background: isEnabled ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.05)',
                              border: `1px solid ${isEnabled ? 'rgba(16, 185, 129, 0.3)' : 'rgba(255, 255, 255, 0.1)'}`,
                              padding: '2px 8px',
                              borderRadius: '12px',
                            }}
                          >
                            {isEnabled ? '● ATIVA' : '○ INATIVA'}
                          </span>
                        </div>
                        {rtn.description && (
                          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                            {rtn.description}
                          </div>
                        )}
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', marginTop: '6px' }}>
                          {rtn.templates?.length || 0} tarefas-modelo incluídas
                        </div>
                      </div>

                      {/* Controls */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                        {isEnabled ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                            <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                              Responsável: <strong>{assignableUsers.find((u) => u.id === sub?.assignedUserId)?.name || 'Sem responsável'}</strong>
                            </span>
                            <button
                              onClick={() => handleToggleClientRoutine(rtn.id, true)}
                              disabled={togglingRoutineId === rtn.id || subscriptionsLoading || Boolean(subscriptionsError)}
                              className="btn btn-secondary"
                              style={{
                                color: '#F43F5E',
                                borderColor: 'rgba(244, 63, 94, 0.3)',
                                fontSize: '0.76rem',
                                padding: '6px 12px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '6px',
                              }}
                            >
                              <ToggleRight size={16} />
                              <span>Desligar Rotina</span>
                            </button>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                          <label style={{ fontSize: '0.76rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span>Responsável:</span>
                            <select
                              value={activationAssignee[rtn.id] || ''}
                              onChange={(e) => {
                                const value = e.target.value;
                                setActivationAssignee((prev) => ({ ...prev, [rtn.id]: value }));
                              }}
                              style={{
                                background: '#040711',
                                border: '1px solid rgba(255, 255, 255, 0.12)',
                                borderRadius: '6px',
                                padding: '5px 8px',
                                color: '#fff',
                                fontSize: '0.76rem',
                              }}
                            >
                              <option value="">Sem responsável</option>
                              {assignableUsers.map((u) => (
                                <option key={u.id} value={u.id}>
                                  {u.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            onClick={() => handleToggleClientRoutine(rtn.id, false)}
                            disabled={togglingRoutineId === rtn.id || subscriptionsLoading || Boolean(subscriptionsError)}
                            className="btn btn-primary"
                            style={{
                              fontSize: '0.78rem',
                              padding: '6px 14px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                            }}
                          >
                            <ToggleLeft size={16} />
                            <span>{togglingRoutineId === rtn.id ? 'Ativando…' : 'Ativar Rotina'}</span>
                          </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
