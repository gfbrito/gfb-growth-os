/**
 * V3.14b (C3): leitura e ajuste do teto diário do número mestre da organização.
 * Exige WHATSAPP_MASTER_CAP_ENABLED=1 e WHATSAPP_TEMPLATES_ENABLED=1 (senão respondem 404).
 * - GET /api/admin/whatsapp/master/:id/cap (OWNER/ADMIN irrestrito da organização)
 * - PUT /api/admin/whatsapp/master/:id/cap (ADMIN só reduz; OWNER/SUPER_ADMIN ajustam com motivo)
 */
import type { Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { isScopedUser } from "../../middlewares/access.js";
import { requireOrganization } from "../../middlewares/orgScope.js";
import { logger } from "../../utils/logger.js";
import {
  masterCapEnabled,
  masterGuardActive,
  readMasterDailyStatus,
  setMasterDailyCap,
  warnMasterCapMissingTemplatesOnce,
} from "./masterCap.js";

const CAN_VIEW: ReadonlySet<UserRole> = new Set([UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN]);

function guardEnabledOr404(res: Response): boolean {
  if (masterGuardActive()) return true;
  if (masterCapEnabled()) warnMasterCapMissingTemplatesOnce(logger);
  res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
  return false;
}

export async function getMasterDailyCap(req: Request, res: Response): Promise<void> {
  if (!guardEnabledOr404(res)) return;
  if (!requireOrganization(req, res)) return;
  const org = req.user?.organizationId;
  if (!org || isScopedUser(req.user) || !req.user?.role || !CAN_VIEW.has(req.user.role)) {
    res.status(403).json({ error: "Apenas a agência pode consultar o teto do número mestre.", code: "FORBIDDEN" });
    return;
  }
  const cloudAccountId = String(req.params.id ?? req.params.cloudAccountId ?? "").trim();
  if (!cloudAccountId) {
    res.status(400).json({ error: "Conta oficial obrigatória.", code: "INVALID_ACCOUNT" });
    return;
  }
  const status = await readMasterDailyStatus(org, cloudAccountId);
  if (!status) {
    res.status(404).json({ error: "Conta oficial mestre não encontrada.", code: "MASTER_ACCOUNT_NOT_FOUND" });
    return;
  }
  res.json(status);
}

export async function putMasterDailyCap(req: Request, res: Response): Promise<void> {
  if (!guardEnabledOr404(res)) return;
  if (!requireOrganization(req, res)) return;
  const org = req.user?.organizationId;
  if (!org || !req.user?.id) {
    res.status(403).json({ error: "Organização necessária.", code: "FORBIDDEN" });
    return;
  }
  const cloudAccountId = String(req.params.id ?? req.params.cloudAccountId ?? "").trim();
  if (!cloudAccountId) {
    res.status(400).json({ error: "Conta oficial obrigatória.", code: "INVALID_ACCOUNT" });
    return;
  }
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as { dailyCap?: unknown; motivo?: unknown };
  const result = await setMasterDailyCap({
    organizationId: org,
    cloudAccountId,
    actorUserId: req.user.id,
    role: req.user.role,
    scoped: isScopedUser(req.user),
    requestedCap: body.dailyCap,
    motivo: body.motivo,
  });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, code: result.code });
    return;
  }
  res.json(result);
}
