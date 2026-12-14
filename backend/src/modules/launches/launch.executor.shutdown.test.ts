/**
 * Desligamento (0.21-a2): com SHUTDOWN_WAIT_TICKS=1, depois do sinal o executor de lançamento
 * não reserva item novo; o item já reservado termina. Prisma e fetch falsos, sem banco nem rede.
 *   cd backend && node --import tsx --test src/modules/launches/launch.executor.shutdown.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { prisma } = await import("../../services/db.js");
const { runLaunchExecutorOnce } = await import("./launch.executor.js");
const { stopTrackedTimers, resetShutdownForTest } = await import("../../utils/shutdown.js");

type Row = Record<string, unknown>;
type Fn = (...a: never[]) => unknown;
const NOW = new Date("2026-11-20T15:00:00Z");
const GROUP = { id: "g1", launchId: "l1", name: "G1", whatsappGroupId: "120363012345678901@g.us", inviteUrl: "https://chat.whatsapp.com/AbC123", position: 1 };
const ok = async () => true;

afterEach(() => {
  resetShutdownForTest();
  delete process.env.SHUTDOWN_WAIT_TICKS;
});

/** Liga a chave (ou não) e conta as chamadas de cada falso. */
async function cycle(withKey: boolean, fakes: Record<string, Record<string, Fn>>, fetchFake: (url: string) => Response) {
  if (withKey) process.env.SHUTDOWN_WAIT_TICKS = "1";
  const calls: Record<string, number> = {};
  const fetchUrls: string[] = [];
  const base: Record<string, Record<string, Fn>> = {
    launch: { findUnique: async () => ({ id: "l1", clientId: "c1", instanceKey: "chip1", name: "L", groupNamePattern: null, groupDescription: "" }) },
    client: { findUnique: async () => ({ organizationId: "o1", whatsappSendsPausedAt: null }) },
    appSetting: { findUnique: async () => ({ value: { provider: "evolution", url: "http://evo.test", token: "t" } }) },
    launchGroup: { findMany: async () => [GROUP] },
    whatsAppOutbox: { count: async () => 0 },
    whatsAppInstance: { findUnique: async () => null },
    launchMessage: { findMany: async () => [], updateMany: async () => ({ count: 1 }) },
    launchQueueItem: { findMany: async () => [], updateMany: async () => ({ count: 1 }) },
    launchScheduledGroupAction: { findMany: async () => [], updateMany: async () => ({ count: 1 }), update: async () => ({}) },
  };
  for (const [m, fns] of Object.entries(fakes)) base[m] = { ...base[m], ...fns };
  const p = prisma as unknown as Record<string, Record<string, unknown>>;
  const saved: Array<[string, string, unknown]> = [];
  for (const [m, fns] of Object.entries(base)) {
    for (const [fn, impl] of Object.entries(fns)) {
      saved.push([m, fn, p[m][fn]]);
      p[m][fn] = (...a: never[]) => ((calls[`${m}.${fn}`] = (calls[`${m}.${fn}`] ?? 0) + 1), impl(...a));
    }
  }
  const top = prisma as unknown as Record<string, unknown>;
  const savedTop = { $executeRaw: top.$executeRaw, $transaction: top.$transaction };
  top.$executeRaw = async () => 1;
  top.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => (fetchUrls.push(String(url)), fetchFake(String(url)))) as typeof fetch;
  try {
    await runLaunchExecutorOnce(NOW, ok as never);
  } finally {
    for (const [m, fn, orig] of saved) p[m][fn] = orig;
    Object.assign(top, savedTop);
    globalThis.fetch = savedFetch;
  }
  return { calls, fetchUrls };
}

const okJson = () => new Response("{}", { status: 200 });

// Mensagens: 5 vencidas (MSG_BATCH); o sinal chega depois da 2ª reserva.
async function messages(withKey: boolean) {
  const msgs = [1, 2, 3, 4, 5].map((i) => ({
    id: `m${i}`, launchId: "l1", status: "SCHEDULED", scheduledAt: NOW, createdAt: NOW, type: "TEXT", content: "oi", targetType: "ALL_GROUPS", selectedGroupIds: [],
  }));
  const writes: Row[] = [];
  let claims = 0;
  const r = await cycle(withKey, {
    launchMessage: {
      findMany: async () => msgs,
      updateMany: async (a: { where: Row; data: Row }) => {
        writes.push(a.where);
        if (a.data.status === "SENDING" && ++claims === 2) stopTrackedTimers();
        return { count: 1 };
      },
    },
    whatsAppOutbox: { count: async () => 0, createMany: async () => ({ count: 1 }) },
  }, okJson);
  return { claims, writes, ...r };
}

