import { useState } from 'react';
import type { CSSProperties, SyntheticEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { STATUS_CONFIG, type Task, type TaskStatus } from './taskTypes';
import './TaskStatusSelect.css';

/** Mesma ordem das colunas do quadro e dos botões "Mover Status" do drawer. */
export const TASK_STATUS_ORDER: TaskStatus[] = ['TODO', 'IN_PROGRESS', 'WAITING', 'AWAITING_APPROVAL', 'DONE'];

interface TaskStatusSelectProps {
  task: Task;
  /** false: mostra só o selo (mesma regra do drawer/arrastar: só a agência muda status). */
  canEdit: boolean;
  /**
   * Mesmo caminho do drawer e do arrastar no quadro (motivo do WAITING, confirmação de visibilidade,
   * atualização otimista com desfazer). Lança erro em falha; retorna false se a pessoa cancelou.
   */
  onRequestStatusChange: (task: Task, newStatus: TaskStatus) => Promise<boolean>;
  onError: (message: string) => void;
}

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** Status da tarefa na lista: selo colorido que vira um select nativo para quem pode editar. */
export function TaskStatusSelect({ task, canEdit, onRequestStatusChange, onError }: TaskStatusSelectProps) {
  const [busy, setBusy] = useState(false);
  const conf = STATUS_CONFIG[task.status] || STATUS_CONFIG.TODO;
  const colorVars = {
    '--tss-color': conf.color,
    '--tss-bg': conf.bg,
    '--tss-border': conf.border,
  } as CSSProperties;

  if (!canEdit) {
    return (
      <span className="tss-badge" style={colorVars}>
        {conf.label}
      </span>
    );
  }

  const handleChange = async (next: TaskStatus) => {
    if (next === task.status || busy) return;
    setBusy(true);
    try {
      await onRequestStatusChange(task, next);
    } catch (err: any) {
      onError(err?.message || 'Erro ao alterar o status. A alteração foi desfeita.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="tss-wrap" style={colorVars} onClick={stop} onKeyDown={stop}>
      <select
        className="tss-select"
        value={task.status}
        disabled={busy}
        aria-busy={busy || undefined}
        aria-label={`Status da tarefa ${task.title}`}
        onClick={stop}
        onKeyDown={stop}
        onChange={(e) => handleChange(e.target.value as TaskStatus)}
      >
        {TASK_STATUS_ORDER.map((st) => (
          <option key={st} value={st}>
            {STATUS_CONFIG[st].label}
          </option>
        ))}
      </select>
      <ChevronDown size={12} className="tss-chevron" aria-hidden="true" />
    </span>
  );
}
