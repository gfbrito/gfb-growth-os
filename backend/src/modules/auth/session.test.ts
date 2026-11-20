/**
 * Testes unitários (puros) da sessão: teto absoluto, versão e algoritmo.
 *   cd backend && node --import tsx --test src/modules/auth/session.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const {
  SESSION_MAX_AGE_SECONDS,
  REFRESH_TTL_SECONDS,
  issueSession,
  sessionAuthTime,
  sessionRemainingSeconds,
  sessionVersionMatches,
  verifyRefreshToken,
} = await import("./session.js");

function fakeRes() {
  const cookies: Record<string, { value: string; maxAge?: number }> = {};
  return {
    cookies,
    cookie(name: string, value: string, opts: { maxAge?: number }) {
      cookies[name] = { value, maxAge: opts.maxAge };
      return this;
    },
  };
}

test("sessionAuthTime usa auth_time e cai para iat em token antigo", () => {
  assert.equal(sessionAuthTime({ sub: "u", auth_time: 100, iat: 200 }), 100);
  assert.equal(sessionAuthTime({ sub: "u", iat: 200 }), 200);
  assert.equal(sessionAuthTime({ sub: "u" }), 0);
});

test("teto absoluto de 30 dias a partir do login", () => {
  const now = 1_000_000_000;
  assert.equal(sessionRemainingSeconds(now, now), SESSION_MAX_AGE_SECONDS);
  assert.equal(sessionRemainingSeconds(now - SESSION_MAX_AGE_SECONDS, now), 0);
  assert.equal(sessionRemainingSeconds(now - SESSION_MAX_AGE_SECONDS - 10, now), 0);
});

test("sessionVersionMatches: sem sv vale 0", () => {
  assert.equal(sessionVersionMatches(undefined, 0), true);
  assert.equal(sessionVersionMatches(undefined, 1), false);
  assert.equal(sessionVersionMatches(2, 2), true);
  assert.equal(sessionVersionMatches("2", 2), false);
});

test("issueSession grava sv e auth_time e o refresh não passa do teto", () => {
  const res = fakeRes();
  const authTime = Math.floor(Date.now() / 1000) - (SESSION_MAX_AGE_SECONDS - 3600); // falta 1h
  issueSession(res as any, "u1", 3, authTime);
  const claims = verifyRefreshToken(res.cookies.refresh_token.value);
  assert.equal(claims.sub, "u1");
  assert.equal(claims.sv, 3);
  assert.equal(claims.auth_time, authTime);
  assert.ok(res.cookies.refresh_token.maxAge! <= 3600 * 1000);
  const access = jwt.decode(res.cookies.access_token.value) as { sv: number };
  assert.equal(access.sv, 3);

  const fresh = fakeRes();
  issueSession(fresh as any, "u1", 0);
  assert.equal(fresh.cookies.refresh_token.maxAge, REFRESH_TTL_SECONDS * 1000);
});

test("verifyRefreshToken recusa outro algoritmo e token de acesso", () => {
  const hs512 = jwt.sign({ sub: "u", typ: "refresh" }, process.env.JWT_REFRESH_SECRET!, { algorithm: "HS512" });
  assert.throws(() => verifyRefreshToken(hs512));
  const notRefresh = jwt.sign({ sub: "u" }, process.env.JWT_REFRESH_SECRET!, { algorithm: "HS256" });
  assert.throws(() => verifyRefreshToken(notRefresh));
});
