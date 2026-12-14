/**
 * Webhooks da Meta: assinatura conferida antes do banco e limite por IP só contra abuso (0.4).
 * Sem rota da Meta no código ainda: a pilha Express e o handler são de teste.
 *   cd backend && node --import tsx --test src/modules/webhooks/metaSignature.test.ts
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { metaSignatureGuard, verifyMetaSignature } = await import("./metaSignature.js");
const { keepRawBodyForWebhooks } = await import("../../middlewares/bodyPolicy.js");
const { parseTrustProxy } = await import("../../middlewares/trustProxy.js");
const { prisma } = await import("../../services/db.js");
const { logger } = await import("../../utils/logger.js");

const SECRET = "segredo-do-app-meta";
const PATH = "/api/webhooks/meta/instagram";
const TEXTO = "mensagem secreta do seguidor";

function sign(body: string, secret = SECRET): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

// Espião em toda leitura de modelo/método do prisma: qualquer acesso conta.
let prismaTouches = 0;
const prismaSpy = new Proxy(prisma, {
  get(target, prop, receiver) {
    prismaTouches++;
    return Reflect.get(target, prop, receiver);
  },
});

async function startApp(opts: { abuseMax?: number; raw?: boolean } = {}) {
  const app = express();
  app.set("trust proxy", parseTrustProxy(undefined));
  if (opts.raw) app.use(PATH, express.raw({ type: "*/*", limit: "2mb" }));
  else app.use(PATH, express.json({ limit: "2mb", verify: keepRawBodyForWebhooks }));
  app.post(
    PATH,
    metaSignatureGuard({ getSecret: () => SECRET, abuseWindowMs: 60_000, abuseMax: opts.abuseMax ?? 30 }),
    (req, res) => {
      // Handler falso: o real (IG.2) busca o cliente no banco aqui.
      void (prismaSpy as any).client;
      res.status(200).json({ ok: true, entries: Array.isArray(req.body?.entry) ? req.body.entry.length : 0 });
    }
  );
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${PATH}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function post(url: string, body: string, headers: Record<string, string> = {}) {
  return fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
}

const BODY = JSON.stringify({ object: "instagram", entry: [{ id: "1", messaging: [{ message: { text: TEXTO } }] }] });

test("verifyMetaSignature: certa, errada, ausente, formato ruim", () => {
  const raw = Buffer.from(BODY);
  assert.equal(verifyMetaSignature(raw, sign(BODY), SECRET), true);
  assert.equal(verifyMetaSignature(raw, sign(BODY, "outro"), SECRET), false);
  assert.equal(verifyMetaSignature(raw, undefined, SECRET), false);
  assert.equal(verifyMetaSignature(raw, sign(BODY).replace("sha256=", ""), SECRET), false);
  assert.equal(verifyMetaSignature(raw, "sha256=zz", SECRET), false);
  assert.equal(verifyMetaSignature(undefined, sign(BODY), SECRET), false);
  assert.equal(verifyMetaSignature(raw, sign(BODY), ""), false);
  // corpo alterado depois de assinado
  assert.equal(verifyMetaSignature(Buffer.from(BODY + " "), sign(BODY), SECRET), false);
});

test("assinatura errada ou ausente: 401 e nenhum acesso ao prisma", async () => {
  const app = await startApp();
  try {
    prismaTouches = 0;
    const r1 = await post(app.base, BODY, { "x-hub-signature-256": sign(BODY, "errado") });
    const r2 = await post(app.base, BODY);
    assert.equal(r1.status, 401);
    assert.equal(r2.status, 401);
    assert.equal(prismaTouches, 0);
    // o espião funciona: com assinatura certa o handler toca o prisma
    const ok = await post(app.base, BODY, { "x-hub-signature-256": sign(BODY) });
    assert.equal(ok.status, 200);
    assert.ok(prismaTouches > 0);
  } finally {
    await app.close();
  }
});

test("500 POSTs com assinatura válida do mesmo IP em menos de 10 s: todos 200", async () => {
  const app = await startApp({ abuseMax: 30 });
  try {
    const t0 = Date.now();
    const sig = sign(BODY);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const batch = await Promise.all(Array.from({ length: 100 }, () => post(app.base, BODY, { "x-hub-signature-256": sig })));
      statuses.push(...batch.map((r) => r.status));
    }
    assert.ok(Date.now() - t0 < 10_000, "rajada levou 10 s ou mais");
    assert.equal(statuses.length, 500);
    assert.deepEqual([...new Set(statuses)], [200]);
  } finally {
    await app.close();
  }
});

