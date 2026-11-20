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
      where: { deletedAt: null, source: "SYSTEM", sourceRef, status: { not: "DONE" } },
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
      createdByUserId: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      deletedAt: null,
    };

    // Índice único parcial (uma tarefa de sistema aberta por sourceRef) barra corrida
    // entre dois eventos simultâneos; nesse caso devolve a que o outro criou.
    const { count } = await tx.task.createMany({ data: [taskCreateData(newTask)], skipDuplicates: true });
    if (count === 0) {
      const other = await tx.task.findFirst({
        where: { deletedAt: null, source: "SYSTEM", sourceRef, status: { not: "DONE" } },
      });
      if (other) return toTask(other);
      // A concorrente já foi concluída no meio: tenta de novo uma vez
      const retry = await tx.task.createMany({ data: [taskCreateData(newTask)], skipDuplicates: true });
      if (retry.count === 0) throw new Error(`Não foi possível criar a tarefa de sistema ${sourceRef}`);
    }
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
export async function resolveSystemTask(sourceRef: string): Promise<MockTask[]> {
  return prisma.$transaction(async (tx) => {
    // Fecha todas as abertas com esse sourceRef (inclusive duplicatas antigas)
    const open = await tx.task.findMany({
      where: { deletedAt: null, source: "SYSTEM", sourceRef, status: { not: "DONE" } },
    });
    const done: MockTask[] = [];
    for (const task of open) {
      const now = new Date();
      const { count } = await tx.task.updateMany({
        where: { id: task.id, status: { not: "DONE" }, deletedAt: null },
        data: { status: "DONE", completedAt: now, updatedAt: now, waitingReason: null },
      });
      if (count === 0) continue;
      await tx.taskHistoryEvent.create({
        data: historyData({
          taskId: task.id,
          type: "STATUS_CHANGED",
          from: task.status,
          to: "DONE",
          authorName: "Concluída automaticamente",
          createdAt: now,
        }),
      });
      done.push(toTask({ ...task, status: "DONE", completedAt: now, updatedAt: now }));
    }
    return done;
  });
}
