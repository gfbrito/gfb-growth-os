import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { MockTask, TaskStatus, TaskPriority, TaskKind, TaskArea, TaskVisibility, TaskRecurrence } from "../../services/domainTypes.js";
import { prisma, nowIso, todayDate, genId, toJson } from "../../services/db.js";
import { handleTaskCompletionRecurrence, validateCanReopen } from "./recurrence.service.js";
import { toTask, taskCreateData, historyData, toHistoryEvent, toInt, findActiveTask } from "./task.mapper.js";
import { isScopedUser, canAccessClient, hasModule } from "../../middlewares/access.js";

/**
 * Calcula os campos derivados de várias tarefas de uma vez (spec 5.1),
 * buscando clientes, responsáveis e contagem de comentários em lote.
 */
async function enrichTasks(tasks: MockTask[], today: string, isClientViewer: boolean = false) {
  if (tasks.length === 0) return [];

  const clientIds = [...new Set(tasks.map((t) => t.clientId).filter((v): v is string => Boolean(v)))];
  const userIds = [...new Set(tasks.map((t) => t.assignedUserId).filter((v): v is string => Boolean(v)))];
  const taskIds = tasks.map((t) => t.id);

  const [clients, users, commentGroups] = await Promise.all([
    clientIds.length
      ? prisma.client.findMany({ where: { id: { in: clientIds } }, select: { id: true, name: true } })
      : Promise.resolve([] as { id: string; name: string }[]),
    userIds.length
      ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, avatarUrl: true } })
      : Promise.resolve([] as { id: string; name: string; avatarUrl: string | null }[]),
    prisma.taskComment.groupBy({
      by: ["taskId"],
      where: { taskId: { in: taskIds }, ...(isClientViewer ? { internal: false } : {}) },
      _count: { _all: true },
    }),
  ]);

  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const userMap = new Map(users.map((u) => [u.id, u]));
  const commentMap = new Map(commentGroups.map((g) => [g.taskId, g._count._all]));

  return tasks.map((task) => {
    const client = task.clientId ? clientMap.get(task.clientId) : null;
    const assignee = task.assignedUserId ? userMap.get(task.assignedUserId) : null;
    return {
      ...task,
      clientName: client ? client.name : "Interna",
      assigneeName: assignee ? assignee.name : "Sem responsável",
      assigneeAvatar: assignee ? assignee.avatarUrl ?? "" : "",
      isOverdue: Boolean(task.dueDate && task.dueDate < today && task.status !== "DONE"),
      commentCount: commentMap.get(task.id) ?? 0,
    };
  });
}

/** Versão de uma tarefa só do enriquecimento. */
async function enrichTask(task: MockTask, today: string, isClientViewer: boolean = false) {
  const [enriched] = await enrichTasks([task], today, isClientViewer);
  return enriched;
}

/**
 * Cliente (CLIENT_OWNER) só enxerga tarefas do próprio clientId com visibility = 'CLIENT'.
 * Usuário restrito (inclusive GESTOR) só enxerga tarefas do cliente-alvo; tarefa
 * interna da agência (sem cliente) fica oculta para ele.
 */
function isHiddenFromClient(user: any, task: MockTask): boolean {
  if (isScopedUser(user) && (!task.clientId || task.clientId !== user.clientId)) return true;
  return user?.growthRole === "CLIENT_OWNER" && (task.clientId !== user.clientId || task.visibility !== "CLIENT");
}

/** Organização das configurações de tarefas: a do usuário ou, na falta, a primeira. */
async function resolveOrganization(user: any) {
  if (user?.organizationId) {
    const org = await prisma.organization.findUnique({ where: { id: user.organizationId } });
    if (org) return org;
  }
  return prisma.organization.findFirst({ orderBy: { createdAt: "asc" } });
}

/**
 * GET /api/tasks
 * Suporta filtros: clientId, status, priority, kind, area, assignedUserId, overdue, q
 * Resposta: { tasks, counts: { open, overdue, awaitingApproval, dueToday } }
 */
