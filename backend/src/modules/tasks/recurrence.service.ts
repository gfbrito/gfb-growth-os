import { MockTask, TaskRecurrence } from "../../services/domainTypes.js";
import { prisma, nowIso, todayDate, genId } from "../../services/db.js";
import { Db, taskCreateData, historyData, gravarHistorico } from "./task.mapper.js";
import { alignToWeekday, isValidDateOnly } from "./task.validation.js";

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
    const targetWeekday = safeWeekday(recurrence.weekday);
    const d = new Date(Date.UTC(bY, bM - 1, bD));
    // No máximo 7 passos: sempre acha o dia (weekday já normalizado para 0-6)
    for (let i = 0; i < 7; i++) {
      d.setUTCDate(d.getUTCDate() + 1);
      if (d.getUTCDay() === targetWeekday) break;
    }
    return d.toISOString().split("T")[0];
  }

  if (recurrence.frequency === "BIWEEKLY") {
    const anchor = isValidDateOnly(recurrence.anchorDate) ? recurrence.anchorDate : baseDateStr;
    const [aY, aM, aD] = anchor.split("-").map(Number);
    const d = new Date(Date.UTC(aY, aM - 1, aD));
    const target = new Date(Date.UTC(bY, bM - 1, bD));
    if (d <= target) {
      // Salto direto para o primeiro múltiplo de 14 dias depois do alvo (sem loop longo)
      const days = Math.floor((target.getTime() - d.getTime()) / 86400000);
      d.setUTCDate(d.getUTCDate() + (Math.floor(days / 14) + 1) * 14);
    }
    return d.toISOString().split("T")[0];
  }

  if (recurrence.frequency === "MONTHLY") {
    let year = bY;
    let month = bM; // 1-12
    const targetDay = safeDayOfMonth(recurrence.dayOfMonth);
    for (let guard = 0; guard < 24; guard++) {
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

  if (template.frequency === "WEEKLY" || template.frequency === "BIWEEKLY") {
    // Se hoje já for o dia da semana, começa hoje; senão o próximo (no máximo 6 passos)
    return alignToWeekday(todayStr, safeWeekday(template.weekday));
  }

  if (template.frequency === "MONTHLY") {
    let year = tY;
    let month = tM;
    const targetDay = safeDayOfMonth(template.dayOfMonth);
    for (let guard = 0; guard < 24; guard++) {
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

/** weekday de dado antigo/ruim nunca pode travar o cálculo: fora de 0-6 vira segunda (1). */
function safeWeekday(w: unknown): number {
  const n = Number(w);
  return w !== null && w !== undefined && Number.isInteger(n) && n >= 0 && n <= 6 ? n : 1;
}

function safeDayOfMonth(dm: unknown): number {
  const n = Number(dm);
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : 1;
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
  if (!task.seriesId || !task.recurrence || task.seriesEndedAt || task.kind !== "RECURRING") {
    return null;
  }

  // Serializa conclusão/encerramento da mesma série (só tem efeito dentro de transação)
  await lockSeries(db, task.seriesId);

  // A série pode ter sido encerrada depois que a tarefa foi lida
  const fresh = await db.task.findFirst({ where: { id: task.id }, select: { seriesEndedAt: true } });
  if (fresh?.seriesEndedAt) return null;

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
  const nextChecklists = Array.isArray(task.checklists) ? task.checklists : [];
  const nextAttachments = Array.isArray(task.attachments) ? task.attachments : [];

  const nextTask: MockTask = {
    id: genId("tsk"),
    // A próxima ocorrência herda a organização da série
    organizationId: task.organizationId ?? null,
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
    link: task.link ?? null,
    status: "TODO",
    dueDate: nextDueDate,
    waitingReason: null,
    timeEstimateMinutes: task.timeEstimateMinutes || 0,
    timeSpentMinutes: 0,
    seriesId: task.seriesId,
    recurrence: task.recurrence,
    seriesEndedAt: null,
    checklists: nextChecklists.map((c, idx) => ({
      id: genId(`chk_${idx}`),
      title: c.title,
      done: false,
      position: idx,
    })),
    attachments: [...nextAttachments],
    createdByUserId: user?.id ?? null,
    createdAt,
    updatedAt: createdAt,
    completedAt: null,
    deletedAt: null,
  };

  // skipDuplicates = ON CONFLICT DO NOTHING: o índice único parcial (uma aberta por série)
  // barra a duplicata sem abortar a transação
  const { count } = await db.task.createMany({ data: [taskCreateData(nextTask)], skipDuplicates: true });
  if (count === 0) return null;
  await gravarHistorico(db, historyData({
      taskId: nextTask.id,
      type: "CREATED",
      authorName: "Sistema (Recorrência)",
    }));

  return nextTask;
}

/** Lock transacional por série (pg_advisory_xact_lock), liberado no commit/rollback. */
export async function lockSeries(db: Db, seriesId: string): Promise<void> {
  if (db === prisma) return;
  await (db as any).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${seriesId}))`;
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

  const newer = await db.task.findFirst({
    where: {
      deletedAt: null,
      seriesId: task.seriesId,
      id: { not: task.id },
      OR: [
        { status: { not: "DONE" } },
        ...(task.createdAt ? [{ createdAt: { gt: new Date(task.createdAt) } }] : []),
        ...(task.dueDate ? [{ dueDate: { gt: task.dueDate } }] : []),
      ],
    },
    select: { id: true },
  });
  const hasNewer = Boolean(newer);

  if (hasNewer) {
    return {
      canReopen: false,
      error: "Já existe uma ocorrência mais recente desta série",
    };
  }

  return { canReopen: true };
}

/**
 * Regra 6: Encerrar série. Marca seriesEndedAt nas ocorrências não excluídas e grava
 * histórico na ocorrência pedida.
 */
export async function endTaskSeries(
  taskId: string,
  authorName = "Usuário",
  db: Db = prisma,
  authorId: string | null = null
): Promise<{ success: boolean; error?: string }> {
  const task = await db.task.findFirst({
    where: { id: taskId, deletedAt: null },
    select: { seriesId: true, seriesEndedAt: true },
  });
  if (!task || !task.seriesId) {
    return { success: false, error: "Tarefa ou série recorrente não encontrada" };
  }
  if (task.seriesEndedAt) return { success: true };

  await lockSeries(db, task.seriesId);
  const endedAt = new Date();
  await db.task.updateMany({
    where: { seriesId: task.seriesId, deletedAt: null },
    data: { seriesEndedAt: endedAt, updatedAt: endedAt },
  });
  await gravarHistorico(db, historyData({ taskId, type: "SERIES_ENDED", authorName, authorId, createdAt: endedAt }));

  return { success: true };
}
