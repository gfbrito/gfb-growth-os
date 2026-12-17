/**
 * IG.9d: tela "Controle de envios" das automações. Duas rotas:
 *   GET /api/automations/sends?clientId=   estado dos envios do cliente (qualquer usuário do cliente)
 *   PUT /api/automations/sends/pause       { clientId, paused, motivo } pausa ou retoma (OWNER e ADMIN)
 * Chave AUTOMATIONS_SENDS_UI_ENABLED (desligada por padrão), que também exige as chaves da IG.9a
 * (AUTOMATIONS_UI_ENABLED e AUTOMATIONS_SIMULATOR_ENABLED): desligada, as duas rotas respondem 404 antes do papel.
 * Escopo: orgScope e cliente da própria organização; usuário preso a clientes só vê os seus.
 * Pausar grava a mesma coluna da pausa de emergência (PUT /api/whatsapp/clients/:clientId/pause), que sendAllowed lê.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { logger } from "../utils/logger.js";
import { orgScope, requireOrganization } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import { definirPausaCliente, lerEstadoEnvios, type DbControle } from "../modules/channels/controleEnvios.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import { automationsUiEnabled } from "./automationsUi.routes.js";

export function automationsSendsEnabled(): boolean {
  return process.env.AUTOMATIONS_SENDS_UI_ENABLED === "1" && automationsUiEnabled();
}

export interface AutomationsSendsDeps {
  db: DbControle;
  now?: () => Date;
}

const naoEncontrado = (res: Response): void => {
  res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
};

export function getSendsHandler(deps: AutomationsSendsDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsSendsEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const clientId = typeof req.query.clientId === "string" ? req.query.clientId.trim() : "";
    if (!clientId) {
      res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
      return;
    }
    const estado = await lerEstadoEnvios(deps.db, { clientId, scope: orgScope(req), agora: (deps.now ?? (() => new Date()))() });
    if (!estado) {
      res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
      return;
    }
    res.json(estado);
  };
}

export function pauseSendsHandler(deps: AutomationsSendsDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsSendsEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
    if (!clientId) {
      res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
      return;
    }
    if (typeof body.paused !== "boolean") {
      res.status(400).json({ error: "Informe se é para pausar ou retomar.", code: "INVALID_BODY" });
      return;
    }
    const r = await definirPausaCliente(deps.db, {
      clientId,
      paused: body.paused,
      motivo: body.motivo,
      actorUserId: req.user!.id,
      scope: orgScope(req),
      agora: (deps.now ?? (() => new Date()))(),
    });
    if (!r.ok) {
      res.status(r.status).json({ error: r.error, code: r.code });
      return;
    }
    logger.warn({ audit: "automations.sends.paused", userId: req.user!.id, clientId, paused: r.paused }, "audit automations.sends.paused");
    res.json({ success: true, paused: r.paused, desde: r.desde });
  };
}

/** Chave desligada responde 404 antes de qualquer checagem de papel (nenhuma rota nova aparece). */
function chaveLigada(_req: Request, res: Response, next: NextFunction): void {
  if (!automationsSendsEnabled()) return naoEncontrado(res);
  next();
}

const defaultDeps: AutomationsSendsDeps = { db: prisma as unknown as DbControle };
const router = wrapAsyncRouter(Router());

router.get("/api/automations/sends", chaveLigada, getSendsHandler(defaultDeps));
router.put("/api/automations/sends/pause", chaveLigada, requireRole(UserRole.OWNER, UserRole.ADMIN), pauseSendsHandler(defaultDeps));

export const automationsSendsRoutes = router;
