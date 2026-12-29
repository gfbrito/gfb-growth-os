/**
 * buildApp(): a pilha real do Express sem listen e sem banco.
 *   cd backend && node --import tsx --test src/app.test.ts
 */
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
// Import dinâmico: o import estático rodaria antes das variáveis acima (config/env valida no import).
const { buildApp, globalErrorHandler } = await import("./app.js");

async function withServer(fn: (url: string) => Promise<void>): Promise<void> {
  const server = http.createServer(buildApp());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    });
  }
}

test("buildApp() devolve apps independentes", () => {
  const a = buildApp();
  const b = buildApp();
  assert.notEqual(a, b);
  assert.notEqual((a as any)._router, (b as any)._router);
});

test("GET /health responde 200 sem banco", async () => {
  await withServer(async (url) => {
    const r = await fetch(url + "/health");
    assert.equal(r.status, 200);
  });
});

// O handler de /api/webhooks/kiwify autentica no banco antes de responder, então a prova sem banco
// é o corpo acima do limite da Meta recusado com 413 pelo parser, antes de qualquer handler.
test("corpo de 3 MB em webhook da Meta é recusado com 413 sem banco", async () => {
  await withServer(async (url) => {
    const r = await fetch(url + "/api/webhooks/meta/instagram", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pad: "a".repeat(3 * 1024 * 1024) }),
    });
    assert.equal(r.status, 413);
  });
});

