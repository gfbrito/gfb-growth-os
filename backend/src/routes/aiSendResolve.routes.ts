/**
 * FIX-sending-incerto: envios sem confirmação das respostas aprovadas, na tela de aprovação (6.11).
 *   GET  /api/ai/suggestions/unconfirmed?clientId=   lista
 *   POST /api/ai/suggestions/:id/retry-send          só comentário do Instagram: consulta antes; publica no máximo uma vez
 *   POST /api/ai/suggestions/:id/checked             { enviado: boolean }: a pessoa conferiu; nada é enviado
 *
 * Chaves AI_SUGGESTIONS_REVIEW_ENABLED e AI_SEND_RESOLVE_ENABLED (desligadas por padrão): sem as duas, 404.
 * Papéis, escopo e módulos: os mesmos da aprovação (aiSuggestions.routes.ts).
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { clientWhere, requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import { envioResolverEnabled, listarSemConfirmacao, marcarConferido, tentarDeNovo, type DepsResolver, type Saida } from "../modules/ai/envioResolver.js";
import { aiSuggestionsReviewEnabled, podeDe } from "./aiSuggestions.routes.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import { logger } from "../utils/logger.js";

function chaveLigada(_req: Request, res: Response, next: NextFunction): void {
  if (!aiSuggestionsReviewEnabled() || !envioResolverEnabled()) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  next();
}

function responder(res: Response, r: Saida): void {
  if (r.ok) res.json(r.valor);
  else res.status(r.status).json({ error: r.error, code: r.code });
}

const idDe = (req: Request): string => String(req.params.id ?? "").trim();

export function listarHandler(deps: DepsResolver = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!requireOrganization(req, res)) return;
    const clientId = typeof req.query.clientId === "string" ? req.query.clientId.trim() : "";
    if (!clientId) {
      res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
      return;
    }
    if (!(await scopedClient(req, clientId))) {
      res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
      return;
    }
    res.json({ envios: await listarSemConfirmacao(prisma, clientWhere(req), clientId, podeDe(req), (deps.agora ?? (() => new Date()))()) });
  };
}

const comLog = (deps: DepsResolver): DepsResolver => ({ log: (level, fields, msg) => logger[level](fields, msg), ...deps });

export function tentarHandler(deps: DepsResolver = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!requireOrganization(req, res)) return;
    responder(res, await tentarDeNovo(prisma, clientWhere(req), idDe(req), req.user!.id, podeDe(req), comLog(deps)));
  };
}

export function conferidoHandler(deps: DepsResolver = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!requireOrganization(req, res)) return;
    const enviado = (req.body as { enviado?: unknown } | undefined)?.enviado;
    if (typeof enviado !== "boolean") {
      res.status(400).json({ error: "Informe se foi enviado ou não.", code: "INVALID_BODY" });
      return;
    }
    responder(res, await marcarConferido(prisma, clientWhere(req), idDe(req), req.user!.id, podeDe(req), enviado, comLog(deps)));
  };
}

const router = wrapAsyncRouter(Router());
const papeis = requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR);

router.get("/api/ai/suggestions/unconfirmed", chaveLigada, papeis, listarHandler());
router.post("/api/ai/suggestions/:id/retry-send", chaveLigada, papeis, tentarHandler());
router.post("/api/ai/suggestions/:id/checked", chaveLigada, papeis, conferidoHandler());

export const aiSendResolveRoutes = router;
