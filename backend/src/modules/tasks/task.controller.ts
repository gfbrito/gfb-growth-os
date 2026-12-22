import { orgScope, clientWhere, requireOrganization } from "../../middlewares/orgScope.js";
import { taskOrgFilter, taskOrganizationFor } from "./taskOrg.js";
import { Request, Response } from "express";
import { pushApprovalPending, pushTaskAssigned } from "../push/push.events.js";
import { Prisma } from "@prisma/client";
import { MockTask, TaskRecurrence } from "../../services/domainTypes.js";
import { prisma, nowIso, todayDate, genId, toJson, isoOrNull, toDateOrNull } from "../../services/db.js";
import { handleTaskCompletionRecurrence, validateCanReopen, lockSeries } from "./recurrence.service.js";
import { toTask, taskCreateData, historyData, gravarHistorico, resolverAutor, toHistoryEvent } from "./task.mapper.js";
import {
  TASK_STATUSES,
  TASK_PRIORITIES,
  TASK_KINDS,
  TASK_AREAS,
  TASK_VISIBILITIES,
  TaskValidationError,
  TaskConflictError,
  mapUniqueViolation,
  parseEnum,
  parseTitle,
  parseDueDate,
  parseOptionalText,
  parseMinutes,
  parseChecklists,
  parseAttachments,
  parseRecurrence,
  assertAssignableUser,
  assertClientExists,
} from "./task.validation.js";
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

/** Organização das configurações; apenas o administrador global pode usar a primeira. */
async function resolveOrganization(user: any) {
  if (user?.organizationId) {
    const org = await prisma.organization.findUnique({ where: { id: user.organizationId } });
    if (org) return org;
  }
  return user?.role === "SUPER_ADMIN" ? prisma.organization.findFirst({ orderBy: { createdAt: "asc" } }) : null;
}

/**
 * GET /api/tasks
 * Suporta filtros: clientId, status, priority, kind, area, assignedUserId, overdue, q
 * Resposta: { tasks, counts: { open, overdue, awaitingApproval, dueToday } }
 */
export async function taskOrgWhere(req: Request): Promise<Prisma.TaskWhereInput> {
  const { organizationId } = orgScope(req);
  if (!organizationId) return {};
  const clients = await prisma.client.findMany({ where: clientWhere(req), select: { id: true } });
  return taskOrgFilter(organizationId, clients.map((c) => c.id));
}

async function findActiveTask(req: Request, id: string): Promise<MockTask | null> {
  const row = await prisma.task.findFirst({ where: { AND: [{ id, deletedAt: null }, await taskOrgWhere(req)] } });
  return row ? toTask(row) : null;
}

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
  const scope: Prisma.TaskWhereInput = { deletedAt: null, AND: [await taskOrgWhere(req)] };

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

  const isClientViewer = user?.growthRole === "CLIENT_OWNER";

  // GT.3: cursor opcional. Só com GOV_TASKS_CURSOR_ENABLED=1 E o parâmetro `cursor` na URL
  // (vazio = primeira página); fora disso o caminho abaixo é o de sempre, sem nenhuma mudança.
  if (tasksCursorEnabled() && req.query.cursor !== undefined) {
    const parsed = parseTasksCursor(req.query.cursor);
    if (parsed === "invalid") {
      res.status(400).json({ error: "Cursor inválido", code: "INVALID_CURSOR" });
      return;
    }
    const limit = parseTasksLimit(req.query.limit);
    if (parsed) filters.push(tasksAfterCursor(parsed));
    const page = await prisma.task.findMany({
      where: { AND: filters },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const hasMore = page.length > limit;
    const rows = hasMore ? page.slice(0, limit) : page;
    const last = rows[rows.length - 1];
    const nextCursor = hasMore && last ? encodeTasksCursor(last.createdAt, last.id) : null;
    const enriched = await enrichTasks(rows.map(toTask), today, isClientViewer);
    res.json({ tasks: enriched, counts, nextCursor });
    return;
  }

  const rows = await prisma.task.findMany({
    where: { AND: filters },
    orderBy: { createdAt: "desc" },
  });

  const enriched = await enrichTasks(rows.map(toTask), today, isClientViewer);
  res.json({ tasks: enriched, counts });
}

/** GT.3: flag do cursor de GET /api/tasks; desligada por padrão. */
export const tasksCursorEnabled = (): boolean => process.env.GOV_TASKS_CURSOR_ENABLED === "1";

const TASKS_CURSOR_DEFAULT_LIMIT = 50;
const TASKS_CURSOR_MAX_LIMIT = 200;

function parseTasksLimit(raw: unknown): number {
  const n = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n) || n < 1) return TASKS_CURSOR_DEFAULT_LIMIT;
  return Math.min(n, TASKS_CURSOR_MAX_LIMIT);
}

