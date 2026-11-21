import { Request, Response, NextFunction } from "express";
import { prisma } from "../services/prisma.js";
import { canAccessClient, hasModule, isScopedUser, modulesForPath } from "./access.js";

/**
 * Isolamento por recurso para usuários restritos (GESTOR / CLIENT / COLLABORATOR).
 *
 * enforceAccess cobre clientId vindo em query/body; este guard cobre as rotas
 * que recebem o ID de um recurso na URL (ex: /api/launches/:id/leads). Ele descobre
 * a qual cliente o recurso pertence e, se não for o cliente do usuário, responde 404
 * (sem revelar que o recurso existe). Também confere se o módulo da rota está
 * liberado para o cliente dono do recurso. Recurso inexistente segue para o handler.
 * Usuários irrestritos (OWNER/ADMIN) não passam por aqui.
 */
type Resolver = (id: string) => Promise<string | null | undefined>;

const RULES: Array<{ pattern: RegExp; resolve: Resolver; allowShared?: boolean }> = [
  {
    // /api/launches/groups/:id (precisa vir antes de /api/launches/:id)
    pattern: /^\/api\/launches\/groups\/([^/]+)/i,
    resolve: async (id) => {
      const g = await prisma.launchGroup.findUnique({ where: { id }, select: { launchId: true } });
      if (!g) return undefined;
      return (await prisma.launch.findUnique({ where: { id: g.launchId }, select: { clientId: true } }))?.clientId;
    },
  },
  {
    pattern: /^\/api\/launches\/(?!groups$|groups\/|participant-webhook$)([^/]+)/i,
    resolve: async (id) => (await prisma.launch.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/tasks\/(?!config$)([^/]+)/i,
    // Tarefa sem cliente é interna da agência: cliente nunca acessa
    resolve: async (id) => {
      const t = await prisma.task.findUnique({ where: { id }, select: { clientId: true } });
      return t ? t.clientId ?? "__agency__" : undefined;
    },
  },
  {
    pattern: /^\/api\/crm\/leads\/([^/]+)/i,
    resolve: async (id) => (await prisma.lead.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/automations\/([^/]+)/i,
    resolve: async (id) => (await prisma.automationRule.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/notifications\/([^/]+)/i,
    resolve: async (id) =>
      (await prisma.operationalNotification.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/recovery\/([^/]+)/i,
    resolve: async (id) => (await prisma.recoveryItem.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/conversions\/rules\/([^/]+)/i,
    resolve: async (id) => (await prisma.conversionRule.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/conversions\/review-queue\/([^/]+)/i,
    resolve: async (id) =>
      (await prisma.conversionReviewQueueItem.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/media\/files\/([^/]+)/i,
    resolve: async (id) => (await prisma.mediaAsset.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/media\/uploads\/([^/]+)/i,
    resolve: async (id) => (await prisma.mediaUpload.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    // Chips compartilhados (sem cliente) podem ser consultados; de outro cliente, não
    pattern: /^\/api\/whatsapp\/(?:instances|connect)\/([^/]+)/i,
    resolve: async (instanceKey) => {
      const i = await prisma.whatsAppInstance.findUnique({ where: { instanceKey }, select: { clientId: true } });
      return i ? i.clientId : undefined;
    },
    allowShared: true,
  },
  {
    pattern: /^\/api\/organic\/([^/]+)/i,
    resolve: async (clientId) => clientId,
  },
  {
    pattern: /^\/api\/dashboard\/client\/([^/]+)/i,
    resolve: async (clientId) => clientId,
  },
  {
    // Relatório do cliente: notas, completo, config, links, enviar, aplicar-modelo (export/templates não levam cliente)
    pattern: /^\/api\/reports\/(?!export(?:\/|$)|templates(?:\/|$))([^/]+)\//i,
    resolve: async (clientId) => clientId,
  },
];

export async function clientResourceGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
  const user = req.user;
  if (!user || !isScopedUser(user)) return next();

  const rule = RULES.find((r) => r.pattern.test(req.path));
  if (!rule) return next();

  try {
    const id = decodeURIComponent(req.path.match(rule.pattern)![1]);
    const ownerClientId = await rule.resolve(id);
    if (ownerClientId === undefined) return next(); // não existe: o handler responde 404
    // Chip compartilhado: restrito só consulta, não altera nem pareia
    if (ownerClientId === null && rule.allowShared && req.method === "GET" && !/\/connect\//i.test(req.path)) return next();
    const modules = modulesForPath(req.method.toUpperCase(), req.path);
    if (
      ownerClientId === null ||
      !canAccessClient(user, ownerClientId) ||
      (modules !== null && !hasModule(user, ownerClientId, modules))
    ) {
      res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
      return;
    }
    // O recurso pode ser de outro cliente permitido: os handlers usam user.clientId
    user.clientId = ownerClientId;
    next();
  } catch (err) {
    next(err);
  }
}
