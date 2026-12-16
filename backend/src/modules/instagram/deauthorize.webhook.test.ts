/**
 * IG.6b-c sem banco: lerSignedRequest, portão do grupo meta_webhooks e a rota com deps falsos.
 *   cd backend && node --import tsx --test src/modules/instagram/deauthorize.webhook.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
delete process.env.META_APP_SECRET_INSTAGRAM;
delete process.env.META_APP_SECRET_INSTAGRAM_PREV;
delete process.env.IG_DEAUTHORIZE_ENABLED;

const { lerSignedRequest, createDeauthorizeRouter, DEAUTHORIZE_PATH, MAX_FUTURE_SKEW_S, MAX_ISSUED_AT_AGE_S } = await import("./deauthorize.webhook.js");
const bp = await import("../../middlewares/bodyPolicy.js");
const { requireApiAuth, setPublicIngestForTests } = await import("../../middlewares/auth.js");

const SECRET = "segredo-de-teste-instagram";
const PREV = "segredo-anterior-instagram";
const USER = "1234567890123";
const AGORA_S = 1765713600;
const AGORA = new Date(AGORA_S * 1000);

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

function assinar(payload: unknown, secret = SECRET): string {
  const p = b64u(typeof payload === "string" ? payload : JSON.stringify(payload));
  return `${b64u(createHmac("sha256", secret).update(p).digest())}.${p}`;
}
const ok = (extra: Record<string, unknown> = {}) => ({ algorithm: "HMAC-SHA256", issued_at: AGORA_S, user_id: USER, ...extra });

test("lerSignedRequest: segredo atual e _PREV aceitos; limites exatos de issued_at aceitos", () => {
  assert.deepEqual(lerSignedRequest(assinar(ok()), [SECRET, PREV], AGORA), { ok: true, userId: USER });
  assert.deepEqual(lerSignedRequest(assinar(ok(), PREV), [SECRET, PREV], AGORA), { ok: true, userId: USER });
  assert.deepEqual(lerSignedRequest(assinar(ok({ user_id: 42 })), [SECRET], AGORA), { ok: true, userId: "42" });
  assert.deepEqual(lerSignedRequest(assinar(ok({ issued_at: AGORA_S + MAX_FUTURE_SKEW_S })), [SECRET], AGORA), { ok: true, userId: USER });
  assert.deepEqual(lerSignedRequest(assinar(ok({ issued_at: AGORA_S - MAX_ISSUED_AT_AGE_S })), [SECRET], AGORA), { ok: true, userId: USER });
});

test("lerSignedRequest: recusa assinatura, algoritmo (inclusive caixa diferente), issued_at, base64, JSON e user_id ruins", () => {
  const S = [SECRET, PREV];
  assert.deepEqual(lerSignedRequest(assinar(ok(), "outro"), S, AGORA), { ok: false, erro: "assinatura" });
  // payload trocado com a assinatura antiga
  const [sig] = assinar(ok()).split(".");
  assert.deepEqual(lerSignedRequest(`${sig}.${b64u(JSON.stringify(ok({ user_id: "999" })))}`, S, AGORA), { ok: false, erro: "assinatura" });
  for (const alg of ["HMAC-SHA1", "hmac-sha256", "Hmac-Sha256", "HMAC-SHA256 ", "none", undefined, 123]) {
    assert.deepEqual(lerSignedRequest(assinar(ok({ algorithm: alg })), S, AGORA), { ok: false, erro: "algoritmo" }, String(alg));
  }
  const semIssuedAt = { algorithm: "HMAC-SHA256", user_id: USER };
  assert.deepEqual(lerSignedRequest(assinar(semIssuedAt), S, AGORA), { ok: false, erro: "issued_at" });
  for (const ts of [undefined, null, String(AGORA_S), "abc", true, {}, [], AGORA_S + MAX_FUTURE_SKEW_S + 1, AGORA_S - MAX_ISSUED_AT_AGE_S - 1]) {
    assert.deepEqual(lerSignedRequest(assinar(ok({ issued_at: ts })), S, AGORA), { ok: false, erro: "issued_at" }, String(ts));
  }
  assert.deepEqual(lerSignedRequest(assinar("nao e json"), S, AGORA), { ok: false, erro: "payload" });
  assert.deepEqual(lerSignedRequest(assinar("[1]"), S, AGORA), { ok: false, erro: "payload" });
  for (const uid of ["", "12a", "1".repeat(31), "-1", null, 1.5, { a: 1 }]) {
    assert.deepEqual(lerSignedRequest(assinar(ok({ user_id: uid })), S, AGORA), { ok: false, erro: "user_id" }, String(uid));
  }
  for (const v of ["", "abc", "a.b.c", "a+b.c", "@@.!!", undefined, 123, ["x.y"], "x".repeat(9000)]) {
    assert.deepEqual(lerSignedRequest(v, S, AGORA), { ok: false, erro: "formato" }, String(v).slice(0, 20));
  }
  // assinatura com tamanho errado
  assert.deepEqual(lerSignedRequest(`${b64u("curta")}.${b64u(JSON.stringify(ok()))}`, S, AGORA), { ok: false, erro: "assinatura" });
});

test("lerSignedRequest: sem segredo atual recusa, mesmo com _PREV", () => {
  assert.deepEqual(lerSignedRequest(assinar(ok(), PREV), [undefined, PREV], AGORA), { ok: false, erro: "sem_segredo" });
  assert.deepEqual(lerSignedRequest(assinar(ok()), ["  ", SECRET], AGORA), { ok: false, erro: "sem_segredo" });
  assert.deepEqual(lerSignedRequest(assinar(ok()), [], AGORA), { ok: false, erro: "sem_segredo" });
});

interface Opts {
  enabled?: boolean;
  secrets?: Array<string | null | undefined>;
  contas?: Array<{ id: string; client_id: string }>;
  falha?: boolean;
}

function fakeDeps(o: Opts = {}) {
  const calls = { secrets: 0, find: [] as string[], desc: [] as string[], pausar: [] as string[], avisar: [] as Array<[string, number]>, logs: [] as any[] };
  const deps = {
    enabled: () => o.enabled ?? true,
    getSecrets: () => {
      calls.secrets++;
      return o.secrets ?? [SECRET, PREV];
    },
    findAccounts: async (uid: string) => {
      calls.find.push(uid);
      return o.contas ?? [];
    },
    desconectar: async (c: { id: string }) => {
      if (o.falha) throw Object.assign(new Error("caiu"), { code: "P2034" });
      calls.desc.push(c.id);
      return 2;
    },
    pausar: async (cid: string) => (calls.pausar.push(cid), 3),
    avisar: async (cid: string, n: number) => void calls.avisar.push([cid, n]),
    log: { info: (x: any) => void calls.logs.push(x), warn: (x: any) => void calls.logs.push(x), error: (x: any) => void calls.logs.push(x) },
    agora: () => AGORA,
  };
  return { deps, calls };
}

async function servir(app: express.Express, fn: (base: string) => Promise<void>) {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

/** Mesmos parsers e portões de app.ts, na mesma ordem. */
function pilha(router: express.Router) {
  const app = express();
  app.use(bp.PUBLIC_INGEST_BODY_PATHS, express.json({ limit: "100kb", verify: bp.keepRawBodyForWebhooks }));
  app.use(bp.FORM_WEBHOOK_PATHS, express.urlencoded({ extended: false, limit: "100kb", verify: bp.keepRawBodyForWebhooks }));
  app.use(express.json({ limit: "1mb" }));
  app.use(bp.rejectFormBodies);
  app.use(requireApiAuth);
  app.use(router);
  return app;
}

