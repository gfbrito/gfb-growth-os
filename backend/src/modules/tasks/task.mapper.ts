/**
 * Conversões entre as linhas do Prisma (Task, TaskHistoryEvent, TaskRoutine, ...)
 * e os formatos que a API sempre devolveu (interfaces Mock* de services/domainTypes.ts).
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
import { prisma, genId, toJson, fromJson, isoOrNull, toDateOrNull } from "../../services/db.js";
import {
  TaskValidationError,
  parseEnum,
  RECURRENCE_FREQUENCIES,
  TASK_AREAS,
  TASK_PRIORITIES,
  TASK_VISIBILITIES,
} from "./task.validation.js";
import { parseWeekdays, withWeekdays } from "./routineSchedule.js";

/** Cliente Prisma "normal" ou o de uma transação interativa. */
export type Db = PrismaClient | Prisma.TransactionClient;

/** Linha do banco → formato MockTask devolvido pela API. */
export function toTask(row: TaskRow): MockTask {
  return {
    ...row,
    // Instantes (timestamptz) voltam como ISO, o formato que a API sempre devolveu
    seriesEndedAt: isoOrNull(row.seriesEndedAt),
    approvedAt: isoOrNull(row.approvedAt),
    createdAt: isoOrNull(row.createdAt),
    updatedAt: isoOrNull(row.updatedAt),
    completedAt: isoOrNull(row.completedAt),
    deletedAt: isoOrNull(row.deletedAt),
    checklists: fromJson<MockTaskChecklistItem[]>(row.checklists, []),
    attachments: fromJson<MockTaskAttachment[]>(row.attachments, []),
    recurrence: fromJson<TaskRecurrence | null>(row.recurrence, null),
  } as unknown as MockTask;
}

/** MockTask → dados de criação no Prisma (colunas Json convertidas). */
export function taskCreateData(task: MockTask): Prisma.TaskCreateManyInput {
  return {
    id: task.id,
    organizationId: task.organizationId ?? null,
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
    seriesEndedAt: toDateOrNull(task.seriesEndedAt),
    approvedByUserId: task.approvedByUserId ?? null,
    approvedAt: toDateOrNull(task.approvedAt),
    createdByUserId: task.createdByUserId ?? null,
    createdAt: toDateOrNull(task.createdAt) ?? new Date(),
    updatedAt: toDateOrNull(task.updatedAt) ?? new Date(),
    completedAt: toDateOrNull(task.completedAt),
    deletedAt: toDateOrNull(task.deletedAt),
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
  /** GT.3: usuário da sessão; nulo (ou ausente) quando o autor é o sistema. */
  authorId?: string | null;
  createdAt?: string | Date;
}): Prisma.TaskHistoryEventCreateManyInput {
  return {
    id: genId("his"),
    taskId: e.taskId,
    type: e.type,
    from: historyValue(e.from),
    to: historyValue(e.to),
    authorName: e.authorName,
    authorId: e.authorId ?? null,
    createdAt: toDateOrNull(e.createdAt) ?? new Date(),
  };
}

/**
 * GT.3: resolve o autor do histórico. Tem de ser a PRIMEIRA instrução de toda transação humana que grava
 * histórico (antes de qualquer UPDATE ou SELECT FOR UPDATE de tarefa, série ou rotina): `FOR KEY SHARE` no
 * usuário trava a exclusão dele até o fim da transação e a FK nunca falha. Ordem única das travas: usuário
 * antes de tarefa (a exclusão do usuário trava o usuário e depois toca nas tarefas por SET NULL), logo sem
 * deadlock. Devolve o id, ou null se o usuário não existe (excluído com sessão ainda válida) ou não veio.
 * Escritores de sistema não precisam: usam autor nulo.
 */
export async function resolverAutor(db: Db, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const rows = await (db as Prisma.TransactionClient).$queryRaw<{ id: string }[]>`SELECT id FROM users WHERE id = ${userId}::text FOR KEY SHARE`;
  return rows[0]?.id ?? null;
}

/**
 * GT.3: grava eventos de histórico. O authorId chega já resolvido por `resolverAutor` (ou nulo, no sistema);
 * aqui não se trava nada. O authorName é gravado como veio.
 */
