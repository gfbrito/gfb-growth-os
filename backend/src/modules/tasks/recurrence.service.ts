import { MockTask, TaskRecurrence } from "../../services/domainTypes.js";
import { prisma, nowIso, todayDate, genId } from "../../services/db.js";
import { Db, taskCreateData, historyData } from "./task.mapper.js";

/**
 * Calcula a próxima data da agenda conforme regras da Parte 4 (spec 9.1):
 * - Semanal: todas as datas com aquele dia da semana.
 * - Quinzenal: anchorDate mais múltiplos de 14 dias.
 * - Mensal: o dia escolhido em cada mês; se o mês não tiver esse dia, o último dia do mês.
 *
 * Regra 2: O prazo da nova ocorrência é a primeira data da agenda DEPOIS da maior entre hoje e o prazo da ocorrência concluída.
 */
export function getNextOccurrenceDate(
  recurrence: TaskRecurrence,
  todayStr: string,
  completedDueDateStr?: string | null
): string {
  const baseDateStr = completedDueDateStr && completedDueDateStr > todayStr ? completedDueDateStr : todayStr;
  const [bY, bM, bD] = baseDateStr.split("-").map(Number);

  if (recurrence.frequency === "WEEKLY") {
    const targetWeekday = recurrence.weekday !== undefined ? recurrence.weekday : 1;
    let d = new Date(Date.UTC(bY, bM - 1, bD));
    while (true) {
      d.setUTCDate(d.getUTCDate() + 1);
      if (d.getUTCDay() === targetWeekday) {
        return d.toISOString().split("T")[0];
      }
    }
  }

  if (recurrence.frequency === "BIWEEKLY") {
    const anchor = recurrence.anchorDate || baseDateStr;
    const [aY, aM, aD] = anchor.split("-").map(Number);
    let d = new Date(Date.UTC(aY, aM - 1, aD));
    const target = new Date(Date.UTC(bY, bM - 1, bD));
    while (d <= target) {
      d.setUTCDate(d.getUTCDate() + 14);
    }
    return d.toISOString().split("T")[0];
  }

  if (recurrence.frequency === "MONTHLY") {
    let year = bY;
    let month = bM; // 1-12
    const targetDay = recurrence.dayOfMonth || 1;
    while (true) {
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const actualDay = Math.min(targetDay, lastDay);
      const cand = `${year}-${String(month).padStart(2, "0")}-${String(actualDay).padStart(2, "0")}`;
      if (cand > baseDateStr) {
        return cand;
      }
      month++;
      if (month > 12) {
        month = 1;
        year++;
      }
    }
  }

  // Fallback
  let next = new Date(Date.UTC(bY, bM - 1, bD));
  next.setUTCDate(next.getUTCDate() + 7);
  return next.toISOString().split("T")[0];
}

/**
 * Calcula o primeiro prazo de uma rotina ativada a partir de hoje (spec 9.2).
 */
