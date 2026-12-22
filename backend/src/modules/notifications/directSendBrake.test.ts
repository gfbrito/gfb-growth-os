/**
 * Freio nos envios diretos à EvoGo (sendEvoGoText) e botão de teste do WhatsApp, sem banco nem rede.
 *   cd backend && node --import tsx --test src/modules/notifications/directSendBrake.test.ts
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const ln = await import("./leadNotify.js");
const { HeldError, sendEvoGoText } = ln;
const { prisma } = await import("../../services/db.js");
const { leadNotifyAdminRoutes } = await import("./leadNotify.admin.routes.js");

type Kind = import("./leadNotify.js").DirectSendKind;
type Verdict = import("../channels/sendAllowed.js").SendVerdict;

const KINDS: Kind[] = ["lead", "report", "test", "ops"];
// Q1 (13/12): ops fica fora do freio.
const HELD_KINDS: Kind[] = ["lead", "report", "test"];
const W = { url: "http://evo", token: "tok" };
const ENV_KEYS = ["DIRECT_SEND_BRAKE_ENABLED", "WHATSAPP_SENDS_DISABLED"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function setEnv(brake: boolean, sendsDisabled: boolean) {
  process.env.DIRECT_SEND_BRAKE_ENABLED = brake ? "1" : "0";
  if (sendsDisabled) process.env.WHATSAPP_SENDS_DISABLED = "1";
  else delete process.env.WHATSAPP_SENDS_DISABLED;
}

function fakeFetch() {
  const urls: string[] = [];
  const fn = (async (url: string) => {
    urls.push(String(url));
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  return { fn, urls };
}

function fakeAllowed(v: Verdict | Error) {
  const calls: Array<{ channel: string; clientId: string }> = [];
  const fn = (async (a: { channel: string; clientId: string }) => {
    calls.push({ channel: a.channel, clientId: a.clientId });
    if (v instanceof Error) throw v;
    return v;
  }) as unknown as typeof import("../channels/sendAllowed.js").sendAllowed;
  return { fn, calls };
}

const clientOf = (k: Kind) => (k === "lead" || k === "report" ? "c1" : undefined);

async function send(k: Kind, f: ReturnType<typeof fakeFetch>, a: ReturnType<typeof fakeAllowed>) {
  return sendEvoGoText(k, W, "5511999990000", "oi", { clientId: clientOf(k), fetch: f.fn, allowed: a.fn });
}

test("chave desligada: WHATSAPP_SENDS_DISABLED=1 não segura (igual a hoje)", async () => {
  setEnv(false, true);
  for (const k of KINDS) {
    const f = fakeFetch();
    const a = fakeAllowed({ ok: false, motivo: "SENDS_ALL" });
    await send(k, f, a);
    assert.deepEqual(f.urls, ["http://evo/send/text"], k);
    assert.equal(a.calls.length, 0, k);
  }
});

test("chave ligada e WHATSAPP_SENDS_DISABLED=1: segura lead, report e test, sem fetch", async () => {
  setEnv(true, true);
  for (const k of HELD_KINDS) {
    const f = fakeFetch();
    await assert.rejects(send(k, f, fakeAllowed({ ok: true })), (e: unknown) => e instanceof HeldError && e.kind === k, k);
    assert.equal(f.urls.length, 0, k);
  }
});

test("chave ligada e cliente pausado: segura lead e report e consulta o cliente certo", async () => {
  setEnv(true, false);
  for (const k of ["lead", "report"] as const) {
    const f = fakeFetch();
    const a = fakeAllowed({ ok: false, motivo: "CLIENTE_PAUSADO" });
    await assert.rejects(send(k, f, a), HeldError, k);
    assert.equal(f.urls.length, 0, k);
    assert.deepEqual(a.calls, [{ channel: "whatsapp", clientId: "c1" }], k);
  }
});

test("chave ligada e sends.all desligada: segura também test", async () => {
  setEnv(true, false);
  for (const k of HELD_KINDS) {
    const f = fakeFetch();
    await assert.rejects(send(k, f, fakeAllowed({ ok: false, motivo: "SENDS_ALL" })), HeldError, k);
    assert.equal(f.urls.length, 0, k);
  }
});

test("sendAllowed que lança: segura lead, report e test (falha fechada)", async () => {
  setEnv(true, false);
  for (const k of HELD_KINDS) {
    const f = fakeFetch();
    await assert.rejects(send(k, f, fakeAllowed(new Error("banco fora"))), HeldError, k);
    assert.equal(f.urls.length, 0, k);
  }
});

test("chave ligada e tudo livre: um fetch por envio", async () => {
  setEnv(true, false);
  for (const k of HELD_KINDS) {
    const f = fakeFetch();
    const a = fakeAllowed({ ok: true });
    await send(k, f, a);
    assert.deepEqual(f.urls, ["http://evo/send/text"], k);
    assert.equal(a.calls.length, 1, k);
  }
});

test("chave ligada e freio ligado: ops sai com um fetch, sem consultar as chaves", async () => {
  const casos: Array<[string, boolean, Verdict | Error]> = [
    ["WHATSAPP_SENDS_DISABLED", true, { ok: true }],
    ["sends.all desligada", false, { ok: false, motivo: "SENDS_ALL" }],
    ["sendAllowed lança", false, new Error("banco fora")],
  ];
  for (const [nome, sendsDisabled, v] of casos) {
    setEnv(true, sendsDisabled);
    const f = fakeFetch();
    const a = fakeAllowed(v);
    await send("ops", f, a);
    assert.deepEqual(f.urls, ["http://evo/send/text"], nome);
    assert.equal(a.calls.length, 0, nome);
  }
});

test("HeldError não é sucesso: é erro com nome próprio e sem o token no texto", async () => {
  setEnv(true, true);
  const err = await send("test", fakeFetch(), fakeAllowed({ ok: true })).then(() => null, (e: unknown) => e);
  assert.ok(err instanceof HeldError);
  assert.ok(err instanceof Error);
  assert.equal(err.name, "HeldError");
  assert.doesNotMatch(err.message, /tok/);
});

test("aviso de lead: envio segurado conta em held, não em failed", async () => {
  setEnv(true, true);
  const realFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (async () => (fetches++, new Response("{}"))) as typeof fetch;
  try {
    const r = await ln.sendLeadNotification(
      { id: "c1", name: "Cliente", tradeName: null, leadNotifyWhatsapp: "64999998888, 64988887777", leadNotifyEmail: null } as never,
      {
        name: "Ana", phone: "64977776666", email: null, createdTime: new Date(), formName: null, campaignName: null,
        adsetName: null, adName: null, platform: null, isOrganic: false, fieldData: [],
      } as never,
      {
        channels: { app: false, whatsapp: true, email: false },
        fields: [],
        org: { whatsapp: W, smtp: { host: "", port: 587, secure: false, user: "", pass: "", from: "" } },
        pace: async () => undefined,
      },
    );
    assert.equal(fetches, 0);
    assert.equal(r.whatsapp.held, 2);
    assert.equal(r.whatsapp.failed, 0);
    assert.equal(r.whatsapp.sent, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------------------------------------------------------------------------
// Botão de teste (POST /api/admin/lead-notify/settings/whatsapp/test)
// ---------------------------------------------------------------------------

async function callTestButton(body: object, evoStatus = 200, sendStatus = 200) {
  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  const db = prisma as unknown as { appSetting: { findMany: unknown } };
  const realFindMany = db.appSetting.findMany;
  db.appSetting.findMany = async () => [{ key: ln.WA_KEY, value: W }];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { user: object }).user = { id: `u-${Math.random()}`, role: "OWNER", organizationId: "org1" };
    next();
  });
  app.use(leadNotifyAdminRoutes);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1")) return realFetch(url, init);
    urls.push(u);
    if (u.endsWith("/instance/status")) return new Response("conectado", { status: evoStatus });
    return new Response(sendStatus === 200 ? "{}" : "falhou", { status: sendStatus });
  }) as typeof fetch;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/admin/lead-notify/settings/whatsapp/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json(), urls };
  } finally {
    globalThis.fetch = realFetch;
    db.appSetting.findMany = realFindMany;
    server.close();
  }
}

test("botão de teste, chave desligada: envia e devolve sent true (caracterização)", async () => {
  setEnv(false, true);
  const r = await callTestButton({ number: "11999990000" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { status: { ok: true, detail: "conectado" }, sent: true });
  assert.deepEqual(r.urls, ["http://evo/instance/status", "http://evo/send/text"]);
});

test("botão de teste, chave desligada: falha da EvoGo vira sent false com o erro (caracterização)", async () => {
  setEnv(false, false);
  const r = await callTestButton({ number: "11999990000" }, 200, 500);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { status: { ok: true, detail: "conectado" }, sent: false, error: "EvoGo 500: falhou" });
});

test("botão de teste, chave desligada: sem número só consulta o status (caracterização)", async () => {
  setEnv(false, false);
  const r = await callTestButton({});
  assert.deepEqual(r.json, { status: { ok: true, detail: "conectado" }, sent: false });
  assert.deepEqual(r.urls, ["http://evo/instance/status"]);
});

test("botão de teste, chave ligada e freio ligado: 409 e nada enviado", async () => {
  setEnv(true, true);
  const r = await callTestButton({ number: "11999990000" });
  assert.equal(r.status, 409);
  assert.deepEqual(r.json, { error: "Envios pausados pelo freio. Nada foi enviado." });
  assert.ok(!r.urls.some((u) => u.includes("/send/")), r.urls.join(","));
});

// FIX-lead-cliente (V5-2): a conferência do dono vem DEPOIS do freio (consulta das chaves) e logo antes do POST
test("V5-2: prova do dono perdida durante a consulta do freio: nenhum POST à EvoGo", async () => {
  setEnv(true, false);
  const f = fakeFetch();
  let retido = false;
  const allowed = (async () => {
    retido = true; // a retirada confirma enquanto as chaves são lidas
    return { ok: true };
  }) as unknown as typeof import("../channels/sendAllowed.js").sendAllowed;
  let checks = 0;
  await assert.rejects(
    sendEvoGoText("lead", W, "5511999990000", "oi", { clientId: "c1", fetch: f.fn, allowed, authorize: async () => (checks++, !retido) } as never),
    (e: Error) => e.name === "RevokedSendError",
  );
  assert.equal(f.urls.length, 0, "POST à EvoGo depois da retenção");
  assert.equal(checks, 1);
});
