import React from 'react';
import { Clock, CheckSquare, AlertCircle, Building2, User, MessageSquare, Repeat, Lock } from 'lucide-react';
import {
  type Task,
  type TaskScope,
  STATUS_CONFIG,
  PRIORITY_CONFIG,
  AREA_CONFIG,
  isAgencyViewer,
} from './taskTypes';

function initialsOf(name?: string): string {
  if (!name) return '';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] || '' : '';
  return (first + last).toUpperCase();
}

interface TaskCardProps {
  task: Task;
  scope: TaskScope;
  onSelect: (task: Task) => void;
  viewerRole?: string;
  timeTrackingEnabled?: boolean;
}

export function TaskCard({
  task,
  scope,
  onSelect,
  viewerRole,
  timeTrackingEnabled = false,
}: TaskCardProps) {
  const priorityInfo = PRIORITY_CONFIG[task.priority] || PRIORITY_CONFIG.NORMAL;
  const areaInfo = task.area ? AREA_CONFIG[task.area] : null;
  const isAgencyScope = scope.kind === 'agency';
  // Arrastar (mudar status) e selo de interna dependem do papel, não do escopo
  const isAgencyRole = isAgencyViewer(viewerRole);
  const assigneeInitials = task.assignedUserId ? initialsOf(task.assigneeName) : '';

  const checklists = task.checklists || [];
  const doneChecklists = checklists.filter((c) => c.done).length;
  const totalChecklists = checklists.length;

  return (
    <div
      draggable={isAgencyRole}
      onDragStart={
        isAgencyRole
          ? (e) => {
              e.dataTransfer.setData('text/plain', task.id);
              e.dataTransfer.effectAllowed = 'move';
            }
          : undefined
      }
      onClick={() => onSelect(task)}
      style={{
        background: 'rgba(15, 23, 42, 0.75)',
        border: task.isOverdue ? '1px solid #F43F5E' : '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-lg)',
        padding: '14px 16px',
        cursor: isAgencyRole ? 'grab' : 'pointer',
        transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-3)',
        boxShadow: task.isOverdue ? '0 4px 20px rgba(244, 63, 94, 0.15)' : '0 4px 14px rgba(0, 0, 0, 0.2)',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.transform = 'translateY(-2px)';
        e.currentTarget.style.borderColor = task.isOverdue ? '#F43F5E' : 'rgba(56, 189, 248, 0.4)';
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.transform = 'translateY(0)';
        e.currentTarget.style.borderColor = task.isOverdue ? '#F43F5E' : 'var(--border-subtle)';
      }}
    >
      {/* Top Header: Area, Priority, Overdue & Visibility */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          {task.isOverdue && (
            <span
              style={{
                fontSize: 'var(--fs-xs)',
                fontWeight: 700,
                color: 'var(--white)',
                background: '#F43F5E',
                padding: '2px 7px',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                alignItems: 'center',
                gap: '3px',
              }}
            >
              <AlertCircle size={14} /> Atrasada
            </span>
          )}
          {areaInfo && (
            <span
              style={{
                fontSize: 'var(--fs-xs)',
                fontWeight: 700,
                color: 'var(--text-muted)',
                background: 'rgba(255, 255, 255, 0.05)',
                padding: '2px 7px',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-1)',
              }}
            >
              <span>{areaInfo.iconEmoji}</span>
              <span>{areaInfo.label}</span>
            </span>
          )}

          {isAgencyRole && task.visibility === 'INTERNAL' && (
            <span
              style={{
                fontSize: 'var(--fs-xs)',
                color: '#CBD5E1',
                background: 'rgba(100, 116, 139, 0.2)',
                border: '1px solid rgba(100, 116, 139, 0.3)',
                padding: '1px 6px',
                borderRadius: '4px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 'var(--space-1)',
                whiteSpace: 'nowrap',
              }}
            >
              <Lock size={14} aria-hidden="true" /> Interna
            </span>
          )}

          {task.seriesId && (
            <span
              title="Tarefa recorrente (série)"
              style={{
                fontSize: 'var(--fs-xs)',
                fontWeight: 600,
                color: '#38BDF8',
                background: 'rgba(56, 189, 248, 0.12)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                padding: '1px 6px',
                borderRadius: '4px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '3px',
              }}
            >
              <Repeat size={14} /> Recorrente
            </span>
          )}
        </div>

        <span
          style={{
            fontSize: 'var(--fs-xs)',
            fontWeight: 700,
            color: priorityInfo.color,
            background: `${priorityInfo.color}18`,
            border: `1px solid ${priorityInfo.color}35`,
            padding: '2px 8px',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          {priorityInfo.label}
        </span>
      </div>

      {/* Task Title */}
      <div style={{ fontWeight: 700, fontSize: 'var(--fs-base)', color: 'var(--white)', lineHeight: 1.35, overflowWrap: 'anywhere' }}>
        {task.title}
      </div>

      {/* Waiting Reason alert on card */}
      {task.status === 'WAITING' && task.waitingReason && (
        <div
          style={{
            fontSize: 'var(--fs-xs)',
            color: '#F59E0B',
            background: 'rgba(245, 158, 11, 0.1)',
            border: '1px solid rgba(245, 158, 11, 0.25)',
            borderRadius: 'var(--radius-sm)',
            padding: 'var(--space-1) var(--space-2)',
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-1)',
          }}
        >
          <Clock size={14} />
          <span><strong>Esperando:</strong> {task.waitingReason}</span>
        </div>
      )}

      {/* Client indicator in Agency Scope */}
      {isAgencyScope && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', fontSize: 'var(--fs-xs)', color: 'var(--accent-cyan)' }}>
          <Building2 size={14} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {task.clientName || 'Interna (Agência)'}
          </span>
        </div>
      )}

      {/* Footer Info: Checklists, Due Date & Assignee */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          paddingTop: 'var(--space-2)',
          borderTop: '1px solid rgba(255, 255, 255, 0.04)',
          fontSize: 'var(--fs-xs)',
          color: 'var(--text-dim)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
          {totalChecklists > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', color: doneChecklists === totalChecklists ? 'var(--accent-green)' : 'inherit' }}>
              <CheckSquare size={14} />
              <span>{doneChecklists}/{totalChecklists}</span>
            </div>
          )}

          {Boolean(task.commentCount && task.commentCount > 0) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '3px', color: 'var(--accent-purple)' }}>
              <MessageSquare size={14} />
              <span>{task.commentCount}</span>
            </div>
          )}

          {timeTrackingEnabled && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '3px', color: 'var(--accent-cyan)' }}>
              <Clock size={14} />
              <span>{task.timeSpentMinutes || 0}m / {task.timeEstimateMinutes || 0}m</span>
            </div>
          )}

          {task.dueDate && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-1)',
                color: task.isOverdue ? '#EF4444' : 'inherit',
                fontWeight: task.isOverdue ? 700 : 400,
              }}
            >
              {task.isOverdue ? <AlertCircle size={14} /> : <Clock size={14} />}
              <span>{task.dueDate.split('-').reverse().slice(0, 2).join('/')}</span>
            </div>
          )}
        </div>

        {/* Assignee Avatar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          {task.assigneeAvatar ? (
            <img
              src={task.assigneeAvatar}
              alt={task.assigneeName || 'Responsável'}
              title={task.assigneeName || 'Responsável'}
              style={{ width: '22px', height: '22px', borderRadius: '50%', border: '1px solid var(--accent-cyan)' }}
            />
          ) : assigneeInitials ? (
            <span
              title={task.assigneeName}
              aria-label={`Responsável: ${task.assigneeName}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '22px',
                height: '22px',
                borderRadius: '50%',
                background: 'rgba(56, 189, 248, 0.15)',
                border: '1px solid rgba(56, 189, 248, 0.4)',
                color: '#38BDF8',
                fontSize: 'var(--fs-xs)',
                fontWeight: 800,
              }}
            >
              {assigneeInitials}
            </span>
          ) : (
            <span
              title="Sem responsável"
              aria-label="Sem responsável"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '22px',
                height: '22px',
                borderRadius: '50%',
                background: 'rgba(255, 255, 255, 0.06)',
                color: 'var(--text-dim)',
              }}
            >
              <User size={14} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
