/**
 * 1B.14: consulta da qualidade/nível do número mestre e controle da chave global `master.send`.
 * Exige WHATSAPP_MASTER_QUALITY_ENABLED=1 (desligada responde 404).
 * - GET /api/admin/whatsapp/master/:id/quality (SUPER_ADMIN global; OWNER/ADMIN irrestrito só da própria organização)
 * - PUT /api/admin/whatsapp/master/:id/send (DECISAO PROVISÓRIA: só SUPER_ADMIN irrestrito altera/religa; OWNER e ADMIN recebem 403)
 */
import type { Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { isScopedUser } from "../../middlewares/access.js";
import { requireOrganization } from "../../middlewares/orgScope.js";
import {
  masterQualityEnabled,
  readMasterQualityStatus,
  setMasterSendSwitch,
} from "./masterQuality.js";

const CAN_VIEW: ReadonlySet<UserRole> = new Set([UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN]);

function guardEnabledOr404(res: Response): boolean {
  if (masterQualityEnabled()) return true;
  res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
  return false;
}

export async function getMasterQuality(req: Request, res: Response): Promise<void> {
  if (!guardEnabledOr404(res)) return;
  if (!requireOrganization(req, res)) return;
  const role = req.user?.role;
  const isSuper = role === UserRole.SUPER_ADMIN && !isScopedUser(req.user);
  const org = req.user?.organizationId ?? null;
  if ((!isSuper && !org) || isScopedUser(req.user) || !role || !CAN_VIEW.has(role)) {
    res.status(403).json({ error: "Apenas a agência pode consultar a qualidade do número mestre.", code: "FORBIDDEN" });
    return;
  }
  const cloudAccountId = String(req.params.id ?? req.params.cloudAccountId ?? "").trim();
  if (!cloudAccountId) {
    res.status(400).json({ error: "Conta oficial obrigatória.", code: "INVALID_ACCOUNT" });
    return;
  }
  const status = await readMasterQualityStatus(isSuper ? null : org, cloudAccountId);
  if (!status) {
    res.status(404).json({ error: "Conta oficial mestre não encontrada.", code: "MASTER_ACCOUNT_NOT_FOUND" });
    return;
  }
  res.json(status);
}

export async function putMasterSendSwitch(req: Request, res: Response): Promise<void> {
  if (!guardEnabledOr404(res)) return;
  if (!requireOrganization(req, res)) return;
  if (!req.user?.id) {
    res.status(403).json({ error: "Só o administrador da plataforma altera o envio pelo número mestre.", code: "MASTER_SEND_SUPER_ADMIN_ONLY" });
    return;
  }
  const cloudAccountId = String(req.params.id ?? req.params.cloudAccountId ?? "").trim();
  if (!cloudAccountId) {
    res.status(400).json({ error: "Conta oficial obrigatória.", code: "INVALID_ACCOUNT" });
    return;
  }
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as { desligado?: unknown; motivo?: unknown };
  const result = await setMasterSendSwitch({
    actorOrganizationId: req.user.organizationId ?? null,
    cloudAccountId,
    actorUserId: req.user.id,
    role: req.user.role,
    scoped: isScopedUser(req.user),
    desligado: body.desligado,
    motivo: body.motivo,
  });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, code: result.code });
    return;
  }
  res.json(result);
}
