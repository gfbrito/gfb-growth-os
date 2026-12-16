/**
 * Testes unitários (puros) da política de corpo: formulário recusado em /api.
 *   cd backend && node --import tsx --test src/middlewares/bodyPolicy.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { rejectFormBodies } from "./bodyPolicy.js";

function run(path: string, contentType?: string) {
  const req = { path, headers: contentType ? { "content-type": contentType } : {} } as unknown as Request;
  let status = 0;
  let passed = false;
  const res = {
    status(c: number) {
      status = c;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  rejectFormBodies(req, res, () => {
    passed = true;
  });
  return passed ? "next" : status;
}

test("formulário em /api é recusado com 415", () => {
  assert.equal(run("/api/admin/users", "application/x-www-form-urlencoded"), 415);
  assert.equal(run("/api/crm/leads", "multipart/form-data; boundary=x"), 415);
  assert.equal(run("/api/admin/users", "Application/X-WWW-Form-Urlencoded; charset=utf-8"), 415);
});

test("JSON, sem corpo e webhooks de venda passam", () => {
  assert.equal(run("/api/admin/users", "application/json"), "next");
  assert.equal(run("/api/auth/logout"), "next");
  assert.equal(run("/api/webhooks/eduzz", "application/x-www-form-urlencoded"), "next");
  assert.equal(run("/api/webhooks/hotmart", "application/x-www-form-urlencoded"), "next");
  // fora de /api (SPA) não é com este middleware
  assert.equal(run("/login", "application/x-www-form-urlencoded"), "next");
});

test("deauthorize da Meta: formulário aceito, limite de 100 KB, fora do parser de 2 MB", async () => {
  const p = "/api/webhooks/meta/deauthorize";
  assert.equal(run(p, "application/x-www-form-urlencoded"), "next");
  assert.equal(run(p + "/x", "application/x-www-form-urlencoded"), 415);
  assert.equal(run(p, "application/json"), "next");
  const bp = await import("./bodyPolicy.js");
  assert.ok(bp.FORM_WEBHOOK_PATHS.includes(p));
  assert.ok(bp.PUBLIC_INGEST_BODY_PATHS.includes(p));
  assert.ok(!bp.META_WEBHOOK_PATHS.includes(p));
});

test("corpo cru guardado só em /api/webhooks/*", async () => {
  const { keepRawBodyForWebhooks } = await import("./bodyPolicy.js");
  const buf = Buffer.from('{"a":1}');
  const wh: any = { originalUrl: "/api/webhooks/kiwify?client=x&signature=y" };
  keepRawBodyForWebhooks(wh, null, buf);
  assert.equal(wh.rawBody?.toString(), '{"a":1}');
  const other: any = { originalUrl: "/api/events" };
  keepRawBodyForWebhooks(other, null, buf);
  assert.equal(other.rawBody, undefined);
  const legacy: any = { originalUrl: "/api/webhook/kiwify/abc" };
  keepRawBodyForWebhooks(legacy, null, buf);
  assert.equal(legacy.rawBody, undefined);
});

test("parseBeaconBody: text/plain com JSON vira objeto; lixo vira {}", async () => {
  const { parseBeaconBody } = await import("./bodyPolicy.js");
  assert.deepEqual(parseBeaconBody('{"pixelKey":"k"}'), { pixelKey: "k" });
  assert.deepEqual(parseBeaconBody("nada"), {});
  assert.deepEqual(parseBeaconBody("[1]"), {});
  assert.deepEqual(parseBeaconBody({ a: 1 }), { a: 1 });
  assert.deepEqual(parseBeaconBody(undefined), {});
});

// Webhooks da Meta: parser de 2 MB com corpo cru, antes do de 100 KB e do genérico.
// Pilha Express mínima com os mesmos parsers de app.ts; a ordem em app.ts é conferida no texto.
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

const APP_SECRET = "segredo-de-teste";

function sign(body: Buffer): string {
  return "sha256=" + createHmac("sha256", APP_SECRET).update(body).digest("hex");
}

/** metaFirst=false é a mutação: 100 KB antes, cobrindo também as rotas da Meta. */
async function startStack(metaFirst: boolean): Promise<{ url: string; close: () => Promise<void> }> {
  const bp = await import("./bodyPolicy.js");
  const app = express();
  const meta = express.json({ limit: bp.META_WEBHOOK_BODY_LIMIT, verify: bp.keepRawBodyForWebhooks });
  if (metaFirst) {
    app.use(bp.LARGE_JSON_PATHS, express.json({ limit: "10mb" }));
    app.use(bp.META_WEBHOOK_PATHS, meta);
    app.use(bp.PUBLIC_INGEST_BODY_PATHS, express.json({ limit: "100kb", verify: bp.keepRawBodyForWebhooks }));
  } else {
    app.use([...bp.PUBLIC_INGEST_BODY_PATHS, ...bp.META_WEBHOOK_PATHS], express.json({ limit: "100kb", verify: bp.keepRawBodyForWebhooks }));
    app.use(bp.META_WEBHOOK_PATHS, meta);
  }
  app.use(express.json({ limit: "1mb" }));
  app.post("*", (req, res) => {
    const raw = (req as express.Request & { rawBody?: Buffer }).rawBody;
    const expected = Buffer.from(sign(raw ?? Buffer.alloc(0)));
    const got = Buffer.from(String(req.headers["x-hub-signature-256"] ?? ""));
    res.json({
      hasRaw: !!raw,
      hmacOk: !!raw && got.length === expected.length && timingSafeEqual(got, expected),
      parsed: typeof req.body === "object" && req.body !== null && "entry" in req.body,
    });
  });
  app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ status: err.status ?? 500 });
  });
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}

