/**
 * Gestão de usuários (equipe/parceiros da agência e usuários de clientes).
 *
 * Quem pode usar: OWNER, ADMIN e SUPER_ADMIN da organização.
 * Regras:
 *  - ADMIN só cria/edita GESTOR, CLIENT e COLLABORATOR (não mexe em OWNER/ADMIN).
 *  - Ninguém altera o próprio papel nem desativa a si mesmo.
 *  - Acesso por cliente e por módulo (client_members.modules):
 *      OWNER/ADMIN veem tudo (vínculos são limpos);
 *      GESTOR vê só os clientes/módulos atribuídos (pode ficar sem nenhum);
 *      CLIENT / COLLABORATOR precisam de pelo menos um cliente com um módulo.
 *  - Não há exclusão definitiva: usuário é desativado (preserva histórico de tarefas/comentários).
 */
import { Router, Request, Response, NextFunction } from "express";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/prisma.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { issueSession } from "../auth/session.js";
import { accessLinkUrl, signAccessLink } from "../auth/accessLink.js";
import { publicBaseUrl } from "../reports/report.links.js";
import { audit } from "../../utils/audit.js";
import { MODULE_KEYS, MODULE_LABELS, MODULE_TABS, TAB_LABELS, isAccessKey, isTabModule, isUnrestrictedRole, sanitizeModules, type AccessKey } from "../../middlewares/access.js";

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
            orderBy: { createdAt: "asc" },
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
    access: isUnrestrictedRole(m.role)
      ? []
      : m.user.clientAccesses.map((ca) => ({
          clientId: ca.client.id,
          clientName: ca.client.tradeName || ca.client.name,
          modules: sanitizeModules(ca.modules),
        })),
  }));
}

const accessItemSchema = z.object({
  clientId: z.string().min(1),
  // Módulo inteiro ("traffic") ou só algumas abas ("traffic:leads")
  modules: z
    .array(z.string().refine((v): v is AccessKey => isAccessKey(v), { message: "Área inválida" }))
    .min(1, "Marque pelo menos uma área para cada cliente")
    .transform((v) => v as AccessKey[]),
});
const accessSchema = z.array(accessItemSchema).max(500);
type AccessInput = z.infer<typeof accessSchema>;

/**
 * Valida a lista de acessos para o perfil. Retorna a lista normalizada ou uma
 * mensagem de erro. Perfis irrestritos sempre recebem lista vazia.
 */
async function resolveAccess(
  role: UserRole,
  input: AccessInput | undefined,
  organizationId: string,
): Promise<{ ok: true; access: AccessInput } | { ok: false; error: string }> {
  if (isUnrestrictedRole(role)) return { ok: true, access: [] };
  const list = input ?? [];
  const ids = list.map((a) => a.clientId);
  if (new Set(ids).size !== ids.length) return { ok: false, error: "Cliente repetido na lista de acessos" };
  if (ids.length) {
    const found = await prisma.client.count({ where: { id: { in: ids }, organizationId } });
    if (found !== ids.length) return { ok: false, error: "Cliente inválido na lista de acessos" };
  }
  if (CLIENT_ROLES.includes(role) && list.length === 0) {
    return { ok: false, error: "Escolha pelo menos um cliente para este usuário" };
  }
  return { ok: true, access: list.map((a) => ({ clientId: a.clientId, modules: sanitizeModules(a.modules) })) };
}

/**
 * Preset de módulos de um usuário de cliente novo (CS-7, IAM-9): só o que está pronto para o
 * cliente ver. Visão geral e Relatórios (fictícios), CRM/WhatsApp (dormentes) e Mídia (biblioteca real,
 * mas ocupa disco: liberação caso a caso) ficam de fora; liberar é marcar na tela de Usuários. COLLABORATOR (atendente) não recebe Tarefas, que o
 * backend sempre nega para ele (IAM-11). Mesmo default do schema (client_members.modules).
 */
export const CLIENT_DEFAULT_MODULES: AccessKey[] = ["organic", "traffic", "tasks"];
export const COLLABORATOR_DEFAULT_MODULES: AccessKey[] = ["organic", "traffic"];

/** Converte o campo legado clientId (um cliente) em lista de acessos com o preset do perfil. */
function legacyAccess(clientId: string | null | undefined, role: UserRole): AccessInput | undefined {
  if (clientId === undefined) return undefined;
  const modules =
    role === UserRole.CLIENT ? CLIENT_DEFAULT_MODULES : role === UserRole.COLLABORATOR ? COLLABORATOR_DEFAULT_MODULES : [...MODULE_KEYS];
  return clientId ? [{ clientId, modules: [...modules] }] : [];
}

