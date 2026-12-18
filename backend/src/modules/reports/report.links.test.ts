/**
 * Links públicos: token/hash, mês servido, contagem de visualização.
 *   cd backend && node --import tsx --test src/modules/reports/report.links.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const L = await import("./report.links.js");

test("token: 32 bytes base64url (43 chars), aleatório; hash sha256 hex estável", () => {
  const a = L.newToken();
  const b = L.newToken();
  assert.match(a, L.TOKEN_RE);
  assert.notEqual(a, b);
  assert.equal(Buffer.from(a, "base64url").length, 32);
  assert.match(L.hashToken(a), /^[0-9a-f]{64}$/);
  assert.equal(L.hashToken(a), L.hashToken(a));
  assert.notEqual(L.hashToken(a), L.hashToken(b));
  assert.equal(L.hashToken("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  for (const bad of ["", "a".repeat(42), "a".repeat(44), "a".repeat(42) + "/", "a".repeat(42) + "="]) assert.equal(L.TOKEN_RE.test(bad), false);
});

test("URL pública: PUBLIC_BASE_URL, senão FRONTEND_URL, sem barra dupla", () => {
  assert.equal(L.publicReportUrl("T", { PUBLIC_BASE_URL: "https://cliente.x.com.br/", FRONTEND_URL: "https://f" }), "https://cliente.x.com.br/r/T");
  assert.equal(L.publicReportUrl("T", { FRONTEND_URL: "https://painel.x.com" }), "https://painel.x.com/r/T");
});

test("caminho logado sem o token", () => {
  assert.equal(L.redactReportPath(`/api/public/reports/${"a".repeat(43)}/thumb/image:1`), "/api/public/reports/[token]/thumb/image:1");
  assert.equal(L.redactReportPath("/api/reports/c1/config"), "/api/reports/c1/config");
});

test("mês do link público: fixo ignora ?mes; sem mês = último fechado, ?mes até ele", () => {
  const now = new Date("2026-11-01T02:00:00Z"); // 31/10 23h BRT: último fechado = setembro
  assert.equal(L.lastClosedMonth(now), "2026-09");
  assert.equal(L.lastClosedMonth(new Date("2026-01-15T12:00:00Z")), "2025-12");
  assert.equal(L.resolvePublicMonth("2026-05", "2026-01", now), "2026-05");
  assert.equal(L.resolvePublicMonth(null, undefined, now), "2026-09");
  assert.equal(L.resolvePublicMonth(null, "2026-03", now), "2026-03");
  assert.equal(L.resolvePublicMonth(null, "2026-10", now), null); // mês corrente (parcial) não
  assert.equal(L.resolvePublicMonth(null, "2026-13", now), null);
  assert.equal(L.resolvePublicMonth(null, ["2026-03"], now), null);
});

test("link ativo: nem revogado nem expirado", () => {
  const now = new Date("2026-11-21T12:00:00Z");
  assert.equal(L.linkIsActive({ revokedAt: null, expiresAt: null }, now), true);
  assert.equal(L.linkIsActive({ revokedAt: null, expiresAt: new Date("2026-11-22T00:00:00Z") }, now), true);
  assert.equal(L.linkIsActive({ revokedAt: null, expiresAt: now }, now), false);
  assert.equal(L.linkIsActive({ revokedAt: new Date("2026-11-01"), expiresAt: null }, now), false);
});

test("contagem: equipe logada não conta (nem gasta a janela); cliente logado e anônimo contam 1x por janela", () => {
  const take = L.createViewDeduper(30 * 60_000);
  let t = 1_000_000;
  const k = "link1|1.2.3.4";
  for (const role of ["OWNER", "ADMIN", "SUPER_ADMIN", "GESTOR", "COLLABORATOR"]) assert.equal(L.shouldCountView({ role }, () => take(k, t)), false, role);
  assert.equal(L.shouldCountView(undefined, () => take(k, t)), true); // a equipe não gastou a janela
  assert.equal(L.shouldCountView(null, () => take(k, t + 60_000)), false); // recarregou
  assert.equal(L.shouldCountView({ role: "CLIENT" }, () => take("link1|5.6.7.8", t)), true);
  assert.equal(L.shouldCountView(undefined, () => take(k, t + 31 * 60_000)), true); // passou a janela
  t++;
});

test("POST /links: mês opcional (não futuro) e validade 1-365 dias", () => {
  const now = new Date("2026-11-21T12:00:00Z");
  assert.deepEqual(L.parseLinkInput({}, now), { ok: true, mes: null, expiraDias: null });
  assert.deepEqual(L.parseLinkInput({ mes: "2026-11", expira_dias: 30 }, now), { ok: true, mes: "2026-11", expiraDias: 30 });
  assert.deepEqual(L.parseLinkInput(undefined, now), { ok: true, mes: null, expiraDias: null });
  for (const b of [{ mes: "2026-12" }, { mes: "2026-1" }, { mes: 202610 }, { expira_dias: 0 }, { expira_dias: 366 }, { expira_dias: 1.5 }, { expira_dias: "30" }]) {
    assert.equal(L.parseLinkInput(b, now).ok, false, JSON.stringify(b));
  }
});

test("DTO do link: sem token/hash, com url só quando passada", () => {
  const now = new Date("2026-11-21T12:00:00Z");
  const row = { id: "l1", clientId: "c1", mes: null, origem: "manual", expiresAt: null, revokedAt: null, createdAt: now, viewCount: 3, lastViewedAt: now, tokenHash: "h" } as any;
  const d = L.linkDTO(row, now);
  assert.equal("url" in d, false);
  assert.equal("tokenHash" in d, false);
  assert.equal(d.visualizacoes, 3);
  assert.equal(d.ativo, true);
  assert.equal(L.linkDTO(row, now, "https://x/r/T").url, "https://x/r/T");
});

test("redige assinaturas de webhooks nos caminhos dos logs", () => {
  for (const provider of ["evogo", "evolution"]) {
    assert.equal(L.redactReportPath(`/api/webhooks/whatsapp/${provider}/conta/segredo`), `/api/webhooks/whatsapp/${provider}/conta/[sig]`);
  }
});

test("IG.7b/2 (revisão F1): link rastreado sai do log inteiro mascarado; relatório e outras rotas seguem iguais", () => {
  const tok = "abcdefghijklmnopqrstuvwxyz012345";
  assert.equal(L.redactReportPath(`/r/${tok}/run_1.${"A".repeat(22)}`), "/r/[token]/[ref]");
  assert.equal(L.redactReportPath(`/r/${tok}/quebrado/mais`), "/r/[token]/[ref]");
  assert.equal(L.redactReportPath(`/r/${tok}/`), "/r/[token]/[ref]");
  assert.equal(L.redactReportPath(`/R/${tok}/x`), "/r/[token]/[ref]");
  assert.equal(L.redactReportPath("/rr/a/b"), "/rr/a/b");
});
