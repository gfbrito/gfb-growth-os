/**
 * Link de definir senha (puro, sem banco).
 *   cd backend && node --import tsx --test src/modules/auth/accessLink.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import jwt from "jsonwebtoken";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const {
  INVITE_TTL_SECONDS,
  RESET_TTL_SECONDS,
  accessLinkUrl,
  passwordFingerprint,
  readAccessLink,
  signAccessLink,
  verifyAccessLink,
} = await import("./accessLink.js");

const SECRET = process.env.JWT_ACCESS_SECRET!;
const NOW = 1_800_000_000;
const user = { id: "u1", sessionVersion: 3, passwordHash: "$2a$12$abcdefghijklmnopqrstuv" };

test("link válido passa e devolve o tipo", () => {
  const { token, expiresAt } = signAccessLink(user, "invite", NOW);
  assert.equal(expiresAt.getTime(), (NOW + INVITE_TTL_SECONDS) * 1000);
  const r = verifyAccessLink(token, user, NOW + 60);
  assert.ok(r.ok);
  assert.equal(r.claims.pur, "invite");
  assert.equal(r.claims.sub, "u1");
  assert.equal(r.claims.ph, passwordFingerprint(user.passwordHash));
  assert.equal(r.claims.ph.length, 16);
});

test("prazo: convite 72 h, redefinição 2 h", () => {
  const reset = signAccessLink(user, "reset", NOW).token;
  assert.ok(verifyAccessLink(reset, user, NOW + RESET_TTL_SECONDS - 1).ok);
  assert.deepEqual(verifyAccessLink(reset, user, NOW + RESET_TTL_SECONDS + 1), { ok: false, reason: "expired" });
  const invite = signAccessLink(user, "invite", NOW).token;
  assert.ok(verifyAccessLink(invite, user, NOW + RESET_TTL_SECONDS + 1).ok);
  assert.deepEqual(verifyAccessLink(invite, user, NOW + INVITE_TTL_SECONDS + 1), { ok: false, reason: "expired" });
});

test("pur trocado ou fora da lista falha", () => {
  const { token } = signAccessLink(user, "reset", NOW);
  // Trocar o pur no payload sem reassinar
  const [h, p, s] = token.split(".");
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  payload.pur = "invite";
  const trocado = [h, Buffer.from(JSON.stringify(payload)).toString("base64url"), s].join(".");
  assert.equal(readAccessLink(trocado, NOW).ok, false);
  assert.equal(verifyAccessLink(trocado, user, NOW).ok, false);
});

test("ph diferente (senha trocada) falha", () => {
  const { token } = signAccessLink(user, "invite", NOW);
  assert.deepEqual(verifyAccessLink(token, { ...user, passwordHash: "$2a$12$outrohash" }, NOW), { ok: false, reason: "used" });
});

test("sv diferente (link novo ou senha trocada) falha", () => {
  const { token } = signAccessLink(user, "invite", NOW);
  assert.deepEqual(verifyAccessLink(token, { ...user, sessionVersion: 4 }, NOW), { ok: false, reason: "used" });
});

test("link de outro usuário falha", () => {
  const { token } = signAccessLink(user, "invite", NOW);
  assert.deepEqual(verifyAccessLink(token, { ...user, id: "u2" }, NOW), { ok: false, reason: "user_mismatch" });
});

test("token de sessão assinado com JWT_ACCESS_SECRET puro não vale como link", () => {
  const sessao = jwt.sign({ sub: "u1", sv: 3 }, SECRET, { algorithm: "HS256", expiresIn: 600 });
  assert.deepEqual(readAccessLink(sessao), { ok: false, reason: "bad_signature" });
  // Mesmo com as claims do link, a chave puro não serve
  const imitacao = jwt.sign(
    { sub: "u1", typ: "access_link", pur: "invite", sv: 3, ph: passwordFingerprint(user.passwordHash), iat: NOW, exp: NOW + 60 },
    SECRET,
    { algorithm: "HS256" },
  );
  assert.deepEqual(readAccessLink(imitacao, NOW), { ok: false, reason: "bad_signature" });
});

test("link não vale como sessão (chave de sessão recusa)", () => {
  const { token } = signAccessLink(user, "invite", NOW);
  assert.throws(() => jwt.verify(token, SECRET, { algorithms: ["HS256"], clockTimestamp: NOW }));
});

test("token adulterado, vazio, alg none ou lixo falha", () => {
  const { token } = signAccessLink(user, "invite", NOW);
  const [h, p, s] = token.split(".");
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  payload.sub = "admin";
  const adulterado = [h, Buffer.from(JSON.stringify(payload)).toString("base64url"), s].join(".");
  assert.equal(readAccessLink(adulterado, NOW).ok, false);
  const sigTrocada = `${h}.${p}.${s.slice(0, -2)}${s.endsWith("AA") ? "BB" : "AA"}`;
  assert.equal(readAccessLink(sigTrocada, NOW).ok, false);
  const none = jwt.sign(payload, "", { algorithm: "none", noTimestamp: true } as jwt.SignOptions);
  assert.equal(readAccessLink(none, NOW).ok, false);
  for (const lixo of ["", "abc", "a.b.c", null, undefined, 42, "x".repeat(3000)]) {
    assert.equal(readAccessLink(lixo, NOW).ok, false, String(lixo).slice(0, 10));
  }
});

test("link com tipo errado ou prazo maior que o do tipo falha", () => {
  const ph = passwordFingerprint(user.passwordHash);
  // Mesma derivação de chave do módulo
  const k = createHmac("sha256", SECRET).update("access-link").digest();
  const base = { sub: "u1", sv: 3, ph, iat: NOW };
  const semTyp = jwt.sign({ ...base, pur: "invite", exp: NOW + 60 }, k, { algorithm: "HS256" });
  assert.deepEqual(readAccessLink(semTyp, NOW), { ok: false, reason: "wrong_type" });
  const purRuim = jwt.sign({ ...base, typ: "access_link", pur: "login", exp: NOW + 60 }, k, { algorithm: "HS256" });
  assert.deepEqual(readAccessLink(purRuim, NOW), { ok: false, reason: "wrong_type" });
  const resetLongo = jwt.sign({ ...base, typ: "access_link", pur: "reset", exp: NOW + INVITE_TTL_SECONDS }, k, { algorithm: "HS256" });
  assert.deepEqual(readAccessLink(resetLongo, NOW), { ok: false, reason: "wrong_type" });
  const bom = jwt.sign({ ...base, typ: "access_link", pur: "reset", exp: NOW + RESET_TTL_SECONDS }, k, { algorithm: "HS256" });
  assert.ok(readAccessLink(bom, NOW).ok);
});

test("URL leva o token depois do #", () => {
  assert.equal(accessLinkUrl("https://painel.exemplo.com/", "abc.def.ghi"), "https://painel.exemplo.com/definir-senha#t=abc.def.ghi");
});