/** JSON válido com o tamanho pedido (em bytes), com espaço e acento para os bytes não baterem com JSON.stringify. */
function bodyOf(size: number): Buffer {
  const head = '{ "entry": [ { "id": "1", "texto": "ação" } ], "pad": "';
  const tail = '" }';
  return Buffer.from(head + "x".repeat(size - Buffer.byteLength(head + tail)) + tail);
}

async function post(url: string, body: Buffer) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": sign(body) },
    body,
  });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
}

test("webhooks da Meta: 150 KB assinado passa, rawBody guarda os bytes e o HMAC confere", async () => {
  const s = await startStack(true);
  try {
    const body = bodyOf(150 * 1024);
    for (const path of ["/api/webhooks/meta/instagram", "/api/webhooks/meta/leadgen"]) {
      const r = await post(s.url + path, body);
      assert.equal(r.status, 200, path);
      assert.deepEqual(r.json, { hasRaw: true, hmacOk: true, parsed: true }, path);
    }
    // assinatura de outro corpo não confere
    const r = await fetch(s.url + "/api/webhooks/meta/instagram", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(Buffer.from("{}")) },
      body,
    });
    assert.equal(((await r.json()) as { hmacOk: boolean }).hmacOk, false);
  } finally {
    await s.close();
  }
});

test("webhooks da Meta: corpo acima de 2 MB recebe 413; outras rotas seguem com seus limites", async () => {
  const s = await startStack(true);
  try {
    assert.equal((await post(s.url + "/api/webhooks/meta/instagram", bodyOf(2 * 1024 * 1024 + 1))).status, 413);
    assert.equal((await post(s.url + "/api/webhooks/kiwify", bodyOf(150 * 1024))).status, 413);
    assert.equal((await post(s.url + "/api/admin/users", bodyOf(1024 * 1024 + 1))).status, 413);
  } finally {
    await s.close();
  }
});

test("mutação: com o parser de 100 KB na frente, 150 KB da Meta recebe 413", async () => {
  const s = await startStack(false);
  try {
    assert.equal((await post(s.url + "/api/webhooks/meta/instagram", bodyOf(150 * 1024))).status, 413);
  } finally {
    await s.close();
  }
});

test("app.ts registra o parser da Meta antes do de 100 KB e do genérico, com o limite da constante", () => {
  const src = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
  const meta = src.indexOf("app.use(META_WEBHOOK_PATHS, express.json({ limit: META_WEBHOOK_BODY_LIMIT, verify: keepRawBodyForWebhooks }))");
  const ingest = src.indexOf("app.use(PUBLIC_INGEST_BODY_PATHS, express.json(");
  const generic = src.indexOf("app.use(express.json(");
  assert.ok(meta > 0, "parser da Meta registrado");
  assert.ok(ingest > meta, "antes do de 100 KB");
  assert.ok(generic > meta, "antes do genérico");
});

test("META_WEBHOOK_PATHS e limite de 2 MB", async () => {
  const { META_WEBHOOK_PATHS, META_WEBHOOK_BODY_LIMIT, PUBLIC_INGEST_BODY_PATHS } = await import("./bodyPolicy.js");
  assert.deepEqual(META_WEBHOOK_PATHS, ["/api/webhooks/meta/instagram", "/api/webhooks/meta/whatsapp", "/api/webhooks/meta/leadgen"]);
  assert.equal(META_WEBHOOK_BODY_LIMIT, "2mb");
  // fora da lista de 100 KB, senão o limite dependeria só da ordem
  for (const p of META_WEBHOOK_PATHS) assert.ok(!PUBLIC_INGEST_BODY_PATHS.includes(p), p);
});
