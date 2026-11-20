import { Request, Response } from "express";
import { MockTask } from "../../services/domainTypes.js";
import { prisma, nowIso, todayDate, genId, toJson } from "../../services/db.js";
import { getFirstScheduleDate, endTaskSeries, lockSeries } from "./recurrence.service.js";
import { normalizeTemplate, toRoutine, toSubscription, taskCreateData, historyData, Db } from "./task.mapper.js";
import { assertAssignableUser, assertClientExists } from "./task.validation.js";

/** Chave da inscrição de rotina da própria agência (tarefas internas, sem cliente). */
export const AGENCY_SUBSCRIPTION_KEY = "__agency__";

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
  const { name, description, templates } = req.body ?? {};

  if (!name || !String(name).trim() || String(name).trim().length > 140) {
    res.status(400).json({ error: "Nome da rotina é obrigatório" });
    return;
  }

  const now = new Date();
  const row = await prisma.taskRoutine.create({
    data: {
      id: genId("rtn"),
      name: String(name).trim(),
      description: description ? String(description).trim().slice(0, 2000) : "",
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

  const { name, description, templates } = req.body ?? {};
  if (name !== undefined && (!String(name).trim() || String(name).trim().length > 140)) {
    res.status(400).json({ error: "Nome da rotina é obrigatório (até 140 caracteres)" });
    return;
  }

  const row = await prisma.taskRoutine.update({
    where: { id },
    data: {
      ...(name !== undefined ? { name: String(name).trim() } : {}),
      ...(description !== undefined ? { description: String(description).trim() } : {}),
      ...(Array.isArray(templates) ? { templates: toJson(templates.map(normalizeTemplate)) } : {}),
      updatedAt: new Date(),
    },
  });

  res.json({ routine: toRoutine(row) });
}

/**
 * DELETE /api/task-routines/:id
 * Exclui uma rotina. Antes encerra as séries de todas as inscrições (clientes e agência)
 * e remove as ocorrências ainda não iniciadas — senão continuariam recorrendo sem
 * nenhuma tela para desligá-las.
 */
export async function deleteTaskRoutine(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const user = req.user as any;

  const found = await prisma.$transaction(async (tx) => {
    const routine = await tx.taskRoutine.findUnique({ where: { id }, select: { id: true } });
    if (!routine) return false;
    await tx.$queryRaw`SELECT 1 FROM client_routine_subscriptions WHERE routine_id = ${id} FOR UPDATE`;
    const subs = await tx.clientRoutineSubscription.findMany({ where: { routineId: id } });
    await stopSeries(tx, subs.flatMap((s) => s.seriesIds ?? []), user?.name || "Usuário");
    await tx.clientRoutineSubscription.deleteMany({ where: { routineId: id } });
    await tx.taskRoutine.delete({ where: { id } });
    return true;
  });

  if (!found) {
    res.status(404).json({ error: "Rotina não encontrada" });
    return;
  }

  res.status(204).send();
}

/**
 * GET /api/clients/routines
 * Lista inscrições de rotinas por cliente (sem as da agência)
 */
export async function listClientRoutines(req: Request, res: Response): Promise<void> {
  const rows = await prisma.clientRoutineSubscription.findMany({
    where: { clientId: { not: AGENCY_SUBSCRIPTION_KEY } },
  });
  res.json({ subscriptions: rows.map(toSubscription) });
}

/**
 * GET /api/clients/:clientId/task-routines
 * Inscrições de rotinas de um cliente (a tela de rotinas usa para mostrar o que está ativo)
 */
export async function listRoutinesOfClient(req: Request, res: Response): Promise<void> {
  const clientId = String(req.params.clientId);
  const rows = await prisma.clientRoutineSubscription.findMany({ where: { clientId } });
  res.json({ subscriptions: rows.map(toSubscription) });
}

/** GET /api/agency/task-routines — inscrições de rotinas da própria agência. */
export async function listAgencyRoutines(req: Request, res: Response): Promise<void> {
  const rows = await prisma.clientRoutineSubscription.findMany({ where: { clientId: AGENCY_SUBSCRIPTION_KEY } });
  res.json({ subscriptions: rows.map(toSubscription) });
}

/**
 * Encerra séries e remove (soft delete) as ocorrências abertas ainda não iniciadas (TODO).
 * Ocorrências em andamento ficam, só sem gerar a próxima.
 */
async function stopSeries(db: Db, seriesIds: string[], authorName: string): Promise<void> {
  if (seriesIds.length === 0) return;
  // Mesmo lock da conclusão: uma ocorrência concluída agora não ressuscita a série
  for (const sid of [...new Set(seriesIds)].sort()) await lockSeries(db, sid);
  const now = new Date();
  const untouched = await db.task.findMany({
    where: { seriesId: { in: seriesIds }, deletedAt: null, status: "TODO" },
    select: { id: true },
  });
  await db.task.updateMany({
    where: { seriesId: { in: seriesIds }, deletedAt: null },
    data: { seriesEndedAt: now },
  });
  if (untouched.length > 0) {
    await db.task.updateMany({
      where: { id: { in: untouched.map((t) => t.id) } },
      data: { deletedAt: now, updatedAt: now },
    });
    await db.taskHistoryEvent.createMany({
      data: untouched.map((t) => historyData({ taskId: t.id, type: "DELETED", authorName, createdAt: now })),
    });
  }
}

/**
 * Ativa/desativa uma rotina para um cliente ou para a agência (target.clientId = null).
 * Idempotente: ativar uma rotina já ativa não cria nada. A linha da inscrição é travada
 * (SELECT ... FOR UPDATE) para que dois cliques simultâneos não criem séries em dobro.
 */
async function applyRoutineSubscription(
  req: Request,
  res: Response,
  target: { clientId: string | null }
): Promise<void> {
  const user = req.user as any;
  const routineId = String(req.params.routineId);
  const enabled = Boolean(req.body?.enabled);
  const assignedUserId = req.body?.assignedUserId ? String(req.body.assignedUserId) : null;
  const subClientId = target.clientId ?? AGENCY_SUBSCRIPTION_KEY;
  const subKey = { clientId_routineId: { clientId: subClientId, routineId } };
  const today = todayDate();
  const authorName = user?.name || "Usuário";

  if (!enabled) {
    // DESATIVAR: não exige que a rotina ainda exista
    const subscriptionRow = await prisma.$transaction(async (tx) => {
      // Trava a inscrição (mesma ordem do ativar) antes de ler as séries
      const locked = await tx.$queryRaw<{ enabled: boolean }[]>`SELECT enabled FROM client_routine_subscriptions
        WHERE client_id = ${subClientId} AND routine_id = ${routineId} FOR UPDATE`;
      if (locked.length === 0) return null;
      const existing = await tx.clientRoutineSubscription.findUnique({ where: subKey });
      if (!existing) return null;
      await stopSeries(tx, existing.seriesIds ?? [], authorName);
      return tx.clientRoutineSubscription.update({ where: subKey, data: { enabled: false, seriesIds: [] } });
    });
    res.json({
      success: true,
      enabled: false,
      subscription: subscriptionRow ? toSubscription(subscriptionRow) : undefined,
    });
    return;
  }

  // ATIVAR
  if (target.clientId) await assertClientExists(target.clientId, user?.organizationId);
  if (assignedUserId) await assertAssignableUser(assignedUserId, user?.organizationId);

  const routineRow = await prisma.taskRoutine.findUnique({ where: { id: routineId } });
  if (!routineRow) {
    res.status(404).json({ error: "Rotina não encontrada" });
    return;
  }
  const routine = toRoutine(routineRow);

  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO client_routine_subscriptions (client_id, routine_id, enabled, series_ids)
      VALUES (${subClientId}, ${routineId}, false, '{}') ON CONFLICT DO NOTHING`;
    const locked = await tx.$queryRaw<{ enabled: boolean }[]>`SELECT enabled FROM client_routine_subscriptions
      WHERE client_id = ${subClientId} AND routine_id = ${routineId} FOR UPDATE`;
    if (locked[0]?.enabled) {
      const current = await tx.clientRoutineSubscription.findUnique({ where: subKey });
      return { created: 0, row: current! };
    }

    const createdSeriesIds: string[] = [];
    const createdTasks: MockTask[] = [];
    const now = nowIso();
    for (const template of routine.templates) {
      const seriesId = genId("ser");
      createdSeriesIds.push(seriesId);
      const firstDueDate = getFirstScheduleDate(template, today);
      createdTasks.push({
        id: genId("tsk"),
        title: template.title,
        clientId: target.clientId,
        assignedUserId,
        priority: template.priority,
        kind: "RECURRING",
        area: template.area,
        // Rotina da agência é sempre interna
        visibility: target.clientId ? template.visibility : "INTERNAL",
        source: "ROUTINE",
        sourceRef: routine.id,
        descriptionMarkdown: template.descriptionMarkdown?.trim()
          ? template.descriptionMarkdown
          : `Tarefa gerada automaticamente pela rotina: **${routine.name}**.`,
        status: "TODO",
        dueDate: firstDueDate,
        waitingReason: null,
        timeEstimateMinutes: 60,
        timeSpentMinutes: 0,
        seriesId,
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
        createdByUserId: user?.id ?? null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        deletedAt: null,
      });
    }

    if (createdTasks.length > 0) {
      await tx.task.createMany({ data: createdTasks.map(taskCreateData) });
      await tx.taskHistoryEvent.createMany({
        data: createdTasks.map((t) => historyData({ taskId: t.id, type: "CREATED", authorName: `Rotina: ${routine.name}`, createdAt: now })),
      });
    }
    const row = await tx.clientRoutineSubscription.update({
      where: subKey,
      data: { enabled: true, assignedUserId, seriesIds: createdSeriesIds },
    });
    return { created: createdTasks.length, row };
  });

  res.json({
    success: true,
    enabled: true,
    subscription: toSubscription(result.row),
    createdCount: result.created,
  });
}

/**
 * PUT /api/clients/:clientId/task-routines/:routineId
 * Ativa ou desativa uma rotina para um cliente (spec 9.2)
 */
export async function setClientRoutine(req: Request, res: Response): Promise<void> {
  const clientId = String(req.params.clientId);
  if (clientId === AGENCY_SUBSCRIPTION_KEY) {
    res.status(400).json({ error: "Use /api/agency/task-routines para rotinas da agência" });
    return;
  }
  return applyRoutineSubscription(req, res, { clientId });
}

/**
 * PUT /api/agency/task-routines/:routineId
 * Ativa ou desativa uma rotina para a própria agência (tarefas internas, sem cliente).
 */
export async function setAgencyRoutine(req: Request, res: Response): Promise<void> {
  return applyRoutineSubscription(req, res, { clientId: null });
}

/**
 * POST /api/tasks/:id/end-series
 * Encerrar série de uma tarefa (spec 9.1 regra 6)
 */
export async function endSeriesController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const user = req.user as any;
  const result = await prisma.$transaction((tx) => endTaskSeries(id, user?.name || "Usuário", tx));

  if (!result.success) {
    res.status(404).json({ error: result.error });
    return;
  }

  res.json({ success: true, message: "Série encerrada com sucesso" });
}
