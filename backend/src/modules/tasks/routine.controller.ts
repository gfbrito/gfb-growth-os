import { orgScope, requireOrganization, requireScopedClient, scopedClientIds } from "../../middlewares/orgScope.js";
import { routineOrgWhere, taskOrgFilter, taskOrganizationFor } from "./taskOrg.js";
import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { MockTask, MockTaskRoutine, MockRoutineTemplate, TaskRecurrence } from "../../services/domainTypes.js";
import { prisma, nowIso, todayDate, genId, toJson } from "../../services/db.js";
import { endTaskSeries, lockSeries } from "./recurrence.service.js";
import { normalizeTemplate, toRoutine, toSubscription, taskCreateData, historyData, gravarHistorico, resolverAutor, Db } from "./task.mapper.js";
import { assertAssignableUser, assertClientExists } from "./task.validation.js";
import {
  ExistingSeries,
  PlannedCreate,
  ReconcilePlan,
  ScheduleOverrides,
  normalizeOverrides,
  planSubscriptionReconcile,
  readOverrides,
} from "./routineSchedule.js";

/** Chave da inscrição de rotina da própria agência (tarefas internas, sem cliente). */
export const AGENCY_SUBSCRIPTION_KEY = "__agency__";

/**
 * GET /api/task-routines
 * Lista todas as rotinas operacionais
 */
export async function listTaskRoutines(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const rows = await prisma.taskRoutine.findMany({ where: routineOrgWhere(orgScope(req).organizationId), orderBy: { createdAt: "asc" } });
  res.json({ routines: rows.map(toRoutine) });
}

/**
 * POST /api/task-routines
 * Cria uma nova rotina com modelos
 */
