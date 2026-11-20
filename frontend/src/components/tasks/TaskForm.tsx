import React, { useState, useEffect } from 'react';
import { X, Check, AlertCircle } from 'lucide-react';
import {
  type Task,
  type TaskScope,
  type TaskPriority,
  type TaskArea,
  type TaskVisibility,
  type TaskKind,
  type AssignableUser,
  type RecurrenceFrequency,
  PRIORITY_CONFIG,
  AREA_CONFIG,
  isAgencyViewer,
  todaySaoPaulo,
} from './taskTypes';
import { fetchAssignableUsers } from './taskApi';
import { Modal } from '../organic/ui/Modal';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';

interface TaskFormProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (taskData: Partial<Task>) => Promise<void>;
  initialTask?: Task | null;
  scope: TaskScope;
  clients?: Array<{ id: string; name: string }>;
  viewerRole?: string;
  timeTrackingEnabled?: boolean;
}

export function TaskForm({
  isOpen,
  onClose,
  onSave,
  initialTask,
  scope,
  clients = [],
  viewerRole,
  timeTrackingEnabled = false,
}: TaskFormProps) {
  const isEditing = Boolean(initialTask);
  const isAgencyScope = scope.kind === 'agency';
  const scopeClientId = scope.kind === 'client' ? scope.clientId : null;
  // Papel (não escopo) decide o que a pessoa pode ver/alterar: agência vê visibilidade e responsável em qualquer escopo
  const isAgencyRole = isAgencyViewer(viewerRole);

  const defaultVisibility: TaskVisibility = isAgencyScope ? 'INTERNAL' : 'CLIENT';

  const [title, setTitle] = useState(initialTask?.title || '');
  const [descriptionMarkdown, setDescriptionMarkdown] = useState(initialTask?.descriptionMarkdown || '');
  const [priority, setPriority] = useState<TaskPriority>(initialTask?.priority || 'NORMAL');
  const [kind, setKind] = useState<TaskKind>(initialTask?.kind || 'PROJECT');
  const [area, setArea] = useState<TaskArea>(initialTask?.area || 'OTHER');
  const [visibility, setVisibility] = useState<TaskVisibility>(initialTask?.visibility || defaultVisibility);
  const [clientId, setClientId] = useState<string | null>(
    initialTask ? initialTask.clientId ?? null : scopeClientId
  );
  const [assignedUserId, setAssignedUserId] = useState<string | null>(initialTask?.assignedUserId ?? null);
  const [dueDate, setDueDate] = useState<string>(initialTask ? initialTask.dueDate || '' : todaySaoPaulo());
  const [timeEstimateMinutes, setTimeEstimateMinutes] = useState<number>(initialTask?.timeEstimateMinutes ?? 0);

  const [frequency, setFrequency] = useState<RecurrenceFrequency>(
    initialTask?.recurrence?.frequency || 'WEEKLY'
  );
  const [weekday, setWeekday] = useState<number>(initialTask?.recurrence?.weekday ?? 1);
  const [dayOfMonth, setDayOfMonth] = useState<number>(initialTask?.recurrence?.dayOfMonth ?? 1);
  const [applyToSeries, setApplyToSeries] = useState<boolean>(false);

  const [assignableUsers, setAssignableUsers] = useState<AssignableUser[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isAgencyRole && isOpen) {
      fetchAssignableUsers(viewerRole)
        .then((res) => setAssignableUsers(res.users || []))
        .catch(console.error);
    }
  }, [isAgencyRole, isOpen, viewerRole]);

  // Reseta o formulário só ao abrir ou trocar a tarefa (dependências primitivas: um scope
  // recriado a cada render não pode apagar o que a pessoa está digitando)
  useEffect(() => {
    if (isOpen) {
      setTitle(initialTask?.title || '');
      setDescriptionMarkdown(initialTask?.descriptionMarkdown || '');
      setPriority(initialTask?.priority || 'NORMAL');
      setKind(initialTask?.kind || 'PROJECT');
      setArea(initialTask?.area || 'OTHER');
      setVisibility(initialTask?.visibility || (isAgencyScope ? 'INTERNAL' : 'CLIENT'));
      setClientId(initialTask ? initialTask.clientId ?? null : scopeClientId);
      setAssignedUserId(initialTask?.assignedUserId ?? null);
      setDueDate(initialTask ? initialTask.dueDate || '' : todaySaoPaulo());
      setTimeEstimateMinutes(initialTask?.timeEstimateMinutes ?? 0);
      setFrequency(initialTask?.recurrence?.frequency || 'WEEKLY');
      setWeekday(initialTask?.recurrence?.weekday ?? 1);
      setDayOfMonth(initialTask?.recurrence?.dayOfMonth ?? 1);
      setApplyToSeries(false);
      setError(null);
    }
  }, [isOpen, initialTask, isAgencyScope, scopeClientId]);

  if (!isOpen) return null;

  const buildRecurrence = () => ({
    frequency,
    ...(frequency === 'MONTHLY' ? { dayOfMonth } : { weekday }),
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('O título é obrigatório.');
      return;
    }
    if (title.trim().length > 140) {
      setError('O título não pode exceder 140 caracteres.');
      return;
    }

    // Cliente: no escopo da agência vem do seletor; no escopo do cliente é o da tarefa/escopo
    const targetClientId = isAgencyScope ? clientId || null : initialTask ? initialTask.clientId ?? scopeClientId : scopeClientId;
    // Sem cliente a tarefa é sempre interna; só a agência escolhe a visibilidade
    const targetVisibility: TaskVisibility = !targetClientId
      ? 'INTERNAL'
      : isAgencyRole
      ? visibility
      : initialTask?.visibility || 'CLIENT';
    // Só a agência escolhe o tipo (cliente cria sempre tarefa pontual)
    const targetKind: TaskKind = isAgencyRole ? kind : initialTask?.kind || 'PROJECT';

    let payload: Partial<Task> & { recurrence?: any };

    if (!initialTask) {
      payload = {
        title: title.trim(),
        descriptionMarkdown,
        priority,
        kind: targetKind,
        area,
        visibility: targetVisibility,
        clientId: targetClientId,
        dueDate: dueDate || null,
      };
      if (isAgencyRole) payload.assignedUserId = assignedUserId;
      if (timeTrackingEnabled) payload.timeEstimateMinutes = Math.max(0, Number(timeEstimateMinutes) || 0);
      if (targetKind === 'RECURRING') {
        payload.recurrence = { ...buildRecurrence(), anchorDate: dueDate || todaySaoPaulo() };
      }
    } else {
      // Edição: envia só o que mudou (o backend aceita atualização parcial)
      payload = {};
      if (title.trim() !== initialTask.title) payload.title = title.trim();
      if (descriptionMarkdown !== (initialTask.descriptionMarkdown || '')) payload.descriptionMarkdown = descriptionMarkdown;
      if (priority !== initialTask.priority) payload.priority = priority;
      if (area !== (initialTask.area || 'OTHER')) payload.area = area;
      if (isAgencyScope && targetClientId !== (initialTask.clientId ?? null)) payload.clientId = targetClientId;
      if (isAgencyRole && targetVisibility !== initialTask.visibility) payload.visibility = targetVisibility;
      if (isAgencyRole && assignedUserId !== (initialTask.assignedUserId ?? null)) payload.assignedUserId = assignedUserId;
      if ((dueDate || null) !== (initialTask.dueDate ?? null)) payload.dueDate = dueDate || null;
      if (timeTrackingEnabled && (Number(timeEstimateMinutes) || 0) !== (initialTask.timeEstimateMinutes ?? 0)) {
        payload.timeEstimateMinutes = Math.max(0, Number(timeEstimateMinutes) || 0);
      }

      if (isAgencyRole) {
        const initialKind = initialTask.kind || 'PROJECT';
        if (targetKind === 'RECURRING') {
          const prev = initialTask.recurrence;
          const recurrenceChanged =
            initialKind !== 'RECURRING' ||
            !prev ||
            prev.frequency !== frequency ||
            (frequency === 'MONTHLY' ? prev.dayOfMonth !== dayOfMonth : prev.weekday !== weekday);
          if (recurrenceChanged) {
            // Recorrência vai sempre junto com kind RECURRING (cria a série se ainda não houver)
            payload.kind = 'RECURRING';
            payload.recurrence = buildRecurrence();
          }
        } else if (initialKind !== targetKind) {
          // Virar PROJECT encerra a série no backend
          payload.kind = targetKind;
        }
      }

      if (Object.keys(payload).length === 0) {
        onClose();
        return;
      }
      if (initialTask.seriesId) {
        payload.applyToSeries = applyToSeries;
      }
    }

    try {
      setIsSubmitting(true);
      setError(null);
      await onSave(payload);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Erro ao salvar tarefa');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title={isEditing ? 'Editar Tarefa' : 'Nova Tarefa'}
      description={scope.kind === 'client' ? `Conta: ${scope.clientName}` : 'Gestão de Tarefas da Agência'}
      size="lg"
    >
        <form onSubmit={handleSubmit} style={{ padding: 'var(--space-6)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          {error && (
            <div
              style={{
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                padding: '10px 14px',
                borderRadius: 'var(--radius-md)',
                color: '#EF4444',
                fontSize: 'var(--fs-md)',
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-2)',
              }}
            >
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          {/* Title Input */}
          <Field label={<>Título da Tarefa * ({title.length}/140)</>}>
            <input id="taskform-1"
              type="text"
              value={title}
              maxLength={140}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex: Blindagem do CAPI v3.0 e validação de tokens"
              required
              className="gfb-input"
            />
          </Field>

          {/* Client Select (Agency Scope only) */}
          {isAgencyScope && (
            <Field label="Cliente Vinculado">
              <select id="taskform-2"
                value={clientId || ''}
                onChange={(e) => setClientId(e.target.value ? e.target.value : null)}
                className="gfb-input"
              >
                <option value="">Interna (sem cliente)</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          )}

          {/* Assignee & Priority Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: isAgencyRole ? '1fr 1fr' : '1fr', gap: 'var(--space-4)' }}>
            {isAgencyRole && (
              <Field label="Responsável">
                <select id="taskform-3"
                  value={assignedUserId || ''}
                  onChange={(e) => setAssignedUserId(e.target.value ? e.target.value : null)}
                  className="gfb-input"
                >
                  <option value="">Sem responsável</option>
                  {assignedUserId && !assignableUsers.some((u) => u.id === assignedUserId) && (
                    <option value={assignedUserId}>{initialTask?.assigneeName || 'Responsável atual'}</option>
                  )}
                  {assignableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}

            <Field label="Prioridade">
              <select id="taskform-4"
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="gfb-input"
              >
                {(Object.keys(PRIORITY_CONFIG) as TaskPriority[]).map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_CONFIG[p].label}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          {/* Tipo, Área, Visibilidade & Prazo Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: isAgencyRole ? '1fr 1fr' : '1fr', gap: 'var(--space-4)' }}>
            {isAgencyRole && (
            <Field label="Tipo da Tarefa">
              <select id="taskform-5"
                value={kind}
                onChange={(e) => setKind(e.target.value as TaskKind)}
                className="gfb-input"
              >
                <option value="PROJECT">Projeto (Pontual)</option>
                <option value="RECURRING">Recorrente (Rotina)</option>
              </select>
            </Field>
            )}

            <Field label="Área de Atuação">
              <select id="taskform-6"
                value={area}
                onChange={(e) => setArea(e.target.value as TaskArea)}
                className="gfb-input"
              >
                {(Object.keys(AREA_CONFIG) as TaskArea[]).map((a) => (
                  <option key={a} value={a}>
                    {AREA_CONFIG[a].iconEmoji} {AREA_CONFIG[a].label}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          {/* Configuração de Recorrência (spec 9.1: Frequência, Dia da semana ou Dia do mês) */}
          {isAgencyRole && kind === 'RECURRING' && (
            <div
              style={{
                background: 'rgba(56, 189, 248, 0.05)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                borderRadius: 'var(--radius-md)',
                padding: '14px',
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 'var(--space-3)',
              }}
            >
              <Field label="Frequência da Recorrência">
                <select id="taskform-7"
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as RecurrenceFrequency)}
                  className="gfb-input"
                >
                  <option value="WEEKLY">Semanal</option>
                  <option value="BIWEEKLY">Quinzenal</option>
                  <option value="MONTHLY">Mensal</option>
                </select>
              </Field>

              {frequency !== 'MONTHLY' ? (
                <Field label="Dia da Semana">
                  <select id="taskform-8"
                    value={weekday}
                    onChange={(e) => setWeekday(Number(e.target.value))}
                    className="gfb-input"
                  >
                    <option value={1}>Segunda-feira</option>
                    <option value={2}>Terça-feira</option>
                    <option value={3}>Quarta-feira</option>
                    <option value={4}>Quinta-feira</option>
                    <option value={5}>Sexta-feira</option>
                    <option value={6}>Sábado</option>
                    <option value={0}>Domingo</option>
                  </select>
                </Field>
              ) : (
                <Field label="Dia do Mês (1 a 31)">
                  <input id="taskform-9"
                    type="number"
                    min={1}
                    max={31}
                    value={dayOfMonth}
                    onChange={(e) => setDayOfMonth(Math.max(1, Math.min(31, Number(e.target.value))))}
                    className="gfb-input"
                  />
                </Field>
              )}
            </div>
          )}

          {/* Opção para aplicar edição a toda a série (spec 9.1 regra 5) */}
          {Boolean(initialTask?.seriesId) && (
            <div
              style={{
                background: 'rgba(234, 179, 8, 0.08)',
                border: '1px solid rgba(234, 179, 8, 0.3)',
                borderRadius: 'var(--radius-md)',
                padding: 'var(--space-3)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-2)',
              }}
            >
              <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 700, color: '#FCD34D' }}>
                Esta tarefa faz parte de uma série recorrente. Como deseja salvar?
              </div>
              <div style={{ display: 'flex', gap: 'var(--space-4)', fontSize: 'var(--fs-sm)', color: 'var(--white)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="applyToSeries"
                    checked={!applyToSeries}
                    onChange={() => setApplyToSeries(false)}
                  />
                  <span>Só esta tarefa</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="applyToSeries"
                    checked={applyToSeries}
                    onChange={() => setApplyToSeries(true)}
                  />
                  <span>Esta e as próximas</span>
                </label>
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: isAgencyRole ? '1fr 1fr' : '1fr', gap: 'var(--space-4)' }}>
            {isAgencyRole && (
              <Field label={<>Visibilidade {!clientId && <span style={{ color: 'var(--accent-amber)', fontSize: 'var(--fs-xs)' }}>(Travada em Interna)</span>}</>}>
                <select id="taskform-10"
                  value={!clientId ? 'INTERNAL' : visibility}
                  disabled={!clientId}
                  onChange={(e) => setVisibility(e.target.value as TaskVisibility)}
                  className="gfb-input" style={{ background: !clientId ? 'rgba(255, 255, 255, 0.02)' : 'rgba(255, 255, 255, 0.04)', color: !clientId ? 'var(--text-dim)' : 'var(--white)', cursor: !clientId ? 'not-allowed' : 'pointer' }}
                >
                  <option value="INTERNAL">Interna (só agência)</option>
                  <option value="CLIENT">Visível ao cliente</option>
                </select>
              </Field>
            )}

            <Field label="Prazo Final">
              <input id="taskform-11"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="gfb-input"
              />
            </Field>
          </div>

          {/* Description Markdown */}
          <Field label="Descrição e Instruções (Markdown)">
            <textarea id="taskform-12"
              rows={4}
              value={descriptionMarkdown}
              onChange={(e) => setDescriptionMarkdown(e.target.value)}
              placeholder="Instruções da tarefa, links de apoio ou critérios de validação..."
              className="gfb-input" style={{ resize: 'vertical', lineHeight: 1.5 }}
            />
          </Field>

          {/* Time Estimate (só aparece se apontamento de tempo estiver ligado) */}
          {timeTrackingEnabled && (
            <Field label="Estimativa de Tempo (Minutos)">
              <input id="taskform-13"
                type="number"
                min={0}
                step={15}
                value={timeEstimateMinutes}
                onChange={(e) => setTimeEstimateMinutes(Number(e.target.value))}
                className="gfb-input" style={{ maxWidth: '160px' }}
              />
            </Field>
          )}

          {/* Form Actions */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)', marginTop: '10px', paddingTop: 'var(--space-4)', borderTop: '1px solid var(--border-subtle)' }}>
            <Button type="button" onClick={onClose}>
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              variant="primary"
              style={{ display: 'flex' }}
            >
              <Check size={16} />
              {isSubmitting ? 'Salvando...' : isEditing ? 'Atualizar Tarefa' : 'Criar Tarefa'}
            </Button>
          </div>
        </form>
    </Modal>
  );
}
