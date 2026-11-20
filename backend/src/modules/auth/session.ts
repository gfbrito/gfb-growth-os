/**
 * Sessão (JWT em cookies httpOnly) com revogação e teto absoluto.
 *
 * - `sv` (session version) vai nos dois tokens e é comparado com
 *   `users.session_version` a cada request (loadAuthenticatedUser já lê o usuário).
 *   Incrementar a versão derruba todas as sessões do usuário.
 * - `auth_time` (segundos) é o momento do login com senha. O refresh reemite os
 *   tokens mas preserva `auth_time`; passado SESSION_MAX_AGE_SECONDS, o refresh
 *   recusa e o usuário precisa entrar de novo.
 */
import type { CookieOptions, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";
import { prisma } from "../../services/prisma.js";
import { ACCESS_COOKIE, JWT_ALGORITHMS, REFRESH_COOKIE } from "../../middlewares/auth.js";

export const ACCESS_TTL_SECONDS = 8 * 60 * 60; // 8h
export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 dias (janela deslizante)
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 dias desde o login (teto absoluto)

export interface RefreshClaims {
  sub: string;
  typ?: string;
  sv?: number;
  auth_time?: number;
  iat?: number;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

function cookieOptions(maxAgeSeconds: number): CookieOptions {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSeconds * 1000,
  };
}

/** Momento do login original. Token antigo sem `auth_time` usa o `iat`. */
export function sessionAuthTime(claims: RefreshClaims): number {
  if (typeof claims.auth_time === "number") return claims.auth_time;
  if (typeof claims.iat === "number") return claims.iat;
  return 0;
}

/** Segundos que ainda restam até o teto absoluto (0 = expirada). */
export function sessionRemainingSeconds(authTime: number, now = nowSeconds()): number {
  return Math.max(0, authTime + SESSION_MAX_AGE_SECONDS - now);
}

/** Token sem `sv` (emitido antes da coluna) vale como versão 0. */
export function sessionVersionMatches(claim: unknown, current: number): boolean {
  const sv = typeof claim === "number" ? claim : 0;
  return sv === current;
}

export function verifyRefreshToken(token: string): RefreshClaims {
  const decoded = jwt.verify(token, env.JWT_REFRESH_SECRET, { algorithms: JWT_ALGORITHMS }) as RefreshClaims;
  if (decoded.typ !== "refresh" || typeof decoded.sub !== "string") throw new Error("wrong token type");
  return decoded;
}

/**
 * Grava os cookies de sessão. `authTime` = login original (o refresh preserva);
 * o refresh nunca passa do teto absoluto.
 */
export function issueSession(res: Response, userId: string, sessionVersion: number, authTime = nowSeconds()): void {
  const remaining = sessionRemainingSeconds(authTime);
  const refreshTtl = Math.min(REFRESH_TTL_SECONDS, remaining);
  const accessTtl = Math.min(ACCESS_TTL_SECONDS, remaining);
  const accessToken = jwt.sign({ sub: userId, sv: sessionVersion }, env.JWT_ACCESS_SECRET, {
    expiresIn: accessTtl,
    algorithm: "HS256",
  });
  const refreshToken = jwt.sign(
    { sub: userId, typ: "refresh", sv: sessionVersion, auth_time: authTime },
    env.JWT_REFRESH_SECRET,
    { expiresIn: refreshTtl, algorithm: "HS256" },
  );
  res.cookie(ACCESS_COOKIE, accessToken, cookieOptions(accessTtl));
  res.cookie(REFRESH_COOKIE, refreshToken, cookieOptions(refreshTtl));
}

export function clearSessionCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE, { path: "/" });
  res.clearCookie(REFRESH_COOKIE, { path: "/" });
}

/** Derruba todas as sessões do usuário. Devolve a nova versão. */
export async function revokeSessions(userId: string): Promise<number> {
  const u = await prisma.user.update({
    where: { id: userId },
    data: { sessionVersion: { increment: 1 } },
    select: { sessionVersion: true },
  });
  return u.sessionVersion;
}
