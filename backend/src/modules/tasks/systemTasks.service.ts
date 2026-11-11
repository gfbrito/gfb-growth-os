import { MockTask, TaskArea, TaskPriority } from "../../services/domainTypes.js";
import { prisma, nowIso, todayDate, genId } from "../../services/db.js";
import { toTask, taskCreateData, historyData } from "./task.mapper.js";

export interface EnsureSystemTaskParams {
  clientId?: string | null;
  sourceRef: string;
  title: string;
  area: TaskArea;
  priority: TaskPriority;
  link?: string | null;
  descriptionMarkdown?: string;
}

/**
 * Cria ou garante uma tarefa gerada pelo sistema (spec 10.1).
 * Regras:
 * - Se já existe tarefa aberta (status != DONE) com o mesmo sourceRef, não cria outra.
 * - Cria com source = 'SYSTEM', visibility = 'INTERNAL', kind = 'PROJECT', sem responsável, prazo hoje.
 * - link é guardado na tarefa e vira no detalhe o botão "Abrir onde resolver".
 */
export async function ensureSystemTask(params: EnsureSystemTaskParams): Promise<MockTask> {
  const { clientId, sourceRef, title, area, priority, link, descriptionMarkdown } = params;

  return prisma.$transaction(async (tx) => {
    // Se já existe tarefa aberta com o mesmo sourceRef, retorna ela sem duplicar
    const existingOpen = await tx.task.findFirst({
      where: { deletedAt: null, sourceRef, status: { not: "DONE" } },
    });
    if (existingOpen) {
      return toTask(existingOpen);
    }

    const now = nowIso();
    const newTask: MockTask = {
      id: genId("tsk"),
      clientId: clientId || null,
      title,
      descriptionMarkdown: descriptionMarkdown || `Tarefa gerada automaticamente pelo sistema (${sourceRef}).`,
      status: "TODO",
      priority,
      kind: "PROJECT",
      area,
      visibility: "INTERNAL",
      source: "SYSTEM",
      sourceRef,
      assignedUserId: null,
      dueDate: todayDate(),
      waitingReason: null,
      link: link || null,
      timeEstimateMinutes: 30,
      timeSpentMinutes: 0,
      seriesId: null,
      recurrence: null,
      seriesEndedAt: null,
      checklists: [],
      attachments: [],
      createdByUserId: "usr_system",
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      deletedAt: null,
    };

    await tx.task.create({ data: taskCreateData(newTask) });
    await tx.taskHistoryEvent.create({
      data: historyData({ taskId: newTask.id, type: "CREATED", authorName: "Sistema", createdAt: now }),
    });

    return newTask;
  });
}

/**
 * Move a tarefa do sistema com sourceRef para DONE (spec 10.1).
 * Registra no histórico "Concluída automaticamente".
 */
export async function resolveSystemTask(sourceRef: string): Promise<MockTask | null> {
  return prisma.$transaction(async (tx) => {
    const task = await tx.task.findFirst({
      where: { deletedAt: null, sourceRef, status: { not: "DONE" } },
    });
    if (!task) {
      return null;
    }

    const now = nowIso();
    const updated = await tx.task.update({
      where: { id: task.id },
      data: { status: "DONE", completedAt: now, updatedAt: now },
    });

    await tx.taskHistoryEvent.create({
      data: historyData({
        taskId: task.id,
        type: "STATUS_CHANGED",
        from: "TODO",
        to: "DONE",
        authorName: "Concluída automaticamente",
        createdAt: now,
      }),
    });

    return toTask(updated);
  });
}
