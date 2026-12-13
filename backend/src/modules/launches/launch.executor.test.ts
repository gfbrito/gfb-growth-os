/**
 * Executor de lançamentos: funções puras (sem banco).
 *   cd backend && node --import tsx --test src/modules/launches/launch.executor.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { isRealGroup, messageOutcome, groupName, actionChange } = await import("./launch.executor.js");

test("isRealGroup: só JID real e convite que não seja inventado", () => {
  assert.equal(isRealGroup({ whatsappGroupId: "120363012345678901@g.us", inviteUrl: "https://chat.whatsapp.com/AbC123" }), true);
  assert.equal(isRealGroup({ whatsappGroupId: "5511999990000-1600000000@g.us", inviteUrl: "" }), true);
  // gerados pelo código antigo
  assert.equal(isRealGroup({ whatsappGroupId: "120363012341@g.us", inviteUrl: "https://chat.whatsapp.com/invite_vip_1" }), false);
  assert.equal(isRealGroup({ whatsappGroupId: "1203630_linked_2@g.us", inviteUrl: "https://chat.whatsapp.com/linked_2" }), false);
});

test("messageOutcome: SENT só com tudo enviado; nada enviado e sem falha = NOT_SENT", () => {
  assert.equal(messageOutcome({ sent: 3, failed: 0, other: 0 }), "SENT");
  assert.equal(messageOutcome({ sent: 2, failed: 1, other: 0 }), "PARTIAL");
  assert.equal(messageOutcome({ sent: 1, failed: 0, other: 2 }), "PARTIAL");
  assert.equal(messageOutcome({ sent: 0, failed: 2, other: 1 }), "FAILED");
  assert.equal(messageOutcome({ sent: 0, failed: 0, other: 4 }), "NOT_SENT");
});

test("groupName e actionChange", () => {
  assert.equal(groupName(null, "Black Friday", 3), "Black Friday - Grupo 3");
  assert.equal(groupName("{nome} #{n}", "BF", 2), "BF #2");
  assert.deepEqual(actionChange("LOCK_MESSAGES", ""), { kind: "announce", value: true });
  assert.deepEqual(actionChange("CHANGE_NAME", "Novo"), { kind: "subject", value: "Novo" });
  assert.equal(actionChange("APAGAR_TUDO", ""), null);
});

// ---------------------------------------------------------------------------
// Caracterização do texto de motivo (0.13a-1): o que fica gravado hoje para cada parada.
// Prisma trocado por falsos em memória; nada de banco nem rede.
// ---------------------------------------------------------------------------

const { prisma } = await import("../../services/db.js");
const { runLaunchExecutorOnce } = await import("./launch.executor.js");

type Row = Record<string, unknown>;
const NOW = new Date("2026-11-20T15:00:00Z");
const OLD = new Date(NOW.getTime() - 7 * 3600_000); // passou do MAX_HOLD_MS padrão (6 h)

/** Um ciclo do executor com um só item vencido; devolve os `data` gravados por updateMany. */
type Check = NonNullable<Parameters<typeof runLaunchExecutorOnce>[1]>;
async function tick(o: { kind: "msg" | "queue" | "action"; client: Row | null; at?: Date; instanceKey?: string | null; gateway?: boolean | "error"; check?: Check }) {
  const writes: Row[] = [];
  const at = o.at ?? NOW;
  const rec = async (a: { data: Row }) => (writes.push(a.data), { count: 1 });
  const none = async () => [];
  const p = prisma as unknown as Record<string, Record<string, unknown>>;
  const fakes: Record<string, Record<string, unknown>> = {
    launchMessage: { findMany: o.kind === "msg" ? async () => [{ id: "m1", launchId: "l1", status: "SCHEDULED", scheduledAt: at, createdAt: at, type: "TEXT" }] : none, updateMany: rec },
    launchQueueItem: { findMany: o.kind === "queue" ? async () => [{ id: "q1", launchId: "l1", status: "PENDING", attempts: 0, groupNumber: 1 }] : none, updateMany: rec },
    launchScheduledGroupAction: { findMany: o.kind === "action" ? async () => [{ id: "a1", launchId: "l1", status: "SCHEDULED", scheduledAt: at, type: "LOCK_MESSAGES", payload: "" }] : none, updateMany: rec },
    launch: { findUnique: async () => ({ id: "l1", clientId: "c1", instanceKey: o.instanceKey === undefined ? "chip1" : o.instanceKey }) },
    client: { findUnique: async () => o.client },
    appSetting: { findUnique: async () => { if (o.gateway === "error") throw new Error("banco fora"); return o.gateway ? { value: { provider: "evogo", url: "http://evo", token: "t" } } : null; } },
  };
  const saved: Array<[string, string, unknown]> = [];
  for (const [model, fns] of Object.entries(fakes)) {
    for (const [fn, impl] of Object.entries(fns)) {
      saved.push([model, fn, p[model][fn]]);
      p[model][fn] = impl;
    }
  }
  try {
    await runLaunchExecutorOnce(NOW, o.check);
  } finally {
    for (const [model, fn, orig] of saved) p[model][fn] = orig;
  }
  return writes;
}