/** Cursor opaco: base64url de {c: createdAt ISO ou null, i: id}. Vazio = primeira página (null). */
function encodeTasksCursor(createdAt: Date | null, id: string): string {
  return Buffer.from(JSON.stringify({ c: createdAt ? createdAt.toISOString() : null, i: id }), "utf8").toString("base64url");
}

function parseTasksCursor(raw: unknown): { c: Date | null; i: string } | null | "invalid" {
  if (typeof raw !== "string") return "invalid";
  if (raw === "") return null;
  try {
    const o = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!o || typeof o.i !== "string" || !o.i) return "invalid";
    if (o.c === null) return { c: null, i: o.i };
    if (typeof o.c !== "string") return "invalid";
    const d = new Date(o.c);
    if (Number.isNaN(d.getTime())) return "invalid";
    return { c: d, i: o.i };
  } catch {
    return "invalid";
  }
}

/** Keyset para `createdAt desc, id desc` (no Postgres o desc põe NULL primeiro). */
function tasksAfterCursor(cur: { c: Date | null; i: string }): Prisma.TaskWhereInput {
  if (cur.c === null) {
    return { OR: [{ createdAt: null, id: { lt: cur.i } }, { createdAt: { not: null } }] };
  }
  return { OR: [{ createdAt: { lt: cur.c } }, { createdAt: cur.c, id: { lt: cur.i } }] };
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

  const task = await findActiveTask(req, id);
  if (!task) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  if (isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  const isClientViewer = user?.growthRole === "CLIENT_OWNER";
  const enriched = await enrichTask(task, today, isClientViewer);
  let seriesOccurrences: any[] = [];
  if (task.seriesId) {
    const others = await prisma.task.findMany({
      where: {
        deletedAt: null,
        seriesId: task.seriesId,
        id: { not: task.id },
        ...(isScopedUser(user) ? { clientId: task.clientId } : {}),
        // Cliente não vê ocorrências internas da mesma série
        ...(isClientViewer ? { visibility: "CLIENT" } : {}),
      },
      select: { id: true, title: true, status: true, dueDate: true, completedAt: true },
    });
    seriesOccurrences = others
      .map((o) => ({ ...o, completedAt: isoOrNull(o.completedAt) }))
      .sort((a, b) => (b.completedAt || b.dueDate || "").localeCompare(a.completedAt || a.dueDate || ""));
  }

  res.json({ task: { ...enriched, seriesOccurrences } });
}

/** Visão do cliente: contagem de comentários sem os internos. */
function isClientViewer(user: any): boolean {
  return user?.growthRole === "CLIENT_OWNER";
}

/** O body trouxe a chave (undefined conta como "não veio"). */
function has(body: any, key: string): boolean {
  return body != null && Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
}

/** Tarefa em aprovação precisa estar visível ao cliente (estado final, não só o campo do body). */
function assertApprovalVisibility(task: MockTask): void {
  // Sem cliente não há quem veja: tarefa interna da agência é sempre INTERNAL
  if (!task.clientId && task.visibility === "CLIENT") {
    throw new TaskValidationError("Tarefa sem cliente (interna da agência) não pode ser visível ao cliente");
  }
  if (task.status === "AWAITING_APPROVAL" && task.visibility !== "CLIENT") {
    throw new TaskValidationError("Tarefas em aprovação precisam ter visibilidade visível ao cliente");
  }
}

/**
 * POST /api/tasks
 * Valida campos de 5.1 e grava createdByUserId
 */
export async function createTask(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const user = req.user as any;
  const today = todayDate();
  const body = req.body ?? {};

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Atendentes não podem criar tarefas" });
    return;
  }

  const isClientOwner = isClientViewer(user);
  const orgId = user?.organizationId ?? null;

  const title = parseTitle(body.title);
  const kind = isClientOwner ? "PROJECT" : has(body, "kind") ? parseEnum(body.kind, TASK_KINDS, "tipo") : "PROJECT";
  const status = isClientOwner ? "TODO" : has(body, "status") ? parseEnum(body.status, TASK_STATUSES, "status") : "TODO";
  const priority = has(body, "priority") ? parseEnum(body.priority, TASK_PRIORITIES, "prioridade") : "NORMAL";
  const area = has(body, "area") ? parseEnum(body.area, TASK_AREAS, "área") : "OTHER";
  // Cliente sempre cria com visibility = 'CLIENT'
  const visibility = isClientOwner
    ? "CLIENT"
    : has(body, "visibility")
      ? parseEnum(body.visibility, TASK_VISIBILITIES, "visibilidade")
      : "INTERNAL";
  const dueDate = has(body, "dueDate") ? parseDueDate(body.dueDate) : today;

  // Usuário restrito (e cliente) sempre grava no cliente-alvo
  const clientId: string | null =
    isClientOwner || isScopedUser(user) ? user.clientId : has(body, "clientId") && body.clientId ? String(body.clientId) : null;
  if (clientId && !isClientOwner && !isScopedUser(user)) await assertClientExists(clientId, orgId);

  // Cliente não escolhe responsável
  const assignedUserId = isClientOwner ? null : has(body, "assignedUserId") && body.assignedUserId ? String(body.assignedUserId) : null;
  if (assignedUserId) await assertAssignableUser(assignedUserId, orgId);

  let seriesId: string | null = null;
  let recurrence: TaskRecurrence | null = null;
  if (kind === "RECURRING") {
    recurrence = parseRecurrence(body.recurrence, dueDate || today);
    seriesId = genId("ser");
  }

  const now = nowIso();
  const newTask: MockTask = {
    id: genId("tsk"),
    // Organização do cliente; tarefa interna fica com a de quem cria
    organizationId: await taskOrganizationFor(prisma, clientId, orgId),
    title,
    descriptionMarkdown: parseOptionalText(body.descriptionMarkdown, "Descrição") ?? "",
    status,
    priority,
    kind,
    area,
    visibility,
    clientId,
    assignedUserId,
    source: "MANUAL",
    sourceRef: null,
    dueDate,
    waitingReason: status === "WAITING" ? parseOptionalText(body.waitingReason, "Motivo", 500) : null,
    timeEstimateMinutes: has(body, "timeEstimateMinutes") ? parseMinutes(body.timeEstimateMinutes, "Tempo estimado") : null,
    timeSpentMinutes: 0,
    seriesId,
    recurrence,
    seriesEndedAt: null,
    checklists: has(body, "checklists") ? parseChecklists(body.checklists) : [],
    attachments: has(body, "attachments") ? parseAttachments(body.attachments) : [],
    createdByUserId: user?.id ?? null,
    createdAt: now,
    updatedAt: now,
    completedAt: status === "DONE" ? now : null,
    deletedAt: null,
  };
  assertApprovalVisibility(newTask);

  await prisma
    .$transaction(async (tx) => {
      const autorId = await resolverAutor(tx, user?.id);
      await tx.task.create({ data: taskCreateData(newTask) });
      await gravarHistorico(tx, historyData({ taskId: newTask.id, type: "CREATED", authorName: user?.name || "Usuário", authorId: autorId, createdAt: now }));
      // Recorrente criada já concluída: gera a próxima ocorrência
      if (status === "DONE") await handleTaskCompletionRecurrence(newTask, user, tx);
    })
    .catch(mapUniqueViolation);

  // Push (depois de gravar): responsável (nunca quem criou) e aprovação pendente para o cliente
  if (newTask.assignedUserId) pushTaskAssigned(newTask, user);
  if (newTask.status === "AWAITING_APPROVAL") pushApprovalPending(newTask, user);

  res.status(201).json({ task: await enrichTask(newTask, today, isClientOwner) });
}

