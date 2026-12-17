/**
 * IG.9a: rotas da tela de automações do Instagram (lista, criar, editar, desligar).
 * Publicar, simular e ativar são as da IG.8/a (automations.routes.ts).
 *
 * Chave AUTOMATIONS_UI_ENABLED (desligada por padrão), que também exige AUTOMATIONS_SIMULATOR_ENABLED
 * (ligar sem a trava de simulação não existe): desligada, as quatro rotas respondem 404.
 * Papéis: ler, qualquer usuário do cliente; criar e editar, OWNER, ADMIN e GESTOR; desligar, OWNER e ADMIN
 * (CLIENT e COLLABORATOR só leem, como no plano). Escopo: orgScope e cliente da própria organização.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { orgScope, requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import {
  criarFluxo,
  desligarFluxo,
  editarFluxo,
  listarFluxos,
  validarFormulario,
  type ResultadoGravacao,
} from "../modules/automations/fluxosUi.js";
import type { SqlSimulacao } from "../modules/automations/index.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import { automationsSimulatorEnabled } from "./automations.routes.js";

export function automationsUiEnabled(): boolean {
  return process.env.AUTOMATIONS_UI_ENABLED === "1" && automationsSimulatorEnabled();
}

export interface AutomationsUiDeps {
  db: SqlSimulacao;
  now?: () => Date;
}

const naoEncontrado = (res: Response): void => {
  res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
};

function responder(res: Response, r: ResultadoGravacao, okStatus: number): void {
  if (r.ok) res.status(okStatus).json(r);
  else res.status(r.status).json({ error: r.error, code: r.code, ...(r.erros ? { erros: r.erros } : {}) });
}

export function listFlowsHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return naoEncontrado(res);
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
    res.json({ fluxos: await listarFluxos(deps.db, orgScope(req), clientId) });
  };
}

export function createFlowHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
    if (!clientId) {
      res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
      return;
    }
    const cliente = await scopedClient(req, clientId);
    if (!cliente) {
      res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
      return;
    }
    const v = validarFormulario(body);
    if (!v.ok) {
      res.status(400).json({ error: v.erros.join(" "), code: "INVALID_FORM", erros: v.erros });
      return;
    }
    const r = await criarFluxo(deps.db, {
      clientId: cliente.id,
      organizationId: cliente.organizationId,
      form: v.valor,
      actorUserId: req.user!.id,
      agora: (deps.now ?? (() => new Date()))(),
      scope: orgScope(req),
    });
    responder(res, r, 201);
  };
}

export function updateFlowHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const v = validarFormulario(req.body);
    if (!v.ok) {
      res.status(400).json({ error: v.erros.join(" "), code: "INVALID_FORM", erros: v.erros });
      return;
    }
    const r = await editarFluxo(deps.db, {
      flowId: String(req.params.id ?? "").trim(),
      form: v.valor,
      actorUserId: req.user!.id,
      agora: (deps.now ?? (() => new Date()))(),
      scope: orgScope(req),
    });
    responder(res, r, 200);
  };
}

export function deactivateFlowHandler(deps: AutomationsUiDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!automationsUiEnabled()) return naoEncontrado(res);
    if (!requireOrganization(req, res)) return;
    const motivo = typeof (req.body as { motivo?: unknown } | undefined)?.motivo === "string" ? (req.body as { motivo: string }).motivo : undefined;
    const r = await desligarFluxo(deps.db, {
      flowId: String(req.params.id ?? "").trim(),
      motivo,
      actorUserId: req.user!.id,
      agora: (deps.now ?? (() => new Date()))(),
      scope: orgScope(req),
    });
    if (!r.ok) res.status(r.status).json({ error: r.error, code: r.code });
    else res.json(r);
  };
}

/** Chave desligada responde 404 antes de qualquer checagem de papel (nenhuma rota nova aparece). */
function chaveLigada(_req: Request, res: Response, next: NextFunction): void {
  if (!automationsUiEnabled()) return naoEncontrado(res);
  next();
}

const defaultDeps: AutomationsUiDeps = { db: prisma as unknown as SqlSimulacao };
const router = wrapAsyncRouter(Router());

router.get("/api/automations/flows", chaveLigada, listFlowsHandler(defaultDeps));
router.post("/api/automations/flows", chaveLigada, requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), createFlowHandler(defaultDeps));
router.put("/api/automations/flows/:id", chaveLigada, requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR), updateFlowHandler(defaultDeps));
router.post("/api/automations/flows/:id/deactivate", chaveLigada, requireRole(UserRole.OWNER, UserRole.ADMIN), deactivateFlowHandler(defaultDeps));

export const automationsUiRoutes = router;
