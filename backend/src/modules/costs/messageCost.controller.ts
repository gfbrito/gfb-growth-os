/**
 * V3.13b (C2): GET /api/admin/whatsapp/message-costs?month=AAAA-MM[&clientId=...]
 * Custo estimado das mensagens da Meta por cliente e mês. Só a agência (SUPER_ADMIN, OWNER, ADMIN) da organização.
 * Exige WHATSAPP_PRICING_METER_ENABLED=1 (desligada responde 404).
 */
import type { Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { isScopedUser } from "../../middlewares/access.js";
import { requireOrganization } from "../../middlewares/orgScope.js";
import { pricingMeterEnabled } from "../channels/messagePricing.js";
import { mesValido } from "./messageCost.js";
import { custoMensagensPorClienteMes } from "./messageCostDb.js";

const CAN_VIEW: ReadonlySet<UserRole> = new Set([UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN]);

export async function getMessageCosts(req: Request, res: Response): Promise<void> {
  if (!pricingMeterEnabled()) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  if (!requireOrganization(req, res)) return;
  const org = req.user?.organizationId;
  if (!org || isScopedUser(req.user) || !req.user?.role || !CAN_VIEW.has(req.user.role)) {
    res.status(403).json({ error: "Apenas a agência pode consultar o custo das mensagens.", code: "FORBIDDEN" });
    return;
  }
  const mes = typeof req.query.month === "string" ? req.query.month : "";
  if (!mesValido(mes)) {
    res.status(400).json({ error: "Informe o mês no formato AAAA-MM.", code: "INVALID_MONTH" });
    return;
  }
  const cid = req.query.clientId;
  if (cid !== undefined && (typeof cid !== "string" || !/^[\w-]{1,64}$/.test(cid))) {
    res.status(400).json({ error: "Cliente inválido.", code: "INVALID_CLIENT" });
    return;
  }
  res.json(await custoMensagensPorClienteMes(org, mes, typeof cid === "string" ? cid : null));
}
