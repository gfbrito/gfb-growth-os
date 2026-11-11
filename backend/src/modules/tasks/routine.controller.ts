import { Request, Response } from "express";
import { MockTask } from "../../services/domainTypes.js";
import { prisma, nowIso, todayDate, genId, toJson } from "../../services/db.js";
import { getFirstScheduleDate, endTaskSeries } from "./recurrence.service.js";
import { normalizeTemplate, toRoutine, toSubscription, taskCreateData } from "./task.mapper.js";

/**
 * GET /api/task-routines
 * Lista todas as rotinas operacionais
 */
export async function listTaskRoutines(req: Request, res: Response): Promise<void> {
  const rows = await prisma.taskRoutine.findMany({ orderBy: { createdAt: "asc" } });
  res.json({ routines: rows.map(toRoutine) });
}

/**
 * POST /api/task-routines
 * Cria uma nova rotina com modelos
 */
export async function createTaskRoutine(req: Request, res: Response): Promise<void> {
  const { name, description, templates } = req.body;

  if (!name || !String(name).trim()) {
    res.status(400).json({ error: "Nome da rotina é obrigatório" });
    return;
  }

  const now = nowIso();
  const row = await prisma.taskRoutine.create({
    data: {
      id: genId("rtn"),
      name: String(name).trim(),
      description: description ? String(description).trim() : "",
      templates: toJson(Array.isArray(templates) ? templates.map(normalizeTemplate) : []),
      createdAt: now,
      updatedAt: now,
    },
  });

  res.status(201).json({ routine: toRoutine(row) });
}

/**
 * PATCH /api/task-routines/:id
 * Edita uma rotina existente
 */
export async function updateTaskRoutine(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const existing = await prisma.taskRoutine.findUnique({ where: { id }, select: { id: true } });

  if (!existing) {
    res.status(404).json({ error: "Rotina não encontrada" });
    return;
  }

  const { name, description, templates } = req.body;

  const row = await prisma.taskRoutine.update({
    where: { id },
    data: {
      ...(name !== undefined ? { name: String(name).trim() } : {}),
      ...(description !== undefined ? { description: String(description).trim() } : {}),
      ...(Array.isArray(templates) ? { templates: toJson(templates.map(normalizeTemplate)) } : {}),
      updatedAt: nowIso(),
    },
  });

  res.json({ routine: toRoutine(row) });
}

/**
 * DELETE /api/task-routines/:id
 * Exclui uma rotina
 */
export async function deleteTaskRoutine(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const { count } = await prisma.taskRoutine.deleteMany({ where: { id } });

  if (count === 0) {
    res.status(404).json({ error: "Rotina não encontrada" });
    return;
  }

  res.status(204).send();
}

/**
 * GET /api/clients/routines
 * Lista inscrições de rotinas por cliente
 */
export async function listClientRoutines(req: Request, res: Response): Promise<void> {
  const rows = await prisma.clientRoutineSubscription.findMany();
  res.json({ subscriptions: rows.map(toSubscription) });
}

/**
 * PUT /api/clients/:clientId/task-routines/:routineId
 * Ativa ou desativa uma rotina para um cliente (spec 9.2)
 * Ativar: pede o responsável padrão e cria a primeira ocorrência de cada modelo, com source = ROUTINE
 * Desativar: encerra as séries daquele cliente
 */
export async function setClientRoutine(req: Request, res: Response): Promise<void> {
  const clientId = String(req.params.clientId);
  const routineId = String(req.params.routineId);
  const { enabled, assignedUserId } = req.body;

  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { id: true } });
  if (!client) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }

  const routineRow = await prisma.taskRoutine.findUnique({ where: { id: routineId } });
  if (!routineRow) {
    res.status(404).json({ error: "Rotina não encontrada" });
    return;
  }
  const routine = toRoutine(routineRow);

  const subKey = { clientId_routineId: { clientId, routineId } };
  const today = todayDate();

  if (Boolean(enabled)) {
    // ATIVAR ROTINA
    const createdSeriesIds: string[] = [];
    const createdTasks: MockTask[] = [];

    for (const template of routine.templates) {
      const seriesId = genId("ser");
      createdSeriesIds.push(seriesId);

      const firstDueDate = getFirstScheduleDate(template, today);
      const now = nowIso();

      createdTasks.push({
        id: genId("tsk"),
        title: template.title,
        clientId: client.id,
        assignedUserId: assignedUserId || null,
        priority: template.priority,
        kind: "RECURRING",
        area: template.area,
        visibility: template.visibility,
        source: "ROUTINE",
        sourceRef: routine.id,
        descriptionMarkdown: `Tarefa gerada automaticamente pela rotina: **${routine.name}**.`,
        status: "TODO",
        dueDate: firstDueDate,
        waitingReason: null,
        timeEstimateMinutes: 60,
        timeSpentMinutes: 0,
        seriesId: seriesId,
        recurrence: {
          frequency: template.frequency,
          weekday: template.weekday,
          dayOfMonth: template.dayOfMonth,
          anchorDate: firstDueDate,
        },
        seriesEndedAt: null,
        checklists: (template.defaultChecklists || []).map((chkTitle, idx) => ({
          id: genId(`chk_${idx}`),
          title: chkTitle,
          done: false,
          position: idx,
        })),
        attachments: [],
        createdByUserId: (req.user as any)?.id || "usr_system",
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        deletedAt: null,
      });
    }

    // Cria as ocorrências e atualiza a inscrição de forma atômica
    const subscriptionRow = await prisma.$transaction(async (tx) => {
      if (createdTasks.length > 0) {
        await tx.task.createMany({ data: createdTasks.map(taskCreateData) });
      }
      return tx.clientRoutineSubscription.upsert({
        where: subKey,
        create: {
          clientId,
          routineId,
          enabled: true,
          assignedUserId: assignedUserId || null,
          seriesIds: createdSeriesIds,
        },
        update: {
          enabled: true,
          assignedUserId: assignedUserId || null,
          ...(createdSeriesIds.length > 0 ? { seriesIds: { push: createdSeriesIds } } : {}),
        },
      });
    });

    res.json({
      success: true,
      enabled: true,
      subscription: toSubscription(subscriptionRow),
      createdCount: createdTasks.length,
    });
  } else {
    // DESATIVAR ROTINA: Encerra as séries ativas daquele cliente para essa rotina (spec 9.2)
    const subscriptionRow = await prisma.$transaction(async (tx) => {
      const existing = await tx.clientRoutineSubscription.findUnique({ where: subKey });
      if (!existing) return null;

      const endedAt = nowIso();
      if (existing.seriesIds.length > 0) {
        await tx.task.updateMany({
          where: { seriesId: { in: existing.seriesIds } },
          data: { seriesEndedAt: endedAt, updatedAt: endedAt },
        });
      }
      return tx.clientRoutineSubscription.update({ where: subKey, data: { enabled: false } });
    });

    // Sem inscrição prévia, a chave "subscription" fica ausente (como no mock)
    res.json({
      success: true,
      enabled: false,
      subscription: subscriptionRow ? toSubscription(subscriptionRow) : undefined,
    });
  }
}

/**
 * POST /api/tasks/:id/end-series
 * Encerrar série de uma tarefa (spec 9.1 regra 6)
 */
export async function endSeriesController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const result = await endTaskSeries(id);

  if (!result.success) {
    res.status(404).json({ error: result.error });
    return;
  }

  res.json({ success: true, message: "Série encerrada com sucesso" });
}
