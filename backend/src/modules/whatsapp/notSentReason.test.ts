/**
 * Motivo de "não enviado": quem lê o motivo usa código, não o texto (0.13a-1).
 *   cd backend && node --import tsx --test src/modules/whatsapp/notSentReason.test.ts
 *
 * Caracterização: o texto que sai hoje para tela e mensagem fica fixado aqui.
 * Busca no código: nenhum .replace/.includes/.startsWith sobre reason ou skipped.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { gateDecision, NOT_CONFIGURED } = await import("./sendGate.js");
const { prisma } = await import("../../services/db.js");
const { enqueueGroups } = await import("../launches/launch.controller.js");
const { sendLeadNotification, notifyOutcome } = await import("../notifications/leadNotify.js");

const SRC = join(fileURLToPath(new URL(".", import.meta.url)), "../..");

// ---------------------------------------------------------------------------
// Portão de envio
// ---------------------------------------------------------------------------

test("caracterização: motivos do portão de envio", () => {
  const base = {
    now: new Date("2026-11-20T15:00:00Z"), expiresAt: new Date("2026-11-20T21:00:00Z"), globalDisabled: false, clientPaused: false,
    gatewayReady: true, instance: { status: "CONNECTED" }, instanceKey: "chip1", optedOut: false, automatic: true,
  };
  const reason = (o: object) => (gateDecision({ ...base, ...o }) as { reason?: string }).reason;
  assert.equal(NOT_CONFIGURED, "não enviado: WhatsApp não configurado");
  assert.equal(reason({ gatewayReady: false }), "não enviado: WhatsApp não configurado");
  assert.equal(reason({ instanceKey: null, instance: null }), "não enviado: nenhum chip escolhido");
  assert.equal(reason({ instance: null }), "não enviado: chip não cadastrado");
  assert.equal(reason({ optedOut: true }), "não enviado: contato pediu para não receber (opt-out)");
  assert.equal(reason({ now: new Date("2026-11-20T22:00:00Z") }), "não enviado: ficou segurado até expirar");
  assert.equal(reason({ clientPaused: true, expiresAt: new Date("2026-11-20T15:01:00Z") }), "não enviado: envios do cliente pausados (freio de emergência) até expirar");
});

// ---------------------------------------------------------------------------
// Controller de lançamentos: mensagem ao enfileirar grupos
// ---------------------------------------------------------------------------

async function enqueueMessage(gateway: boolean): Promise<string> {
  const p = prisma as unknown as Record<string, unknown>;
  const model = (m: string) => p[m] as Record<string, unknown>;
  const tx = {
    $executeRaw: async () => 0,
    launchGroup: { count: async () => 0 },
    launchQueueItem: { count: async () => 0, createMany: async () => ({ count: 2 }) },
  };
  const fakes: Array<[string, string | null, unknown]> = [
    ["launch", "findUnique", async () => ({ id: "l1", clientId: "c1" })],
    ["client", "findUnique", async () => ({ organizationId: "o1" })],
    ["client", "findFirst", async () => ({ id: "c1", organizationId: "o1" })],
    ["appSetting", "findUnique", async () => (gateway ? { value: { provider: "evogo", url: "http://evo", token: "t" } } : null)],
    ["$transaction", null, async (fn: (t: typeof tx) => unknown) => fn(tx)],
  ];
  const saved = fakes.map(([m, f]) => (f ? model(m)[f] : p[m]));
  for (const [m, f, impl] of fakes) {
    if (f) model(m)[f] = impl;
    else p[m] = impl;
  }
  let body: { message?: string } = {};
  const res = { status: () => res, json: (b: typeof body) => ((body = b), res) };
  try {
    await enqueueGroups({ params: { id: "l1" }, body: { count: 2 }, user: { id: "u1", role: "OWNER", organizationId: "o1" } } as never, res as never);
  } finally {
    fakes.forEach(([m, f], i) => {
      if (f) model(m)[f] = saved[i];
      else p[m] = saved[i];
    });
  }
  return String(body.message);
}

test("caracterização: mensagem do controller ao enfileirar grupos", async () => {
  assert.equal(await enqueueMessage(false), "2 grupo(s) pendente(s): WhatsApp não configurado. Serão criados quando o gateway for configurado.");
  assert.equal(await enqueueMessage(true), "2 grupo(s) na fila de criação no WhatsApp.");
});

// ---------------------------------------------------------------------------
// Aviso de lead: canal pulado por escolha do cliente não vira nota
// ---------------------------------------------------------------------------

const CFG = { id: "c1", name: "Cliente", tradeName: null, leadNotifyWhatsapp: "64999998888", leadNotifyEmail: "a@b.co" };
const LEAD = { id: "L1", formId: "f1", name: "Ana", email: null, phone: null, createdTime: new Date(), campaignName: null, adsetName: null, adName: null, platform: null, isOrganic: false, fieldData: [] };
const OFF = { whatsapp: { url: "", token: "" }, smtp: { host: "", port: 587, secure: false, user: "", pass: "", from: "" } };

async function noteFor(channels: { whatsapp: boolean; email: boolean }, cfg: Partial<typeof CFG> = {}) {
  const r = await sendLeadNotification({ ...CFG, ...cfg }, LEAD as never, { channels: { app: false, ...channels }, fields: [], org: OFF });
  return { whatsapp: r.whatsapp.skipped, email: r.email.skipped, note: notifyOutcome(r, 1).error };
}

test("caracterização: decisão de silenciar o canal pulado no aviso de lead", async () => {
  assert.deepEqual(await noteFor({ whatsapp: false, email: false }), { whatsapp: "canal desligado no formulário", email: "canal desligado no formulário", note: null });
  assert.deepEqual(await noteFor({ whatsapp: true, email: true }, { leadNotifyWhatsapp: "", leadNotifyEmail: "" }), { whatsapp: "cliente sem número", email: "cliente sem e-mail", note: null });
  assert.deepEqual(await noteFor({ whatsapp: true, email: true }), {
    whatsapp: "EvoGo não configurada",
    email: "SMTP não configurado",
    note: "WhatsApp não enviado: EvoGo não configurada · E-mail não enviado: SMTP não configurado",
  });
});

// ---------------------------------------------------------------------------
// Busca no código (pronto da 0.13a)
// ---------------------------------------------------------------------------

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    if (statSync(f).isDirectory()) return sources(f);
    return /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [f] : [];
  });
}

test("nenhum código lê o texto do motivo com .replace/.includes/.startsWith", () => {
  // Receptor cujo nome traz reason, skipped ou NOT_CONFIGURED (ex.: pre.reason.replace(, NOT_CONFIGURED.replace().
  const re = /[\w.?]*(reason|Reason|skipped|NOT_CONFIGURED)\??\.(replace|includes|startsWith)\(/;
  const hits: string[] = [];
  for (const f of sources(SRC)) {
    readFileSync(f, "utf8").split("\n").forEach((line, i) => {
      if (re.test(line)) hits.push(`${relative(SRC, f)}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

test("QUIET_SKIPS do aviso de lead usa os códigos de pulo, não texto solto", () => {
  const src = readFileSync(join(SRC, "modules/notifications/leadNotify.ts"), "utf8");
  const decl = src.match(/const QUIET_SKIPS[^;]*;/)?.[0] ?? "";
  assert.ok(decl, "QUIET_SKIPS existe");
  assert.doesNotMatch(decl, /["'`]/, "sem texto entre aspas na lista");
});
