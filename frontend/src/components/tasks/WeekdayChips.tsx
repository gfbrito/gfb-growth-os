import React from 'react';
import type { RecurrenceFrequency, RoutineReconcilePreview } from './taskTypes';
import './WeekdayChips.css';

/** 0=Dom … 6=Sáb (mesma convenção do backend e de Date.getDay()). */
export const WEEKDAY_LETTERS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
export const WEEKDAY_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export const WEEKDAY_LONG = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];

/** Ordena seg→dom, como a semana de trabalho é lida. */
export function sortWeekdays(days: number[]): number[] {
  return [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
}

/** Dias de um modelo: weekdays novo ou o weekday legado (padrão segunda). */
export function templateWeekdays(tpl: { weekdays?: number[]; weekday?: number }): number[] {
  const valid = (tpl.weekdays || []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  if (valid.length > 0) return sortWeekdays(valid);
  return [Number.isInteger(tpl.weekday) && tpl.weekday! >= 0 && tpl.weekday! <= 6 ? tpl.weekday! : 1];
}

/** "3× por semana: seg, qua, sex" · "Toda semana: seg" · "A cada 15 dias: ter, qui" · "Todo mês: dia 5". */
export function describeRoutineSchedule(frequency: RecurrenceFrequency, weekdays: number[], dayOfMonth?: number): string {
  if (frequency === 'MONTHLY') return `Todo mês: dia ${dayOfMonth || 1}`;
  const days = sortWeekdays(weekdays).map((d) => WEEKDAY_SHORT[d]).join(', ');
  if (frequency === 'BIWEEKLY') {
    return weekdays.length > 1 ? `${weekdays.length}× a cada 15 dias: ${days}` : `A cada 15 dias: ${days}`;
  }
  return weekdays.length > 1 ? `${weekdays.length}× por semana: ${days}` : `Toda semana: ${days}`;
}

/** Texto da confirmação antes de salvar uma mudança de dias. */
export function describeReconcilePreview(p: RoutineReconcilePreview): string {
  const parts = [
    `Isso cria ${p.createdCount} e encerra ${p.endedCount} tarefa${p.endedCount === 1 ? '' : 's'} recorrente${p.endedCount === 1 ? '' : 's'} futura${p.endedCount === 1 ? '' : 's'}`,
  ];
  if (p.subscriptionCount > 1) parts[0] += ` em ${p.subscriptionCount} clientes`;
  parts[0] += '.';
  if (p.removedTaskCount > 0) {
    parts.push(`${p.removedTaskCount} ocorrência${p.removedTaskCount === 1 ? '' : 's'} ainda não iniciada${p.removedTaskCount === 1 ? '' : 's'} (A Fazer) ${p.removedTaskCount === 1 ? 'será' : 'serão'} removida${p.removedTaskCount === 1 ? '' : 's'}.`);
  }
  if (p.keptStartedCount > 0) {
    parts.push(`${p.keptStartedCount} já em andamento continua${p.keptStartedCount === 1 ? '' : 'm'}, só sem gerar a próxima.`);
  }
  parts.push('Tarefas concluídas e dias que não mudaram ficam como estão.');
  return parts.join(' ');
}

interface WeekdayChipsProps {
  value: number[];
  onChange: (days: number[]) => void;
  /** rótulo acessível do grupo */
  label: string;
  disabled?: boolean;
  size?: 'md' | 'sm';
}

/** Seletor de dias da semana (multi-seleção, mínimo 1 dia). */
export function WeekdayChips({ value, onChange, label, disabled, size = 'md' }: WeekdayChipsProps) {
  const selected = new Set(value);
  const toggle = (day: number) => {
    if (selected.has(day)) {
      if (selected.size === 1) return; // ao menos um dia
      onChange(sortWeekdays(value.filter((d) => d !== day)));
    } else {
      onChange(sortWeekdays([...value, day]));
    }
  };
  return (
    <div role="group" aria-label={label} className={`wd-chips${size === 'sm' ? ' wd-chips--sm' : ''}`}>
      {WEEKDAY_LETTERS.map((letter, day) => {
        const on = selected.has(day);
        const isLast = on && selected.size === 1;
        return (
          <button
            key={day}
            type="button"
            className={`wd-chip${on ? ' is-on' : ''}`}
            aria-pressed={on}
            aria-label={WEEKDAY_LONG[day]}
            title={isLast ? `${WEEKDAY_LONG[day]} — escolha outro dia antes de tirar este` : WEEKDAY_LONG[day]}
            disabled={disabled}
            onClick={() => toggle(day)}
          >
            {letter}
          </button>
        );
      })}
    </div>
  );
}