export async function listTasks(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const today = todayDate();

  // RBAC 5.2: Atendente não tem acesso a tarefas
  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.json({
      tasks: [],
      counts: { open: 0, overdue: 0, awaitingApproval: 0, dueToday: 0 },
    });
    return;
  }

  const { clientId, status, priority, kind, area, assignedUserId, overdue, q, seriesId, source } = req.query;

  // Escopo de acesso conforme papel (sempre só tarefas não excluídas)
  const scope: Prisma.TaskWhereInput = { deletedAt: null };

  if (user?.growthRole === "CLIENT_OWNER") {
    // Cliente só vê tarefas do seu próprio clientId E com visibility = 'CLIENT'
    scope.clientId = user.clientId || "";
    scope.visibility = "CLIENT";
  } else if (isScopedUser(user)) {
    // GESTOR restrito: só tarefas do cliente-alvo (nunca as internas, sem cliente)
    scope.clientId = user.clientId || "";
  } else if (clientId) {
    // Agência vê tudo; se filtrou por clientId, restringe
    if (clientId === "internal" || clientId === "null") {
      scope.OR = [{ clientId: null }, { clientId: "" }];
    } else {
      scope.clientId = String(clientId);
    }
  }

  const notDone: Prisma.TaskWhereInput = { status: { not: "DONE" } };
  const overdueCond: Prisma.TaskWhereInput = { dueDate: { gt: "", lt: today }, status: { not: "DONE" } };
  const dueTodayCond: Prisma.TaskWhereInput = { dueDate: today, status: { not: "DONE" } };

  // Contadores calculados sobre o escopo acessível do usuário
  const [open, overdueCount, awaitingApproval, dueToday] = await Promise.all([
    prisma.task.count({ where: { AND: [scope, notDone] } }),
    prisma.task.count({ where: { AND: [scope, overdueCond] } }),
    prisma.task.count({ where: { AND: [scope, { status: "AWAITING_APPROVAL" }] } }),
    prisma.task.count({ where: { AND: [scope, dueTodayCond] } }),
  ]);
  const counts = { open, overdue: overdueCount, awaitingApproval, dueToday };

  // Aplicação dos demais filtros na listagem
  const filters: Prisma.TaskWhereInput[] = [scope];
  if (status) filters.push({ status: String(status) });
  if (priority) filters.push({ priority: String(priority) });
  if (kind) filters.push({ kind: String(kind) });
  if (area) filters.push({ area: String(area) });
  if (assignedUserId) filters.push({ assignedUserId: String(assignedUserId) });
  if (overdue === "true") filters.push(overdueCond);
  if (req.query.dueToday === "true") filters.push(dueTodayCond);
  if (q && typeof q === "string") {
    const term = q.trim();
    filters.push({
      OR: [
        { title: { contains: term, mode: "insensitive" } },
        { descriptionMarkdown: { contains: term, mode: "insensitive" } },
      ],
    });
  }
  if (seriesId) filters.push({ seriesId: String(seriesId) });
  if (source) filters.push({ source: String(source) });

  const rows = await prisma.task.findMany({
    where: { AND: filters },
    orderBy: { createdAt: "desc" },
  });

  const isClientViewer = user?.growthRole === "CLIENT_OWNER";
  const enriched = await enrichTasks(rows.map(toTask), today, isClientViewer);
  res.json({ tasks: enriched, counts });
}

/**
 * GET /api/tasks/:id
 */
export async function getTaskById(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);
  const today = todayDate();

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Acesso negado às tarefas" });
    return;
  }

  const task = await findActiveTask(id);
  if (!task) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  if (isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  const enriched = await enrichTask(task, today);
  let seriesOccurrences: any[] = [];
  if (task.seriesId) {
    const others = await prisma.task.findMany({
      where: {
        deletedAt: null,
        seriesId: task.seriesId,
        id: { not: task.id },
        ...(isScopedUser(user) ? { clientId: task.clientId } : {}),
      },
      select: { id: true, title: true, status: true, dueDate: true, completedAt: true },
    });
    seriesOccurrences = others.sort((a, b) =>
      (b.completedAt || b.dueDate || "").localeCompare(a.completedAt || a.dueDate || "")
    );
  }

  res.json({ task: { ...enriched, seriesOccurrences } });
}

/**
 * POST /api/tasks
 * Valida campos de 5.1 e grava createdByUserId
 */
