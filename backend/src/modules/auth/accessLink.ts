/**
 * Link para a pessoa definir a própria senha (convite ou "esqueci a senha").
 *
 * - JWT HS256 com chave própria (HMAC de JWT_ACCESS_SECRET com o rótulo "access-link"):
 *   token de sessão não vale como link e o link não vale como sessão.
 * - Uso único sem tabela: o token leva `sv` (sessionVersion) e `ph` (impressão do
 *   passwordHash). Trocar a senha ou gerar outro link muda os dois e o link antigo cai.
 * - O token vai depois do "#" na URL, para não aparecer em log de servidor nem em Referer.
 */
import { createHash, createHmac } from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";

export const INVITE_TTL_SECONDS = 72 * 60 * 60;
export const RESET_TTL_SECONDS = 2 * 60 * 60;
export const ACCESS_LINK_TYP = "access_link";
export const ACCESS_LINK_PATH = "/definir-senha";

export type AccessLinkKind = "invite" | "reset";
export const ACCESS_LINK_KINDS: readonly AccessLinkKind[] = ["invite", "reset"];

const TTL: Record<AccessLinkKind, number> = { invite: INVITE_TTL_SECONDS, reset: RESET_TTL_SECONDS };

export interface AccessLinkClaims {
  sub: string;
  typ: typeof ACCESS_LINK_TYP;
  pur: AccessLinkKind;
  sv: number;
  ph: string;
  iat: number;
  exp: number;
}

/** Motivo da recusa: só vai para a auditoria, nunca para a resposta. */
export type AccessLinkRefusal = "malformed" | "bad_signature" | "expired" | "wrong_type" | "user_mismatch" | "used";

export type AccessLinkRead = { ok: true; claims: AccessLinkClaims } | { ok: false; reason: AccessLinkRefusal };

export interface AccessLinkUserState {
  id: string;
  sessionVersion: number;
  passwordHash: string;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

function linkKey(secret: string): Buffer {
  return createHmac("sha256", secret).update("access-link").digest();
}

export function passwordFingerprint(passwordHash: string): string {
  return createHash("sha256").update(passwordHash, "utf8").digest("hex").slice(0, 16);
}

export function signAccessLink(
  user: AccessLinkUserState,
  kind: AccessLinkKind,
  now = nowSeconds(),
  secret = env.JWT_ACCESS_SECRET,
): { token: string; expiresAt: Date } {
  const exp = now + TTL[kind];
  const payload: AccessLinkClaims = {
    sub: user.id,
    typ: ACCESS_LINK_TYP,
    pur: kind,
    sv: user.sessionVersion,
    ph: passwordFingerprint(user.passwordHash),
    iat: now,
    exp,
  };
  const token = jwt.sign(payload, linkKey(secret), { algorithm: "HS256" });
  return { token, expiresAt: new Date(exp * 1000) };
}

/** Confere assinatura, prazo e formato. Não olha o usuário. */
export function readAccessLink(token: unknown, now = nowSeconds(), secret = env.JWT_ACCESS_SECRET): AccessLinkRead {
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return { ok: false, reason: "malformed" };
  let decoded: unknown;
  try {
    decoded = jwt.verify(token, linkKey(secret), { algorithms: ["HS256"], clockTimestamp: now });
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) return { ok: false, reason: "expired" };
    return { ok: false, reason: err instanceof jwt.JsonWebTokenError && err.message === "invalid signature" ? "bad_signature" : "malformed" };
  }
  const c = decoded as Partial<AccessLinkClaims> | null;
  if (
    !c ||
    typeof c !== "object" ||
    c.typ !== ACCESS_LINK_TYP ||
    typeof c.sub !== "string" ||
    !ACCESS_LINK_KINDS.includes(c.pur as AccessLinkKind) ||
    typeof c.sv !== "number" ||
    typeof c.ph !== "string" ||
    typeof c.iat !== "number" ||
    typeof c.exp !== "number"
  ) {
    return { ok: false, reason: "wrong_type" };
  }
  // Prazo acima do permitido para o tipo (ex.: "reset" com prazo de convite)
  if (c.exp - c.iat > TTL[c.pur as AccessLinkKind]) return { ok: false, reason: "wrong_type" };
  return { ok: true, claims: c as AccessLinkClaims };
}

/** O link ainda vale para o estado atual do usuário? */
export function linkMatchesUser(claims: AccessLinkClaims, user: AccessLinkUserState): AccessLinkRefusal | null {
  if (claims.sub !== user.id) return "user_mismatch";
  if (claims.sv !== user.sessionVersion || claims.ph !== passwordFingerprint(user.passwordHash)) return "used";
  return null;
}

export function verifyAccessLink(
  token: unknown,
  user: AccessLinkUserState,
  now = nowSeconds(),
  secret = env.JWT_ACCESS_SECRET,
): AccessLinkRead {
  const read = readAccessLink(token, now, secret);
  if (!read.ok) return read;
  const refusal = linkMatchesUser(read.claims, user);
  return refusal ? { ok: false, reason: refusal } : read;
}

export function accessLinkUrl(base: string, token: string): string {
  return `${base.replace(/\/+$/, "")}${ACCESS_LINK_PATH}#t=${token}`;
}