test("assinatura inválida acima do limite recebe 429; válida do mesmo IP segue 200", async () => {
  const app = await startApp({ abuseMax: 5 });
  try {
    const bad = { "x-hub-signature-256": sign(BODY, "errado"), "x-forwarded-for": "203.0.113.9, 10.0.0.2" };
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await post(app.base, BODY, bad)).status);
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429, 429]);
    const r429 = await post(app.base, BODY, bad);
    assert.ok(Number(r429.headers.get("retry-after")) >= 1);
    // outro IP (pelo X-Forwarded-For com 2 saltos) tem contagem própria
    const other = await post(app.base, BODY, { "x-hub-signature-256": "sha256=00", "x-forwarded-for": "198.51.100.4, 10.0.0.2" });
    assert.equal(other.status, 401);
    // assinatura válida do IP bloqueado nunca recebe 429
    const good = await post(app.base, BODY, { "x-hub-signature-256": sign(BODY), "x-forwarded-for": "203.0.113.9, 10.0.0.2" });
    assert.equal(good.status, 200);
  } finally {
    await app.close();
  }
});

test("corpo malformado com assinatura válida: 400 e o processo segue de pé", async () => {
  const app = await startApp({ raw: true });
  try {
    const lixo = '{"entry": [';
    const r = await post(app.base, lixo, { "x-hub-signature-256": sign(lixo) });
    assert.equal(r.status, 400);
    const ok = await post(app.base, BODY, { "x-hub-signature-256": sign(BODY) });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, entries: 1 });
  } finally {
    await app.close();
  }
});

test("log do guarda não leva corpo, corpo cru nem texto da mensagem", async () => {
  const calls: unknown[][] = [];
  const spies = (["warn", "info", "error", "debug"] as const).map((lvl) =>
    mock.method(logger, lvl, (...args: unknown[]) => {
      calls.push(args);
    })
  );
  const app = await startApp({ abuseMax: 1 });
  try {
    await post(app.base, BODY, { "x-hub-signature-256": sign(BODY, "errado") });
    await post(app.base, BODY, { "x-hub-signature-256": sign(BODY, "errado") });
    await post(app.base, BODY);
    await post(app.base, BODY, { "x-hub-signature-256": sign(BODY) });
  } finally {
    await app.close();
    for (const s of spies) s.mock.restore();
  }
  assert.ok(calls.length >= 3, "o guarda deveria logar as recusas");
  for (const args of calls) {
    const obj = args[0] as Record<string, unknown>;
    assert.equal(typeof obj, "object");
    for (const k of Object.keys(obj)) assert.ok(["eventId", "clientId", "tipo", "tamanho"].includes(k), `chave proibida no log: ${k}`);
    const flat = JSON.stringify(args);
    assert.ok(!flat.includes(TEXTO), "texto da mensagem no log");
    assert.ok(!flat.includes('"entry"'), "corpo no log");
  }
});

async function startSecretsApp(getSecrets: () => Array<string | null | undefined>) {
  const app = express();
  app.use(PATH, express.json({ limit: "2mb", verify: keepRawBodyForWebhooks }));
  app.post(PATH, metaSignatureGuard({ getSecrets, abuseMax: 1000 }), (_req, res) => {
    res.status(200).json({ ok: true });
  });
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${PATH}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("getSecrets: vale o atual ou o anterior; nenhum preenchido dá 401 sem_segredo", async () => {
  const PREV = "segredo-anterior";
  const calls: unknown[] = [];
  const spy = mock.method(logger, "warn", (o: unknown) => void calls.push(o));
  const dois = await startSecretsApp(() => [SECRET, PREV]);
  const soAnterior = await startSecretsApp(() => ["", PREV]);
  const nenhum = await startSecretsApp(() => ["", null, undefined]);
  try {
    assert.equal((await post(dois.base, BODY, { "x-hub-signature-256": sign(BODY) })).status, 200);
    assert.equal((await post(dois.base, BODY, { "x-hub-signature-256": sign(BODY, PREV) })).status, 200);
    assert.equal((await post(dois.base, BODY, { "x-hub-signature-256": sign(BODY, "outro") })).status, 401);
    // vazio na lista é pulado, não vira segredo ""
    assert.equal((await post(soAnterior.base, BODY, { "x-hub-signature-256": sign(BODY, PREV) })).status, 200);
    assert.equal((await post(soAnterior.base, BODY, { "x-hub-signature-256": sign(BODY, "") })).status, 401);
    calls.length = 0;
    assert.equal((await post(nenhum.base, BODY, { "x-hub-signature-256": sign(BODY, "") })).status, 401);
    assert.equal((calls[0] as { tipo: string }).tipo, "meta_webhook_sem_segredo");
  } finally {
    spy.mock.restore();
    await Promise.all([dois.close(), soAnterior.close(), nenhum.close()]);
  }
});
