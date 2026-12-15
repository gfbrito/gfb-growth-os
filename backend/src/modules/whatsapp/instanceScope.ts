import { Request } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { isScopedUser } from "../../middlewares/access.js";

export async function instanceScope(req: Request): Promise<Prisma.WhatsAppInstanceWhereInput> {
  const org = req.user?.organizationId?.trim();
  if (!org) return { id: "__none__" };
  const clients = await prisma.client.findMany({ where: { organizationId: org }, select: { id: true } });
  const ids = clients.map((c) => c.id).filter((id) => !isScopedUser(req.user) || id === req.user?.clientId);
  return { OR: [
    { clientId: { in: ids }, OR: [{ organizationId: null }, { organizationId: org }] },
    { clientId: null, organizationId: org },
  ] };
}