export async function gravarHistorico(
  db: Db,
  rows: Prisma.TaskHistoryEventCreateManyInput | Prisma.TaskHistoryEventCreateManyInput[]
): Promise<void> {
  const lista = Array.isArray(rows) ? rows : [rows];
  const json = (v: unknown): string | null => (v === undefined || v === Prisma.DbNull || v === null ? null : JSON.stringify(v));
  for (const r of lista) {
    const createdAt = toDateOrNull(r.createdAt as string | Date | undefined) ?? new Date();
    await (db as Prisma.TransactionClient).$executeRaw`
      INSERT INTO task_history (id, task_id, type, "from", "to", author_id, author_name, created_at)
      VALUES (${r.id as string}, ${r.taskId}, ${r.type}, ${json(r.from)}::jsonb, ${json(r.to)}::jsonb,
        ${r.authorId ?? null}::text, ${r.authorName}, ${createdAt})`;
  }
}

/**
 * Linha do histórico → formato da API. O banco não distingue `undefined` de `null`;
 * eventos sem from/to (ex: CREATED) voltam sem essas chaves, como no mock — o frontend
 * testa `evt.from !== undefined` para exibir a transição.
 */
export function toHistoryEvent(row: TaskHistoryRow): MockTaskHistoryEvent {
  const { from, to, createdAt, ...rest } = row;
  const base = { ...rest, createdAt: createdAt.toISOString() };
  if (from === null && to === null) return base;
  return { ...base, from, to };
}

/** Normaliza e valida um modelo de rotina vindo do body (400 em valor inválido). */
export function normalizeTemplate(tpl: any, idx: number): MockRoutineTemplate {
  const title = typeof tpl?.title === "string" && tpl.title.trim() ? tpl.title.trim() : "Tarefa de Rotina";
  if (title.length > 140) throw new TaskValidationError("Título do modelo deve ter até 140 caracteres");
  const frequency = parseEnum(tpl?.frequency ?? "WEEKLY", RECURRENCE_FREQUENCIES, "frequência do modelo");
  const out: MockRoutineTemplate = {
    id: typeof tpl?.id === "string" && tpl.id ? tpl.id : genId(`tpl_${idx}`),
    title,
    area: parseEnum(tpl?.area ?? "OTHER", TASK_AREAS, "área do modelo"),
    priority: parseEnum(tpl?.priority ?? "NORMAL", TASK_PRIORITIES, "prioridade do modelo"),
    visibility: parseEnum(tpl?.visibility ?? "INTERNAL", TASK_VISIBILITIES, "visibilidade do modelo"),
    frequency,
    defaultChecklists: Array.isArray(tpl?.defaultChecklists)
      ? tpl.defaultChecklists.map((c: unknown) => String(c ?? "").trim()).filter(Boolean).slice(0, 100)
      : [],
    descriptionMarkdown: typeof tpl?.descriptionMarkdown === "string" ? tpl.descriptionMarkdown.slice(0, 20000) : "",
  };
  if (frequency === "MONTHLY") {
    const dm = tpl?.dayOfMonth === undefined || tpl?.dayOfMonth === null || tpl?.dayOfMonth === "" ? 1 : Number(tpl.dayOfMonth);
    if (!(Number.isInteger(dm) && dm >= 1 && dm <= 31)) throw new TaskValidationError("Dia do mês do modelo inválido (1 a 31)");
    out.dayOfMonth = dm;
  } else {
    // Vários dias (weekdays) ou o campo legado weekday (um dia só)
    let weekdays: number[];
    if (tpl?.weekdays !== undefined && tpl?.weekdays !== null) {
      weekdays = parseWeekdays(tpl.weekdays, `Dias da semana do modelo "${title}"`);
    } else {
      const w = tpl?.weekday === undefined || tpl?.weekday === null || tpl?.weekday === "" ? 1 : Number(tpl.weekday);
      if (!(Number.isInteger(w) && w >= 0 && w <= 6)) throw new TaskValidationError("Dia da semana do modelo inválido (0 a 6)");
      weekdays = [w];
    }
    out.weekdays = weekdays;
    out.weekday = weekdays[0];
  }
  return out;
}

export function toRoutine(row: TaskRoutineRow): MockTaskRoutine {
  return {
    id: row.id,
    organizationId: row.organizationId ?? null,
    name: row.name,
    description: row.description ?? "",
    // Modelos antigos só têm weekday: devolve sempre com weekdays
    templates: fromJson<MockRoutineTemplate[]>(row.templates, []).map(withWeekdays),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toSubscription(row: SubscriptionRow): MockClientRoutineSubscription {
  return {
    clientId: row.clientId,
    routineId: row.routineId,
    enabled: row.enabled,
    assignedUserId: row.assignedUserId ?? undefined,
    seriesIds: row.seriesIds,
    scheduleOverrides: (row.scheduleOverrides as MockClientRoutineSubscription["scheduleOverrides"]) ?? null,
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