router.use("/api/admin/users", requireUserManager);

// Lista usuários da organização
router.get("/api/admin/users", async (req: Request, res: Response) => {
  const orgId = req.user!.organizationId!;
  const [users, clients] = await Promise.all([
    serializeUsers(orgId),
    prisma.client.findMany({
      where: { organizationId: orgId },
      select: { id: true, name: true, tradeName: true },
      orderBy: { name: "asc" },
    }),
  ]);
  res.json({
    users,
    assignableRoles: rolesAllowedFor(req.user!.role),
    modules: MODULE_KEYS.map((key) => ({
      key,
      label: MODULE_LABELS[key],
      ...(isTabModule(key)
        ? { tabs: MODULE_TABS[key].map((t) => ({ key: `${key}:${t}`, tab: t, label: (TAB_LABELS[key] as Record<string, string>)[t] })) }
        : {}),
    })),
    clientsAvailable: clients.map((c) => ({ id: c.id, name: c.tradeName || c.name })),
  });
});

const createSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome"),
  email: z.string().trim().toLowerCase().email("E-mail inválido"),
  phone: z.string().trim().optional().nullable(),
  // Opcional só para CLIENT e COLLABORATOR: sem senha, a pessoa define a dela pelo link
  password: z.string().min(10, "A senha precisa ter pelo menos 10 caracteres").optional(),
  role: z.enum(ASSIGNABLE_ROLES),
  clientId: z.string().optional().nullable(),
  access: accessSchema.optional(),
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
  const needsAccessLink = data.password === undefined;
  if (needsAccessLink && !CLIENT_ROLES.includes(role)) {
    res.status(400).json({ error: "A senha precisa ter pelo menos 10 caracteres" });
    return;
  }

  if (!rolesAllowedFor(req.user!.role).includes(role)) {
    res.status(403).json({ error: "Você não pode criar usuários com esse perfil" });
    return;
  }
  const resolved = await resolveAccess(role, data.access ?? legacyAccess(data.clientId, role), orgId);
  if (!resolved.ok) {
    res.status(400).json({ error: resolved.error });
    return;
  }

  const existing = await prisma.user.findUnique({ where: { email: data.email } });
  if (existing) {
    res.status(409).json({ error: "Já existe um usuário com este e-mail" });
    return;
  }

  // Sem senha: hash de 32 bytes aleatórios que ninguém conhece
  const passwordHash = await bcrypt.hash(data.password ?? randomBytes(32).toString("base64url"), 12);
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: { name: data.name, email: data.email, phone: data.phone || null, passwordHash },
    });
    await tx.organizationMember.create({ data: { organizationId: orgId, userId: u.id, role } });
    if (resolved.access.length) {
      await tx.clientMember.createMany({
        data: resolved.access.map((a) => ({ clientId: a.clientId, userId: u.id, modules: a.modules })),
      });
    }
    return u;
  });

  audit("user.created", {
    actorId: req.user!.id,
    targetId: user.id,
    organizationId: orgId,
    role,
    access: resolved.access.map((a) => ({ clientId: a.clientId, modules: a.modules })),
    ...(needsAccessLink ? { needsAccessLink: true } : {}),
  });
  const [serialized] = await serializeUsers(orgId, [user.id]);
  res.status(201).json({ user: serialized, ...(needsAccessLink ? { needsAccessLink: true } : {}) });
});

const updateSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome").optional(),
  phone: z.string().trim().optional().nullable(),
  password: z.string().min(10, "A senha precisa ter pelo menos 10 caracteres").optional(),
  role: z.enum(ASSIGNABLE_ROLES).optional(),
  clientId: z.string().optional().nullable(),
  access: accessSchema.optional(),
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
  // A própria senha só muda em /api/auth/change-password, que exige a senha atual
  if (isSelf && data.password !== undefined) {
    res.status(400).json({
      error: "Para trocar a sua senha, use \"Alterar senha\" (pede a senha atual)",
      code: "USE_CHANGE_PASSWORD",
    });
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

  // Acessos por cliente/módulo: só regrava quando veio lista nova ou o perfil mudou
  const requested = data.access ?? legacyAccess(data.clientId, newRole);
  const roleChanged = data.role !== undefined && newRole !== membership.role;
  let accessToSet: AccessInput | undefined = undefined; // undefined = não mexer
  if (requested !== undefined || roleChanged) {
    let base = requested;
    if (base === undefined) {
      const current = await prisma.clientMember.findMany({
        where: { userId: targetId, client: { organizationId: orgId } },
        orderBy: { createdAt: "asc" },
      });
      base = current.map((c) => ({ clientId: c.clientId, modules: sanitizeModules(c.modules) }))
        .filter((c) => c.modules.length > 0);
    }
    const resolved = await resolveAccess(newRole, base, orgId);
    if (!resolved.ok) {
      res.status(400).json({ error: resolved.error });
      return;
    }
    accessToSet = resolved.access;
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: targetId },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.phone !== undefined ? { phone: data.phone || null } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.password ? { passwordHash: await bcrypt.hash(data.password, 12) } : {}),
        // Senha redefinida ou usuário desativado: derruba todas as sessões abertas dele
        ...(data.password || data.isActive === false ? { sessionVersion: { increment: 1 } } : {}),
      },
    });
    if (data.role !== undefined && newRole !== membership.role) {
      await tx.organizationMember.update({ where: { id: membership.id }, data: { role: newRole } });
    }
    if (accessToSet !== undefined) {
      await tx.clientMember.deleteMany({ where: { userId: targetId, client: { organizationId: orgId } } });
      if (accessToSet.length) {
        await tx.clientMember.createMany({
          data: accessToSet.map((a) => ({ userId: targetId, clientId: a.clientId, modules: a.modules })),
        });
      }
    }
  });

  audit("user.updated", {
    actorId: req.user!.id,
    targetId,
    organizationId: orgId,
    ...(roleChanged ? { roleFrom: membership.role, roleTo: newRole } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
    ...(data.password ? { passwordReset: true, sessionsRevoked: true } : {}),
    ...(accessToSet !== undefined ? { access: accessToSet.map((a) => ({ clientId: a.clientId, modules: a.modules })) } : {}),
    ...(data.name !== undefined ? { nameChanged: true } : {}),
  });
  const [serialized] = await serializeUsers(orgId, [targetId]);
  res.json({ user: serialized });
});

const accessLinkSchema = z.object({ kind: z.enum(["invite", "reset"]) });

/**
 * Gera o link para a pessoa definir a própria senha (D77: nada é enviado; o link volta só
 * para o admin). Soma 1 em sessionVersion: anula links anteriores e derruba as sessões dela.
 */
router.post("/api/admin/users/:id/access-link", async (req: Request, res: Response) => {
  const parsed = accessLinkSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Escolha o tipo do link: convite ou nova senha" });
    return;
  }
  const kind = parsed.data.kind;
  const orgId = req.user!.organizationId!;
  const targetId = String(req.params.id);

  const membership = await prisma.organizationMember.findUnique({
    where: { organizationId_userId: { organizationId: orgId, userId: targetId } },
    include: { user: { select: { isActive: true } } },
  });
  if (!membership) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }
  if (targetId === req.user!.id) {
    res.status(400).json({ error: "Para trocar a sua senha, use \"Alterar senha\"" });
    return;
  }
  if (!CLIENT_ROLES.includes(membership.role)) {
    res.status(400).json({ error: "Link de senha só para usuários de cliente" });
    return;
  }
  if (!membership.user.isActive) {
    res.status(400).json({ error: "Usuário desativado. Ative antes de gerar o link" });
    return;
  }

  const updated = await prisma.user.update({
    where: { id: targetId },
    data: { sessionVersion: { increment: 1 } },
    select: { id: true, sessionVersion: true, passwordHash: true },
  });
  const { token, expiresAt } = signAccessLink(updated, kind);

  audit("auth.link.created", { actorId: req.user!.id, userId: targetId, organizationId: orgId, kind });
  res.setHeader("Cache-Control", "no-store");
  res.json({ url: accessLinkUrl(publicBaseUrl(), token), expiresAt: expiresAt.toISOString(), kind });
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
    audit("auth.password.fail", { userId: req.user.id, ip: req.ip, reason: "bad_current_password" });
    res.status(400).json({ error: "Senha atual incorreta" });
    return;
  }
  // Senha nova derruba as outras sessões; este dispositivo recebe cookies novos
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(parsed.data.newPassword, 12), sessionVersion: { increment: 1 } },
    select: { sessionVersion: true },
  });
  issueSession(res, user.id, updated.sessionVersion);
  audit("auth.password.changed", { userId: user.id, ip: req.ip, sessionsRevoked: true });
  res.json({ success: true });
});

export { router as userRoutes };
