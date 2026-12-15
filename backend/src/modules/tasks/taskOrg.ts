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