export async function createTask(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const today = todayDate();

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Atendentes não podem criar tarefas" });
    return;
  }

  const {
    title,
    descriptionMarkdown,
    status,
    priority,
    dueDate,
    timeEstimateMinutes,
    kind,
    area,
    visibility,
    clientId,
    assignedUserId,
    recurrence,
    checklists,
    attachments,
  } = req.body;

  if (!title || typeof title !== "string" || !title.trim() || title.trim().length > 140) {
    res.status(400).json({ error: "Título é obrigatório e deve ter até 140 caracteres" });
    return;
  }

  const isClientOwner = user?.growthRole === "CLIENT_OWNER";
  const effectiveKind = isClientOwner ? "PROJECT" : ((kind as TaskKind) || "PROJECT");

  let seriesId: string | null = null;
  let taskRecurrence: TaskRecurrence | null = null;

  if (effectiveKind === "RECURRING" && recurrence) {
    seriesId = genId("ser");
    taskRecurrence = {
      frequency: recurrence.frequency || "WEEKLY",
      weekday: recurrence.weekday !== undefined ? Number(recurrence.weekday) : undefined,
      dayOfMonth: recurrence.dayOfMonth !== undefined ? Number(recurrence.dayOfMonth) : undefined,
      anchorDate: recurrence.anchorDate || (dueDate !== undefined ? dueDate : today),
    };
  }

  const now = nowIso();
  const newTask: MockTask = {
    id: genId("tsk"),
    title: title.trim(),
    descriptionMarkdown: descriptionMarkdown || "",
    status: isClientOwner ? "TODO" : ((status as TaskStatus) || "TODO"),
    priority: (priority as TaskPriority) || "NORMAL",
    kind: effectiveKind,
    area: (area as TaskArea) || "OTHER",
    // Cliente sempre cria com visibility = 'CLIENT' e seu próprio clientId
    visibility: isClientOwner ? "CLIENT" : ((visibility as TaskVisibility) || "INTERNAL"),
    // Usuário restrito sempre grava no cliente-alvo (não cria tarefa interna nem de outro cliente)
    clientId: isClientOwner || isScopedUser(user) ? user.clientId : (clientId !== undefined ? clientId : null),
    // Cliente não escolhe responsável
    assignedUserId: isClientOwner ? null : (assignedUserId || null),
    source: "MANUAL",
    sourceRef: null,
    dueDate: dueDate !== undefined ? dueDate : today,
    waitingReason: null,
    timeEstimateMinutes: toInt(timeEstimateMinutes),
    timeSpentMinutes: 0,
    seriesId,
    recurrence: taskRecurrence,
    seriesEndedAt: null,
    checklists: Array.isArray(checklists)
      ? checklists.map((c: any, idx: number) => ({
          id: c.id || genId(`chk_${idx}`),
          title: c.title,
          done: Boolean(c.done),
          position: c.position !== undefined ? c.position : idx,
        }))
      : [],
    attachments: Array.isArray(attachments) ? attachments : [],
    createdByUserId: user?.id ?? null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    deletedAt: null,
  };

  await prisma.$transaction([
    prisma.task.create({ data: taskCreateData(newTask) }),
    prisma.taskHistoryEvent.create({
      data: historyData({ taskId: newTask.id, type: "CREATED", authorName: user?.name || "Usuário", createdAt: now }),
    }),
  ]);

  res.status(201).json({ task: await enrichTask(newTask, today) });
}

/**
 * PATCH /api/tasks/:id
 * As alterações são calculadas numa cópia da tarefa e gravadas numa única transação
 * (tarefa + histórico + próxima ocorrência da série + applyToSeries).
 */
