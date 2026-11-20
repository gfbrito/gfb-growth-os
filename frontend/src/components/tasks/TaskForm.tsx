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
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.75)',
        backdropFilter: 'blur(8px)',
        zIndex: 100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
    >
      <div
        className="glass-panel"
        style={{
          width: '100%',
          maxWidth: '560px',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          background: '#0B1120',
          border: '1px solid var(--border-subtle)',
          borderRadius: '16px',
          overflow: 'hidden',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: '18px 24px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <h3 style={{ fontSize: '1.15rem', fontWeight: 800, color: '#fff' }}>
              {isEditing ? 'Editar Tarefa' : 'Nova Tarefa'}
            </h3>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: '2px' }}>
              {scope.kind === 'client' ? `Conta: ${scope.clientName}` : 'Gestão de Tarefas da Agência'}
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-dim)',
              cursor: 'pointer',
              padding: '6px',
              borderRadius: '8px',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Form Body */}
        <form onSubmit={handleSubmit} style={{ padding: '24px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {error && (
            <div
              style={{
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                padding: '10px 14px',
                borderRadius: '8px',
                color: '#EF4444',
                fontSize: '0.8rem',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          {/* Title Input */}
          <div>
            <label htmlFor="taskform-1" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
              Título da Tarefa * ({title.length}/140)
            </label>
            <input id="taskform-1"
              type="text"
              value={title}
              maxLength={140}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex: Blindagem do CAPI v3.0 e validação de tokens"
              required
              style={{
                width: '100%',
                background: 'rgba(255, 255, 255, 0.04)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '8px',
                padding: '10px 14px',
                color: '#fff',
                fontSize: '0.88rem',
                outline: 'none',
              }}
            />
          </div>

          {/* Client Select (Agency Scope only) */}
          {isAgencyScope && (
            <div>
              <label htmlFor="taskform-2" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
                Cliente Vinculado
              </label>
              <select id="taskform-2"
                value={clientId || ''}
                onChange={(e) => setClientId(e.target.value ? e.target.value : null)}
                style={{
                  width: '100%',
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '9px 12px',
                  color: '#fff',
                  fontSize: '0.85rem',
                  outline: 'none',
                }}
              >
                <option value="">Interna (sem cliente)</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Assignee & Priority Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: isAgencyRole ? '1fr 1fr' : '1fr', gap: '14px' }}>
            {isAgencyRole && (
              <div>
                <label htmlFor="taskform-3" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
                  Responsável
                </label>
                <select id="taskform-3"
                  value={assignedUserId || ''}
                  onChange={(e) => setAssignedUserId(e.target.value ? e.target.value : null)}
                  style={{
                    width: '100%',
                    background: 'rgba(255, 255, 255, 0.04)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '9px 12px',
                    color: '#fff',
                    fontSize: '0.85rem',
                    outline: 'none',
                  }}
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
              </div>
            )}

            <div>
              <label htmlFor="taskform-4" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
                Prioridade
              </label>
              <select id="taskform-4"
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                style={{
                  width: '100%',
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '9px 12px',
                  color: '#fff',
                  fontSize: '0.85rem',
                  outline: 'none',
                }}
              >
                {(Object.keys(PRIORITY_CONFIG) as TaskPriority[]).map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_CONFIG[p].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Tipo, Área, Visibilidade & Prazo Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: isAgencyRole ? '1fr 1fr' : '1fr', gap: '14px' }}>
            {isAgencyRole && (
            <div>
              <label htmlFor="taskform-5" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
                Tipo da Tarefa
              </label>
              <select id="taskform-5"
                value={kind}
                onChange={(e) => setKind(e.target.value as TaskKind)}
                style={{
                  width: '100%',
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '9px 12px',
                  color: '#fff',
                  fontSize: '0.85rem',
                  outline: 'none',
                }}
              >
                <option value="PROJECT">Projeto (Pontual)</option>
                <option value="RECURRING">Recorrente (Rotina)</option>
              </select>
            </div>
            )}

            <div>
              <label htmlFor="taskform-6" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
                Área de Atuação
              </label>
              <select id="taskform-6"
                value={area}
                onChange={(e) => setArea(e.target.value as TaskArea)}
                style={{
                  width: '100%',
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '9px 12px',
                  color: '#fff',
                  fontSize: '0.85rem',
                  outline: 'none',
                }}
              >
                {(Object.keys(AREA_CONFIG) as TaskArea[]).map((a) => (
                  <option key={a} value={a}>
                    {AREA_CONFIG[a].iconEmoji} {AREA_CONFIG[a].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Configuração de Recorrência (spec 9.1: Frequência, Dia da semana ou Dia do mês) */}
          {isAgencyRole && kind === 'RECURRING' && (
            <div
              style={{
                background: 'rgba(56, 189, 248, 0.05)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                borderRadius: '10px',
                padding: '14px',
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '12px',
              }}
            >
              <div>
                <label htmlFor="taskform-7" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--accent-cyan)', marginBottom: '6px' }}>
                  Frequência da Recorrência
                </label>
                <select id="taskform-7"
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as RecurrenceFrequency)}
                  style={{
                    width: '100%',
                    background: '#040711',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    color: '#fff',
                    fontSize: '0.82rem',
                    outline: 'none',
                  }}
                >
                  <option value="WEEKLY">Semanal</option>
                  <option value="BIWEEKLY">Quinzenal</option>
                  <option value="MONTHLY">Mensal</option>
                </select>
              </div>

              {frequency !== 'MONTHLY' ? (
                <div>
                  <label htmlFor="taskform-8" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--accent-cyan)', marginBottom: '6px' }}>
                    Dia da Semana
                  </label>
                  <select id="taskform-8"
                    value={weekday}
                    onChange={(e) => setWeekday(Number(e.target.value))}
                    style={{
                      width: '100%',
                      background: '#040711',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: '8px',
                      padding: '8px 12px',
                      color: '#fff',
                      fontSize: '0.82rem',
                      outline: 'none',
                    }}
                  >
                    <option value={1}>Segunda-feira</option>
                    <option value={2}>Terça-feira</option>
                    <option value={3}>Quarta-feira</option>
                    <option value={4}>Quinta-feira</option>
                    <option value={5}>Sexta-feira</option>
                    <option value={6}>Sábado</option>
                    <option value={0}>Domingo</option>
                  </select>
                </div>
              ) : (
                <div>
                  <label htmlFor="taskform-9" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--accent-cyan)', marginBottom: '6px' }}>
                    Dia do Mês (1 a 31)
                  </label>
                  <input id="taskform-9"
                    type="number"
                    min={1}
                    max={31}
                    value={dayOfMonth}
                    onChange={(e) => setDayOfMonth(Math.max(1, Math.min(31, Number(e.target.value))))}
                    style={{
                      width: '100%',
                      background: '#040711',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: '8px',
                      padding: '8px 12px',
                      color: '#fff',
                      fontSize: '0.82rem',
                      outline: 'none',
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {/* Opção para aplicar edição a toda a série (spec 9.1 regra 5) */}
          {Boolean(initialTask?.seriesId) && (
            <div
              style={{
                background: 'rgba(234, 179, 8, 0.08)',
                border: '1px solid rgba(234, 179, 8, 0.3)',
                borderRadius: '8px',
                padding: '12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#FCD34D' }}>
                Esta tarefa faz parte de uma série recorrente. Como deseja salvar?
              </div>
              <div style={{ display: 'flex', gap: '16px', fontSize: '0.78rem', color: '#fff' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="applyToSeries"
                    checked={!applyToSeries}
                    onChange={() => setApplyToSeries(false)}
                  />
                  <span>Só esta tarefa</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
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

          <div style={{ display: 'grid', gridTemplateColumns: isAgencyRole ? '1fr 1fr' : '1fr', gap: '14px' }}>
            {isAgencyRole && (
              <div>
                <label htmlFor="taskform-10" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
                  Visibilidade {!clientId && <span style={{ color: 'var(--accent-amber)', fontSize: '0.7rem' }}>(Travada em Interna)</span>}
                </label>
                <select id="taskform-10"
                  value={!clientId ? 'INTERNAL' : visibility}
                  disabled={!clientId}
                  onChange={(e) => setVisibility(e.target.value as TaskVisibility)}
                  style={{
                    width: '100%',
                    background: !clientId ? 'rgba(255, 255, 255, 0.02)' : 'rgba(255, 255, 255, 0.04)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '9px 12px',
                    color: !clientId ? 'var(--text-dim)' : '#fff',
                    fontSize: '0.85rem',
                    outline: 'none',
                    cursor: !clientId ? 'not-allowed' : 'pointer',
                  }}
                >
                  <option value="INTERNAL">Interna (só agência)</option>
                  <option value="CLIENT">Visível ao cliente</option>
                </select>
              </div>
            )}

            <div>
              <label htmlFor="taskform-11" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
                Prazo Final
              </label>
              <input id="taskform-11"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                style={{
                  width: '100%',
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '8px 12px',
                  color: '#fff',
                  fontSize: '0.85rem',
                  outline: 'none',
                }}
              />
            </div>
          </div>

          {/* Description Markdown */}
          <div>
            <label htmlFor="taskform-12" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
              Descrição e Instruções (Markdown)
            </label>
            <textarea id="taskform-12"
              rows={4}
              value={descriptionMarkdown}
              onChange={(e) => setDescriptionMarkdown(e.target.value)}
              placeholder="Instruções da tarefa, links de apoio ou critérios de validação..."
              style={{
                width: '100%',
                background: 'rgba(255, 255, 255, 0.04)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '8px',
                padding: '10px 14px',
                color: '#fff',
                fontSize: '0.85rem',
                outline: 'none',
                resize: 'vertical',
                lineHeight: 1.5,
              }}
            />
          </div>

          {/* Time Estimate (só aparece se apontamento de tempo estiver ligado) */}
          {timeTrackingEnabled && (
            <div>
              <label htmlFor="taskform-13" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px' }}>
                Estimativa de Tempo (Minutos)
              </label>
              <input id="taskform-13"
                type="number"
                min={0}
                step={15}
                value={timeEstimateMinutes}
                onChange={(e) => setTimeEstimateMinutes(Number(e.target.value))}
                style={{
                  width: '100%',
                  maxWidth: '160px',
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '8px 12px',
                  color: '#fff',
                  fontSize: '0.85rem',
                  outline: 'none',
                }}
              />
            </div>
          )}

          {/* Form Actions */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '10px', paddingTop: '16px', borderTop: '1px solid var(--border-subtle)' }}>
            <button type="button" onClick={onClose} className="btn btn-secondary" style={{ padding: '8px 16px', fontSize: '0.85rem' }}>
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="btn btn-primary"
              style={{ padding: '8px 20px', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}
            >
              <Check size={16} />
              {isSubmitting ? 'Salvando...' : isEditing ? 'Atualizar Tarefa' : 'Criar Tarefa'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