/**
 * PATCH /api/tasks/:id
 * Atualização PARCIAL: só os campos enviados mudam. A gravação só acontece se a tarefa
 * não mudou desde a leitura (updatedAt igual) — senão 409, sem sobrescrever o trabalho
 * de outra pessoa, ressuscitar tarefa excluída ou concluir duas vezes.
 */
export async function updateTask(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);
  const today = todayDate();
  const body = req.body ?? {};

  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Acesso negado" });
    return;
  }

  const original = await findActiveTask(req, id);
  if (!original) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  // RBAC 5.2: Cliente não pode editar campos de tarefa diretamente (apenas ações de aprovação)
  if (isClientViewer(user)) {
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
    has(body, "clientId") &&
    body.clientId !== original.clientId &&
    (!body.clientId || !canAccessClient(user, body.clientId) || !hasModule(user, body.clientId, ["tasks"]))
  ) {
    res.status(403).json({ error: "Acesso negado a este cliente", code: "CLIENT_ACCESS_DENIED" });
    return;
  }

  // Tela desatualizada: o cliente manda a versão que tem (updatedAt); se o servidor já
  // tem outra, 409 em vez de gravar por cima (ex.: checklist/anexos enviados inteiros).
  if (typeof body.expectedUpdatedAt === "string" && body.expectedUpdatedAt !== (original.updatedAt ?? "")) {
    throw new TaskConflictError();
  }

  const orgId = user?.organizationId ?? null;
  const authorName = user?.name || "Usuário";
  const next: MockTask = { ...original };
  const history: Prisma.TaskHistoryEventCreateManyInput[] = [];
  const track = (type: string, from: unknown, to: unknown) =>
    history.push(historyData({ taskId: id, type, from: from ?? null, to: to ?? null, authorName }));

  if (has(body, "title")) {
    const t = parseTitle(body.title);
    if (t !== original.title) track("TITLE_CHANGED", original.title, t);
    next.title = t;
  }
  if (has(body, "descriptionMarkdown")) next.descriptionMarkdown = parseOptionalText(body.descriptionMarkdown, "Descrição") ?? "";
  if (has(body, "priority")) {
    next.priority = parseEnum(body.priority, TASK_PRIORITIES, "prioridade");
    if (next.priority !== original.priority) track("PRIORITY_CHANGED", original.priority, next.priority);
  }
  if (has(body, "area")) next.area = parseEnum(body.area, TASK_AREAS, "área");
  if (has(body, "visibility")) {
    next.visibility = parseEnum(body.visibility, TASK_VISIBILITIES, "visibilidade");
    if (next.visibility !== original.visibility) track("VISIBILITY_CHANGED", original.visibility, next.visibility);
  }
  if (has(body, "clientId")) {
    const c = body.clientId ? String(body.clientId) : null;
    if (c !== (original.clientId ?? null)) {
      if (c) await assertClientExists(c, orgId);
      const names = c || original.clientId
        ? await prisma.client.findMany({
            where: { id: { in: [c, original.clientId].filter((v): v is string => Boolean(v)) } },
            select: { id: true, name: true },
          })
        : [];
      const nameOf = (cid: string | null | undefined) => (cid ? names.find((n) => n.id === cid)?.name ?? cid : "Interna");
      track("CLIENT_CHANGED", nameOf(original.clientId), nameOf(c));
    }
    next.clientId = c;
  }
  if (has(body, "assignedUserId")) {
    const a = body.assignedUserId ? String(body.assignedUserId) : null;
    if (a !== (original.assignedUserId ?? null)) {
      if (a) await assertAssignableUser(a, orgId);
      const ids = [original.assignedUserId, a].filter((v): v is string => Boolean(v));
      const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
      const nameOf = (uid: string | null | undefined) => (uid ? users.find((u) => u.id === uid)?.name ?? "Usuário removido" : "Sem responsável");
      track("ASSIGNEE_CHANGED", nameOf(original.assignedUserId), nameOf(a));
    }
    next.assignedUserId = a;
  }
  if (has(body, "dueDate")) {
    next.dueDate = parseDueDate(body.dueDate);
    if (next.dueDate !== (original.dueDate ?? null)) track("DUE_DATE_CHANGED", original.dueDate, next.dueDate);
  }
  if (has(body, "waitingReason")) next.waitingReason = parseOptionalText(body.waitingReason, "Motivo", 500);
  if (has(body, "timeEstimateMinutes")) next.timeEstimateMinutes = parseMinutes(body.timeEstimateMinutes, "Tempo estimado");
  if (has(body, "timeSpentMinutes")) next.timeSpentMinutes = parseMinutes(body.timeSpentMinutes, "Tempo gasto");
  if (has(body, "attachments")) next.attachments = parseAttachments(body.attachments);
  if (has(body, "checklists")) next.checklists = parseChecklists(body.checklists);

  // Tipo e recorrência
  let endWholeSeries = false;
  if (has(body, "kind") || has(body, "recurrence")) {
    const kind = has(body, "kind") ? parseEnum(body.kind, TASK_KINDS, "tipo") : original.kind ?? "PROJECT";
    if (kind === "RECURRING") {
      if (has(body, "recurrence") && body.recurrence !== null) {
        const rec = parseRecurrence(body.recurrence, next.dueDate || today);
        if (JSON.stringify(rec) !== JSON.stringify(original.recurrence ?? null)) {
          track("RECURRENCE_CHANGED", original.recurrence ?? null, rec);
        }
        next.recurrence = rec;
      } else if (!original.recurrence) {
        throw new TaskValidationError("Recorrência é obrigatória para tarefa recorrente");
      }
      if (original.status === "DONE" && (original.kind !== "RECURRING" || !original.seriesId || original.seriesEndedAt)) {
        throw new TaskValidationError("Reabra a tarefa antes de torná-la recorrente (a série começa na próxima conclusão)");
      }
      // Projeto virando recorrente (ou série encerrada sendo retomada ao editar a recorrência): nova série
      if (!original.seriesId || original.kind !== "RECURRING" || original.seriesEndedAt) {
        next.seriesId = genId("ser");
        next.seriesEndedAt = null;
      }
    } else if (original.kind === "RECURRING") {
      // Recorrente virando projeto: a série acaba aqui
      next.recurrence = null;
      if (original.seriesId && !original.seriesEndedAt) endWholeSeries = true;
    }
    if (kind !== (original.kind ?? "PROJECT")) track("KIND_CHANGED", original.kind ?? "PROJECT", kind);
    next.kind = kind;
  }

  let completedNow = false;
  if (has(body, "status")) {
    const status = parseEnum(body.status, TASK_STATUSES, "status");
    if (status !== "WAITING") next.waitingReason = null;

    if (status !== original.status) {
      // Regra 4: Bloquear reabertura de ocorrência antiga quando a seguinte já existe
      if (original.status === "DONE") {
        const reopenCheck = await validateCanReopen(original);
        if (!reopenCheck.canReopen) {
          res.status(400).json({ error: reopenCheck.error });
          return;
        }
        // Reaberta deixa de estar aprovada
        next.approvedAt = null;
        next.approvedByUserId = null;
      }
      track("STATUS_CHANGED", original.status, status);
      next.status = status;
      if (status === "DONE") {
        next.completedAt = nowIso();
        completedNow = true;
      } else {
        next.completedAt = null;
      }
    }
  }

  assertApprovalVisibility(next);
  next.updatedAt = nowIso();

  // Só as colunas que mudaram
  const before = taskCreateData(original) as Record<string, unknown>;
  const after = taskCreateData(next) as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  for (const key of Object.keys(after)) {
    if (key === "id" || key === "createdAt") continue;
    if (JSON.stringify(after[key]) !== JSON.stringify(before[key]) || after[key] !== before[key]) {
      if (typeof after[key] === "object" && after[key] !== null && JSON.stringify(after[key]) === JSON.stringify(before[key])) continue;
      data[key] = after[key];
    }
  }
  data.updatedAt = toDateOrNull(next.updatedAt);

  await prisma
    .$transaction(async (tx) => {
      const autorId = await resolverAutor(tx, user?.id);
      if (endWholeSeries && original.seriesId) await lockSeries(tx, original.seriesId);
      const { count } = await tx.task.updateMany({
        where: { id, deletedAt: null, updatedAt: toDateOrNull(original.updatedAt) },
        data: data as Prisma.TaskUpdateManyMutationInput,
      });
      if (count === 0) throw new TaskConflictError();

      if (history.length > 0) await gravarHistorico(tx, history.map((h) => ({ ...h, authorId: autorId })));

      if (endWholeSeries) {
        const endedAt = new Date();
        await tx.task.updateMany({
          where: { seriesId: original.seriesId!, deletedAt: null },
          data: { seriesEndedAt: endedAt },
        });
        next.seriesEndedAt = endedAt.toISOString();
      }

      // Regra 1 e 2: Criar próxima ocorrência da série recorrente
      if (completedNow) await handleTaskCompletionRecurrence(next, user, tx);

      // Regra 5: Atualizar toda a série caso applyToSeries seja verdadeiro
      if (body.applyToSeries === true && next.seriesId) {
        const seriesData = {
          ...(has(body, "title") ? { title: next.title } : {}),
          ...(has(body, "descriptionMarkdown") ? { descriptionMarkdown: next.descriptionMarkdown ?? null } : {}),
          ...(has(body, "priority") ? { priority: next.priority } : {}),
          ...(has(body, "area") ? { area: next.area ?? null } : {}),
          ...(has(body, "visibility") ? { visibility: next.visibility ?? null } : {}),
          ...(has(body, "assignedUserId") ? { assignedUserId: next.assignedUserId ?? null } : {}),
        };
        if (Object.keys(seriesData).length > 0) {
          await tx.task.updateMany({
            where: {
              seriesId: next.seriesId,
              // Restrito: nunca altera ocorrências de outro cliente
              ...(isScopedUser(user) ? { clientId: original.clientId } : {}),
              ...(seriesData.visibility === "INTERNAL"
                ? { status: { notIn: ["DONE", "AWAITING_APPROVAL"] } }
                : { status: { not: "DONE" } }),
              id: { not: id },
              deletedAt: null,
            },
            data: { ...seriesData, updatedAt: new Date() },
          });
        }
      }
    })
    .catch(mapUniqueViolation);

  // Push (depois de gravar): novo responsável e entrada em "Aguardando aprovação"
  if (next.assignedUserId && next.assignedUserId !== (original.assignedUserId ?? null)) pushTaskAssigned(next, user);
  if (next.status === "AWAITING_APPROVAL" && original.status !== "AWAITING_APPROVAL") pushApprovalPending(next, user);

  res.json({ task: await enrichTask(next, today) });
}

