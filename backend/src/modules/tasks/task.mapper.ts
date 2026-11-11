/**
 * Conversões entre as linhas do Prisma (Task, TaskHistoryEvent, TaskRoutine, ...)
 * e os formatos que a API sempre devolveu (interfaces Mock* de services/mockDb.ts).
 * Mantém o JSON de resposta compatível com o frontend.
 */
import { Prisma, PrismaClient } from "@prisma/client";
import type {
  Task as TaskRow,
  TaskHistoryEvent as TaskHistoryRow,
  TaskRoutine as TaskRoutineRow,
  ClientRoutineSubscription as SubscriptionRow,
} from "@prisma/client";
import {
  MockTask,
  MockTaskChecklistItem,
  MockTaskAttachment,
  TaskRecurrence,
  MockTaskHistoryEvent,
  MockTaskRoutine,
  MockRoutineTemplate,
  MockClientRoutineSubscription,
} from "../../services/domainTypes.js";
import { prisma, nowIso, genId, toJson, fromJson } from "../../services/db.js";

/** Cliente Prisma "normal" ou o de uma transação interativa. */
export type Db = PrismaClient | Prisma.TransactionClient;

/** Linha do banco → formato MockTask devolvido pela API. */
export function toTask(row: TaskRow): MockTask {
  return {
    ...row,
    checklists: fromJson<MockTaskChecklistItem[]>(row.checklists, []),
    attachments: fromJson<MockTaskAttachment[]>(row.attachments, []),
    recurrence: fromJson<TaskRecurrence | null>(row.recurrence, null),
  } as unknown as MockTask;
}

/** MockTask → dados de criação no Prisma (colunas Json convertidas). */
export function taskCreateData(task: MockTask): Prisma.TaskCreateManyInput {
  return {
    id: task.id,
    clientId: task.clientId ?? null,
    title: task.title,
    descriptionMarkdown: task.descriptionMarkdown ?? null,
    status: task.status,
    priority: task.priority,
    kind: task.kind ?? null,
    area: task.area ?? null,
    visibility: task.visibility ?? null,
    source: task.source ?? null,
    sourceRef: task.sourceRef ?? null,
    assignedUserId: task.assignedUserId ?? null,
    dueDate: task.dueDate ?? null,
    waitingReason: task.waitingReason ?? null,
    link: task.link ?? null,
    checklists: toJson(task.checklists ?? []),
    attachments: toJson(task.attachments ?? []),
    timeEstimateMinutes: task.timeEstimateMinutes ?? null,
    timeSpentMinutes: task.timeSpentMinutes ?? null,
    seriesId: task.seriesId ?? null,
    recurrence: task.recurrence ? toJson(task.recurrence) : Prisma.DbNull,
    seriesEndedAt: task.seriesEndedAt ?? null,
    approvedByUserId: task.approvedByUserId ?? null,
    approvedAt: task.approvedAt ?? null,
    createdByUserId: task.createdByUserId ?? null,
    createdAt: task.createdAt ?? nowIso(),
    updatedAt: task.updatedAt ?? nowIso(),
    completedAt: task.completedAt ?? null,
    deletedAt: task.deletedAt ?? null,
  };
}

/** Valor de from/to do histórico → coluna Json? (undefined = não grava, null = NULL). */
function historyValue(v: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull | undefined {
  if (v === undefined) return undefined;
  if (v === null) return Prisma.DbNull;
  return toJson(v);
}

/** Monta um evento de histórico pronto para gravar (id único e createdAt agora). */
export function historyData(e: {
  taskId: string;
  type: string;
  from?: unknown;
  to?: unknown;
  authorName: string;
  createdAt?: string;
}): Prisma.TaskHistoryEventCreateManyInput {
  return {
    id: genId("his"),
    taskId: e.taskId,
    type: e.type,
    from: historyValue(e.from),
    to: historyValue(e.to),
    authorName: e.authorName,
    createdAt: e.createdAt ?? nowIso(),
  };
}

/**
 * Linha do histórico → formato da API. O banco não distingue `undefined` de `null`;
 * eventos sem from/to (ex: CREATED) voltam sem essas chaves, como no mock — o frontend
 * testa `evt.from !== undefined` para exibir a transição.
 */
export function toHistoryEvent(row: TaskHistoryRow): MockTaskHistoryEvent {
  const { from, to, ...rest } = row;
  if (from === null && to === null) return { ...rest };
  return { ...rest, from, to };
}

/** Normaliza um modelo de rotina vindo do body (mesmas regras do mock). */
export function normalizeTemplate(tpl: any, idx: number): MockRoutineTemplate {
  return {
    id: tpl.id || genId(`tpl_${idx}`),
    title: tpl.title || "Tarefa de Rotina",
    area: tpl.area || "OTHER",
    priority: tpl.priority || "NORMAL",
    visibility: tpl.visibility || "INTERNAL",
    frequency: tpl.frequency || "WEEKLY",
    weekday: tpl.weekday !== undefined ? Number(tpl.weekday) : 1,
    dayOfMonth: tpl.dayOfMonth !== undefined ? Number(tpl.dayOfMonth) : undefined,
    defaultChecklists: Array.isArray(tpl.defaultChecklists) ? tpl.defaultChecklists : [],
  };
}

export function toRoutine(row: TaskRoutineRow): MockTaskRoutine {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    templates: fromJson<MockRoutineTemplate[]>(row.templates, []),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toSubscription(row: SubscriptionRow): MockClientRoutineSubscription {
  return {
    clientId: row.clientId,
    routineId: row.routineId,
    enabled: row.enabled,
    assignedUserId: row.assignedUserId ?? undefined,
    seriesIds: row.seriesIds,
  };
}

/** Converte para inteiro sem deixar NaN chegar ao banco (coluna Int). */
export function toInt(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/** Busca uma tarefa não excluída pelo id. */
export async function findActiveTask(id: string, db: Db = prisma): Promise<MockTask | null> {
  const row = await db.task.findFirst({ where: { id, deletedAt: null } });
  return row ? toTask(row) : null;
}