const form = (base: string, body: string, path = DEAUTHORIZE_PATH) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
const sr = (v: string) => "signed_request=" + encodeURIComponent(v);

test("rota: sem o grupo meta_webhooks dá 401 e não chama nada", async () => {
  setPublicIngestForTests(undefined);
  const { deps, calls } = fakeDeps();
  await servir(pilha(createDeauthorizeRouter(deps as any)), async (base) => {
    assert.equal((await form(base, sr(assinar(ok())))).status, 401);
  });
  assert.equal(calls.find.length, 0);
});

test("rota: assinatura certa acha contas, desconecta, pausa e avisa por cliente; 200 sem eco", async () => {
  setPublicIngestForTests("meta_webhooks");
  const contas = [{ id: "ca1", client_id: "c1" }, { id: "ca2", client_id: "c1" }, { id: "ca3", client_id: "c2" }];
  const { deps, calls } = fakeDeps({ contas });
  await servir(pilha(createDeauthorizeRouter(deps as any)), async (base) => {
    const r = await form(base, sr(assinar(ok())));
    assert.equal(r.status, 200);
    const txt = await r.text();
    assert.deepEqual(JSON.parse(txt), { ok: true });
    assert.ok(!txt.includes(USER));
  });
  assert.deepEqual(calls.find, [USER]);
  assert.deepEqual(calls.desc, ["ca1", "ca2", "ca3"]);
  assert.deepEqual(calls.pausar, ["c1", "c2"]);
  assert.deepEqual(calls.avisar, [["c1", 3], ["c2", 3]]);
  const log = calls.logs.at(-1);
  assert.deepEqual(log, { tipo: "meta_deauthorize", contas: 3, linhas_canceladas: 6, fluxos_pausados: 6, clientes: ["c1", "c2"] });
  for (const l of calls.logs) {
    const s = JSON.stringify(l);
    assert.ok(!s.includes(USER) && !s.includes(SECRET) && !s.includes("signed_request"), s);
  }
  setPublicIngestForTests(undefined);
});

