import { useState } from 'react';
import { AlertTriangle, CheckSquare, ChevronDown, ChevronRight, Eye, Square } from 'lucide-react';
import { Button } from '../ui/Button';
import { activateOnKey } from '../ui/clickable';
import { AREA_CONFIG, PRIORITY_CONFIG, type Task, type TaskStatus } from './taskTypes';
import { TaskStatusSelect } from './TaskStatusSelect';
import './TaskListRow.css';

interface TaskListRowProps {
  task: Task;
  showClient: boolean;
  showAssignee: boolean;
  timeTrackingEnabled: boolean;
  /** Mesma regra do drawer: só a agência muda status e marca checklist. */
  canEdit: boolean;
  expanded: boolean;
  onToggleExpanded: (taskId: string) => void;
  onOpen: (task: Task) => void;
  onRequestStatusChange: (task: Task, newStatus: TaskStatus) => Promise<boolean>;
  /** Mesmo handler do drawer (otimista, desfaz em erro). Lança erro em falha. */
  onToggleChecklist: (taskId: string, checklistId: string) => Promise<void>;
  onError: (message: string) => void;
}

const cell = { padding: 'var(--space-3) var(--space-4)' } as const;

/** Linha da visão em lista: status editável e checklist expansível sem abrir o drawer. */
export function TaskListRow({
  task,
  showClient,
  showAssignee,
  timeTrackingEnabled,
  canEdit,
  expanded,
  onToggleExpanded,
  onOpen,
  onRequestStatusChange,
  onToggleChecklist,
  onError,
}: TaskListRowProps) {
  const [pendingItems, setPendingItems] = useState<Record<string, boolean>>({});
  const priorityInfo = PRIORITY_CONFIG[task.priority] || PRIORITY_CONFIG.NORMAL;
  const areaInfo = task.area ? AREA_CONFIG[task.area] : null;
  const checklists = [...(task.checklists || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const total = checklists.length;
  const done = checklists.filter((c) => c.done).length;
  const hasChecklist = total > 0;
  const isExpanded = expanded && hasChecklist;
  const panelId = `task-checklist-${task.id}`;
  const colCount = 7 + (showClient ? 1 : 0) + (showAssignee ? 1 : 0) + (timeTrackingEnabled ? 1 : 0);

  const handleToggleItem = async (checklistId: string) => {
    if (!canEdit || pendingItems[checklistId]) return;
    setPendingItems((p) => ({ ...p, [checklistId]: true }));
    try {
      await onToggleChecklist(task.id, checklistId);
    } catch (err: any) {
      onError(err?.message || 'Erro ao atualizar o checklist. A alteração foi desfeita.');
    } finally {
      setPendingItems((p) => {
        const next = { ...p };
        delete next[checklistId];
        return next;
      });
    }
  };

  return (
    <>
      <tr
        tabIndex={0}
        onKeyDown={activateOnKey}
        onClick={() => onOpen(task)}
        className="tlr-row"
        style={{
          borderBottom: isExpanded ? 'none' : '1px solid rgba(255, 255, 255, 0.03)',
          cursor: 'pointer',
          transition: 'background 0.15s',
        }}
      >
        <td className="tlr-expand-cell">
          {hasChecklist && (
            <button
              type="button"
              className="tlr-expand-btn"
              aria-expanded={isExpanded}
              aria-controls={isExpanded ? panelId : undefined}
              aria-label={`${isExpanded ? 'Recolher' : 'Expandir'} checklist de ${task.title} (${done} de ${total} concluídos)`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleExpanded(task.id);
              }}
              onKeyDown={(e) => e.stopPropagation()}
            >
              {isExpanded ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
              <span className={done === total ? 'tlr-progress tlr-progress--done' : 'tlr-progress'} aria-hidden="true">
                {done}/{total}
              </span>
            </button>
          )}
        </td>
        <td style={cell}>
          <TaskStatusSelect task={task} canEdit={canEdit} onRequestStatusChange={onRequestStatusChange} onError={onError} />
        </td>
        <td style={{ ...cell, fontWeight: 600, color: 'var(--white)' }}>{task.title}</td>
        <td style={cell}>
          <span
            style={{
              color: priorityInfo.color,
              background: `${priorityInfo.color}15`,
              padding: '2px 8px',
              borderRadius: 'var(--radius-md)',
              fontSize: 'var(--fs-xs)',
              fontWeight: 700,
            }}
          >
            {priorityInfo.label}
          </span>
        </td>
        <td style={{ ...cell, color: 'var(--text-muted)' }}>{areaInfo ? `${areaInfo.iconEmoji} ${areaInfo.label}` : '—'}</td>
        {showClient && <td style={{ ...cell, color: 'var(--accent-cyan)' }}>{task.clientName || 'Interna'}</td>}
        {showAssignee && <td style={{ ...cell, color: '#CBD5E1' }}>{task.assigneeName || 'Sem responsável'}</td>}
        <td
          style={{
            ...cell,
            color: task.isOverdue ? '#EF4444' : 'var(--text-dim)',
            fontWeight: task.isOverdue ? 700 : 400,
          }}
        >
          {task.dueDate ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }}>
              {task.isOverdue && (
                <span style={{ color: '#EF4444', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
                  <AlertTriangle size={14} aria-hidden="true" /> Atrasada:
                </span>
              )}
              <span>{task.dueDate.split('-').reverse().join('/')}</span>
            </span>
          ) : (
            '—'
          )}
        </td>
        {timeTrackingEnabled && (
          <td style={{ ...cell, color: 'var(--accent-cyan)' }}>
            {task.timeSpentMinutes || 0}m / {task.timeEstimateMinutes || 0}m
          </td>
        )}
        <td style={cell}>
          <Button
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              onOpen(task);
            }}
            style={{ display: 'flex' }}
          >
            <Eye size={14} /> Detalhes
          </Button>
        </td>
      </tr>
      {isExpanded && (
        <tr className="tlr-checklist-row">
          <td colSpan={colCount} className="tlr-checklist-cell">
            <ul id={panelId} className="tlr-checklist" aria-label={`Checklist de ${task.title}`}>
              {checklists.map((chk) => {
                const busy = Boolean(pendingItems[chk.id]);
                return (
                  <li key={chk.id}>
                    {canEdit ? (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={chk.done}
                        aria-busy={busy || undefined}
                        disabled={busy}
                        className={chk.done ? 'tlr-item tlr-item--done' : 'tlr-item'}
                        onClick={() => handleToggleItem(chk.id)}
                      >
                        {chk.done ? (
                          <CheckSquare size={16} color="var(--accent-green)" aria-hidden="true" />
                        ) : (
                          <Square size={16} color="var(--text-dim)" aria-hidden="true" />
                        )}
                        <span className="tlr-item-title">{chk.title}</span>
                      </button>
                    ) : (
                      <span className={chk.done ? 'tlr-item tlr-item--readonly tlr-item--done' : 'tlr-item tlr-item--readonly'}>
                        {chk.done ? (
                          <CheckSquare size={16} color="var(--accent-green)" aria-hidden="true" />
                        ) : (
                          <Square size={16} color="var(--text-dim)" aria-hidden="true" />
                        )}
                        <span className="tlr-item-title">{chk.title}</span>
                        <span className="sr-only">{chk.done ? '(concluído)' : '(pendente)'}</span>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
}
