import type { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";

/**
 * Tarefa interna (sem cliente) visível para a organização.
 * Some só quando quem criou ou quem faz é de OUTRA organização e de nenhum dos dois lados é desta.
 * Tarefa de sistema (sem criador e sem responsável) e de quem saiu de todas as organizações continuam visíveis.
 * Até a tarefa ganhar organization_id (S-org4), com uma organização só isto é igual ao comportamento antigo.
 */
export async function internalTaskWhere(organizationId: string): Promise<Prisma.TaskWhereInput> {
  const [members, others] = await Promise.all([
    prisma.organizationMember.findMany({ where: { organizationId }, select: { userId: true } }),
    prisma.organizationMember.findMany({ where: { organizationId: { not: organizationId } }, select: { userId: true } }),
  ]);
  const mine = members.map((m) => m.userId);
  const mineSet = new Set(mine);
  const onlyElsewhere = [...new Set(others.map((m) => m.userId))].filter((id) => !mineSet.has(id));
  const notElsewhere = (field: "createdByUserId" | "assignedUserId"): Prisma.TaskWhereInput =>
    onlyElsewhere.length ? { OR: [{ [field]: null }, { [field]: { notIn: onlyElsewhere } }] } : {};
  return {
    clientId: null,
    OR: [
      { createdByUserId: { in: mine } },
      { assignedUserId: { in: mine } },
      { AND: [notElsewhere("createdByUserId"), notElsewhere("assignedUserId")] },
    ],
  };
}

/**
 * Filtro de tarefas da organização (S-org4).
 * Com organization_id gravado: só a da própria organização (com cliente, só dos clientes do escopo).
 * Sem organization_id (antes do backfill): regra antiga — cliente do escopo ou interna por internalTaskWhere.
 */
export async function taskOrgFilter(organizationId: string, clientIds: string[]): Promise<Prisma.TaskWhereInput> {
  return {
    OR: [
      { organizationId, OR: [{ clientId: null }, { clientId: { in: clientIds } }] },
      { organizationId: null, OR: [{ clientId: { in: clientIds } }, await internalTaskWhere(organizationId)] },
    ],
  };
}

/** Rotinas da organização: as dela e as antigas sem organization_id (comportamento antigo). */
export function routineOrgWhere(organizationId: string | undefined): Prisma.TaskRoutineWhereInput {
  return organizationId ? { OR: [{ organizationId }, { organizationId: null }] } : {};
}

/**
 * Organização de uma tarefa nova: a do cliente; sem cliente, a da origem (rotina/chip) ou a de quem cria.
 * Devolve null quando nada a define (fica para o backfill / regra antiga).
 */
export async function taskOrganizationFor(
  db: { client: { findUnique: (a: { where: { id: string }; select: { organizationId: true } }) => Promise<{ organizationId: string | null } | null> } },
  clientId: string | null | undefined,
  fallback: string | null | undefined
): Promise<string | null> {
  if (clientId) {
    const c = await db.client.findUnique({ where: { id: clientId }, select: { organizationId: true } });
    if (c?.organizationId) return c.organizationId;
  }
  return fallback ?? null;
}
