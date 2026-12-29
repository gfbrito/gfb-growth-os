/**
 * HUB.14: índice de identidade da agência.
 *   POST /api/hub/registry/numero     { numero }   de quem é este número?
 *   GET  /api/hub/registry/conflitos?pagina=       valores com dono em mais de um cliente
 *
 * Chave HUB_REGISTRY_ENABLED (desligada por padrão: 404). Só agência: OWNER, ADMIN, GESTOR e SUPER_ADMIN, sempre
 * dentro da própria organização; GESTOR só vê o nome dos clientes dele. A busca é POST para o telefone não ir
 * na URL (log de proxy).
 */
import { Router, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { orgScope } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import { listarConflitos, quemEhODono, type EscopoIndice } from "../modules/hub/registry/identityIndex.js";
import { portaHubRegistry } from "../modules/hub/registry/registry.porta.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";

/** A organização é sempre a do usuário (também para SUPER_ADMIN: o índice nunca mistura organizações). */
function escopoDe(req: Request, res: Response): EscopoIndice | null {
  const organizationId = req.user?.organizationId;
  if (!organizationId) {
    res.status(401).json({ error: "Organização necessária", code: "UNAUTHORIZED" });
    return null;
  }
  res.setHeader("Cache-Control", "no-store");
  return { organizationId, clientIds: orgScope(req).clientIds };
}

export async function consultarNumero(req: Request, res: Response): Promise<void> {
  const escopo = escopoDe(req, res);
  if (!escopo) return;
  const numero: unknown = req.body?.numero;
  const resposta = typeof numero === "string" ? await quemEhODono(prisma, escopo, numero) : null;
  if (!resposta) {
    res.status(400).json({ error: "Número inválido. Informe o telefone com DDD.", code: "INVALID_NUMBER" });
    return;
  }
  res.json(resposta);
}

export async function consultarConflitos(req: Request, res: Response): Promise<void> {
  const escopo = escopoDe(req, res);
  if (!escopo) return;
  res.json(await listarConflitos(prisma, escopo, Number(req.query.pagina ?? 1)));
}

const router = wrapAsyncRouter(Router());
const agencia = requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR);
router.post("/api/hub/registry/numero", portaHubRegistry, agencia, consultarNumero);
router.get("/api/hub/registry/conflitos", portaHubRegistry, agencia, consultarConflitos);

export const hubRegistryRoutes = router;