test("rota: user_id sem conta dá 200 e não grava; falha no banco dá 500", async () => {
  setPublicIngestForTests("meta_webhooks");
  const a = fakeDeps();
  await servir(pilha(createDeauthorizeRouter(a.deps as any)), async (base) => {
    assert.equal((await form(base, sr(assinar(ok())))).status, 200);
  });
  assert.equal(a.calls.desc.length, 0);
  assert.equal(a.calls.pausar.length, 0);
  assert.equal(a.calls.logs.at(-1).contas, 0);

  const b = fakeDeps({ contas: [{ id: "ca1", client_id: "c1" }], falha: true });
  await servir(pilha(createDeauthorizeRouter(b.deps as any)), async (base) => {
    assert.equal((await form(base, sr(assinar(ok())))).status, 500);
  });
  assert.equal(b.calls.pausar.length, 0);
  setPublicIngestForTests(undefined);
});

test("rota: desligada (IG_DEAUTHORIZE_ENABLED) dá 404 antes de qualquer conferência e nada é gravado", async () => {
  setPublicIngestForTests("meta_webhooks");
  const { deps, calls } = fakeDeps({ enabled: false, contas: [{ id: "ca1", client_id: "c1" }] });
  try {
    await servir(pilha(createDeauthorizeRouter(deps as any)), async (base) => {
      assert.equal((await form(base, sr(assinar(ok())))).status, 404);
      assert.equal((await form(base, sr(assinar(ok(), "outro")))).status, 404);
      assert.equal((await form(base, "outro=1")).status, 404);
      const json = await fetch(base + DEAUTHORIZE_PATH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(json.status, 404);
    });
    assert.equal(calls.secrets, 0);
    assert.equal(calls.find.length, 0);
    assert.equal(calls.desc.length, 0);
    assert.equal(calls.logs.length, 0);
  } finally {
    setPublicIngestForTests(undefined);
  }
});

test("rota: recusas não gravam nada (assinatura, issued_at, algoritmo, sem segredo, JSON, GET, caminho a mais)", async () => {
  setPublicIngestForTests("meta_webhooks");
  const { deps, calls } = fakeDeps({ contas: [{ id: "ca1", client_id: "c1" }] });
  await servir(pilha(createDeauthorizeRouter(deps as any)), async (base) => {
    assert.equal((await form(base, sr(assinar(ok(), "outro")))).status, 401);
    assert.equal((await form(base, sr(assinar({ algorithm: "HMAC-SHA256", user_id: USER })))).status, 401);
    assert.equal((await form(base, sr(assinar(ok({ issued_at: String(AGORA_S) }))))).status, 401);
    assert.equal((await form(base, sr(assinar(ok({ issued_at: null }))))).status, 401);
    assert.equal((await form(base, sr(assinar(ok({ issued_at: AGORA_S + MAX_FUTURE_SKEW_S + 1 }))))).status, 401);
    assert.equal((await form(base, sr(assinar(ok({ issued_at: AGORA_S - MAX_ISSUED_AT_AGE_S - 1 }))))).status, 401);
    assert.equal((await form(base, sr(assinar(ok({ algorithm: "hmac-sha256" }))))).status, 400);
    assert.equal((await form(base, sr(assinar(ok({ algorithm: "none" }))))).status, 400);
    assert.equal((await form(base, sr(assinar(ok({ user_id: "abc" }))))).status, 400);
    assert.equal((await form(base, sr("quebrado"))).status, 400);
    assert.equal((await form(base, "outro=1")).status, 400);
    assert.equal((await form(base, sr(assinar(ok())) + "&" + sr(assinar(ok())))).status, 400);
    const json = await fetch(base + DEAUTHORIZE_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signed_request: assinar(ok()) }),
    });
    assert.equal(json.status, 415);
    assert.equal((await fetch(base + DEAUTHORIZE_PATH)).status, 401);
    // caminho a mais: formulário cai no 415 e JSON no portão de login
    assert.equal((await form(base, sr(assinar(ok())), DEAUTHORIZE_PATH + "/x")).status, 415);
    const x = await fetch(base + DEAUTHORIZE_PATH + "/x", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(x.status, 401);
  });
  const semSegredo = fakeDeps({ secrets: [undefined, PREV], contas: [{ id: "ca1", client_id: "c1" }] });
  await servir(pilha(createDeauthorizeRouter(semSegredo.deps as any)), async (base) => {
    assert.equal((await form(base, sr(assinar(ok(), PREV)))).status, 401);
  });
  assert.equal(calls.find.length + semSegredo.calls.find.length, 0);
  setPublicIngestForTests(undefined);
});

