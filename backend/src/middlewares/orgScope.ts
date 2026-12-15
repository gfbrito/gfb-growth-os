import { Request, Response } from "express";
import { prisma } from "../services/db.js";
import { isScopedUser } from "./access.js";

/** Escopo fechado por padrão; SUPER_ADMIN mantém a visão global. */
export function orgScope(req: Request) {
  const user = req.user;
  const organizationId = user?.role === "SUPER_ADMIN" ? undefined : user?.organizationId || "__none__";
  const clientIds = isScopedUser(user) ? Object.keys(user!.access ?? {}) : undefined;
  return { organizationId, clientIds };
}

export function clientWhere(req: Request) {
  const { organizationId, clientIds } = orgScope(req);
  return { ...(organizationId ? { organizationId } : {}), ...(clientIds ? { id: { in: clientIds } } : {}) };
}

export async function scopedClient(req: Request, id: string) {
  return prisma.client.findFirst({ where: { AND: [{ id }, clientWhere(req)] } });
}

export async function requireScopedClient(req: Request, res: Response, id: string): Promise<boolean> {
  if (await scopedClient(req, id)) return true;
  res.status(404).json({ error: "Cliente não encontrado" });
  return false;
}

export async function scopedClientIds(req: Request): Promise<string[]> {
  const clients = await prisma.client.findMany({ where: clientWhere(req), select: { id: true } });
  return clients.map((client) => client.id);
}

/** Recusa usuários sem organização, exceto o administrador global. */
export function requireOrganization(req: Request, res: Response): boolean {
  if (req.user && (req.user.role === "SUPER_ADMIN" || req.user.organizationId)) return true;
  res.status(401).json({ error: "Organização necessária", code: "UNAUTHORIZED" });
  return false;
}
