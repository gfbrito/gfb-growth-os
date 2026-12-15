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
import { LoginThrottle, Semaphore, ipKey } from "./loginThrottle.js";
import { trackTimer } from "../../utils/shutdown.js";
import { audit, emailRef } from "../../utils/audit.js";
import { usageCountEnabled } from "../usage/usage.js";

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
// Limite de tentativas de login (loginThrottle.ts): por IP real e atraso por e-mail
// ---------------------------------------------------------------------------
const throttle = new LoginThrottle();
trackTimer(setInterval(() => throttle.prune(), 10 * 60 * 1000)).unref();

// bcryptjs roda no event loop: poucos compare simultâneos, fila curta e 429 acima dela
const bcryptSlots = new Semaphore(4, 32);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Hash fictício (mesmo custo 12 de users.routes): e-mail inexistente gasta o mesmo
// tempo de bcrypt que um existente, então o tempo de resposta não revela contas.
let dummyHash: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  dummyHash ??= bcrypt.hash("senha-ficticia-para-igualar-o-tempo", 12);
  return dummyHash;
}

// Um log por boot com o IP visto pelo Express e o X-Forwarded-For bruto, para
// conferir se TRUST_PROXY está certo (req.ip precisa ser o IP público do cliente).
let loggedProxyCheck = false;
function logProxyCheckOnce(req: Request): void {
  if (loggedProxyCheck) return;
  loggedProxyCheck = true;
  logger.info(
    { reqIp: req.ip, ips: req.ips, xForwardedFor: req.headers["x-forwarded-for"] ?? null, trustProxy: req.app.get("trust proxy") },
    "Conferência de proxy (primeiro login após o boot)",
  );
}

// ---------------------------------------------------------------------------

export async function login(req: Request, res: Response): Promise<void> {
  try {
    const parsed = loginSchema.parse(req.body);
    const email = parsed.email.toLowerCase().trim();
    const ip = req.ip || "unknown";
    logProxyCheckOnce(req);

    const ipK = ipKey(ip);

    // Reserva síncrona: a tentativa conta ANTES do bcrypt (rajada em paralelo não escapa)
    const slot = throttle.reserve(ipK, email);
    if (!slot.allowed) {
      audit("auth.login.blocked", { ip, emailRef: emailRef(email) });
      res.status(429).json({
        error: "Muitas tentativas de login. Tente novamente em alguns minutos.",
        code: "TOO_MANY_ATTEMPTS",
      });
      return;
    }

    // Atraso progressivo por e-mail (sem bloqueio: o dono da conta sempre consegue entrar)
    const delay = slot.delayMs;
    if (delay > 0) await sleep(delay);

    const acquiring = bcryptSlots.tryAcquire();
    if (!acquiring) {
      audit("auth.login.busy", { ip, emailRef: emailRef(email) });
      res.status(429).json({
        error: "Muitas tentativas de login. Tente novamente em alguns instantes.",
        code: "TOO_MANY_ATTEMPTS",
      });
      return;
    }
    const release = await acquiring;
    let user: Awaited<ReturnType<typeof prisma.user.findUnique>>;
    let passwordMatch: boolean;
    try {
      user = await prisma.user.findUnique({ where: { email } });
      passwordMatch = await bcrypt.compare(parsed.password, user ? user.passwordHash : await getDummyHash());
    } finally {
      release();
    }

    if (!user || !user.isActive || !passwordMatch) {
      // A falha já foi contada na reserva
      audit("auth.login.fail", {
        ip,
        emailRef: emailRef(email),
        userId: user?.id ?? null,
        reason: !user ? "unknown_email" : !user.isActive ? "inactive" : "bad_password",
        delayMs: delay,
      });
      res.status(401).json({ error: "E-mail ou senha inválidos", code: "INVALID_CREDENTIALS" });
      return;
    }

    throttle.registerSuccess(email, ipK);
    const authUser = await loadAuthenticatedUser(user.id, requestedClientId(req));
    if (!authUser) {
      res.status(401).json({ error: "E-mail ou senha inválidos", code: "INVALID_CREDENTIALS" });
      return;
    }

    issueSession(res, user.id, user.sessionVersion);
    audit("auth.login.ok", { userId: user.id, ip });
    // Último login: sem esperar a gravação; falha só vira aviso
    if (usageCountEnabled()) {
      prisma.user
        .update({ where: { id: user.id }, data: { lastLoginAt: new Date() }, select: { id: true } })
        .catch((err: any) => logger.warn({ code: err?.code }, "Falha ao gravar last_login_at"));
    }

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
    audit("auth.logout", { userId, ip: req.ip });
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
