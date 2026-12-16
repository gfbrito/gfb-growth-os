/**
 * IG.6/c: PUT /api/instagram/clients/:clientId/accounts/:accountId/ice-breakers  { perguntas: string[] }
 * Só OWNER/ADMIN da agência (SUPER_ADMIN passa); cliente pelo orgScope. Chave IG_ICE_BREAKERS_ENABLED
 * desligada: 404, como antes da rota existir. Auditoria sem o texto das perguntas.
 */
import { Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { isScopedUser } from "../../middlewares/access.js";
import { requireOrganization, requireScopedClient } from "../../middlewares/orgScope.js";
import { logger } from "../../utils/logger.js";
import { iceBreakersLigados, validarIceBreakers } from "./iceBreakers.js";
import { configurarIceBreakers } from "./iceBreakers.service.js";

export const SO_AGENCIA_ICE_BREAKERS = "Só a agência (OWNER/ADMIN) configura as perguntas iniciais do Direct";

export async function putIceBreakers(req: Request, res: Response): Promise<void> {
  if (!iceBreakersLigados()) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  if (!requireOrganization(req, res)) return;
  const role = req.user?.role;
  if (isScopedUser(req.user) || (role !== UserRole.OWNER && role !== UserRole.ADMIN && role !== UserRole.SUPER_ADMIN)) {
    res.status(403).json({ error: SO_AGENCIA_ICE_BREAKERS, code: "FORBIDDEN" });
    return;
  }
  const clientId = String(req.params.clientId);
  const channelAccountId = String(req.params.accountId);
  if (!(await requireScopedClient(req, res, clientId))) return;

  const v = validarIceBreakers(req.body?.perguntas);
  if (!v.ok) {
    res.status(400).json({ error: v.erro, code: "INVALID_ICE_BREAKERS" });
    return;
  }
  const r = await configurarIceBreakers({ clientId, channelAccountId, perguntas: v.perguntas });
  logger.warn(
    { audit: "instagram.ice_breakers", userId: req.user!.id, clientId, channelAccountId, ok: r.ok, perguntas: v.perguntas.length },
    "audit instagram.ice_breakers",
  );
  if (!r.ok) {
    res.status(r.status).json({ error: r.erro, code: r.code });
    return;
  }
  res.json({ success: true, perguntas: r.perguntas });
}