export async function createTaskRoutine(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const { name, description, templates } = req.body ?? {};

  if (!name || !String(name).trim() || String(name).trim().length > 140) {
    res.status(400).json({ error: "Nome da rotina é obrigatório" });
    return;
  }

  const now = new Date();
  const row = await prisma.taskRoutine.create({
    data: {
      id: genId("rtn"),
      organizationId: (req.user as any)?.organizationId ?? null,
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
 * Edita uma rotina existente. Se a agenda de um modelo mudou (dias da semana, frequência,
 * dia do mês), reconcilia as séries das inscrições ativas: dia removido → série encerrada
 * (ocorrência A Fazer removida, como ao desligar a rotina); dia novo → série criada; dia
 * mantido → nada. `?dryRun=1` só devolve a prévia (nada é gravado).
 */
export async function updateTaskRoutine(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const id = String(req.params.id);
  const user = req.user as any;
  const dryRun = isDryRun(req);

  const { name, description, templates } = req.body ?? {};
  if (name !== undefined && (!String(name).trim() || String(name).trim().length > 140)) {
    res.status(400).json({ error: "Nome da rotina é obrigatório (até 140 caracteres)" });
    return;
  }
  const nextTemplates: MockRoutineTemplate[] | null = Array.isArray(templates) ? templates.map(normalizeTemplate) : null;

  const result = await prisma.$transaction(
    async (tx) => {
      const autorId = await resolverAutor(tx, user?.id);
      // Mesma ordem em todo lugar: rotina → inscrições → séries
      const locked = await lockRoutine(tx, id, orgScope(req).organizationId, "UPDATE");
      if (locked.length === 0) return null;
      const before = toRoutine((await tx.taskRoutine.findUnique({ where: { id } }))!);

      const summary = emptySummary();
      if (nextTemplates) {
        const subs = await lockSubscriptionsOfRoutine(tx, id);
        const after: MockTaskRoutine = {
          ...before,
          name: name !== undefined ? String(name).trim() : before.name,
          templates: nextTemplates,
        };
        for (const sub of subs) {
          if (!sub.enabled) continue;
          const overrides = readOverrides(sub.scheduleOverrides);
          const existing = await loadExistingSeries(tx, sub.seriesIds ?? []);
          const plan = planSubscriptionReconcile({
            previousTemplates: before.templates,
            templates: nextTemplates,
            previousOverrides: overrides,
            overrides,
            existing,
            today: todayDate(),
          });
          addToSummary(summary, sub.clientId, plan);
          if (dryRun || (plan.create.length === 0 && plan.end.length === 0 && plan.identified.length === 0)) continue;
          const seriesIds = await applyReconcilePlan(tx, plan, {
            routine: after,
            clientId: sub.clientId === AGENCY_SUBSCRIPTION_KEY ? null : sub.clientId,
            assignedUserId: sub.assignedUserId ?? null,
            user,
            authorId: autorId,
            seriesIds: sub.seriesIds ?? [],
          });
          await tx.clientRoutineSubscription.update({
            where: { clientId_routineId: { clientId: sub.clientId, routineId: id } },
            data: { seriesIds },
          });
        }
      }
      if (dryRun) return { routine: null, summary };

      const row = await tx.taskRoutine.update({
        where: { id },
        data: {
          ...(name !== undefined ? { name: String(name).trim() } : {}),
          ...(description !== undefined ? { description: String(description).trim() } : {}),
          ...(nextTemplates ? { templates: toJson(nextTemplates) } : {}),
          updatedAt: new Date(),
        },
      });
      return { routine: toRoutine(row), summary };
    },
    RECONCILE_TX
  );

  if (!result) {
    res.status(404).json({ error: "Rotina não encontrada" });
    return;
  }
  if (dryRun) {
    res.json({ preview: result.summary });
    return;
  }
  res.json({ routine: result.routine, reconcile: result.summary });
}

/**
 * DELETE /api/task-routines/:id
 * Exclui uma rotina. Antes encerra as séries de todas as inscrições (clientes e agência)
 * e remove as ocorrências ainda não iniciadas — senão continuariam recorrendo sem
 * nenhuma tela para desligá-las.
 */
export async function deleteTaskRoutine(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const id = String(req.params.id);
  const user = req.user as any;

  const found = await prisma.$transaction(async (tx) => {
    const autorId = await resolverAutor(tx, user?.id);
    // Mesma ordem da edição: rotina → inscrições
    const routine = await lockRoutine(tx, id, orgScope(req).organizationId, "UPDATE");
    if (routine.length === 0) return false;
    await tx.$queryRaw`SELECT 1 FROM client_routine_subscriptions WHERE routine_id = ${id} FOR UPDATE`;
    const subs = await tx.clientRoutineSubscription.findMany({ where: { routineId: id } });
    await stopSeries(tx, subs.flatMap((s) => s.seriesIds ?? []), user?.name || "Usuário", autorId);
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
    where: { clientId: { in: await scopedClientIds(req) } },
  });
  res.json({ subscriptions: rows.map(toSubscription) });
}

/**
 * GET /api/clients/:clientId/task-routines
 * Inscrições de rotinas de um cliente (a tela de rotinas usa para mostrar o que está ativo)
 */
export async function listRoutinesOfClient(req: Request, res: Response): Promise<void> {
  const clientId = String(req.params.clientId);
  if (!await requireScopedClient(req, res, clientId)) return;
  const rows = await prisma.clientRoutineSubscription.findMany({ where: { clientId } });
  res.json({ subscriptions: rows.map(toSubscription) });
}

/** GET /api/agency/task-routines — inscrições de rotinas da própria agência. */
export async function listAgencyRoutines(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const visible = await prisma.taskRoutine.findMany({ where: routineOrgWhere(orgScope(req).organizationId), select: { id: true } });
  const rows = await prisma.clientRoutineSubscription.findMany({
    where: { clientId: AGENCY_SUBSCRIPTION_KEY, routineId: { in: visible.map((r) => r.id) } },
  });
  res.json({ subscriptions: rows.map(toSubscription) });
}

/**
 * Trava a rotina se ela é visível para a organização (dela ou antiga, sem organization_id).
 * Rotina de outra organização volta vazia = 404, como se não existisse.
 */
async function lockRoutine(tx: Db, id: string, organizationId: string | undefined, mode: "UPDATE" | "SHARE") {
  const org = organizationId ?? null;
  return (tx as any).$queryRaw(Prisma.sql`SELECT id FROM task_routines WHERE id = ${id}
    AND (${org}::text IS NULL OR organization_id IS NULL OR organization_id = ${org}::text)
    FOR ${Prisma.raw(mode)}`) as Promise<{ id: string }[]>;
}

/**
 * Encerra séries e remove (soft delete) as ocorrências abertas ainda não iniciadas (TODO).
 * Ocorrências em andamento ficam, só sem gerar a próxima.
 */
async function stopSeries(db: Db, seriesIds: string[], authorName: string, authorId: string | null = null): Promise<number> {
  if (seriesIds.length === 0) return 0;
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
    await gravarHistorico(db, untouched.map((t) => historyData({ taskId: t.id, type: "DELETED", authorName, authorId, createdAt: now })));
  }
  return untouched.length;
}

/**
 * Ativa/desativa uma rotina para um cliente ou para a agência (target.clientId = null),
 * e ajusta os dias deste cliente (`scheduleOverrides`).
 * Idempotente: ativar uma rotina já ativa sem `scheduleOverrides` não cria nada. A rotina
 * (FOR SHARE) e a linha da inscrição (FOR UPDATE) são travadas para que dois cliques
 * simultâneos — ou uma edição da rotina ao mesmo tempo — não criem séries em dobro.
 * `?dryRun=1` devolve só a prévia (quantas tarefas cria/encerra).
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
  const hasOverrides = req.body != null && Object.prototype.hasOwnProperty.call(req.body, "scheduleOverrides");
  const dryRun = isDryRun(req);
  const subClientId = target.clientId ?? AGENCY_SUBSCRIPTION_KEY;
  const subKey = { clientId_routineId: { clientId: subClientId, routineId } };
  const today = todayDate();
  const authorName = user?.name || "Usuário";

  if (!enabled) {
    if (dryRun) {
      const sub = await prisma.clientRoutineSubscription.findUnique({ where: subKey });
      const existing = sub?.enabled ? await loadExistingSeries(prisma, sub.seriesIds ?? []) : [];
      const live = existing.filter((s) => !s.ended);
      res.json({
        preview: {
          createdCount: 0,
          endedCount: live.length,
          removedTaskCount: live.reduce((n, s) => n + s.openTodo, 0),
          keptStartedCount: live.reduce((n, s) => n + s.openStarted, 0),
          subscriptionCount: sub?.enabled ? 1 : 0,
          changes: [],
        },
      });
      return;
    }
    // DESATIVAR: não exige que a rotina ainda exista
    const subscriptionRow = await prisma.$transaction(async (tx) => {
      const autorId = await resolverAutor(tx, user?.id);
      // Trava a inscrição (mesma ordem do ativar) antes de ler as séries
      const locked = await tx.$queryRaw<{ enabled: boolean }[]>`SELECT enabled FROM client_routine_subscriptions
        WHERE client_id = ${subClientId} AND routine_id = ${routineId} FOR UPDATE`;
      if (locked.length === 0) return null;
      const existing = await tx.clientRoutineSubscription.findUnique({ where: subKey });
      if (!existing) return null;
      await stopSeries(tx, existing.seriesIds ?? [], authorName, autorId);
      // Os dias ajustados do cliente ficam guardados para quando a rotina for religada
      return tx.clientRoutineSubscription.update({ where: subKey, data: { enabled: false, seriesIds: [] } });
    });
    res.json({
      success: true,
      enabled: false,
      subscription: subscriptionRow ? toSubscription(subscriptionRow) : undefined,
    });
    return;
  }

  // ATIVAR (ou ajustar os dias de uma inscrição ativa)
  if (target.clientId) await assertClientExists(target.clientId, user?.organizationId);
  if (assignedUserId) await assertAssignableUser(assignedUserId, user?.organizationId);

  type Outcome =
    | { kind: "not_found" }
    | { kind: "preview"; summary: ReconcileSummary }
    | { kind: "done"; row: Awaited<ReturnType<typeof prisma.clientRoutineSubscription.update>>; summary: ReconcileSummary };

  const outcome: Outcome = await prisma.$transaction(async (tx): Promise<Outcome> => {
    const autorId = await resolverAutor(tx, user?.id);
    const routineLock = await lockRoutine(tx, routineId, orgScope(req).organizationId, "SHARE");
    if (routineLock.length === 0) return { kind: "not_found" };
    const routine = toRoutine((await tx.taskRoutine.findUnique({ where: { id: routineId } }))!);
    const newOverrides = hasOverrides ? normalizeOverrides(req.body.scheduleOverrides, routine.templates) : undefined;

    if (!dryRun) {
      await tx.$executeRaw`INSERT INTO client_routine_subscriptions (client_id, routine_id, enabled, series_ids)
        VALUES (${subClientId}, ${routineId}, false, '{}') ON CONFLICT DO NOTHING`;
    }
    await tx.$queryRaw`SELECT 1 FROM client_routine_subscriptions
      WHERE client_id = ${subClientId} AND routine_id = ${routineId} FOR UPDATE`;
    const current = await tx.clientRoutineSubscription.findUnique({ where: subKey });
    const summary = emptySummary();

    if (current?.enabled) {
      if (!hasOverrides) return { kind: "done", row: current, summary };
      // Ajuste de dias deste cliente: reconcilia só os modelos cuja agenda mudou
      const existing = await loadExistingSeries(tx, current.seriesIds ?? []);
      const plan = planSubscriptionReconcile({
        previousTemplates: routine.templates,
        templates: routine.templates,
        previousOverrides: readOverrides(current.scheduleOverrides),
        overrides: newOverrides,
        existing,
        today,
      });
      addToSummary(summary, subClientId, plan);
      if (dryRun) return { kind: "preview", summary };
      const seriesIds = await applyReconcilePlan(tx, plan, {
        routine,
        clientId: target.clientId,
        assignedUserId: current.assignedUserId ?? null,
        user,
        authorId: autorId,
        seriesIds: current.seriesIds ?? [],
      });
      const row = await tx.clientRoutineSubscription.update({
        where: subKey,
        data: { seriesIds, scheduleOverrides: overridesData(newOverrides ?? null) },
      });
      return { kind: "done", row, summary };
    }

    // Ativação: uma série por dia de cada modelo (dias do cliente, se houver ajuste guardado)
    const overrides = hasOverrides ? newOverrides ?? null : (current ? readOverrides(current.scheduleOverrides) : null);
    const plan = planSubscriptionReconcile({
      previousTemplates: [],
      templates: routine.templates,
      overrides,
      existing: [],
      today,
      allTemplates: true,
    });
    addToSummary(summary, subClientId, plan);
    if (dryRun) return { kind: "preview", summary };
    const seriesIds = await applyReconcilePlan(tx, plan, {
      routine,
      clientId: target.clientId,
      assignedUserId,
      user,
      authorId: autorId,
      seriesIds: [],
    });
    const row = await tx.clientRoutineSubscription.update({
      where: subKey,
      data: {
        enabled: true,
        assignedUserId,
        seriesIds,
        ...(hasOverrides ? { scheduleOverrides: overridesData(newOverrides ?? null) } : {}),
      },
    });
    return { kind: "done", row, summary };
  }, RECONCILE_TX);

  if (outcome.kind === "not_found") {
    res.status(404).json({ error: "Rotina não encontrada" });
    return;
  }
  if (outcome.kind === "preview") {
    res.json({ preview: outcome.summary });
    return;
  }
  res.json({
    success: true,
    enabled: true,
    subscription: toSubscription(outcome.row),
    createdCount: outcome.summary.createdCount,
    endedCount: outcome.summary.endedCount,
    removedTaskCount: outcome.summary.removedTaskCount,
  });
}

// ---------------------------------------------------------------------------
// Reconciliação de séries (dias da semana por modelo / por cliente)
// ---------------------------------------------------------------------------

/** Transações que reconciliam várias inscrições podem passar dos 5s padrão. */
const RECONCILE_TX = { timeout: 30_000, maxWait: 10_000 } as const;

function isDryRun(req: Request): boolean {
  const q = req.query?.dryRun;
  return q === "1" || q === "true" || req.body?.dryRun === true;
}

function overridesData(ov: ScheduleOverrides | null): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return ov ? toJson(ov) : Prisma.DbNull;
}

export interface ReconcileSummary {
  createdCount: number;
  endedCount: number;
  /** ocorrências A Fazer das séries encerradas (removidas) */
  removedTaskCount: number;
  /** ocorrências já iniciadas das séries encerradas (ficam, sem gerar a próxima) */
  keptStartedCount: number;
  subscriptionCount: number;
  changes: Array<{
    clientId: string;
    created: Array<{ templateId: string; title: string; weekday?: number; dayOfMonth?: number; dueDate: string }>;
    ended: Array<{ seriesId: string; title: string; weekday?: number | null; dayOfMonth?: number | null }>;
  }>;
}

function emptySummary(): ReconcileSummary {
  return { createdCount: 0, endedCount: 0, removedTaskCount: 0, keptStartedCount: 0, subscriptionCount: 0, changes: [] };
}

function addToSummary(summary: ReconcileSummary, clientId: string, plan: ReconcilePlan): void {
  if (plan.create.length === 0 && plan.end.length === 0) return;
  summary.subscriptionCount++;
  summary.createdCount += plan.create.length;
  summary.endedCount += plan.end.length;
  summary.removedTaskCount += plan.end.reduce((n, s) => n + s.openTodo, 0);
  summary.keptStartedCount += plan.end.reduce((n, s) => n + s.openStarted, 0);
  if (summary.changes.length < 200) {
    summary.changes.push({
      clientId,
      created: plan.create.map((c) => ({
        templateId: c.template.id,
        title: c.template.title,
        weekday: c.slot.weekday,
        dayOfMonth: c.slot.dayOfMonth,
        dueDate: c.dueDate,
      })),
      ended: plan.end.map((s) => ({ seriesId: s.seriesId, title: s.title, weekday: s.weekday, dayOfMonth: s.dayOfMonth })),
    });
  }
}

/** Inscrições da rotina travadas (FOR UPDATE), na ordem estável da PK. */
async function lockSubscriptionsOfRoutine(tx: Db, routineId: string) {
  await (tx as any).$queryRaw`SELECT 1 FROM client_routine_subscriptions WHERE routine_id = ${routineId}
    ORDER BY client_id FOR UPDATE`;
  return tx.clientRoutineSubscription.findMany({ where: { routineId }, orderBy: { clientId: "asc" } });
}

/** Resumo de cada série da inscrição a partir das suas ocorrências (incluindo excluídas). */
export async function loadExistingSeries(db: Db, seriesIds: string[]): Promise<ExistingSeries[]> {
  if (seriesIds.length === 0) return [];
  const rows = await db.task.findMany({
    where: { seriesId: { in: seriesIds } },
    select: { seriesId: true, title: true, recurrence: true, seriesEndedAt: true, status: true, deletedAt: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const out: ExistingSeries[] = [];
  seriesIds.forEach((seriesId, position) => {
    const mine = rows.filter((r) => r.seriesId === seriesId);
    if (mine.length === 0) return; // sem ocorrências: não identificável, fica como está
    const live = mine.filter((r) => !r.deletedAt);
    const latest = live[0] ?? mine[0];
    const rec = (latest.recurrence ?? null) as Partial<TaskRecurrence> | null;
    const tagged = mine
      .map((r) => (r.recurrence as Partial<TaskRecurrence> | null)?.templateId)
      .find((t): t is string => typeof t === "string" && t.length > 0);
    out.push({
      seriesId,
      templateId: tagged ?? null,
      title: latest.title,
      frequency: rec?.frequency ?? null,
      weekday: rec?.weekday ?? null,
      dayOfMonth: rec?.dayOfMonth ?? null,
      anchorDate: rec?.anchorDate ?? null,
      // Todas as ocorrências excluídas = série morta (não gera mais nada): conta como encerrada
      ended: live.length === 0 || live.some((r) => r.seriesEndedAt),
      openTodo: live.filter((r) => r.status === "TODO").length,
      openStarted: live.filter((r) => r.status !== "TODO" && r.status !== "DONE").length,
      position,
    });
  });
  return out;
}

/** Monta a 1ª ocorrência de uma série nova da rotina. */
function buildSeriesTask(
  ctx: { routine: MockTaskRoutine; clientId: string | null; assignedUserId: string | null; user: any; organizationId: string | null },
  c: PlannedCreate,
  now: string
): MockTask {
  const template = c.template;
  const recurrence: TaskRecurrence = {
    frequency: c.slot.frequency,
    ...(c.slot.frequency === "MONTHLY" ? { dayOfMonth: c.slot.dayOfMonth } : { weekday: c.slot.weekday }),
    anchorDate: c.dueDate,
    templateId: template.id,
  };
  return {
    id: genId("tsk"),
    organizationId: ctx.organizationId,
    title: template.title,
    clientId: ctx.clientId,
    assignedUserId: ctx.assignedUserId,
    priority: template.priority,
    kind: "RECURRING",
    area: template.area,
    // Rotina da agência é sempre interna
    visibility: ctx.clientId ? template.visibility : "INTERNAL",
    source: "ROUTINE",
    sourceRef: ctx.routine.id,
    descriptionMarkdown: template.descriptionMarkdown?.trim()
      ? template.descriptionMarkdown
      : `Tarefa gerada automaticamente pela rotina: **${ctx.routine.name}**.`,
    status: "TODO",
    dueDate: c.dueDate,
    waitingReason: null,
    timeEstimateMinutes: 60,
    timeSpentMinutes: 0,
    seriesId: genId("ser"),
    recurrence,
    seriesEndedAt: null,
    checklists: (template.defaultChecklists || []).map((chkTitle, idx) => ({
      id: genId(`chk_${idx}`),
      title: chkTitle,
      done: false,
      position: idx,
    })),
    attachments: [],
    createdByUserId: ctx.user?.id ?? null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    deletedAt: null,
  } as MockTask;
}

/**
 * Aplica o plano dentro da transação: encerra séries (mesma semântica de desligar a
 * rotina — lock por série, ocorrência A Fazer removida, histórico preservado), cria as
 * séries novas e marca o templateId nas séries antigas identificadas.
 * Devolve o novo seriesIds da inscrição.
 */
async function applyReconcilePlan(
  tx: Db,
  plan: ReconcilePlan,
  ctx: { routine: MockTaskRoutine; clientId: string | null; assignedUserId: string | null; user: any; authorId: string | null; seriesIds: string[] }
): Promise<string[]> {
  const authorName = ctx.user?.name || "Usuário";
  const endedIds = plan.end.map((s) => s.seriesId);
  await stopSeries(tx, endedIds, authorName, ctx.authorId);

  const now = nowIso();
  // Organização do cliente; rotina da agência: a da rotina ou, se antiga, a de quem ativou
  const organizationId = plan.create.length
    ? await taskOrganizationFor(tx, ctx.clientId, ctx.routine.organizationId ?? ctx.user?.organizationId)
    : null;
  const tasks = plan.create.map((c) => buildSeriesTask({ ...ctx, organizationId }, c, now));
  if (tasks.length > 0) {
    await tx.task.createMany({ data: tasks.map(taskCreateData) });
    await gravarHistorico(tx, tasks.map((t) => historyData({ taskId: t.id, type: "CREATED", authorName: `Rotina: ${ctx.routine.name}`, authorId: ctx.authorId, createdAt: now })));
  }

  const ended = new Set(endedIds);
  for (const { seriesId, templateId } of plan.identified) {
    if (ended.has(seriesId)) continue;
    await (tx as any).$executeRaw`UPDATE tasks SET recurrence = recurrence || jsonb_build_object('templateId', ${templateId}::text)
      WHERE series_id = ${seriesId} AND jsonb_typeof(recurrence) = 'object' AND NOT (recurrence ? 'templateId')`;
  }

  return [...ctx.seriesIds.filter((id) => !ended.has(id)), ...tasks.map((t) => t.seriesId!)];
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
  if (!await requireScopedClient(req, res, clientId)) return;
  return applyRoutineSubscription(req, res, { clientId });
}

/**
 * PUT /api/agency/task-routines/:routineId
 * Ativa ou desativa uma rotina para a própria agência (tarefas internas, sem cliente).
 */
export async function setAgencyRoutine(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  // A inscrição da agência só vale para rotina visível (dela ou antiga): rotina de outra organização = 404
  const visible = await prisma.taskRoutine.findFirst({
    where: { AND: [{ id: String(req.params.routineId) }, routineOrgWhere(orgScope(req).organizationId)] },
    select: { id: true },
  });
  if (!visible) {
    res.status(404).json({ error: "Rotina não encontrada" });
    return;
  }
  return applyRoutineSubscription(req, res, { clientId: null });
}

/**
 * POST /api/tasks/:id/end-series
 * Encerrar série de uma tarefa (spec 9.1 regra 6)
 */
export async function endSeriesController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const user = req.user as any;
  const { organizationId } = orgScope(req);
  if (organizationId) {
    const clients = await scopedClientIds(req);
    const task = await prisma.task.findFirst({ where: { AND: [{ id, deletedAt: null }, await taskOrgFilter(organizationId, clients)] } });
    if (!task) { res.status(404).json({ error: "Tarefa não encontrada" }); return; }
  }
  const result = await prisma.$transaction(async (tx) => endTaskSeries(id, user?.name || "Usuário", tx, await resolverAutor(tx, user?.id)));

  if (!result.success) {
    res.status(404).json({ error: result.error });
    return;
  }

  res.json({ success: true, message: "Série encerrada com sucesso" });
}
