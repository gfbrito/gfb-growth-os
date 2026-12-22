/**
 * kickLeadNotify: roda o ciclo do aviso na hora, sem ciclo em paralelo.
 *   cd backend && node --import tsx --test src/modules/notifications/leadNotify.kick.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { kickLeadNotify, _leadNotifierForTest, runLeadNotifyOnce } = await import("./leadNotify.js");
type DispatchStats = import("./leadNotify.js").DispatchStats;
type DispatchDeps = import("./leadNotify.js").DispatchDeps;

const zero = (): DispatchStats => ({ sent: 0, partial: 0, retry: 0, failed: 0, skipped: 0, held: 0, expired: 0 });

/** Ciclo falso que fica parado até `release()`. */
function gatedCycle() {
  let runs = 0;
  let open: () => void = () => {};
  let gate = new Promise<void>((r) => (open = r));
  const run = async () => {
    runs++;
    await gate;
    return zero();
  };
  return {
    run,
    runs: () => runs,
    release: () => {
      open();
      gate = Promise.resolve();
    },
  };
}

test("kick sem notificador ligado não roda o ciclo", async () => {
  const c = gatedCycle();
  c.release();
  const h = _leadNotifierForTest(c.run, false);
  try {
    kickLeadNotify({ clientId: "c1", rows: 2 });
    await h.idle();
    assert.equal(c.runs(), 0);
  } finally {
    h.reset();
  }
});

test("kick com o notificador parado roda um ciclo na hora", async () => {
  const c = gatedCycle();
  c.release();
  const h = _leadNotifierForTest(c.run);
  try {
    kickLeadNotify({ clientId: "c1", rows: 1 });
    await h.idle();
    assert.equal(c.runs(), 1);
  } finally {
    h.reset();
  }
});

test("vários kicks durante um ciclo viram exatamente um ciclo a mais, logo depois", async () => {
  const c = gatedCycle();
  const h = _leadNotifierForTest(c.run);
  try {
    kickLeadNotify({ clientId: "c1", rows: 1 });
    await new Promise((r) => setImmediate(r));
    assert.equal(c.runs(), 1, "primeiro ciclo começou");
    kickLeadNotify({ clientId: "c1", rows: 1 });
    kickLeadNotify({ clientId: "c2", rows: 3 });
    kickLeadNotify({ clientId: "c1", rows: 1 });
    assert.equal(c.runs(), 1, "nada roda em paralelo");
    c.release();
    await h.idle();
    assert.equal(c.runs(), 2);
  } finally {
    h.reset();
  }
});

// Banco falso mínimo: entende os filtros do despachante (igualdade, null, { in }, { lte }, OR, { increment }).
type Row = Record<string, unknown>;
function matches(row: Row, where: Row): boolean {
  for (const [k, cond] of Object.entries(where)) {
    if (k === "OR") {
      if (!(cond as Row[]).some((w) => matches(row, w))) return false;
      continue;
    }
    const v = row[k];
    if (cond === null) {
      if (v !== null && v !== undefined) return false;
    } else if (cond instanceof Date) {
      if (!(v instanceof Date) || v.getTime() !== cond.getTime()) return false;
    } else if (typeof cond === "object") {
      const o = cond as { in?: unknown[]; lte?: Date };
      if (o.in && !o.in.includes(v)) return false;
      if (o.lte && !(v instanceof Date && v.getTime() <= o.lte.getTime())) return false;
    } else if (v !== cond) return false;
  }
  return true;
}

test("kick durante o envio não avisa o mesmo lead duas vezes", async () => {
  const now = Date.parse("2026-12-13T12:00:00Z");
  const leads: Row[] = [{
    clientId: "c1", id: "L1", formId: "f1", name: "Lead", email: null, phone: "+5564996246234", createdTime: new Date(now - 60_000),
    campaignName: null, adsetName: null, adName: null, platform: "ig", isOrganic: false, fieldData: [],
    syncedAt: new Date(now - 30_000), notifiedAt: null, notifyStatus: "PENDING", notifyAttempts: 0, notifyNextAt: null, notifyError: null, routingState: "OWNED", routingReleasedAt: null,
  }];
  const db = {
    adsLead: {
      findMany: async (a: { where: Row; take: number }) => leads.filter((l) => matches(l, a.where)).slice(0, a.take).map((l) => ({ ...l })),
      updateMany: async (a: { where: Row; data: Row }) => {
        let count = 0;
        for (const l of leads) {
          if (!matches(l, a.where)) continue;
          for (const [k, v] of Object.entries(a.data)) {
            l[k] = v && typeof v === "object" && "increment" in v ? (l[k] as number) + (v as { increment: number }).increment : v;
          }
          count++;
        }
        return { count };
      },
    },
    client: { findMany: async () => [{ id: "c1", organizationId: "o1", name: "Cliente", tradeName: null, leadNotifyEnabled: true, leadNotifyWhatsapp: "64999998888", leadNotifyEmail: null }] },
    adsLeadForm: { findMany: async () => [{ clientId: "c1", id: "f1", name: "Formulário" }] },
    leadNotifyForm: { findMany: async () => [] },
  };
  let sends = 0;
  let open: () => void = () => {};
  const gate = new Promise<void>((r) => (open = r));
  const deps: DispatchDeps = {
    db: db as unknown as DispatchDeps["db"],
    send: (async () => {
      sends++;
      await gate;
      return { app: true, whatsapp: { sent: 1, failed: 0, skipped: null }, email: { sent: 0, failed: 0, skipped: "cliente sem e-mail" } };
    }) as DispatchDeps["send"],
    loadOrg: async () => ({ whatsapp: { url: "http://evo", token: "t" }, smtp: { host: "", port: 587, secure: false, user: "", pass: "", from: "" } }),
    questionKeys: async () => [],
    now: () => now,
    push: async () => {},
  } as DispatchDeps;
  let cycles = 0;
  const h = _leadNotifierForTest(() => (cycles++, runLeadNotifyOnce(deps)));
  try {
    kickLeadNotify({ clientId: "c1", rows: 1 });
    for (let i = 0; !sends && i < 1000; i++) await new Promise((r) => setImmediate(r));
    assert.equal(sends, 1, "primeiro ciclo está enviando");
    kickLeadNotify({ clientId: "c1", rows: 1 });
    open();
    await h.idle();
    assert.equal(cycles, 2, "o kick rodou mais um ciclo");
    assert.equal(sends, 1, "o lead foi avisado uma vez");
    assert.equal(leads[0].notifyStatus, "SENT");
  } finally {
    h.reset();
  }
});

// Fica por último: o shutdown não tem volta neste processo.
test("depois do shutdown, kick e kick pendente não começam ciclo", async () => {
  const { stopTrackedTimers } = await import("../../utils/shutdown.js");
  const c = gatedCycle();
  const h = _leadNotifierForTest(c.run);
  try {
    kickLeadNotify({ clientId: "c1", rows: 1 });
    await new Promise((r) => setImmediate(r));
    assert.equal(c.runs(), 1, "ciclo em andamento antes do shutdown");
    kickLeadNotify({ clientId: "c1", rows: 1 });
    stopTrackedTimers();
    c.release();
    await h.idle();
    assert.equal(c.runs(), 1, "o kick pendente não roda depois do shutdown");
    kickLeadNotify({ clientId: "c1", rows: 1 });
    await h.idle();
    assert.equal(c.runs(), 1, "kick novo não roda depois do shutdown");
  } finally {
    h.reset();
  }
});