/**
 * PATCH /api/tasks/:id/status
 * Rota rápida para drag-and-drop de Kanban
 */
export async function updateTaskStatus(req: Request, res: Response): Promise<void> {
  return updateTask(req, res);
}

/** Carrega a tarefa para as ações de aprovação do cliente (approve/request-changes). */
async function loadForApproval(req: Request, res: Response): Promise<MockTask | null> {
  const user = req.user as any;
  if (user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Acesso negado" });
    return null;
  }
  const task = await findActiveTask(req, String(req.params.id));
  if (!task || isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return null;
  }
  return task;
}

/**
 * POST /api/tasks/:id/approve
 * Aprovação do cliente: move para DONE, grava approvedByUserId e approvedAt (spec 8.3)
 */
export async function approveTask(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const today = todayDate();
  const task = await loadForApproval(req, res);
  if (!task) return;

  if (task.status !== "AWAITING_APPROVAL") {
    res.status(409).json({ error: "Apenas tarefas em Aguardando Aprovação podem ser aprovadas" });
    return;
  }

  const now = nowIso();
  task.status = "DONE";
  task.completedAt = now;
  task.approvedByUserId = user?.id || null;
  task.approvedAt = now;
  task.updatedAt = now;

  await prisma
    .$transaction(async (tx) => {
      const autorId = await resolverAutor(tx, user?.id);
      // Condicional: duas aprovações simultâneas não geram duas próximas ocorrências
      const { count } = await tx.task.updateMany({
        where: { id: task.id, deletedAt: null, status: "AWAITING_APPROVAL" },
        data: {
          status: task.status,
          completedAt: toDateOrNull(task.completedAt),
          approvedByUserId: task.approvedByUserId,
          approvedAt: toDateOrNull(task.approvedAt),
          updatedAt: new Date(now),
        },
      });
      if (count === 0) throw new TaskConflictError("Esta tarefa já não está aguardando aprovação. Recarregue.");

      await gravarHistorico(tx, historyData({
          taskId: task.id,
          type: "APPROVED",
          from: "AWAITING_APPROVAL",
          to: "DONE",
          authorName: user?.name || "Cliente",
          authorId: autorId,
        }));

      // Regra 1 e 2: Criar próxima ocorrência da série recorrente
      await handleTaskCompletionRecurrence(task, user, tx);
    })
    .catch(mapUniqueViolation);

  res.json({ success: true, task: await enrichTask(task, today, isClientViewer(user)) });
}

