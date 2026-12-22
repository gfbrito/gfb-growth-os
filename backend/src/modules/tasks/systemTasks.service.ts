import { MockTask, TaskArea, TaskPriority } from "../../services/domainTypes.js";
import { prisma, nowIso, todayDate, genId } from "../../services/db.js";
import { toTask, taskCreateData, historyData } from "./task.mapper.js";
import { taskOrganizationFor } from "./taskOrg.js";
import type { Prisma } from "@prisma/client";
import { logger } from "../../utils/logger.js";

export interface EnsureSystemTaskParams {
  clientId?: string | null;
  sourceRef: string;
  title: string;
  area: TaskArea;
  priority: TaskPriority;
  link?: string | null;
  descriptionMarkdown?: string;
  /** Organização explícita; sem ela vale a do cliente e, sem cliente, a do chip (instanceKey). */
  organizationId?: string | null;
  /** Chip que originou a tarefa (chip compartilhado, sem cliente, define a organização). */
  instanceKey?: string | null;
  /** GT.4: responsável. Precisa ser membro da organização da tarefa; senão a tarefa nasce sem responsável. */
  assignedUserId?: string | null;
  /** GT.4: prazo "YYYY-MM-DD". Sem ele vale hoje. */
  dueDate?: string | null;
}

/** Organização da tarefa de sistema: explícita → cliente → chip; senão nula (regra antiga). */
async function systemTaskOrganization(
  tx: Prisma.TransactionClient,
  clientId: string | null | undefined,
  explicit: string | null | undefined,
  instanceKey: string | null | undefined
): Promise<string | null> {
  if (explicit) return explicit;
  const instanceOrg = instanceKey
    ? (await tx.whatsAppInstance.findUnique({ where: { instanceKey }, select: { organizationId: true } }))?.organizationId ?? null
    : null;
  return taskOrganizationFor(tx, clientId, instanceOrg);
}

/** Organização do cliente; sem cliente, a do chip; senão nula. */
async function ownerOrganization(tx: Prisma.TransactionClient, clientId: string | null | undefined, instanceKey: string | null | undefined): Promise<string | null> {
  if (clientId) {
    const c = await tx.client.findUnique({ where: { id: clientId }, select: { organizationId: true } });
    if (c?.organizationId) return c.organizationId;
  }
  if (instanceKey) {
    return (await tx.whatsAppInstance.findUnique({ where: { instanceKey }, select: { organizationId: true } }))?.organizationId ?? null;
  }
  return null;
}

/** "AAAA-MM-DD" que existe no calendário (recusa 2026-02-30). */
function isCalendarDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/**
 * Cria ou garante uma tarefa gerada pelo sistema (spec 10.1).
 * Regras:
 * - Se já existe tarefa aberta (status != DONE) com o mesmo sourceRef, não cria outra.
 * - Cria com source = 'SYSTEM', visibility = 'INTERNAL', kind = 'PROJECT', sem responsável e prazo hoje (ou os de assignedUserId/dueDate, se informados).
 * - link é guardado na tarefa e vira no detalhe o botão "Abrir onde resolver".
 */
export async function ensureSystemTask(params: EnsureSystemTaskParams): Promise<MockTask> {
  return prisma.$transaction((tx) => ensureSystemTaskTx(tx, params));
}

/** O mesmo, dentro da transação de quem chama (4.4: passo "criar tarefa" do motor). */
export async function ensureSystemTaskTx(tx: Prisma.TransactionClient, params: EnsureSystemTaskParams): Promise<MockTask> {
  const { clientId, sourceRef, title, area, priority, link, descriptionMarkdown, instanceKey } = params;

  {
    // Se já existe tarefa aberta com o mesmo sourceRef, retorna ela sem duplicar
    const existingOpen = await tx.task.findFirst({
      where: { deletedAt: null, source: "SYSTEM", sourceRef, status: { not: "DONE" } },
    });
    if (existingOpen) {
      return toTask(existingOpen);
    }

    const organizationId = await systemTaskOrganization(tx, clientId, params.organizationId, instanceKey);
    let assignedUserId: string | null = null;
    if (params.assignedUserId) {
      // Organização que vale para o responsável: a do cliente; sem cliente, a do chip; sem os dois, a explícita.
      const dona = await ownerOrganization(tx, clientId, instanceKey);
      const alvo = dona ?? organizationId;
      if (dona && organizationId && dona !== organizationId) {
        logger.warn({ sourceRef, organizationId, ownerOrganizationId: dona }, "Tarefa de sistema criada sem responsável: organização informada diverge da do cliente/chip");
      } else if (!alvo) {
        logger.warn({ sourceRef, organizationId }, "Tarefa de sistema criada sem responsável: organização indefinida");
      } else {
        // FOR SHARE: o vínculo fica travado até esta transação (que cria a tarefa) terminar.
        const member = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM organization_members WHERE organization_id = ${alvo} AND user_id = ${params.assignedUserId} FOR SHARE`;
        if (member.length) assignedUserId = params.assignedUserId;
        else logger.warn({ sourceRef, organizationId: alvo }, "Tarefa de sistema criada sem responsável: usuário informado não é da organização");
      }
    }
    let dueDate = todayDate();
    if (params.dueDate) {
      if (isCalendarDate(params.dueDate)) dueDate = params.dueDate;
      else logger.warn({ sourceRef }, "Tarefa de sistema: prazo informado não é data válida (AAAA-MM-DD); usado hoje (America/Sao_Paulo)");
    }

    const now = nowIso();
    const newTask: MockTask = {
      id: genId("tsk"),
      organizationId,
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
      assignedUserId,
      dueDate,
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
  }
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
