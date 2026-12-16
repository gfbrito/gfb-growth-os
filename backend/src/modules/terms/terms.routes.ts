/**
 * Aceite dos termos pelo usuário do cliente.
 *   GET  /api/terms/status  → { versao, aceito, aceitoEm }
 *   POST /api/terms/accept  { versao } → 201 { versao, aceitoEm }
 * O clientId vem só da sessão. Nada de IP em log.
 */
import { Router, Request, Response } from "express";
import { prisma } from "../../services/db.js";
import { wrapAsyncRouter } from "../../utils/asyncHandler.js";
import { TERMS_VERSION, acceptTerms, termsStatus, type TermsDb } from "./terms.service.js";

export function termsHandlers(db: TermsDb) {
  return {
    async status(req: Request, res: Response) {
      const clientId = req.user?.clientId;
      if (!req.user || !clientId) return void res.status(200).json({ versao: TERMS_VERSION, aceito: true, aceitoEm: null });
      res.json(await termsStatus(db, clientId));
    },
    async accept(req: Request, res: Response) {
      const user = req.user;
      if (!user) return void res.status(401).json({ error: "Sessão necessária.", code: "UNAUTHENTICATED" });
      if (user.role !== "CLIENT" || !user.clientId) {
        return void res.status(403).json({ error: "Só o usuário do cliente aceita os termos.", code: "TERMS_SO_CLIENTE" });
      }
      const versao = typeof req.body?.versao === "string" ? req.body.versao : "";
      try {
        const out = await acceptTerms(db, { clientId: user.clientId, userId: user.id, userRole: user.role, ip: req.ip, versao });
        res.status(201).json(out);
      } catch (e) {
        if (e instanceof Error && e.message === "VERSAO_ANTIGA") {
          return void res.status(409).json({ error: "Os termos mudaram. Recarregue a página.", code: "TERMS_VERSAO_ANTIGA", versao: TERMS_VERSION });
        }
        throw e;
      }
    },
  };
}

const router = wrapAsyncRouter(Router({ caseSensitive: true }));
const h = termsHandlers(prisma as unknown as TermsDb);
router.get("/api/terms/status", h.status);
router.post("/api/terms/accept", h.accept);

export const termsRoutes = router;