/**
 * POST /api/tasks/:id/request-changes
 * Solicitação de ajustes do cliente: cria comentário e move para IN_PROGRESS (spec 8.3)
 */
export async function requestTaskChanges(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const today = todayDate();
  const task = await loadForApproval(req, res);
  if (!task) return;

  const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
  if (!comment) {
    res.status(400).json({ error: "Comentário é obrigatório para pedir ajuste" });
    return;
  }
  if (comment.length > 5000) {
    res.status(400).json({ error: "Comentário muito longo (máx. 5000 caracteres)" });
    return;
  }

  if (task.status !== "AWAITING_APPROVAL") {
    res.status(409).json({ error: "Apenas tarefas em Aguardando Aprovação podem ter ajustes solicitados" });
    return;
  }

  const now = new Date();
  task.status = "IN_PROGRESS";
  task.updatedAt = now.toISOString();

  await prisma.$transaction(async (tx) => {
    const autorId = await resolverAutor(tx, user?.id);
    const { count } = await tx.task.updateMany({
      where: { id: task.id, deletedAt: null, status: "AWAITING_APPROVAL" },
      data: { status: task.status, updatedAt: now },
    });
    if (count === 0) throw new TaskConflictError("Esta tarefa já não está aguardando aprovação. Recarregue.");
    // Registrar comentário público (cliente vê)
    await tx.taskComment.create({
      data: {
        id: genId("cmt"),
        taskId: task.id,
        authorId: user?.id || "",
        authorName: user?.name || "Cliente",
        body: comment,
        internal: false,
        createdAt: now,
      },
    });
    await gravarHistorico(tx, historyData({
        taskId: task.id,
        type: "CHANGES_REQUESTED",
        from: "AWAITING_APPROVAL",
        to: "IN_PROGRESS",
        authorName: user?.name || "Cliente",
        authorId: autorId,
        createdAt: now,
      }));
  });

  res.json({ success: true, task: await enrichTask(task, today, isClientViewer(user)) });
}