test("webhookRoutes monta a rota: grupo desligado 401, IG_DEAUTHORIZE_ENABLED desligada 404, ligada sem segredo 401", async () => {
  const { webhookRoutes } = await import("../tracking/webhooks/webhook.routes.js");
  const atual = () => ok({ issued_at: Math.floor(Date.now() / 1000) });
  try {
    await servir(pilha(webhookRoutes), async (base) => {
      delete process.env.IG_DEAUTHORIZE_ENABLED;
      setPublicIngestForTests(undefined);
      assert.equal((await form(base, sr(assinar(atual())))).status, 401);
      setPublicIngestForTests("meta_webhooks");
      assert.equal((await form(base, sr(assinar(atual())))).status, 404);
      process.env.IG_DEAUTHORIZE_ENABLED = "true";
      assert.equal((await form(base, sr(assinar(atual())))).status, 404);
      process.env.IG_DEAUTHORIZE_ENABLED = "1";
      const r = await form(base, sr(assinar(atual())));
      assert.equal(r.status, 401);
      assert.equal(((await r.json()) as { code?: string }).code, "INVALID_SIGNED_REQUEST");
    });
  } finally {
    delete process.env.IG_DEAUTHORIZE_ENABLED;
    setPublicIngestForTests(undefined);
  }
});