test("mensagens com a chave: o sinal depois da 2ª reserva deixa as outras 3 sem escrita", async () => {
  const r = await messages(true);
  assert.equal(r.claims, 2);
  assert.deepEqual(r.writes.map((w) => w.id), ["m1", "m2"]);
  assert.equal(r.calls["whatsAppOutbox.createMany"], 2);
});

test("mensagens sem a chave: reserva as 5 como hoje", async () => {
  const r = await messages(false);
  assert.equal(r.claims, 5);
  assert.equal(r.calls["whatsAppOutbox.createMany"], 5);
});

// Fila de grupos: 3 itens; createGroup falha na rede para não montar a transação inteira.
const queueItems = [1, 2, 3].map((i) => ({ id: `q${i}`, launchId: "l1", status: "PENDING", attempts: 0, groupNumber: i, error: null }));
const createFails = (url: string) => (url.includes("/group/create/") ? new Response("erro", { status: 500 }) : okJson());

test("grupos com a chave: sinal antes do ciclo, nenhuma escrita na fila e nenhum createGroup", async () => {
  process.env.SHUTDOWN_WAIT_TICKS = "1";
  stopTrackedTimers();
  const r = await cycle(true, { launchQueueItem: { findMany: async () => queueItems } }, createFails);
  assert.equal(r.calls["launchQueueItem.updateMany"] ?? 0, 0);
  assert.equal(r.fetchUrls.filter((u) => u.includes("/group/create/")).length, 0);
});

test("grupos com a chave: sinal com a parte já começada, o laço não pega item", async () => {
  const r = await cycle(true, { launchQueueItem: { findMany: async () => (stopTrackedTimers(), queueItems) } }, createFails);
  assert.equal(r.calls["launchQueueItem.findMany"], 1);
  assert.equal(r.calls["launchQueueItem.updateMany"] ?? 0, 0);
  assert.equal(r.fetchUrls.filter((u) => u.includes("/group/create/")).length, 0);
});

test("grupos sem a chave: tenta criar os 3 como hoje", async () => {
  stopTrackedTimers();
  const r = await cycle(false, { launchQueueItem: { findMany: async () => queueItems } }, createFails);
  assert.equal(r.fetchUrls.filter((u) => u.includes("/group/create/")).length, 3);
});

// Ações: 2 vencidas; o sinal chega depois da 1ª reserva.
async function actions(withKey: boolean) {
  const due = [1, 2].map((i) => ({ id: `a${i}`, launchId: "l1", status: "SCHEDULED", scheduledAt: NOW, type: "LOCK_MESSAGES", payload: "", applyToAllGroups: true, selectedGroupIds: [] }));
  let claims = 0;
  const finals: Row[] = [];
  const r = await cycle(withKey, {
    launchScheduledGroupAction: {
      findMany: async () => due,
      updateMany: async (a: { data: Row }) => {
        if (a.data.status === "RUNNING" && ++claims === 1) stopTrackedTimers();
        return { count: 1 };
      },
      update: async (a: { where: Row; data: Row }) => (finals.push({ id: a.where.id, status: a.data.status }), {}),
    },
  }, okJson);
  return { claims, finals, ...r };
}

test("ações com a chave: 1 reserva e a 1ª termina os grupos dela até o update final", async () => {
  const r = await actions(true);
  assert.equal(r.claims, 1);
  assert.equal(r.fetchUrls.filter((u) => u.includes("/updateSetting/")).length, 1);
  assert.deepEqual(r.finals, [{ id: "a1", status: "EXECUTED" }]);
});

test("ações sem a chave: as 2 rodam como hoje", async () => {
  const r = await actions(false);
  assert.equal(r.claims, 2);
  assert.deepEqual(r.finals.map((f) => f.id), ["a1", "a2"]);
});

// runLaunchExecutorOnce: o sinal chega durante a parte de mensagens.
async function wholeCycle(withKey: boolean) {
  return cycle(withKey, { launchMessage: { findMany: async () => (stopTrackedTimers(), []) } }, okJson);
}

test("ciclo com a chave: sinal na parte de mensagens, grupos e ações nem leem a fila", async () => {
  const r = await wholeCycle(true);
  assert.equal(r.calls["launchMessage.findMany"], 1);
  assert.equal(r.calls["launchQueueItem.findMany"] ?? 0, 0);
  assert.equal(r.calls["launchScheduledGroupAction.findMany"] ?? 0, 0);
});

test("ciclo sem a chave: as três partes rodam como hoje", async () => {
  const r = await wholeCycle(false);
  assert.equal(r.calls["launchQueueItem.findMany"], 1);
  assert.equal(r.calls["launchScheduledGroupAction.findMany"], 1);
});
