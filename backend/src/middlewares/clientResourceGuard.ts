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
type Db = typeof prisma;
type Resolver = (id: string, db: Db) => Promise<string | null | undefined>;

const RULES: Array<{ pattern: RegExp; resolve: Resolver; allowShared?: boolean }> = [
  {
    // /api/launches/groups/:id (precisa vir antes de /api/launches/:id)
    pattern: /^\/api\/launches\/groups\/([^/]+)/i,
    resolve: async (id, db) => {
      const g = await db.launchGroup.findUnique({ where: { id }, select: { launchId: true } });
      if (!g) return undefined;
      return (await db.launch.findUnique({ where: { id: g.launchId }, select: { clientId: true } }))?.clientId;
    },
  },
  {
    pattern: /^\/api\/launches\/(?!groups$|groups\/|participant-webhook$)([^/]+)/i,
    resolve: async (id, db) => (await db.launch.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/tasks\/(?!config$)([^/]+)/i,
    // Tarefa sem cliente é interna da agência: cliente nunca acessa
    resolve: async (id, db) => {
      const t = await db.task.findUnique({ where: { id }, select: { clientId: true } });
      return t ? t.clientId ?? "__agency__" : undefined;
    },
  },
  {
    pattern: /^\/api\/crm\/leads\/([^/]+)/i,
    resolve: async (id, db) => (await db.lead.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/automations\/([^/]+)/i,
    resolve: async (id, db) => (await db.automationRule.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/automations\/flows\/([^/]+)/i,
    resolve: async (id, db) => (await db.automationFlow.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    // IG.dm: conversa da caixa de Direct
    pattern: /^\/api\/automations\/direct\/conversations\/([^/]+)/i,
    resolve: async (id, db) => (await db.$queryRaw<Array<{ client_id: string }>>`SELECT client_id FROM ig_dm_conversations WHERE id = ${id} LIMIT 1`)[0]?.client_id,
  },
  {
    pattern: /^\/api\/ai\/suggestions\/([^/]+)/i,
    resolve: async (id, db) => (await db.aiSuggestion.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    // 6.5/2: o lote da qualificação (uuid) acha o cliente pelos jobs
    pattern: /^\/api\/ai\/qualification\/batches\/([^/]+)/i,
    resolve: async (id, db) => (await db.$queryRaw<Array<{ client_id: string }>>`SELECT client_id FROM ai_qualification_jobs WHERE batch_id = ${id} LIMIT 1`)[0]?.client_id,
  },
  {
    // 6.6/1: item da base de conhecimento. Só acha o dono pelo id (lê o clientId, nunca o conteúdo); a rota filtra
    // organização e cliente em toda consulta depois disso.
    pattern: /^\/api\/ai\/knowledge\/([^/]+)/i,
    resolve: async (id, db) => (await db.knowledgeItem.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/notifications\/([^/]+)/i,
    resolve: async (id, db) =>
      (await db.operationalNotification.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/recovery\/([^/]+)/i,
    resolve: async (id, db) => (await db.recoveryItem.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/conversions\/rules\/([^/]+)/i,
    resolve: async (id, db) => (await db.conversionRule.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/crm\/conversions\/review-queue\/([^/]+)/i,
    resolve: async (id, db) =>
      (await db.conversionReviewQueueItem.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/media\/files\/([^/]+)/i,
    resolve: async (id, db) => (await db.mediaAsset.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    pattern: /^\/api\/media\/uploads\/([^/]+)/i,
    resolve: async (id, db) => (await db.mediaUpload.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
  },
  {
    // Chips compartilhados (sem cliente) podem ser consultados; de outro cliente, não
    pattern: /^\/api\/whatsapp\/(?:instances|connect)\/([^/]+)/i,
    resolve: async (instanceKey, db) => {
      const i = await db.whatsAppInstance.findUnique({ where: { instanceKey }, select: { clientId: true } });
      return i ? i.clientId : undefined;
    },
    allowShared: true,
  },
  {
    // Conversa do WhatsApp: mensagens e vínculo com lead (open/send levam o id no corpo)
    pattern: /^\/api\/whatsapp\/chats\/(?!(?:open|send)(?:\/|$))([^/]+)/i,
    resolve: async (id, db) =>
      (await db.chatConversation.findUnique({ where: { id }, select: { clientId: true } }))?.clientId,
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

/** Regra que casa com o caminho (a primeira, na ordem de RULES): posição que casa com o caminho e id capturado, sem decodificar. Exportada para o teste. */
export function ruleFor(path: string): { index: number; id: string } | null {
  const index = RULES.findIndex((r) => r.pattern.test(path));
  return index < 0 ? null : { index, id: path.match(RULES[index].pattern)![1] };
}

/** `db` trocável só para teste; em produção é o prisma. */
export function createClientResourceGuard(db: Db = prisma) {
  return async function clientResourceGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
    const user = req.user;
    if (!user || !isScopedUser(user)) return next();

    const hit = ruleFor(req.path);
    if (!hit) return next();
    const rule = RULES[hit.index];

    try {
      const id = decodeURIComponent(hit.id);
      const ownerClientId = await rule.resolve(id, db);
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
  };
}

export const clientResourceGuard = createClientResourceGuard();