/**
 * PATCH /api/tasks/:id/checklist/:checklistId
 * Alterna um item lendo e gravando com guarda de versão (cliques rápidos em itens
 * diferentes não se apagam: em caso de corrida, relê e tenta de novo).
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

  for (let attempt = 0; attempt < 5; attempt++) {
    const task = await findActiveTask(req, id);
    if (!task || !task.checklists || isHiddenFromClient(user, task)) {
      res.status(404).json({ error: "Tarefa ou checklist não encontrado" });
      return;
    }

    const item = task.checklists.find((c) => c.id === checklistId);
    if (!item) {
      res.status(404).json({ error: "Item do checklist não encontrado" });
      return;
    }

    const previousUpdatedAt = toDateOrNull(task.updatedAt);
    item.done = !item.done;
    const updatedAt = new Date();
    task.updatedAt = updatedAt.toISOString();

    const { count } = await prisma.task.updateMany({
      where: { id: task.id, deletedAt: null, updatedAt: previousUpdatedAt },
      data: { checklists: toJson(task.checklists), updatedAt },
    });
    if (count === 1) {
      res.json({ success: true, task: await enrichTask(task, today) });
      return;
    }
  }

  throw new TaskConflictError();
}

/**
 * DELETE /api/tasks/:id
 * Exclusão lógica (deletedAt) restrita a papéis de agência. Retorna 204.
 * Excluir a ocorrência aberta de uma série ativa encerra a série (senão ela pararia
 * em silêncio, já que a próxima só nasce na conclusão).
 */