const CLIENT = { organizationId: "o1", whatsappSendsPausedAt: null };
const PAUSED = { organizationId: "o1", whatsappSendsPausedAt: new Date() };

test("caracterização: sem gateway, cada parte do executor grava o motivo de hoje", async () => {
  assert.equal((await tick({ kind: "msg", client: CLIENT }))[0].statusReason, "não enviado: WhatsApp não configurado");
  assert.equal((await tick({ kind: "queue", client: CLIENT }))[0].error, "pendente: WhatsApp não configurado");
  assert.equal((await tick({ kind: "action", client: CLIENT }))[0].statusReason, "não aplicada: WhatsApp não configurado");
});

test("caracterização: cliente sumido vira o mesmo motivo com o prefixo de cada parte", async () => {
  assert.equal((await tick({ kind: "msg", client: null }))[0].statusReason, "não enviado: cliente não encontrado");
  assert.equal((await tick({ kind: "queue", client: null }))[0].error, "pendente: cliente não encontrado");
  assert.equal((await tick({ kind: "action", client: null }))[0].statusReason, "não aplicada: cliente não encontrado");
});

test("caracterização: cliente pausado segura e, vencido, para com o motivo até expirar", async () => {
  const held = "segurada: envios do cliente pausados (freio de emergência)";
  assert.equal((await tick({ kind: "msg", client: PAUSED }))[0].statusReason, held);
  assert.equal((await tick({ kind: "action", client: PAUSED }))[0].statusReason, held);
  assert.equal((await tick({ kind: "queue", client: PAUSED }))[0].error, "pendente: envios do cliente pausados (freio de emergência)");
  assert.equal((await tick({ kind: "msg", client: PAUSED, at: OLD }))[0].statusReason, "não enviado: envios do cliente pausados (freio de emergência) até expirar");
  assert.equal((await tick({ kind: "action", client: PAUSED, at: OLD }))[0].statusReason, "não aplicada: envios do cliente pausados (freio de emergência) até expirar");
});

test("caracterização: lançamento sem chip escolhido", async () => {
  const noChip = { client: CLIENT, instanceKey: null, gateway: true };
  assert.equal((await tick({ kind: "msg", ...noChip }))[0].statusReason, "não enviado: o lançamento não tem chip de WhatsApp escolhido");
  assert.equal((await tick({ kind: "queue", ...noChip }))[0].error, "pendente: o lançamento não tem chip de WhatsApp escolhido");
  assert.equal((await tick({ kind: "action", ...noChip }))[0].statusReason, "não aplicada: o lançamento não tem chip de WhatsApp escolhido");
});

// Chaves sem deploy (V3.1): precheck consulta sendAllowed só com SEND_SWITCHES_ENABLED=1.
function counter(verdict: Awaited<ReturnType<Check>>) {
  const calls: Array<Record<string, unknown>> = [];
  const check: Check = async (a) => (calls.push(a as Record<string, unknown>), verdict);
  return { calls, check };
}