export async function updateTask(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);
  const today = todayDate();

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Acesso negado" });
    return;
  }

  const original = await findActiveTask(id);
  if (!original) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  // RBAC 5.2: Cliente não pode editar campos de tarefa diretamente (apenas ações de aprovação)
  if (user?.growthRole === "CLIENT_OWNER") {
    res.status(403).json({ error: "Clientes não têm permissão para editar campos da tarefa" });
    return;
  }

  if (isHiddenFromClient(user, original)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  // Restrito só move a tarefa para outro cliente seu com o módulo de tarefas (nunca para "interna")
  if (
    isScopedUser(user) &&
    req.body.clientId !== undefined &&
    req.body.clientId !== original.clientId &&
    (!req.body.clientId || !canAccessClient(user, req.body.clientId) || !hasModule(user, req.body.clientId, ["tasks"]))
  ) {
    res.status(403).json({ error: "Acesso negado a este cliente", code: "CLIENT_ACCESS_DENIED" });
    return;
  }

  const {
    title,
    descriptionMarkdown,
    status,
    priority,
    kind,
    area,
    visibility,
    clientId,
    assignedUserId,
    dueDate,
    waitingReason,
    timeEstimateMinutes,
    timeSpentMinutes,
    checklists,
    attachments,
  } = req.body;

  const currentTask: MockTask = { ...original };
  const authorName = user?.name || "Usuário";
  const history: Prisma.TaskHistoryEventCreateManyInput[] = [];

  if (title !== undefined) {
    const trimmed = String(title ?? "").trim();
    if (!trimmed || trimmed.length > 140) {
      res.status(400).json({ error: "Título deve ter entre 1 e 140 caracteres" });
      return;
    }
    currentTask.title = trimmed;
  }

  if (descriptionMarkdown !== undefined) currentTask.descriptionMarkdown = descriptionMarkdown;
  if (priority !== undefined) currentTask.priority = priority;
  if (kind !== undefined) currentTask.kind = kind;
  if (area !== undefined) currentTask.area = area;
  if (visibility !== undefined) currentTask.visibility = visibility;
  if (clientId !== undefined) currentTask.clientId = clientId;

  if (assignedUserId !== undefined && assignedUserId !== currentTask.assignedUserId) {
    const ids = [currentTask.assignedUserId, assignedUserId].filter((v): v is string => Boolean(v));
    const users = ids.length
      ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
      : [];
    const nameOf = (uid: string | null | undefined) =>
      uid ? users.find((u) => u.id === uid)?.name : "Sem responsável";
    history.push(
      historyData({
        taskId: currentTask.id,
        type: "ASSIGNEE_CHANGED",
        from: nameOf(currentTask.assignedUserId),
        to: nameOf(assignedUserId),
        authorName,
      })
    );
    currentTask.assignedUserId = assignedUserId;
  }

  if (dueDate !== undefined && dueDate !== currentTask.dueDate) {
    history.push(
      historyData({
        taskId: currentTask.id,
        type: "DUE_DATE_CHANGED",
        from: currentTask.dueDate,
        to: dueDate,
        authorName,
      })
    );
    currentTask.dueDate = dueDate;
  }

  if (waitingReason !== undefined) currentTask.waitingReason = waitingReason;
  if (timeEstimateMinutes !== undefined) currentTask.timeEstimateMinutes = toInt(timeEstimateMinutes);
  if (timeSpentMinutes !== undefined) currentTask.timeSpentMinutes = toInt(timeSpentMinutes);
  if (attachments !== undefined) currentTask.attachments = attachments;

  if (checklists !== undefined && Array.isArray(checklists)) {
    currentTask.checklists = checklists.map((c: any, idx: number) => ({
      id: c.id || genId(`chk_${idx}`),
      title: c.title,
      done: Boolean(c.done),
      position: c.position !== undefined ? c.position : idx,
    }));
  }

  let completedNow = false;

  if (status !== undefined) {
    if (status === "AWAITING_APPROVAL") {
      const effectiveVis = visibility !== undefined ? visibility : currentTask.visibility;
      if (effectiveVis !== "CLIENT") {
        res.status(400).json({ error: "Tarefas em aprovação precisam ter visibilidade visível ao cliente" });
        return;
      }
    }

    if (status === "WAITING") {
      if (waitingReason !== undefined) currentTask.waitingReason = waitingReason;
    } else {
      currentTask.waitingReason = null;
    }

    if (status !== currentTask.status) {
      // Regra 4: Bloquear reabertura de ocorrência antiga quando a seguinte já existe
      if (currentTask.status === "DONE" && status !== "DONE") {
        const reopenCheck = await validateCanReopen(currentTask);
        if (!reopenCheck.canReopen) {
          res.status(400).json({ error: reopenCheck.error });
          return;
        }
      }

      history.push(
        historyData({
          taskId: currentTask.id,
          type: "STATUS_CHANGED",
          from: currentTask.status,
          to: status,
          authorName,
        })
      );
      currentTask.status = status;
      if (status === "DONE") {
        currentTask.completedAt = nowIso();
        completedNow = true;
      } else {
        currentTask.completedAt = null;
      }
    }
  } else if (waitingReason !== undefined) {
    currentTask.waitingReason = waitingReason;
  }

  currentTask.updatedAt = nowIso();

  await prisma.$transaction(async (tx) => {
    const { id: _id, ...data } = taskCreateData(currentTask);
    await tx.task.update({ where: { id: currentTask.id }, data });

    if (history.length > 0) {
      await tx.taskHistoryEvent.createMany({ data: history });
    }

    // Regra 1 e 2: Criar próxima ocorrência da série recorrente
    if (completedNow) {
      await handleTaskCompletionRecurrence(currentTask, user, tx);
    }

    // Regra 5: Atualizar toda a série caso applyToSeries seja verdadeiro
    if (req.body.applyToSeries === true && currentTask.seriesId) {
      await tx.task.updateMany({
        where: {
          seriesId: currentTask.seriesId,
          // Restrito: nunca altera ocorrências de outro cliente
          ...(isScopedUser(user) ? { clientId: original.clientId } : {}),
          status: { not: "DONE" },
          id: { not: currentTask.id },
          deletedAt: null,
        },
        data: {
          ...(title !== undefined ? { title: currentTask.title } : {}),
          ...(descriptionMarkdown !== undefined ? { descriptionMarkdown: currentTask.descriptionMarkdown ?? null } : {}),
          ...(priority !== undefined ? { priority: currentTask.priority } : {}),
          ...(area !== undefined ? { area: currentTask.area ?? null } : {}),
          ...(visibility !== undefined ? { visibility: currentTask.visibility ?? null } : {}),
          updatedAt: nowIso(),
        },
      });
    }
  });

  res.json({ task: await enrichTask(currentTask, today) });
}

