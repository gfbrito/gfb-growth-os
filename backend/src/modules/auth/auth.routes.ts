import { Router, Request, Response } from "express";
import bcrypt from "bcryptjs";
import { UserRole } from "@prisma/client";
import { login, logout, me, refresh } from "./auth.controller.js";
import { requireAuth } from "../../middlewares/auth.js";
import { rateLimit } from "../../middlewares/rateLimit.js";
import { prisma } from "../../services/prisma.js";
import { audit } from "../../utils/audit.js";
import { logger } from "../../utils/logger.js";
import { ipKey } from "./loginThrottle.js";
import { linkMatchesUser, readAccessLink, type AccessLinkClaims, type AccessLinkRefusal } from "./accessLink.js";

const router = Router();

router.post("/login", login);
router.post("/refresh", refresh);
router.post("/logout", logout);
router.get("/me", requireAuth, me);

// ---------------------------------------------------------------------------
// Link de definir senha (rotas públicas). Toda recusa tem a mesma resposta 410;
// o motivo só vai para a auditoria. O token nunca vai para o log.
// ---------------------------------------------------------------------------
const LINK_ROLES: UserRole[] = [UserRole.CLIENT, UserRole.COLLABORATOR];
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 128;

const linkLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 30,
  key: (req) => `access-link:${ipKey(req.ip ?? "")}`,
  code: "TOO_MANY_ATTEMPTS",
  message: "Muitas tentativas. Tente de novo em alguns minutos.",
});

export const LINK_INVALID = { error: "Este link não vale mais. Peça um link novo a quem te enviou.", code: "LINK_INVALID" };

type RefuseReason = AccessLinkRefusal | "unknown_user" | "inactive" | "role";

function refuse(req: Request, res: Response, reason: RefuseReason, userId?: string): void {
  audit("auth.link.refused", { reason, ip: req.ip, ...(userId ? { userId } : {}) });
  res.setHeader("Cache-Control", "no-store");
  res.status(410).json(LINK_INVALID);
}

type LinkUser = { id: string; name: string; sessionVersion: number; passwordHash: string };

/** Link valendo para usuário ativo de cliente. Se não vale, já respondeu 410 e devolve null. */
async function resolveLink(req: Request, res: Response): Promise<{ claims: AccessLinkClaims; user: LinkUser } | null> {
  const read = readAccessLink((req.body as { token?: unknown } | undefined)?.token);
  if (!read.ok) {
    refuse(req, res, read.reason);
    return null;
  }
  const { claims } = read;
  const user = await prisma.user.findUnique({
    where: { id: claims.sub },
    select: {
      id: true,
      name: true,
      isActive: true,
      sessionVersion: true,
      passwordHash: true,
      // Mesmo vínculo que loadAuthenticatedUser usa para o papel
      memberships: { take: 1, orderBy: { createdAt: "asc" }, select: { role: true } },
    },
  });
  if (!user) {
    refuse(req, res, "unknown_user");
    return null;
  }
  if (!user.isActive) {
    refuse(req, res, "inactive", user.id);
    return null;
  }
  const role = user.memberships[0]?.role;
  if (!role || !LINK_ROLES.includes(role)) {
    refuse(req, res, "role", user.id);
    return null;
  }
  const mismatch = linkMatchesUser(claims, user);
  if (mismatch) {
    refuse(req, res, mismatch, user.id);
    return null;
  }
  return { claims, user };
}

router.post("/access-link/check", linkLimiter, async (req: Request, res: Response) => {
  try {
    const found = await resolveLink(req, res);
    if (!found) return;
    res.setHeader("Cache-Control", "no-store");
    res.json({ kind: found.claims.pur, name: found.user.name });
  } catch (err) {
    logger.error({ err }, "Falha ao conferir o link de senha");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/access-link/use", linkLimiter, async (req: Request, res: Response) => {
  try {
    const password = (req.body as { password?: unknown } | undefined)?.password;
    if (typeof password !== "string" || password.length < MIN_PASSWORD) {
      res.status(400).json({ error: `A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres` });
      return;
    }
    if (password.length > MAX_PASSWORD) {
      res.status(400).json({ error: `A senha pode ter no máximo ${MAX_PASSWORD} caracteres` });
      return;
    }
    const found = await resolveLink(req, res);
    if (!found) return;
    const passwordHash = await bcrypt.hash(password, 12);
    // Só grava se o estado ainda é o do link: dois usos ao mesmo tempo, um só passa
    const { count } = await prisma.user.updateMany({
      where: {
        id: found.user.id,
        isActive: true,
        sessionVersion: found.user.sessionVersion,
        passwordHash: found.user.passwordHash,
      },
      data: { passwordHash, sessionVersion: { increment: 1 } },
    });
    if (count !== 1) {
      refuse(req, res, "used", found.user.id);
      return;
    }
    audit("auth.link.used", { userId: found.user.id, kind: found.claims.pur, ip: req.ip });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "Falha ao usar o link de senha");
    res.status(500).json({ error: "Internal server error" });
  }
});

export { router as authRoutes };