test("SEND_SWITCHES_ENABLED desligada: precheck não chama sendAllowed", async () => {
  delete process.env.SEND_SWITCHES_ENABLED;
  const c = counter({ ok: false, motivo: "SENDS_ALL" });
  assert.equal((await tick({ kind: "msg", client: CLIENT, check: c.check }))[0].statusReason, "não enviado: WhatsApp não configurado");
  await tick({ kind: "queue", client: CLIENT, check: c.check });
  await tick({ kind: "action", client: CLIENT, check: c.check });
  assert.equal(c.calls.length, 0);
});

test("chave geral desligada: precheck devolve hold nas três partes", async () => {
  process.env.SEND_SWITCHES_ENABLED = "1";
  try {
    const c = counter({ ok: false, motivo: "SENDS_ALL" });
    const held = "segurada: envios desligados pela chave geral";
    assert.equal((await tick({ kind: "msg", client: CLIENT, gateway: true, check: c.check }))[0].statusReason, held);
    assert.equal((await tick({ kind: "action", client: CLIENT, gateway: true, check: c.check }))[0].statusReason, held);
    assert.equal((await tick({ kind: "queue", client: CLIENT, gateway: true, check: c.check }))[0].error, "pendente: envios desligados pela chave geral");
    assert.equal((await tick({ kind: "msg", client: CLIENT, gateway: true, at: OLD, check: c.check }))[0].statusReason, "não enviado: envios desligados pela chave geral até expirar");
    assert.equal(c.calls.length, 4);
    assert.deepEqual(c.calls[0], { channel: "whatsapp", clientId: "c1", channelAccountId: "chip1" });
  } finally {
    delete process.env.SEND_SWITCHES_ENABLED;
  }
});

test("chave ligada e liberada: segue o caminho de hoje", async () => {
  process.env.SEND_SWITCHES_ENABLED = "1";
  try {
    const c = counter({ ok: true });
    assert.equal((await tick({ kind: "msg", client: CLIENT, check: c.check }))[0].statusReason, "não enviado: WhatsApp não configurado");
    assert.equal(c.calls.length, 1);
  } finally {
    delete process.env.SEND_SWITCHES_ENABLED;
  }
});

// precheck (0.7): erro ao carregar o gateway segura; só a falta de configuração para.
test("precheck: erro de carga vira hold; sem configuração vira stop; ok devolve o gateway", async () => {
  const { precheck } = await import("./launch.executor.js");
  const mk = (g: unknown) => ({ client: async () => ({ organizationId: "o1", paused: false }), gateway: async () => g }) as never;
  const gw = { provider: "evolution" };
  const ok1: Check = async () => ({ ok: true });
  const err = await precheck(mk({ ok: false }), "c1", "chip1", ok1);
  assert.equal(err.kind, "hold");
  if (err.kind === "hold") assert.doesNotMatch(err.why, /nova tentativa/); // o motivo vira texto final quando o prazo vence
  const none = await precheck(mk({ ok: true, gateway: null }), "c1", "chip1", ok1);
  assert.equal(none.kind, "stop");
  const ok = await precheck(mk({ ok: true, gateway: gw }), "c1", "chip1", ok1);
  assert.equal(ok.kind, "go");
  assert.equal((ok as { gateway: unknown }).gateway, gw);
});

// 0.7 com o separador da 0.13a-2: segura enquanto dá, e o estado final não promete nova tentativa.
test("erro ao ler o gateway: segurada/pendente no prazo, texto final até expirar", async () => {
  const e = { client: CLIENT, gateway: "error" as const };
  assert.equal((await tick({ kind: "msg", ...e }))[0].statusReason, "segurada: erro ao ler a configuração do WhatsApp");
  assert.equal((await tick({ kind: "action", ...e }))[0].statusReason, "segurada: erro ao ler a configuração do WhatsApp");
  assert.equal((await tick({ kind: "queue", ...e }))[0].error, "pendente: erro ao ler a configuração do WhatsApp");
  assert.equal((await tick({ kind: "msg", ...e, at: OLD }))[0].statusReason, "não enviado: erro ao ler a configuração do WhatsApp até expirar");
  assert.equal((await tick({ kind: "action", ...e, at: OLD }))[0].statusReason, "não aplicada: erro ao ler a configuração do WhatsApp até expirar");
});
