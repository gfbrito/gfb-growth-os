/**
 * POST /api/usage/tab-open  { tab, clientId? } → 204
 * Conta uma abertura de aba. Desligado (sem USAGE_COUNT_ENABLED=1), responde 204 sem gravar.
 */
import { Router, Request, Response } from "express";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { abaContavel, contarAbertura, diaBrasil, usageCountEnabled, type UsageDb } from "./usage.js";

export interface UsageDeps {
  db: UsageDb & { client: { findFirst(args: any): Promise<{ id: string } | null> } };
  now?: () => Date;
}

export function tabOpenHandler(deps: UsageDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!usageCountEnabled()) {
      res.status(204).end();
      return;
    }
    const body = (req.body ?? {}) as { tab?: unknown; clientId?: unknown };
    if (!abaContavel(body.tab)) {
      res.status(400).json({ error: "Aba inválida.", code: "INVALID_TAB" });
      return;
    }
    const user = req.user as unknown as { role: string; organizationId?: string | null } | undefined;
    if (!user?.organizationId) {
      res.status(204).end();
      return;
    }
    let clientId: string | null = null;
    if (body.clientId !== undefined && body.clientId !== null) {
      if (typeof body.clientId !== "string" || !body.clientId) {
        res.status(400).json({ error: "Cliente inválido.", code: "INVALID_CLIENT" });
        return;
      }
      const ok = await deps.db.client.findFirst({ where: { id: body.clientId, organizationId: user.organizationId }, select: { id: true } });
      if (!ok) {
        res.status(403).json({ error: "Sem acesso a este cliente.", code: "CLIENT_ACCESS_DENIED" });
        return;
      }
      clientId = ok.id;
    }
    try {
      await contarAbertura(deps.db, { organizationId: user.organizationId, clientId, role: user.role, tab: body.tab, day: diaBrasil((deps.now ?? (() => new Date()))()) });
    } catch (err: any) {
      logger.warn({ code: err?.code }, "usage.tab-open falhou");
    }
    res.status(204).end();
  };
}

const router = wrapAsyncRouter(Router({ caseSensitive: true }));
router.post("/api/usage/tab-open", tabOpenHandler({ db: prisma as unknown as UsageDeps["db"] }));
export const usageRoutes = router;