export function getFirstScheduleDate(
  template: { frequency: "WEEKLY" | "BIWEEKLY" | "MONTHLY"; weekday?: number; dayOfMonth?: number },
  todayStr: string
): string {
  const [tY, tM, tD] = todayStr.split("-").map(Number);

  if (template.frequency === "WEEKLY") {
    const targetWeekday = template.weekday !== undefined ? template.weekday : 1;
    let d = new Date(Date.UTC(tY, tM - 1, tD));
    // Se hoje já for o dia da semana, começa hoje; senão busca o próximo
    while (d.getUTCDay() !== targetWeekday) {
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return d.toISOString().split("T")[0];
  }

  if (template.frequency === "BIWEEKLY") {
    const targetWeekday = template.weekday !== undefined ? template.weekday : 1;
    let d = new Date(Date.UTC(tY, tM - 1, tD));
    while (d.getUTCDay() !== targetWeekday) {
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return d.toISOString().split("T")[0];
  }

  if (template.frequency === "MONTHLY") {
    let year = tY;
    let month = tM;
    const targetDay = template.dayOfMonth || 1;
    while (true) {
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const actualDay = Math.min(targetDay, lastDay);
      const cand = `${year}-${String(month).padStart(2, "0")}-${String(actualDay).padStart(2, "0")}`;
      if (cand >= todayStr) {
        return cand;
      }
      month++;
      if (month > 12) {
        month = 1;
        year++;
      }
    }
  }

  return todayStr;
}

/**
 * Executa a lógica de recorrência na conclusão da tarefa (Regras 1, 2, 3 e 6).
 * Aceita um cliente de transação (`db`) para gravar junto com a conclusão da tarefa.
 */
export async function handleTaskCompletionRecurrence(
  task: MockTask,
  user: any,
  db: Db = prisma
): Promise<MockTask | null> {
  if (!task.seriesId || !task.recurrence || task.seriesEndedAt) {
    return null;
  }

  // Regra 3: Nunca existem duas ocorrências abertas com o mesmo seriesId.
  const openOccurrence = await db.task.findFirst({
    where: { deletedAt: null, seriesId: task.seriesId, id: { not: task.id }, status: { not: "DONE" } },
    select: { id: true },
  });
  if (openOccurrence) {
    return null;
  }

  const today = todayDate();
  const nextDueDate = getNextOccurrenceDate(task.recurrence, today, task.dueDate);
  const createdAt = new Date(Date.now() + 1000).toISOString();

  const nextTask: MockTask = {
    id: genId("tsk"),
    title: task.title,
    clientId: task.clientId,
    assignedUserId: task.assignedUserId,
    priority: task.priority,
    kind: "RECURRING",
    area: task.area,
    visibility: task.visibility,
    source: task.source || "MANUAL",
    sourceRef: task.sourceRef,
    descriptionMarkdown: task.descriptionMarkdown || "",
    status: "TODO",
    dueDate: nextDueDate,
    waitingReason: null,
    timeEstimateMinutes: task.timeEstimateMinutes || 0,
    timeSpentMinutes: 0,
    seriesId: task.seriesId,
    recurrence: task.recurrence,
    seriesEndedAt: null,
    checklists: (task.checklists || []).map((c, idx) => ({
      id: genId(`chk_${idx}`),
      title: c.title,
      done: false,
      position: idx,
    })),
    attachments: [...(task.attachments || [])],
    createdByUserId: user?.id || "usr_system",
    createdAt,
    updatedAt: createdAt,
    completedAt: null,
    deletedAt: null,
  };

  await db.task.create({ data: taskCreateData(nextTask) });
  await db.taskHistoryEvent.create({
    data: historyData({
      taskId: nextTask.id,
      type: "CREATED",
      authorName: "Sistema (Recorrência)",
    }),
  });

  return nextTask;
}

/**
 * Validação da Regra 4: Reabrir ocorrência concluída quando a seguinte já existe.
 */
export async function validateCanReopen(
  task: MockTask,
  db: Db = prisma
): Promise<{ canReopen: boolean; error?: string }> {
  if (!task.seriesId) {
    return { canReopen: true };
  }

  const others = await db.task.findMany({
    where: { deletedAt: null, seriesId: task.seriesId, id: { not: task.id } },
    select: { status: true, createdAt: true, dueDate: true },
  });

  const taskCreatedAt = new Date(task.createdAt || 0).getTime();
  const hasNewer = others.some(
    (t) =>
      t.status !== "DONE" ||
      new Date(t.createdAt || 0).getTime() > taskCreatedAt ||
      (t.dueDate && task.dueDate && t.dueDate > task.dueDate)
  );

  if (hasNewer) {
    return {
      canReopen: false,
      error: "Já existe uma ocorrência mais recente desta série",
    };
  }

  return { canReopen: true };
}

/**
 * Regra 6: Encerrar série.
 */
export async function endTaskSeries(taskId: string): Promise<{ success: boolean; error?: string }> {
  const task = await prisma.task.findFirst({
    where: { id: taskId, deletedAt: null },
    select: { seriesId: true },
  });
  if (!task || !task.seriesId) {
    return { success: false, error: "Tarefa ou série recorrente não encontrada" };
  }

  const endedAt = nowIso();

  // Atualiza todas as tarefas pertencentes à mesma série (inclui a própria tarefa)
  await prisma.task.updateMany({
    where: { seriesId: task.seriesId },
    data: { seriesEndedAt: endedAt, updatedAt: endedAt },
  });

  return { success: true };
}