// Camadas (nome, caminho) copiadas da montagem anterior, em server.ts (commit 345f9d7).
const EXPECTED_STACK: Array<[string, string]> = [
  ["query", "/^\\/?(?=\\/|$)/i"],
  ["expressInit", "/^\\/?(?=\\/|$)/i"],
  ["requestIdMiddleware", "/^\\/?(?=\\/|$)/i"],
  ["<anonymous>", "/^\\/api\\/ai\\/suggestions\\/?(?=\\/|$)/i"], // 6.11: porta da aprovação de sugestões, antes de helmet, CORS e parsers
  ["<anonymous>", "/^\\/api\\/ai\\/qualification\\/?(?=\\/|$)/i"], // 6.5/2: porta do disparo da qualificação por IA
  ["<anonymous>", "/^\\/api\\/ai\\/knowledge\\/?(?=\\/|$)/i"], // 6.6/1: porta da base de conhecimento por cliente
  ["chaveDoHubEpisodios", "/^\\/api\\/hub\\/episodes\\/?(?=\\/|$)/i"], // HUB.20: porta do registro de episódio do hub
  ["<anonymous>", "/^\\/api\\/ai\\/comment-replies\\/?(?=\\/|$)/i"], // 6.7: porta da sugestão de resposta a comentário
  ["<anonymous>", "/^\\/api\\/whatsapp\\/connection\\/?(?=\\/|$)/i"], // 1C.3: porta do código de uso único da conexão do WhatsApp
  ["<anonymous>", "/^\\/api\\/ai\\/whatsapp-replies\\/?(?=\\/|$)/i"], // 6.8/2: porta da sugestão de resposta no WhatsApp
  ["portaHubRegistry", "/^\\/api\\/hub\\/registry\\/?(?=\\/|$)/i"], // HUB.14: porta do cadastro do hub
  ["helmetMiddleware", "/^\\/?(?=\\/|$)/i"],
  ["<anonymous>", "/^\\/s\\/?(?=\\/|$)/i"],
  ["<anonymous>", "/^\\/?(?=\\/|$)/i"],
  ["cookieParser", "/^\\/?(?=\\/|$)/i"],
  ["jsonParser", "/^\\/api\\/crm\\/import-csv\\/?(?=\\/|$)|^\\/api\\/crm\\/leads\\/import-csv\\/?(?=\\/|$)/i"],
  ["jsonParser", "/^\\/api\\/webhooks\\/meta\\/instagram\\/?(?=\\/|$)|^\\/api\\/webhooks\\/meta\\/whatsapp\\/?(?=\\/|$)|^\\/api\\/webhooks\\/meta\\/leadgen\\/?(?=\\/|$)/i"],
  ["jsonParser", "/^\\/api\\/webhook\\/kiwify\\/?(?=\\/|$)|^\\/api\\/webhooks\\/kiwify\\/?(?=\\/|$)|^\\/api\\/webhooks\\/hotmart\\/?(?=\\/|$)|^\\/api\\/webhooks\\/eduzz\\/?(?=\\/|$)|^\\/api\\/events\\/?(?=\\/|$)|^\\/api\\/checkout-intent\\/?(?=\\/|$)|^\\/api\\/launches\\/participant-webhook\\/?(?=\\/|$)|^\\/api\\/whatsapp\\/click-redirect\\/?(?=\\/|$)|^\\/api\\/whatsapp\\/inbound-webhook\\/?(?=\\/|$)|^\\/api\\/webhooks\\/whatsapp\\/evogo\\/?(?=\\/|$)|^\\/api\\/webhooks\\/whatsapp\\/evolution\\/?(?=\\/|$)|^\\/api\\/webhooks\\/meta\\/deauthorize\\/?(?=\\/|$)/i"],
  ["textParser", "/^\\/api\\/events\\/?(?=\\/|$)|^\\/api\\/checkout-intent\\/?(?=\\/|$)/i"],
  ["urlencodedParser", "/^\\/api\\/webhooks\\/kiwify\\/?(?=\\/|$)|^\\/api\\/webhooks\\/hotmart\\/?(?=\\/|$)|^\\/api\\/webhooks\\/eduzz\\/?(?=\\/|$)|^\\/api\\/webhooks\\/meta\\/deauthorize\\/?(?=\\/|$)/i"],
  ["jsonParser", "/^\\/?(?=\\/|$)/i"],
  ["rejectFormBodies", "/^\\/?(?=\\/|$)/i"],
  ["<anonymous>", "/^\\/?(?=\\/|$)/i"],
  ["<anonymous>", "/^\\/?(?=\\/|$)/i"],
  ["bound dispatch", "/api/webhooks/whatsapp/meta/:orgId"],
  ["authUserMiddleware", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["requireApiAuth", "/^\\/?(?=\\/|$)/i"],
  ["clientResourceGuard", "/^\\/?(?=\\/|$)/i"],
  ["enforceAccess", "/^\\/?(?=\\/|$)/i"],
  ["rejectEncryptedInput", "/^\\/?(?=\\/|$)/i"],
  ["bound dispatch", "/health"],
  ["bound dispatch", "/health/ready"],
  ["bound dispatch", "/api/inbox/events"],
  ["router", "/^\\/api\\/auth\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"],
  ["router", "/^\\/?(?=\\/|$)/i"], // HUB.20: hubEpisodesRoutes
  ["<anonymous>", "/^\\/?(?=\\/|$)/i"],
];

test("camadas de app._router.stack iguais às da montagem anterior", () => {
  const stack = ((buildApp() as any)._router.stack as any[])
    // com ../frontend/dist presente, a app acrescenta estático e fallback da SPA
    .filter((l) => l.name !== "serveStatic" && l.route?.path !== "*")
    .map((l) => [l.name, l.route ? l.route.path : String(l.regexp)]);
  assert.deepEqual(stack, EXPECTED_STACK);
});


test("porta real respeita habilitação e rota antiga responde 404", async () => {
  const { setPublicIngestForTests } = await import("./middlewares/auth.js");
  setPublicIngestForTests("meta_webhooks");
  process.env.META_WEBHOOK_VERIFY_TOKEN_WHATSAPP = "token-teste";
  try {
    await withServer(async url => {
      delete process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED;
      assert.equal((await fetch(url + "/api/webhooks/meta/whatsapp")).status, 404);
      process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED = "1";
      process.env.WHATSAPP_CLOUD_WEBHOOK_DISABLED = "1";
      assert.equal((await fetch(url + "/api/webhooks/meta/whatsapp?hub.mode=subscribe&hub.verify_token=token-teste&hub.challenge=abc")).status, 200);
      assert.equal((await fetch(url + "/api/webhooks/whatsapp/meta/org123", { method: "POST" })).status, 404);
    });
  } finally { delete process.env.WHATSAPP_CLOUD_WEBHOOK_ENABLED; delete process.env.WHATSAPP_CLOUD_WEBHOOK_DISABLED; setPublicIngestForTests(undefined); }
});

test("EncryptedInputError responde 400; SecretKeyError comum (leitura) continua 500", async () => {
  const { default: express } = await import("express");
  const { requestIdMiddleware } = await import("./middlewares/requestId.js");
  const { EncryptedInputError, SecretKeyError } = await import("./utils/crypto.js");
  const app = express();
  app.use(requestIdMiddleware);
  app.get("/encrypted-input", () => {
    throw new EncryptedInputError("Client.metaToken não aceita valor já cifrado");
  });
  app.get("/decrypt-failure", () => {
    throw new SecretKeyError("Não foi possível decifrar um segredo");
  });
  app.use(globalErrorHandler);

  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const r400 = await fetch(`${base}/encrypted-input`);
    assert.equal(r400.status, 400);
    assert.deepEqual(await r400.json(), { error: "valor inválido" });

    const r500 = await fetch(`${base}/decrypt-failure`);
    assert.equal(r500.status, 500);
    assert.equal(((await r500.json()) as { code?: string }).code, "INTERNAL_SERVER_ERROR");
  } finally {
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    });
  }
});
