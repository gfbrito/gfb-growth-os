/**
 * 1.10b-1: revogação manual de descadastro do WhatsApp (POST /api/whatsapp/suppressions/revoke).
 * Só tem efeito com WHATSAPP_SUPPRESSIONS_ENABLED=1 e WHATSAPP_SUPPRESSION_REVOKE_ENABLED=1.
 * Escopo por organização (orgScope) e só OWNER/ADMIN:
 * OWNER revoga escopo client e organization; ADMIN revoga apenas escopo client.
 * Nada de telefone ou texto do motivo em log.
 */
import { Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { isScopedUser } from "../../middlewares/access.js";
import { orgScope, requireOrganization, scopedClient } from "../../middlewares/orgScope.js";
import { logger } from "../../utils/logger.js";
import {
  revokeSuppression,
  type RevokeActorRole,
  type RevokeTarget,
} from "../channels/suppressions.js";
import { suppressionRevokeEnabled } from "./optout.js";

export { parseRevokeBody, type ParsedRevokeBody } from "./suppressionRevoke.body.js";
import { parseRevokeBody } from "./suppressionRevoke.body.js";

const trimStr = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function actorRoleOf(role: UserRole): RevokeActorRole | null {
  if (role === UserRole.OWNER || role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN) return role;
  return null;
}

export async function revokeWhatsAppSuppression(req: Request, res: Response): Promise<void> {
  if (!suppressionRevokeEnabled()) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  if (!requireOrganization(req, res)) return;

  const user = req.user;
  const actorRole = user ? actorRoleOf(user.role) : null;
  if (!user || isScopedUser(user) || !actorRole) {
    res.status(403).json({ error: "Apenas OWNER ou ADMIN pode revogar um descadastro.", code: "FORBIDDEN" });
    return;
  }

  const parsed = parseRevokeBody(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error, code: parsed.code });
    return;
  }

  const { organizationId } = orgScope(req);
  let target: RevokeTarget;
  if (parsed.mode === "id") {
    target = { by: "id", suppressionId: parsed.suppressionId, organizationId, channel: "whatsapp" };
  } else if (parsed.scope === "client") {
    const client = await scopedClient(req, parsed.clientId!);
    if (!client) {
      res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
      return;
    }
    target = {
      by: "contact",
      channel: "whatsapp",
      scope: "client",
      organizationId: client.organizationId,
      clientId: client.id,
      contactKey: parsed.contactKey,
    };
  } else {
    const orgId = organizationId ?? (trimStr((req.body as Record<string, unknown> | undefined)?.organizationId) || null);
    if (!orgId || orgId === "__none__") {
      res.status(400).json({
        error: "Informe a organização para revogar um descadastro de escopo organização.",
        code: "MISSING_ORGANIZATION_ID",
      });
      return;
    }
    target = {
      by: "contact",
      channel: "whatsapp",
      scope: "organization",
      organizationId: orgId,
      clientId: null,
      contactKey: parsed.contactKey,
    };
  }

  let result;
  try {
    result = await revokeSuppression(prisma, {
      target,
      actorUserId: user.id,
      actorRole,
      reason: parsed.motivo,
    });
  } catch (err) {
    if (/APP_ENCRYPTION_KEY/.test(String((err as Error)?.message ?? ""))) {
      logger.error({ audit: "whatsapp.suppression.revoke_sem_chave", actorUserId: user.id }, "Revogação falhou: falta APP_ENCRYPTION_KEY");
      res.status(500).json({
        error: "Chave de proteção não configurada; não foi possível revogar o descadastro.",
        code: "ENCRYPTION_KEY_MISSING",
      });
      return;
    }
    throw err;
  }

  if (result.status === "forbidden_org_scope") {
    res.status(403).json({
      error: "Apenas OWNER pode revogar um descadastro da organização.",
      code: "FORBIDDEN_ORG_SCOPE",
    });
    return;
  }
  if (result.status === "not_found") {
    res.status(404).json({ error: "Descadastro não encontrado.", code: "SUPPRESSION_NOT_FOUND" });
    return;
  }

  const alreadyRevoked = result.status === "already_revoked";
  const governanceEventId = result.status === "revoked" ? result.governanceEventId : undefined;
  logger.info(
    {
      audit: "whatsapp.suppression.revoke",
      suppressionId: result.suppressionId,
      channel: result.channel,
      scope: result.scope,
      clientId: result.clientId,
      actorUserId: user.id,
      alreadyRevoked,
      ...(governanceEventId ? { governanceEventId } : {}),
    },
    alreadyRevoked ? "Descadastro já estava revogado" : "Descadastro revogado",
  );

  res.status(200).json({
    revoked: true,
    alreadyRevoked,
    suppressionId: result.suppressionId,
    channel: result.channel,
    scope: result.scope,
    clientId: result.clientId,
    revokedAt: result.revokedAt.toISOString(),
    ...(governanceEventId ? { governanceEventId } : {}),
  });
}
