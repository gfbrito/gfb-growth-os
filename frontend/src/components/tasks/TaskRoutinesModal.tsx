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
  CheckSquare,
} from 'lucide-react';
import {
  type TaskRoutine,
  type TaskRoutineTemplate,
  type TaskArea,
  type TaskPriority,
  type TaskRecurrenceFrequency,
  type AssignableUser,
  type RoutineScheduleOverride,
  type RoutineScheduleOverrides,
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
  previewTaskRoutineUpdate,
  previewRoutineSubscription,
} from './taskApi';
import {
  WeekdayChips,
  templateWeekdays,
  describeRoutineSchedule,
  describeReconcilePreview,
} from './WeekdayChips';
import { toast } from '../ui/Toast';
import { confirmDialog } from '../ui/ConfirmDialog';
import { Modal } from '../organic/ui/Modal';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';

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
    // Semanal/quinzenal: vários dias (weekday legado = primeiro dia); mensal: só dia do mês
    const schedule =
      rest.frequency === 'MONTHLY'
        ? { weekdays: undefined, weekday: undefined }
        : (() => {
            const weekdays = templateWeekdays(rest);
            return { weekdays, weekday: weekdays[0] };
          })();
    return { ...rest, ...schedule, descriptionMarkdown: tpl.descriptionMarkdown || '', defaultChecklists };
  });
}

