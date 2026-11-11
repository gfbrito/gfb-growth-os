/**
 * Gestão de usuários (equipe/parceiros da agência e usuários de clientes).
 *
 * Quem pode usar: OWNER, ADMIN e SUPER_ADMIN da organização.
 * Regras:
 *  - ADMIN só cria/edita GESTOR, CLIENT e COLLABORATOR (não mexe em OWNER/ADMIN).
 *  - Ninguém altera o próprio papel nem desativa a si mesmo.
 *  - CLIENT / COLLABORATOR precisam estar vinculados a um cliente da organização.
 *  - Não há exclusão definitiva: usuário é desativado (preserva histórico de tarefas/comentários).
 */
import { Router, Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/prisma.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";

const router = wrapAsyncRouter(Router());

const MANAGER_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN];
const CLIENT_ROLES: UserRole[] = [UserRole.CLIENT, UserRole.COLLABORATOR];
const ASSIGNABLE_ROLES = ["OWNER", "ADMIN", "GESTOR", "CLIENT", "COLLABORATOR"] as const;

function requireUserManager(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required", code: "UNAUTHORIZED" });
    return;
  }
  if (!MANAGER_ROLES.includes(req.user.role) || !req.user.organizationId) {
    res.status(403).json({ error: "Apenas administradores podem gerenciar usuários" });
    return;
  }
  next();
}

/** Papéis que o usuário logado pode atribuir. */
function rolesAllowedFor(actorRole: UserRole): UserRole[] {
  if (actorRole === UserRole.ADMIN) return [UserRole.GESTOR, UserRole.CLIENT, UserRole.COLLABORATOR];
  return [UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR, UserRole.CLIENT, UserRole.COLLABORATOR];
}

async function serializeUsers(organizationId: string, userIds?: string[]) {
  const members = await prisma.organizationMember.findMany({
    where: { organizationId, ...(userIds ? { userId: { in: userIds } } : {}) },
    include: {
      user: {
        include: {
          clientAccesses: {
            where: { client: { organizationId } },
            include: { client: { select: { id: true, name: true, tradeName: true } } },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  return members.map((m) => ({
    id: m.user.id,
    name: m.user.name,
    email: m.user.email,
    phone: m.user.phone,
    role: m.role,
    isActive: m.user.isActive,
    createdAt: m.user.createdAt,
    clients: m.user.clientAccesses.map((ca) => ({
      id: ca.client.id,
      name: ca.client.tradeName || ca.client.name,
    })),
  }));
}

async function assertClientInOrg(clientId: string, organizationId: string): Promise<boolean> {
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { organizationId: true } });
  return Boolean(client && client.organizationId === organizationId);
}

router.use("/api/admin/users", requireUserManager);

// Lista usuários da organização
router.get("/api/admin/users", async (req: Request, res: Response) => {
  const users = await serializeUsers(req.user!.organizationId!);
  res.json({ users, assignableRoles: rolesAllowedFor(req.user!.role) });
});

const createSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome"),
  email: z.string().trim().toLowerCase().email("E-mail inválido"),
  phone: z.string().trim().optional().nullable(),
  password: z.string().min(10, "A senha precisa ter pelo menos 10 caracteres"),
  role: z.enum(ASSIGNABLE_ROLES),
  clientId: z.string().optional().nullable(),
});

router.post("/api/admin/users", async (req: Request, res: Response) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const data = parsed.data;
  const orgId = req.user!.organizationId!;
  const role = data.role as UserRole;

  if (!rolesAllowedFor(req.user!.role).includes(role)) {
    res.status(403).json({ error: "Você não pode criar usuários com esse perfil" });
    return;
  }
  if (CLIENT_ROLES.includes(role)) {
    if (!data.clientId || !(await assertClientInOrg(data.clientId, orgId))) {
      res.status(400).json({ error: "Selecione o cliente deste usuário" });
      return;
    }
  }

  const existing = await prisma.user.findUnique({ where: { email: data.email } });
  if (existing) {
    res.status(409).json({ error: "Já existe um usuário com este e-mail" });
    return;
  }

  const passwordHash = await bcrypt.hash(data.password, 12);
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: { name: data.name, email: data.email, phone: data.phone || null, passwordHash },
    });
    await tx.organizationMember.create({ data: { organizationId: orgId, userId: u.id, role } });
    if (CLIENT_ROLES.includes(role) && data.clientId) {
      await tx.clientMember.create({ data: { clientId: data.clientId, userId: u.id } });
    }
    return u;
  });

  const [serialized] = await serializeUsers(orgId, [user.id]);
  res.status(201).json({ user: serialized });
});

const updateSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome").optional(),
  phone: z.string().trim().optional().nullable(),
  password: z.string().min(10, "A senha precisa ter pelo menos 10 caracteres").optional(),
  role: z.enum(ASSIGNABLE_ROLES).optional(),
  clientId: z.string().optional().nullable(),
  isActive: z.boolean().optional(),
});

router.patch("/api/admin/users/:id", async (req: Request, res: Response) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const data = parsed.data;
  const orgId = req.user!.organizationId!;
  const targetId = String(req.params.id);
  const isSelf = targetId === req.user!.id;

  const membership = await prisma.organizationMember.findUnique({
    where: { organizationId_userId: { organizationId: orgId, userId: targetId } },
  });
  if (!membership) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }

  const allowed = rolesAllowedFor(req.user!.role);
  // ADMIN não mexe em OWNER/ADMIN (exceto em si mesmo, para nome/senha)
  if (!isSelf && !allowed.includes(membership.role)) {
    res.status(403).json({ error: "Você não pode editar este usuário" });
    return;
  }
  if (isSelf && (data.role !== undefined || data.isActive === false)) {
    res.status(400).json({ error: "Você não pode alterar o próprio perfil nem se desativar" });
    return;
  }

  const newRole = (data.role as UserRole | undefined) ?? membership.role;
  if (data.role !== undefined && !allowed.includes(newRole)) {
    res.status(403).json({ error: "Você não pode atribuir esse perfil" });
    return;
  }

  // Não deixa a organização sem nenhum OWNER ativo
  if (membership.role === UserRole.OWNER && (newRole !== UserRole.OWNER || data.isActive === false)) {
    const owners = await prisma.organizationMember.count({
      where: { organizationId: orgId, role: UserRole.OWNER, user: { isActive: true } },
    });
    if (owners <= 1) {
      res.status(400).json({ error: "A organização precisa de pelo menos um proprietário ativo" });
      return;
    }
  }

  // Vínculo com cliente
  const needsClient = CLIENT_ROLES.includes(newRole);
  let clientIdToSet: string | null | undefined = undefined; // undefined = não mexer
  if (needsClient) {
    const current = await prisma.clientMember.findFirst({ where: { userId: targetId } });
    const desired = data.clientId !== undefined ? data.clientId : current?.clientId;
    if (!desired || !(await assertClientInOrg(desired, orgId))) {
      res.status(400).json({ error: "Selecione o cliente deste usuário" });
      return;
    }
    if (desired !== current?.clientId) clientIdToSet = desired;
  } else if (CLIENT_ROLES.includes(membership.role)) {
    clientIdToSet = null; // deixou de ser usuário de cliente
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: targetId },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.phone !== undefined ? { phone: data.phone || null } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.password ? { passwordHash: await bcrypt.hash(data.password, 12) } : {}),
      },
    });
    if (data.role !== undefined && newRole !== membership.role) {
      await tx.organizationMember.update({ where: { id: membership.id }, data: { role: newRole } });
    }
    if (clientIdToSet !== undefined) {
      await tx.clientMember.deleteMany({ where: { userId: targetId } });
      if (clientIdToSet) await tx.clientMember.create({ data: { userId: targetId, clientId: clientIdToSet } });
    }
  });

  const [serialized] = await serializeUsers(orgId, [targetId]);
  res.json({ user: serialized });
});

// Troca da própria senha (qualquer usuário logado)
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Informe a senha atual"),
  newPassword: z.string().min(10, "A nova senha precisa ter pelo menos 10 caracteres"),
});

router.post("/api/auth/change-password", async (req: Request, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required", code: "UNAUTHORIZED" });
    return;
  }
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
    return;
  }
  const user = await prisma.user.findUnique({ where: { id: req.user.id } });
  if (!user || !(await bcrypt.compare(parsed.data.currentPassword, user.passwordHash))) {
    res.status(400).json({ error: "Senha atual incorreta" });
    return;
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(parsed.data.newPassword, 12) },
  });
  res.json({ success: true });
});

export { router as userRoutes };