export async function deleteTask(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const id = String(req.params.id);

  if (user?.growthRole === "CLIENT_OWNER" || user?.growthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Apenas membros da agência podem excluir tarefas" });
    return;
  }

  const scope: Prisma.TaskWhereInput = { id, deletedAt: null, AND: [await taskOrgWhere(req)], ...(isScopedUser(user) ? { clientId: user.clientId || "" } : {}) };
  const task = await prisma.task.findFirst({ where: scope, select: { seriesId: true, seriesEndedAt: true, status: true } });
  if (!task) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const autorId = await resolverAutor(tx, user?.id);
    const { count } = await tx.task.updateMany({ where: scope, data: { deletedAt: now, updatedAt: now } });
    if (count === 0) throw new TaskConflictError("A tarefa já foi excluída.");
    await gravarHistorico(tx, historyData({ taskId: id, type: "DELETED", authorName: user?.name || "Usuário", authorId: autorId, createdAt: now }));
    if (task.seriesId && !task.seriesEndedAt && task.status !== "DONE") {
      await lockSeries(tx, task.seriesId);
      await tx.task.updateMany({
        where: { seriesId: task.seriesId, deletedAt: null },
        data: { seriesEndedAt: now },
      });
    }
  });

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

  const task = await findActiveTask(req, id);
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

  const task = await findActiveTask(req, id);
  if (!task) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  if (isHiddenFromClient(user, task)) {
    res.status(404).json({ error: "Tarefa não encontrada" });
    return;
  }

  const { body, internal } = req.body ?? {};
  if (typeof body !== "string" || !body.trim()) {
    res.status(400).json({ error: "Comentário não pode estar vazio" });
    return;
  }
  if (body.length > 5000) {
    res.status(400).json({ error: "Comentário muito longo (máx. 5000 caracteres)" });
    return;
  }

  // Clientes não podem criar comentários internos
  const isInternal = user?.growthRole === "CLIENT_OWNER" ? false : Boolean(internal);

  const newComment = {
    id: genId("cmt"),
    taskId: id,
    authorId: user?.id ?? "",
    authorName: user?.name || "Usuário",
    body: String(body).trim(),
    internal: isInternal,
    createdAt: new Date(),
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

  const task = await findActiveTask(req, id);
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
