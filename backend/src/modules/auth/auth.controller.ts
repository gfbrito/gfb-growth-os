import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../../services/prisma.js";
import { env } from "../../config/env.js";
import { logger } from "../../utils/logger.js";
import {
  REFRESH_COOKIE,
  AuthenticatedUser,
  loadAuthenticatedUser,
  requestedClientId,
} from "../../middlewares/auth.js";
import {
  clearSessionCookies,
  issueSession,
  revokeSessions,
  sessionAuthTime,
  sessionRemainingSeconds,
  sessionVersionMatches,
  verifyRefreshToken,
} from "./session.js";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
});

async function buildUserPayload(authUser: AuthenticatedUser) {
  const user = await prisma.user.findUnique({
    where: { id: authUser.id },
    include: {
      memberships: { take: 1, orderBy: { createdAt: "asc" }, include: { organization: true } },
      clientAccesses: { include: { client: { select: { id: true, name: true, slug: true } } } },
    },
  });
  const org = user?.memberships[0]?.organization;
  return {
    id: authUser.id,
    email: authUser.email,
    name: authUser.name,
    avatarUrl: user?.avatarUrl ?? null,
    role: authUser.role,
    growthRole: authUser.growthRole,
    clientId: authUser.clientId ?? null,
    clientName: authUser.clientName ?? null,
    clientSlug: authUser.clientSlug ?? null,
    organization: org ? { id: org.id, name: org.name, slug: org.slug } : null,
    accessibleClients: (user?.clientAccesses ?? []).map((ca) => ({
      id: ca.client.id,
      name: ca.client.name,
      slug: ca.client.slug,
      isPrimaryGestor: ca.isPrimaryGestor,
    })),
    // null = irrestrito (vê todos os clientes e todas as áreas)
    clients:
      authUser.access === null
        ? null
        : (authUser.scopedClients ?? []).map((c) => ({ ...c, modules: authUser.access![c.id] ?? [] })),
  };
}

// ---------------------------------------------------------------------------
// Limite de tentativas de login (em memória; suficiente para 1 réplica)
// ---------------------------------------------------------------------------
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const loginFailures = new Map<string, { count: number; firstAt: number }>();

function loginKey(req: Request, email: string): string {
  return `${req.ip}|${email}`;
}

function isLoginBlocked(key: string): boolean {
  const entry = loginFailures.get(key);
  if (!entry) return false;
  if (Date.now() - entry.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return false;
  }
  return entry.count >= LOGIN_MAX_FAILURES;
}

function registerLoginFailure(key: string): void {
  const entry = loginFailures.get(key);
  if (!entry || Date.now() - entry.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.set(key, { count: 1, firstAt: Date.now() });
  } else {
    entry.count++;
  }
}

// ---------------------------------------------------------------------------

export async function login(req: Request, res: Response): Promise<void> {
  try {
    const parsed = loginSchema.parse(req.body);
    const email = parsed.email.toLowerCase().trim();
    const key = loginKey(req, email);

    if (isLoginBlocked(key)) {
      res.status(429).json({
        error: "Muitas tentativas de login. Tente novamente em alguns minutos.",
        code: "TOO_MANY_ATTEMPTS",
      });
      return;
    }

    const user = await prisma.user.findUnique({ where: { email } });
    const passwordMatch = user ? await bcrypt.compare(parsed.password, user.passwordHash) : false;

    if (!user || !user.isActive || !passwordMatch) {
      registerLoginFailure(key);
      res.status(401).json({ error: "E-mail ou senha inválidos", code: "INVALID_CREDENTIALS" });
      return;
    }

    loginFailures.delete(key);
    const authUser = await loadAuthenticatedUser(user.id, requestedClientId(req));
    if (!authUser) {
      res.status(401).json({ error: "E-mail ou senha inválidos", code: "INVALID_CREDENTIALS" });
      return;
    }

    issueSession(res, user.id, user.sessionVersion);
    logger.info({ userId: user.id }, "User logged in successfully");

    // O token fica só no cookie httpOnly (nada no corpo, fora do alcance de script)
    res.json({ user: await buildUserPayload(authUser) });
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: "Informe um e-mail válido e a senha", details: err.format() });
      return;
    }
    logger.error({ err }, "Login error");
    res.status(500).json({ error: "Internal server error" });
  }
}

/**
 * Renova a sessão a partir do refresh_token (cookie). Recusa token revogado
 * (session_version mudou) e sessão com mais de 30 dias desde o login.
 */
export async function refresh(req: Request, res: Response): Promise<void> {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) {
    res.status(401).json({ error: "Sessão expirada", code: "UNAUTHORIZED" });
    return;
  }
  try {
    const decoded = verifyRefreshToken(token);
    const authTime = sessionAuthTime(decoded);
    if (sessionRemainingSeconds(authTime) <= 0) throw new Error("session too old");
    const sv = typeof decoded.sv === "number" ? decoded.sv : 0;
    const authUser = await loadAuthenticatedUser(decoded.sub, requestedClientId(req), sv);
    if (!authUser) throw new Error("user inactive or session revoked");
    issueSession(res, authUser.id, sv, authTime);
    res.json({ user: await buildUserPayload(authUser) });
  } catch {
    clearSessionCookies(res);
    res.status(401).json({ error: "Sessão expirada", code: "UNAUTHORIZED" });
  }
}

/**
 * Sai e derruba todas as sessões do usuário (todos os dispositivos), identificando-o
 * pelo access token (req.user) ou, se ele já expirou, pelo refresh token.
 */
export async function logout(req: Request, res: Response): Promise<void> {
  let userId = req.user?.id;
  if (!userId) {
    const token = req.cookies?.[REFRESH_COOKIE];
    if (token) {
      try {
        const decoded = verifyRefreshToken(token);
        const u = await prisma.user.findUnique({ where: { id: decoded.sub }, select: { sessionVersion: true } });
        if (u && sessionVersionMatches(decoded.sv, u.sessionVersion)) userId = decoded.sub;
      } catch {
        // token inválido: só limpa os cookies
      }
    }
  }
  if (userId) {
    try {
      await revokeSessions(userId);
    } catch (err: any) {
      logger.warn({ err: err?.message, userId }, "Falha ao revogar sessões no logout");
    }
  }
  clearSessionCookies(res);
  res.json({ message: "Logged out successfully" });
}

export async function me(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized", code: "UNAUTHORIZED" });
    return;
  }
  res.json({ user: await buildUserPayload(req.user) });
}
