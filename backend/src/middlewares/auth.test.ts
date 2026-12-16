/**
 * Testes unitários (puros) do portão de rotas públicas e da flag PUBLIC_INGEST_ENABLED.
 *   cd backend && node --import tsx --test src/middlewares/auth.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
delete process.env.PUBLIC_INGEST_ENABLED;

const { isPublicRoute, parsePublicIngest, requireApiAuth, setPublicIngestForTests } = await import("./auth.js");

function run(method: string, path: string, user?: object) {
  const req = { method, path, user } as unknown as Request;
  let status = 0;
  let nextCalled = false;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  requireApiAuth(req, res, () => {
    nextCalled = true;
  });
  return nextCalled ? "next" : status;
}

test("parsePublicIngest: lista separada por vírgula, ignora vazios e desconhecidos", () => {
  const r = parsePublicIngest(" sales_webhooks, TRACKING,,foo ");
  assert.deepEqual([...r.enabled].sort(), ["sales_webhooks", "tracking"]);
  assert.deepEqual(r.unknown, ["foo"]);
  assert.equal(parsePublicIngest(undefined).enabled.size, 0);
  assert.equal(parsePublicIngest("").enabled.size, 0);
});

test("sem a flag: só /health, login e /l continuam públicos", () => {
  setPublicIngestForTests(undefined);
  assert.equal(isPublicRoute("GET", "/health"), true);
  assert.equal(isPublicRoute("POST", "/api/auth/login"), true);
  assert.equal(isPublicRoute("GET", "/l/abc"), true);
  assert.equal(isPublicRoute("POST", "/api/webhook/kiwify/pk1"), false);
  assert.equal(isPublicRoute("POST", "/api/webhooks/hotmart"), false);
  assert.equal(isPublicRoute("POST", "/api/events"), false);
  assert.equal(isPublicRoute("POST", "/api/launches/participant-webhook"), false);
  assert.equal(isPublicRoute("POST", "/api/whatsapp/inbound-webhook"), false);
  assert.equal(run("POST", "/api/webhook/kiwify/pk1"), 401);
  assert.equal(run("POST", "/api/webhooks/kiwify"), 401);
  assert.equal(run("POST", "/api/checkout-intent"), 401);
  // snippet fora de /api: some com o grupo desligado
  assert.equal(run("GET", "/s/pk1.js"), 404);
  // SPA e /l seguem
  assert.equal(run("GET", "/l/abc"), "next");
  assert.equal(run("GET", "/painel"), "next");
});

test("flag por grupo: liga só o grupo pedido", () => {
  setPublicIngestForTests("sales_webhooks");
  assert.equal(run("POST", "/api/webhook/kiwify/pk1"), "next");
  assert.equal(run("POST", "/api/webhooks/eduzz"), "next");
  assert.equal(run("POST", "/api/events"), 401);
  assert.equal(run("GET", "/s/pk1.js"), 404);
  assert.equal(run("POST", "/api/whatsapp/click-redirect"), 401);

  setPublicIngestForTests("tracking,whatsapp_click,launch_webhooks");
  assert.equal(run("GET", "/s/pk1.js"), "next");
  assert.equal(run("POST", "/api/events"), "next");
  assert.equal(run("POST", "/api/whatsapp/click-redirect"), "next");
  assert.equal(run("POST", "/api/launches/participant-webhook"), "next");
  assert.equal(run("POST", "/api/webhooks/kiwify"), 401);
  // método errado não é público
  assert.equal(run("GET", "/api/events"), 401);
  setPublicIngestForTests(undefined);
});

test("rota fechada com usuário logado segue para os próximos portões", () => {
  setPublicIngestForTests(undefined);
  assert.equal(run("POST", "/api/webhooks/kiwify", { id: "u1" }), "next");
});

test("inbound-webhook segue fechada mesmo com os grupos de WhatsApp ligados", () => {
  setPublicIngestForTests("whatsapp_inbound,whatsapp_click");
  assert.equal(run("POST", "/api/whatsapp/inbound-webhook"), 401);
  assert.equal(isPublicRoute("POST", "/api/whatsapp/inbound-webhook"), false);
  assert.equal(run("POST", "/api/whatsapp/click-redirect"), "next");
  setPublicIngestForTests(undefined);
});

test("whatsapp_inbound é apelido de whatsapp_click e vai em deprecated", () => {
  const r = parsePublicIngest("whatsapp_inbound");
  assert.deepEqual([...r.enabled], ["whatsapp_click"]);
  assert.deepEqual(r.deprecated, ["whatsapp_inbound"]);
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(parsePublicIngest("whatsapp_click").deprecated, []);
  setPublicIngestForTests("whatsapp_inbound");
  assert.equal(run("POST", "/api/whatsapp/click-redirect"), "next");
  assert.equal(run("POST", "/api/whatsapp/inbound-webhook"), 401);
  setPublicIngestForTests(undefined);
});

test("meta_webhooks: desligado dá 401, ligado abre GET e POST das rotas da Meta", () => {
  const paths = ["/api/webhooks/meta/instagram", "/api/webhooks/meta/leadgen"];
  setPublicIngestForTests(undefined);
  for (const p of paths) {
    assert.equal(run("GET", p), 401, p);
    assert.equal(run("POST", p), 401, p);
  }
  setPublicIngestForTests("sales_webhooks,tracking,launch_webhooks,whatsapp_click");
  assert.equal(run("POST", "/api/webhooks/meta/instagram"), 401);

  assert.deepEqual([...parsePublicIngest("meta_webhooks").enabled], ["meta_webhooks"]);
  setPublicIngestForTests("meta_webhooks");
  for (const p of paths) {
    assert.equal(run("GET", p), "next", p);
    assert.equal(run("POST", p), "next", p);
  }
  // só esses caminhos e métodos
  assert.equal(run("PUT", "/api/webhooks/meta/instagram"), 401);
  assert.equal(run("POST", "/api/webhooks/meta/outra"), 401);
  assert.equal(run("POST", "/api/webhooks/meta/instagram/x"), 401);
  assert.equal(run("POST", "/api/webhooks/whatsapp/meta/org123/x"), 401);
  assert.equal(run("POST", "/api/webhooks/whatsapp/meta/"), 401);
  assert.equal(run("POST", "/api/webhooks/kiwify"), 401);
  setPublicIngestForTests(undefined);
});

test("meta_webhooks: deauthorize só abre POST no caminho exato e com o grupo ligado", () => {
  const p = "/api/webhooks/meta/deauthorize";
  setPublicIngestForTests(undefined);
  assert.equal(run("POST", p), 401);
  setPublicIngestForTests("sales_webhooks,tracking,launch_webhooks,whatsapp_click");
  assert.equal(run("POST", p), 401);
  setPublicIngestForTests("meta_webhooks");
  assert.equal(run("POST", p), "next");
  assert.equal(run("POST", "/API/Webhooks/Meta/Deauthorize"), "next");
  for (const m of ["GET", "PUT", "DELETE", "PATCH"]) assert.equal(run(m, p), 401, m);
  assert.equal(run("POST", p + "/x"), 401);
  assert.equal(run("POST", p + "x"), 401);
  setPublicIngestForTests(undefined);
});

test("link de definir senha: check e use são públicos; me e change-password não", () => {
  setPublicIngestForTests(undefined);
  assert.equal(isPublicRoute("POST", "/api/auth/access-link/check"), true);
  assert.equal(isPublicRoute("POST", "/api/auth/access-link/use"), true);
  assert.equal(run("POST", "/api/auth/access-link/use"), "next");
  assert.equal(isPublicRoute("GET", "/api/auth/access-link/check"), false);
  assert.equal(isPublicRoute("POST", "/api/auth/access-link/other"), false);
  assert.equal(isPublicRoute("POST", "/api/auth/access-link/check/x"), false);
  assert.equal(isPublicRoute("GET", "/api/auth/me"), false);
  assert.equal(isPublicRoute("POST", "/api/auth/change-password"), false);
  assert.equal(run("GET", "/api/auth/me"), 401);
  assert.equal(run("POST", "/api/auth/change-password"), 401);
});