/** Ajuste de um cliente só com o que difere do padrão do modelo (vazio = padrão). */
function cleanOverrides(draft: RoutineScheduleOverrides, templates: TaskRoutineTemplate[]): RoutineScheduleOverrides | null {
  const out: RoutineScheduleOverrides = {};
  for (const tpl of templates) {
    const ov = draft[tpl.id];
    if (!ov) continue;
    if (tpl.frequency === 'MONTHLY') {
      if (ov.dayOfMonth && ov.dayOfMonth !== (tpl.dayOfMonth || 1)) out[tpl.id] = { dayOfMonth: ov.dayOfMonth };
    } else if (ov.weekdays && ov.weekdays.length > 0) {
      const def = templateWeekdays(tpl).join(',');
      const mine = templateWeekdays({ weekdays: ov.weekdays }).join(',');
      if (mine !== def) out[tpl.id] = { weekdays: templateWeekdays({ weekdays: ov.weekdays }) };
    }
  }
  return Object.keys(out).length > 0 ? out : null;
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
  const [savingRoutine, setSavingRoutine] = useState(false);

  // "Ajustar dias para este cliente": rotina aberta e rascunho dos dias por modelo
  const [adjustingRoutineId, setAdjustingRoutineId] = useState<string | null>(null);
  const [overrideDraft, setOverrideDraft] = useState<RoutineScheduleOverrides>({});
  const [savingOverrides, setSavingOverrides] = useState(false);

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

  // Trocar de cliente fecha o ajuste de dias aberto (o rascunho era do cliente anterior)
  useEffect(() => {
    setAdjustingRoutineId(null);
  }, [selectedClientId]);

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
        weekdays: [1], // Segunda
        weekday: 1,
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
    // (modelos antigos só têm weekday: vira weekdays de um dia)
    setRoutineTemplates(
      (rtn.templates || []).map((t, i) => {
        const withId = t.id ? t : { ...t, id: `tpl_${Date.now()}_${i}` };
        return withId.frequency === 'MONTHLY' ? withId : { ...withId, weekdays: templateWeekdays(withId) };
      })
    );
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
    setSavingRoutine(true);
    try {
      if (routineFormId) {
        const body = { name: routineFormName.trim(), description: routineFormDesc.trim(), templates };
        // Mudou dia/frequência de um modelo? Mostra antes quantas tarefas cria/encerra nos clientes ativos
        const preview = await previewTaskRoutineUpdate(routineFormId, body, viewerRole);
        if (preview.createdCount > 0 || preview.endedCount > 0) {
          const ok = await confirmDialog({
            title: 'Aplicar os novos dias nos clientes ativos?',
            message: describeReconcilePreview(preview),
            confirmLabel: 'Salvar e aplicar',
            tone: preview.endedCount > 0 ? 'danger' : 'default',
          });
          if (!ok) return;
        }
        await updateTaskRoutine(routineFormId, body, viewerRole);
        if (preview.createdCount > 0 || preview.endedCount > 0) {
          setBannerMessage(`Rotina salva: ${preview.createdCount} tarefa(s) criada(s), ${preview.endedCount} encerrada(s).`);
          setTimeout(() => setBannerMessage(null), 5000);
        }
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
    } finally {
      setSavingRoutine(false);
    }
  };

  // Abre/fecha o ajuste de dias de um cliente para uma rotina ativa
  const handleOpenAdjust = (routineId: string, current?: RoutineScheduleOverrides | null) => {
    if (adjustingRoutineId === routineId) {
      setAdjustingRoutineId(null);
      return;
    }
    setOverrideDraft({ ...(current || {}) });
    setAdjustingRoutineId(routineId);
  };

  const updateOverrideDraft = (templateId: string, ov: RoutineScheduleOverride | null) => {
    setOverrideDraft((prev) => {
      const next = { ...prev };
      if (ov) next[templateId] = ov;
      else delete next[templateId];
      return next;
    });
  };

  const handleSaveOverrides = async (rtn: TaskRoutine) => {
    if (!selectedClientId) return;
    const scheduleOverrides = cleanOverrides(overrideDraft, rtn.templates || []);
    const payload = { enabled: true, scheduleOverrides };
    setSavingOverrides(true);
    try {
      const preview = await previewRoutineSubscription(selectedClientId, rtn.id, payload, viewerRole);
      if (preview.createdCount > 0 || preview.endedCount > 0) {
        const ok = await confirmDialog({
          title: 'Aplicar os novos dias?',
          message: describeReconcilePreview(preview),
          confirmLabel: 'Aplicar',
          tone: preview.endedCount > 0 ? 'danger' : 'default',
        });
        if (!ok) return;
      }
      const res =
        selectedClientId === AGENCY_TARGET
          ? await setAgencyRoutine(rtn.id, payload, viewerRole)
          : await setClientRoutine(selectedClientId, rtn.id, payload, viewerRole);
      const created = res.createdCount ?? 0;
      const ended = res.endedCount ?? 0;
      setBannerMessage(
        created > 0 || ended > 0
          ? `Dias atualizados: ${created} tarefa(s) criada(s), ${ended} encerrada(s).`
          : 'Dias salvos — nenhuma tarefa precisou mudar.'
      );
      setTimeout(() => setBannerMessage(null), 5000);
      setAdjustingRoutineId(null);
      await loadClientSubscriptions(selectedClientId);
      if (onRoutinesChanged) onRoutinesChanged();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao ajustar os dias');
    } finally {
      setSavingOverrides(false);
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
        weekdays: [5], // Sexta
        weekday: 5,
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

  return (
    <Modal open={isOpen} onClose={onClose} title="Rotinas por Serviço" description="Pacotes de tarefas recorrentes padronizadas para clientes" size="xl">
        {/* Banner Alert */}
        {bannerMessage && (
          <div
            style={{
              background: 'rgba(16, 185, 129, 0.15)',
              borderBottom: '1px solid rgba(16, 185, 129, 0.3)',
              padding: '10px 24px',
              color: '#34D399',
              fontSize: 'var(--fs-md)',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-2)',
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
            gap: 'var(--space-2)',
            padding: 'var(--space-3) var(--space-6)',
            borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
            background: 'rgba(0, 0, 0, 0.2)',
          }}
        >
          <Button
            onClick={() => setActiveTab('routines')}
            variant={activeTab === 'routines' ? 'primary' : 'secondary'}
            style={{ display: 'flex' }}
          >
            <Layers size={14} />
            <span>Modelos de Rotinas</span>
          </Button>

          <Button
            onClick={() => setActiveTab('client_activation')}
            variant={activeTab === 'client_activation' ? 'primary' : 'secondary'}
            style={{ display: 'flex' }}
          >
            <Users size={14} />
            <span>Ativação por Cliente</span>
          </Button>
        </div>

        {/* Content Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-6)' }}>
          {activeTab === 'routines' && (
            <div>
              {!isEditingRoutine ? (
                <>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 'var(--space-4)',
                    }}
                  >
                    <div style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)' }}>
                      Rotinas configuradas na agência ({routines.length}):
                    </div>
                    <Button
                      onClick={handleOpenNewRoutine}
                      variant="primary"
                      style={{ display: 'flex' }}
                    >
                      <Plus size={16} />
                      <span>Nova Rotina</span>
                    </Button>
                  </div>

                  {loading ? (
                    <div style={{ padding: '30px', textAlign: 'center', color: 'var(--text-dim)' }}>
                      Carregando rotinas...
                    </div>
                  ) : routines.length === 0 ? (
                    <div
                      style={{
                        padding: 'var(--space-8)',
                        textAlign: 'center',
                        background: 'rgba(255, 255, 255, 0.02)',
                        borderRadius: 'var(--radius-lg)',
                        border: '1px dashed rgba(255, 255, 255, 0.1)',
                      }}
                    >
                      <Layers size={32} color="var(--text-dim)" style={{ marginBottom: '10px' }} />
                      <div style={{ color: 'var(--white)', fontWeight: 600 }}>Nenhuma rotina cadastrada</div>
                      <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', marginTop: 'var(--space-1)' }}>
                        Crie pacotes de tarefas padrão para facilitar a ativação em novos clientes.
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                      {routines.map((rtn) => (
                        <div
                          key={rtn.id}
                          style={{
                            background: 'rgba(255, 255, 255, 0.03)',
                            border: '1px solid rgba(255, 255, 255, 0.08)',
                            borderRadius: 'var(--radius-lg)',
                            padding: '18px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 'var(--space-3)',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                            <div>
                              <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 700, color: 'var(--white)' }}>
                                {rtn.name}
                              </div>
                              {rtn.description && (
                                <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-muted)', marginTop: 'var(--space-1)' }}>
                                  {rtn.description}
                                </div>
                              )}
                            </div>

                            <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                              <Button
                                onClick={() => handleEditRoutine(rtn)}
                                style={{ display: 'flex' }}
                              >
                                <Edit2 size={14} />
                                <span>Editar</span>
                              </Button>
                              <Button variant="danger"
                                onClick={() => handleDeleteRoutine(rtn.id)}
                              >
                                <Trash2 size={14} />
                              </Button>
                            </div>
                          </div>

                          {/* Templates list */}
                          <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.06)', paddingTop: '10px' }}>
                            <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 700, color: 'var(--text-dim)', marginBottom: 'var(--space-2)' }}>
                              Tarefas-modelo incluídas ({rtn.templates?.length || 0}):
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                              {rtn.templates?.map((tpl) => {
                                const areaInfo = AREA_CONFIG[tpl.area];
                                const prioInfo = PRIORITY_CONFIG[tpl.priority];
                                const scheduleText = describeRoutineSchedule(tpl.frequency, templateWeekdays(tpl), tpl.dayOfMonth);

                                return (
                                  <div
                                    key={tpl.id}
                                    style={{
                                      background: 'rgba(0, 0, 0, 0.25)',
                                      border: '1px solid rgba(255, 255, 255, 0.05)',
                                      borderRadius: 'var(--radius-md)',
                                      padding: 'var(--space-2) var(--space-3)',
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      alignItems: 'center',
                                      flexWrap: 'wrap',
                                      gap: 'var(--space-2)',
                                    }}
                                  >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                      <span style={{ fontSize: 'var(--fs-md)', fontWeight: 600, color: 'var(--white)' }}>
                                        {tpl.title}
                                      </span>
                                      {areaInfo && (
                                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
                                          {areaInfo.iconEmoji} {areaInfo.label}
                                        </span>
                                      )}
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                      <span
                                        style={{
                                          fontSize: 'var(--fs-xs)',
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
                                          fontSize: 'var(--fs-xs)',
                                          color: 'var(--accent-blue)',
                                          background: 'rgba(56, 189, 248, 0.1)',
                                          padding: '2px 8px',
                                          borderRadius: 'var(--radius-sm)',
                                          fontWeight: 600,
                                        }}
                                      >
                                        {scheduleText}
                                      </span>
                                      {tpl.defaultChecklists && tpl.defaultChecklists.length > 0 && (
                                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                                          <CheckSquare size={14} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> {tpl.defaultChecklists.length} itens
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
                <form onSubmit={handleSaveRoutine} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ fontSize: 'var(--fs-lg)', fontWeight: 800, color: 'var(--white)', margin: 0 }}>
                      {routineFormId ? 'Editar Rotina' : 'Nova Rotina de Serviço'}
                    </h3>
                    <Button
                      type="button"
                      onClick={() => setIsEditingRoutine(false)}
                      size="sm"
                    >
                      Voltar à Lista
                    </Button>
                  </div>

                  <div className="rtn-grid-2">
                    <Field label="Nome da Rotina *">
                      <input id="taskroutin-1"
                        type="text"
                        value={routineFormName}
                        onChange={(e) => setRoutineFormName(e.target.value)}
                        placeholder="Ex: Meta Ads Padrão, SEO Mensal"
                        required
                        className="gfb-input"
                      />
                    </Field>

                    <Field label="Descrição">
                      <input id="taskroutin-2"
                        type="text"
                        value={routineFormDesc}
                        onChange={(e) => setRoutineFormDesc(e.target.value)}
                        placeholder="Ex: Gestão semanal de tráfego pago e relatórios"
                        className="gfb-input"
                      />
                    </Field>
                  </div>

                  {/* Template Tasks in Routine */}
                  <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.08)', paddingTop: '14px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-3)' }}>
                      <span style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: 'var(--white)' }}>
                        Tarefas-Modelo da Rotina ({routineTemplates.length})
                      </span>
                      <Button
                        type="button"
                        onClick={handleAddTemplate}
                        size="sm"
                        style={{ display: 'flex' }}
                      >
                        <Plus size={14} />
                        <span>Adicionar Tarefa-Modelo</span>
                      </Button>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                      {routineTemplates.map((tpl, idx) => (
                        <div
                          key={tpl.id || idx}
                          style={{
                            background: 'rgba(255, 255, 255, 0.02)',
                            border: '1px solid rgba(255, 255, 255, 0.08)',
                            borderRadius: 'var(--radius-md)',
                            padding: '14px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 'var(--space-3)',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 800, color: 'var(--accent-blue)' }}>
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

                          <div className="rtn-grid-3">
                            <Field label="Título da Tarefa">
                              <input id="taskroutin-3"
                                type="text"
                                value={tpl.title}
                                onChange={(e) => handleUpdateTemplate(idx, { title: e.target.value })}
                                placeholder="Ex: Check diário de campanhas"
                                required
                                className="gfb-input"
                              />
                            </Field>

                            <Field label="Área">
                              <select id="taskroutin-4"
                                value={tpl.area}
                                onChange={(e) => handleUpdateTemplate(idx, { area: e.target.value as TaskArea })}
                                className="gfb-input"
                              >
                                {Object.entries(AREA_CONFIG).map(([k, conf]) => (
                                  <option key={k} value={k}>
                                    {conf.iconEmoji} {conf.label}
                                  </option>
                                ))}
                              </select>
                            </Field>

                            <Field label="Prioridade">
                              <select id="taskroutin-5"
                                value={tpl.priority}
                                onChange={(e) => handleUpdateTemplate(idx, { priority: e.target.value as TaskPriority })}
                                className="gfb-input"
                              >
                                {Object.entries(PRIORITY_CONFIG).map(([k, conf]) => (
                                  <option key={k} value={k}>
                                    {conf.label}
                                  </option>
                                ))}
                              </select>
                            </Field>
                          </div>

                          {/* Recurrence frequency & day */}
                          <div className="rtn-grid-sched">
                            <Field label="Frequência">
                              <select id="taskroutin-6"
                                value={tpl.frequency}
                                onChange={(e) => {
                                  const frequency = e.target.value as TaskRecurrenceFrequency;
                                  handleUpdateTemplate(idx, {
                                    frequency,
                                    ...(frequency !== 'MONTHLY' ? { weekdays: templateWeekdays(tpl) } : {}),
                                  });
                                }}
                                className="gfb-input"
                              >
                                <option value="WEEKLY">Toda semana</option>
                                <option value="BIWEEKLY">A cada 15 dias</option>
                                <option value="MONTHLY">Todo mês</option>
                              </select>
                            </Field>

                            {tpl.frequency !== 'MONTHLY' ? (
                              <div className="gfb-field">
                                <span className="gfb-field__label">
                                  Dias da Semana
                                </span>
                                <WeekdayChips
                                  label={`Dias da semana do modelo ${idx + 1}`}
                                  value={templateWeekdays(tpl)}
                                  onChange={(days) => handleUpdateTemplate(idx, { weekdays: days, weekday: days[0] })}
                                />
                                <div className="wd-summary" aria-live="polite">
                                  {describeRoutineSchedule(tpl.frequency, templateWeekdays(tpl))}
                                </div>
                              </div>
                            ) : (
                              <Field label="Dia do Mês (1-31)">
                                <input id="taskroutin-8"
                                  type="number"
                                  min={1}
                                  max={31}
                                  value={tpl.dayOfMonth || 1}
                                  onChange={(e) =>
                                    handleUpdateTemplate(idx, { dayOfMonth: Math.max(1, Math.min(31, Number(e.target.value))) })
                                  }
                                  className="gfb-input"
                                />
                              </Field>
                            )}

                            <Field label="Visibilidade Padrão">
                              <select id="taskroutin-9"
                                value={tpl.visibility}
                                onChange={(e) => handleUpdateTemplate(idx, { visibility: e.target.value as any })}
                                className="gfb-input"
                              >
                                <option value="INTERNAL">🔒 Interna</option>
                                <option value="CLIENT">👥 Visível ao Cliente</option>
                              </select>
                            </Field>
                          </div>

                          {/* Descrição (vai para a tarefa gerada) */}
                          <Field label="Descrição da Tarefa (Markdown)">
                            <textarea id="taskroutin-10"
                              rows={2}
                              value={tpl.descriptionMarkdown || ''}
                              onChange={(e) => handleUpdateTemplate(idx, { descriptionMarkdown: e.target.value })}
                              placeholder="Instruções que aparecerão na tarefa gerada"
                              className="gfb-input" style={{ resize: 'vertical' }}
                            />
                          </Field>

                          {/* Default checklists: um item por linha */}
                          <Field label="Itens de Checklist Padrão (um por linha)">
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
                              className="gfb-input" style={{ resize: 'vertical' }}
                            />
                          </Field>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)', marginTop: '10px' }}>
                    <Button
                      type="button"
                      onClick={() => setIsEditingRoutine(false)}
                    >
                      Cancelar
                    </Button>
                    <Button type="submit" variant="primary" loading={savingRoutine} disabled={savingRoutine}>
                      Salvar Rotina
                    </Button>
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
                  borderRadius: 'var(--radius-lg)',
                  padding: 'var(--space-4)',
                  marginBottom: 'var(--space-5)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-4)',
                }}
              >
                <div style={{ flex: 1 }}>
                  <label
                    htmlFor="routine-target-select"
                    className="gfb-field__label"
                  >
                    {allowAgencyTarget ? 'Selecione a Agência ou um Cliente:' : 'Selecione o Cliente para Gerenciar Rotinas:'}
                  </label>
                  <select
                    id="routine-target-select"
                    value={selectedClientId}
                    onChange={(e) => setSelectedClientId(e.target.value)}
                    className="gfb-input" style={{ maxWidth: '360px', fontWeight: 600 }}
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

                <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', maxWidth: '300px' }}>
                  Ao ligar uma rotina, a 1ª ocorrência das tarefas é gerada automaticamente com a data correta.
                </div>
              </div>

              {selectedClientId === AGENCY_TARGET && (
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', marginBottom: 'var(--space-3)' }}>
                  Rotinas da agência geram tarefas internas (sem cliente, visíveis só para a equipe).
                </div>
              )}
              {subscriptionsError && (
                <div role="alert" style={{ fontSize: 'var(--fs-md)', color: '#F87171', marginBottom: 'var(--space-3)' }}>
                  {subscriptionsError}{' '}
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => loadClientSubscriptions(selectedClientId)}
                  >
                    Tentar novamente
                  </Button>
                </div>
              )}
              {subscriptionsLoading && (
                <div role="status" style={{ fontSize: 'var(--fs-md)', color: 'var(--text-dim)', marginBottom: 'var(--space-3)' }}>
                  Carregando rotinas ativas…
                </div>
              )}

              {/* Routines Grid for this client */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                {routines.map((rtn) => {
                  const sub = clientSubscriptions.find((s) => s.routineId === rtn.id);
                  const isEnabled = Boolean(sub?.enabled);

                  return (
                    <div
                      key={rtn.id}
                      style={{
                        background: isEnabled ? 'rgba(56, 189, 248, 0.05)' : 'rgba(255, 255, 255, 0.02)',
                        border: `1px solid ${isEnabled ? 'rgba(56, 189, 248, 0.3)' : 'rgba(255, 255, 255, 0.06)'}`,
                        borderRadius: 'var(--radius-lg)',
                        padding: '18px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 'var(--space-4)',
                        transition: 'all 0.2s ease',
                      }}
                    >
                      <div style={{ flex: 1, minWidth: '240px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                          <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 800, color: 'var(--white)' }}>
                            {rtn.name}
                          </span>
                          <span
                            style={{
                              fontSize: 'var(--fs-xs)',
                              fontWeight: 800,
                              color: isEnabled ? '#34D399' : 'var(--text-dim)',
                              background: isEnabled ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.05)',
                              border: `1px solid ${isEnabled ? 'rgba(16, 185, 129, 0.3)' : 'rgba(255, 255, 255, 0.1)'}`,
                              padding: '2px 8px',
                              borderRadius: 'var(--radius-lg)',
                            }}
                          >
                            {isEnabled ? '● ATIVA' : '○ INATIVA'}
                          </span>
                        </div>
                        {rtn.description && (
                          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', marginTop: 'var(--space-1)' }}>
                            {rtn.description}
                          </div>
                        )}
                        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', marginTop: '6px' }}>
                          {rtn.templates?.length || 0} tarefas-modelo incluídas
                          {isEnabled && sub?.scheduleOverrides && Object.keys(sub.scheduleOverrides).length > 0 && (
                            <span style={{ color: '#FBBF24', fontWeight: 600 }}> · dias ajustados para este cliente</span>
                          )}
                        </div>
                      </div>

                      {/* Controls */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                        {isEnabled ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
                              Responsável: <strong>{assignableUsers.find((u) => u.id === sub?.assignedUserId)?.name || 'Sem responsável'}</strong>
                            </span>
                            <Button
                              onClick={() => handleOpenAdjust(rtn.id, sub?.scheduleOverrides)}
                              aria-expanded={adjustingRoutineId === rtn.id}
                              disabled={subscriptionsLoading || Boolean(subscriptionsError) || !(rtn.templates?.length)}
                              style={{ display: 'flex' }}
                            >
                              <Calendar size={14} />
                              <span>Ajustar dias para este cliente</span>
                            </Button>
                            <Button variant="danger"
                              onClick={() => handleToggleClientRoutine(rtn.id, true)}
                              disabled={togglingRoutineId === rtn.id || subscriptionsLoading || Boolean(subscriptionsError)}
                              style={{ display: 'flex' }}
                            >
                              <ToggleRight size={16} />
                              <span>Desligar Rotina</span>
                            </Button>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                          <label style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                            <span>Responsável:</span>
                            <select
                              value={activationAssignee[rtn.id] || ''}
                              onChange={(e) => {
                                const value = e.target.value;
                                setActivationAssignee((prev) => ({ ...prev, [rtn.id]: value }));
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
                          <Button
                            onClick={() => handleToggleClientRoutine(rtn.id, false)}
                            disabled={togglingRoutineId === rtn.id || subscriptionsLoading || Boolean(subscriptionsError)}
                            variant="primary"
                            style={{ display: 'flex' }}
                          >
                            <ToggleLeft size={16} />
                            <span>{togglingRoutineId === rtn.id ? 'Ativando…' : 'Ativar Rotina'}</span>
                          </Button>
                          </div>
                        )}
                      </div>

                      {isEnabled && adjustingRoutineId === rtn.id && (
                        <div className="rtn-adjust">
                          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
                            Dias só para {selectedClientId === AGENCY_TARGET ? 'a agência' : 'este cliente'}. Os outros clientes continuam no padrão do modelo.
                          </div>
                          {(rtn.templates || []).map((tpl) => {
                            const ov = overrideDraft[tpl.id];
                            const isMonthly = tpl.frequency === 'MONTHLY';
                            const defaultDays = templateWeekdays(tpl);
                            const days = !isMonthly && ov?.weekdays?.length ? templateWeekdays({ weekdays: ov.weekdays }) : defaultDays;
                            const dom = isMonthly ? ov?.dayOfMonth || tpl.dayOfMonth || 1 : undefined;
                            const custom = isMonthly
                              ? dom !== (tpl.dayOfMonth || 1)
                              : days.join(',') !== defaultDays.join(',');
                            return (
                              <div key={tpl.id} className="rtn-adjust__row">
                                <div style={{ minWidth: 0, flex: '1 1 180px' }}>
                                  <div className="rtn-adjust__title">{tpl.title}</div>
                                  <div className={`rtn-adjust__meta${custom ? ' is-custom' : ''}`}>
                                    {describeRoutineSchedule(tpl.frequency, days, dom)}
                                    {custom
                                      ? ` · padrão: ${describeRoutineSchedule(tpl.frequency, defaultDays, tpl.dayOfMonth || 1)}`
                                      : ' · padrão do modelo'}
                                  </div>
                                </div>
                                <div className="rtn-adjust__controls">
                                  {isMonthly ? (
                                    <label style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                      <span>Dia do mês</span>
                                      <input
                                        type="number"
                                        min={1}
                                        max={31}
                                        value={dom}
                                        onChange={(e) =>
                                          updateOverrideDraft(tpl.id, {
                                            dayOfMonth: Math.max(1, Math.min(31, Number(e.target.value) || 1)),
                                          })
                                        }
                                        className="gfb-input"
                                        style={{ width: '80px' }}
                                      />
                                    </label>
                                  ) : (
                                    <WeekdayChips
                                      size="sm"
                                      label={`Dias de ${tpl.title} para este cliente`}
                                      value={days}
                                      onChange={(next) => updateOverrideDraft(tpl.id, { weekdays: next })}
                                    />
                                  )}
                                  <button
                                    type="button"
                                    className="rtn-linkbtn"
                                    disabled={!custom}
                                    onClick={() => updateOverrideDraft(tpl.id, null)}
                                  >
                                    Usar padrão
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                          <div className="rtn-adjust__actions">
                            <Button type="button" onClick={() => setAdjustingRoutineId(null)} disabled={savingOverrides}>
                              Cancelar
                            </Button>
                            <Button
                              type="button"
                              variant="primary"
                              loading={savingOverrides}
                              disabled={savingOverrides}
                              onClick={() => handleSaveOverrides(rtn)}
                            >
                              Salvar dias
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
    </Modal>
  );
}