/**
 * PATCH /api/tasks/:id/status
 * Rota rápida para drag-and-drop de Kanban
 */
export async function updateTaskStatus(req: Request, res: Response): Promise<void> {
  return updateTask(req, res);
}

/**
 * POST /api/tasks/:id/approve
 * Aprovação do cliente: move para DONE, grava approvedByUserId e approvedAt (spec 8.3)
 */
export async function approveTask(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);
  const today = todayDate();

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Acesso negado" });
    return;
  }

  const task = await findActiveTask(id);
  if (!task) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  if (isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  if (task.status !== "AWAITING_APPROVAL") {
    res.status(409).json({ error: "Apenas tarefas em Aguardando Aprovação podem ser aprovadas" });
    return;
  }

  const now = nowIso();
  task.status = "DONE";
  task.completedAt = now;
  task.approvedByUserId = user?.id || "usr_client";
  task.approvedAt = now;
  task.updatedAt = now;

  await prisma.$transaction(async (tx) => {
    await tx.task.update({
      where: { id: task.id },
      data: {
        status: task.status,
        completedAt: task.completedAt,
        approvedByUserId: task.approvedByUserId,
        approvedAt: task.approvedAt,
        updatedAt: task.updatedAt,
      },
    });

    // Regra 1 e 2: Criar próxima ocorrência da série recorrente
    await handleTaskCompletionRecurrence(task, user, tx);

    await tx.taskHistoryEvent.create({
      data: historyData({
        taskId: task.id,
        type: "APPROVED",
        from: "AWAITING_APPROVAL",
        to: "DONE",
        authorName: user?.name || "Cliente",
      }),
    });
  });

  res.json({ success: true, task: await enrichTask(task, today) });
}

/**
 * POST /api/tasks/:id/request-changes
 * Solicitação de ajustes do cliente: cria comentário e move para IN_PROGRESS (spec 8.3)
 */
export async function requestTaskChanges(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);
  const today = todayDate();

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Acesso negado" });
    return;
  }

  const task = await findActiveTask(id);
  if (!task) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  if (isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  const { comment } = req.body;
  if (!comment || !String(comment).trim()) {
    res.status(400).json({ error: "Comentário é obrigatório para pedir ajuste" });
    return;
  }

  if (task.status !== "AWAITING_APPROVAL") {
    res.status(409).json({ error: "Apenas tarefas em Aguardando Aprovação podem ter ajustes solicitados" });
    return;
  }

  const now = nowIso();
  task.status = "IN_PROGRESS";
  task.updatedAt = now;

  await prisma.$transaction([
    prisma.task.update({ where: { id: task.id }, data: { status: task.status, updatedAt: now } }),
    // Registrar comentário público (cliente vê)
    prisma.taskComment.create({
      data: {
        id: genId("cmt"),
        taskId: task.id,
        authorId: user?.id || "usr_client",
        authorName: user?.name || "Cliente",
        body: String(comment).trim(),
        internal: false,
        createdAt: now,
      },
    }),
    // Registrar no histórico
    prisma.taskHistoryEvent.create({
      data: historyData({
        taskId: task.id,
        type: "CHANGES_REQUESTED",
        from: "AWAITING_APPROVAL",
        to: "IN_PROGRESS",
        authorName: user?.name || "Cliente",
        createdAt: now,
      }),
    }),
  ]);

  res.json({ success: true, task: await enrichTask(task, today) });
}


/**
 * PATCH /api/tasks/:id/checklist/:checklistId
 */
export async function toggleChecklistItem(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);
  const checklistId = String(req.params.checklistId);
  const today = todayDate();

  // RBAC 5.2: Cliente não pode marcar checklist
  if (user?.growthRole === "CLIENT_OWNER" || user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Apenas membros da agência podem marcar itens de checklist" });
    return;
  }

  const task = await findActiveTask(id);
  if (!task || !task.checklists || isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa ou checklist não encontrado" });
    return;
  }

  const item = task.checklists.find((c) => c.id === checklistId);
  if (!item) {
    res.status(404).json({ error: "Item do checklist não encontrado" });
    return;
  }

  item.done = !item.done;
  task.updatedAt = nowIso();

  await prisma.task.update({
    where: { id: task.id },
    data: { checklists: toJson(task.checklists), updatedAt: task.updatedAt },
  });

  res.json({ success: true, task: await enrichTask(task, today) });
}

/**
 * DELETE /api/tasks/:id
 * Exclusão lógica (deletedAt) restrita a papéis de agência. Retorna 204.
 */
export async function deleteTask(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);

  if (user?.growthRole === "CLIENT_OWNER" || user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Apenas membros da agência podem excluir tarefas" });
    return;
  }

  const { count } = await prisma.task.updateMany({
    // Restrito só exclui tarefas do cliente-alvo
    where: { id, deletedAt: null, ...(isScopedUser(user) ? { clientId: user.clientId || "" } : {}) },
    data: { deletedAt: nowIso() },
  });
  if (count === 0) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  res.status(204).send();
}

/**
 * GET /api/tasks/:id/comments
 */
export async function listTaskComments(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Acesso negado" });
    return;
  }

  const task = await findActiveTask(id);
  if (!task) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  if (isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  const isClient = user?.growthRole === "CLIENT_OWNER";
  const comments = await prisma.taskComment.findMany({
    where: { taskId: id, ...(isClient ? { internal: false } : {}) },
    orderBy: { createdAt: "asc" },
  });

  res.json({ comments });
}

/**
 * POST /api/tasks/:id/comments
 */
export async function createTaskComment(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Acesso negado" });
    return;
  }

  const task = await findActiveTask(id);
  if (!task) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  if (isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  const { body, internal } = req.body;
  if (!body || !String(body).trim()) {
    res.status(400).json({ error: "Comentário não pode estar vazio" });
    return;
  }

  // Clientes não podem criar comentários internos
  const isInternal = user?.growthRole === "CLIENT_OWNER" ? false : Boolean(internal);

  const newComment = {
    id: genId("cmt"),
    taskId: id,
    authorId: user?.id ?? "",
    authorName: user?.name || "Gisley Fernandes",
    body: String(body).trim(),
    internal: isInternal,
    createdAt: nowIso(),
  };

  await prisma.taskComment.create({ data: newComment });

  res.status(201).json({ comment: newComment });
}

/**
 * GET /api/tasks/:id/history
 */
export async function listTaskHistory(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Acesso negado" });
    return;
  }

  const task = await findActiveTask(id);
  if (!task) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  if (isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  const rows = await prisma.taskHistoryEvent.findMany({
    where: { taskId: id },
    orderBy: { createdAt: "desc" },
  });

  res.json({ events: rows.map(toHistoryEvent) });
}

/**
 * GET /api/tasks/config
 */
export async function getTaskConfig(req: Request, res: Response): Promise<void> {
  const org = await resolveOrganization(req.user);
  res.json({ timeTrackingEnabled: Boolean(org?.timeTrackingEnabled) });
}

/**
 * PATCH /api/tasks/config
 */
export async function updateTaskConfig(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  // Configuração é da organização inteira: usuário restrito (inclusive GESTOR) não altera
  if (user?.growthRole === "CLIENT_OWNER" || user?.growthRole === "CLIENT_ATTENDANT" || isScopedUser(user)) {
    res.status(403).json({ error: "Apenas agência pode alterar configurações de tarefas" });
    return;
  }

  const org = await resolveOrganization(user);
  if (!org) {
    res.status(404).json({ error: "Organização não encontrada" });
    return;
  }

  const updated = await prisma.organization.update({
    where: { id: org.id },
    data: { timeTrackingEnabled: Boolean(req.body.timeTrackingEnabled) },
  });
  res.json({ timeTrackingEnabled: updated.timeTrackingEnabled });
}
