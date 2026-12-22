/**
 * V3.16a: aviso de lead pela fila do WhatsApp, sem banco.
 *   cd backend && node --import tsx --test src/modules/notifications/leadNotify.outbox.test.ts
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const ln = await import("./leadNotify.js");
const lo = await import("./leadNotify.outbox.js");
const { prisma } = await import("../../services/db.js");
type DispatchDeps = import("./leadNotify.js").DispatchDeps;
type QueueLeadInput = import("./leadNotify.outbox.js").QueueLeadInput;

const ENV0 = process.env.LEAD_NOTIFY_OUTBOX_ENABLED;
afterEach(() => {
  if (ENV0 === undefined) delete process.env.LEAD_NOTIFY_OUTBOX_ENABLED;
  else process.env.LEAD_NOTIFY_OUTBOX_ENABLED = ENV0;
});

const CLIENT = { id: "c1", organizationId: "o1", name: "Cliente", tradeName: null, leadNotifyEnabled: true, leadNotifyWhatsapp: "5511999990001, 5511999990002", leadNotifyEmail: null };
const LEAD = {
  name: "Ana {nome} {a|b}", email: null, phone: "+5511988887777", createdTime: new Date("2026-12-15T13:00:00Z"),
  campaignName: null, adsetName: null, adName: null, formName: "Form", platform: "ig", isOrganic: false, fieldData: [],
};
const ORG = { whatsapp: { url: "https://evogo.invalid", token: "t" }, smtp: ln.parseSmtpSettings({}) };

test("chave nova desligada por padrão", () => {
  delete process.env.LEAD_NOTIFY_OUTBOX_ENABLED;
  assert.equal(ln.leadNotifyOutboxEnabled(), false);
  process.env.LEAD_NOTIFY_OUTBOX_ENABLED = "1";
  assert.equal(ln.leadNotifyOutboxEnabled(), true);
});

test("sendLeadNotification com outbox: nenhum envio direto, destinos e texto iguais ao do envio direto", async () => {
  const realFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (async () => { fetches++; return new Response("ok"); }) as typeof fetch;
  try {
    let got: { phones: string[]; text: string } | null = null;
    const r = await ln.sendLeadNotification(CLIENT, LEAD, {
      channels: { app: false, whatsapp: true, email: false }, fields: [], org: ORG, pace: async () => undefined,
      outbox: (phones, text) => { got = { phones, text }; },
    });
    assert.equal(fetches, 0);
    assert.deepEqual(r.whatsapp, { sent: 0, failed: 0, skipped: null, queued: 2 });
    const g = got as unknown as { phones: string[]; text: string };
    assert.deepEqual(g.phones, ["5511999990001", "5511999990002"]);
    assert.equal(g.text, ln.buildWhatsappText("Cliente", LEAD, []));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("sendLeadNotification com outbox respeita canal desligado e cliente sem número (nada na fila)", async () => {
  let calls = 0;
  const off = await ln.sendLeadNotification(CLIENT, LEAD, { channels: { app: false, whatsapp: false, email: false }, fields: [], org: ORG, outbox: () => { calls++; } });
  assert.equal(off.whatsapp.skipped, ln.SKIP.CHANNEL_OFF);
  const semNumero = await ln.sendLeadNotification({ ...CLIENT, leadNotifyWhatsapp: null }, LEAD, { channels: { app: false, whatsapp: true, email: false }, fields: [], org: ORG, outbox: () => { calls++; } });
  assert.equal(semNumero.whatsapp.skipped, ln.SKIP.NO_PHONE);
  assert.equal(calls, 0);
});

test("sourceId: 1º aviso = id do lead; reenvio = linha nova com o vínculo do lead", () => {
  assert.equal(lo.leadSourceId("123"), "123");
  const r = lo.leadSourceId("123", "abc");
  assert.notEqual(r, "123");
  assert.equal(lo.leadIdOfSource(r), "123");
  assert.equal(lo.leadIdOfSource("123"), "123");
});

test("validade: agora + 6 h, de dia ou de noite (LEAD_NOTIFY é sem janela no portão)", async () => {
  const dia = new Date("2026-12-15T15:00:00Z"); // 12h BRT
  assert.equal(lo.leadExpiresAt(dia).getTime() - dia.getTime(), 6 * 3600_000);
  const noite = new Date("2026-12-16T02:00:00Z"); // 23h BRT
  assert.equal(lo.leadExpiresAt(noite).getTime() - noite.getTime(), 6 * 3600_000);
  const gate = await import("../whatsapp/sendGate.js");
  assert.equal(gate.respectsSendingHours(lo.LEAD_NOTIFY_SOURCE), false);
  // portão às 23h: a linha do aviso não é segurada
  const v = gate.gateDecision({
    now: noite, expiresAt: lo.leadExpiresAt(noite), globalDisabled: false, clientPaused: false, gatewayReady: true,
    instance: { status: "CONNECTED" } as never, instanceKey: "k", optedOut: false, automatic: gate.respectsSendingHours(lo.LEAD_NOTIFY_SOURCE),
  });
  assert.equal(v.action, "SEND");
});

test("envio corrente: lido de notify_channels.whatsapp.sourceId", () => {
  assert.equal(lo.currentSourceId({ whatsapp: { sourceId: "L1#rX" } }), "L1#rX");
  assert.equal(lo.currentSourceId({ whatsapp: { status: "QUEUED" } }), null);
  assert.equal(lo.currentSourceId(null), null);
});

test("syncLeadNotify: linha de envio que não é o corrente não grava no lead", async () => {
  let writes = 0;
  const db = {
    whatsAppOutbox: { findMany: async () => [{ status: "SENT", statusReason: null }] },
    adsLead: {
      findUnique: async () => ({ notifyStatus: "QUEUED", notifiedAt: null, notifyError: null, notifyChannels: { whatsapp: { sourceId: "L1#rX" } } }),
      updateMany: async () => { writes++; return { count: 1 }; },
    },
  };
  assert.equal(await lo.syncLeadNotify(db, { clientId: "c1", sourceId: "L1" }), false);
  assert.equal(writes, 0);
  assert.equal(await lo.syncLeadNotify(db, { clientId: "c1", sourceId: "L1#rX" }), true);
  assert.equal(writes, 1);
});

test("varredura roda no ciclo do aviso também com a chave desligada", async () => {
  delete process.env.LEAD_NOTIFY_OUTBOX_ENABLED;
  let varreduras = 0;
  const h = ln._leadNotifierForTest(async () => ({ sent: 0, partial: 0, retry: 0, failed: 0, skipped: 0, held: 0, expired: 0 }), true, async () => { varreduras++; });
  try {
    ln.kickLeadNotify();
    await h.idle();
    assert.equal(varreduras, 1);
  } finally {
    h.reset();
  }
});

test("tela: QUEUED aparece como aviso em andamento (mesmo estado e texto de SENDING)", async () => {
  const { avisoDTO } = await import("../traffic/traffic.routes.js");
  const d = avisoDTO({ notifyStatus: "QUEUED", notifyError: null, notifyAttempts: 1, notifyNextAt: new Date() } as never);
  assert.deepEqual(d, { status: "SENDING", erro: null, tentativas: 1, proxima_em: null });
});

test("finalLeadOutcome: aberto = null; tudo enviado = SENT; parte = PARTIAL; nada = FAILED", () => {
  const ok = { status: "SENT", statusReason: null };
  const bad = { status: "FAILED", statusReason: "falhou 4 vezes: EvoGo 500" };
  assert.equal(lo.finalLeadOutcome([ok, { status: "RETRY", statusReason: null }], { emailStatus: null, note: null }), null);
  assert.equal(lo.finalLeadOutcome([], { emailStatus: null, note: null }), null);
  assert.deepEqual(lo.finalLeadOutcome([ok, ok], { emailStatus: "SKIPPED", note: null }), { status: "SENT", error: null });
  const p = lo.finalLeadOutcome([ok, bad], { emailStatus: null, note: null })!;
  assert.equal(p.status, "PARTIAL");
  assert.match(p.error!, /^WhatsApp falhou: falhou 4 vezes: EvoGo 500 \(1 de 2 destinos\)$/);
  const f = lo.finalLeadOutcome([bad], { emailStatus: "SKIPPED", note: null })!;
  assert.equal(f.status, "FAILED");
  // e-mail saiu na hora: WhatsApp todo falhou = PARTIAL (mesma regra de hoje)
  assert.equal(lo.finalLeadOutcome([bad], { emailStatus: "SENT", note: null })!.status, "PARTIAL");
  // e-mail falhou e WhatsApp falhou = FAILED, com as duas notas
  const ff = lo.finalLeadOutcome([bad], { emailStatus: "FAILED", note: "E-mail falhou: smtp" })!;
  assert.equal(ff.status, "FAILED");
  assert.equal(ff.error, "WhatsApp falhou: falhou 4 vezes: EvoGo 500 · E-mail falhou: smtp");
  // NOT_SENT pelo portão conta como não enviado
  assert.equal(lo.finalLeadOutcome([{ status: "NOT_SENT", statusReason: "não enviado: x" }], { emailStatus: null, note: null })!.status, "FAILED");
});

test("resolveOutboxChip: sem apontamento, chip mestre, chip de outro cliente ou de outra organização = null", async () => {
  const db = (setting: unknown, chip: unknown) => ({
    appSetting: { findUnique: async () => (setting === undefined ? null : { value: setting }) },
    whatsAppInstance: { findUnique: async () => chip },
  });
  assert.equal(await lo.resolveOutboxChip("o1", "c1", db(undefined, null)), null);
  assert.equal(await lo.resolveOutboxChip("o1", "c1", db({ instanceKey: "" }, null)), null);
  assert.equal(await lo.resolveOutboxChip("o1", "c1", db({ instanceKey: "k" }, null)), null);
  assert.equal(await lo.resolveOutboxChip("o1", "c1", db({ instanceKey: "k" }, { clientId: null, organizationId: "o1", channelAccount: { scope: "MASTER" } })), null);
  assert.equal(await lo.resolveOutboxChip("o1", "c1", db({ instanceKey: "k" }, { clientId: "c2", organizationId: "o1", channelAccount: null })), null);
  assert.equal(await lo.resolveOutboxChip("o1", "c1", db({ instanceKey: "k" }, { clientId: null, organizationId: "o2", channelAccount: null })), null);
  assert.equal(await lo.resolveOutboxChip("o1", "c1", db({ instanceKey: "k" }, { clientId: null, organizationId: "o1", channelAccount: { scope: "AGENCY_SHARED" } })), "k");
  assert.equal(await lo.resolveOutboxChip("o1", "c1", db({ instanceKey: " k " }, { clientId: "c1", organizationId: "o1", channelAccount: null })), "k");
  const quebra = { appSetting: { findUnique: async () => { throw new Error("db"); } }, whatsAppInstance: { findUnique: async () => null } };
  assert.equal(await lo.resolveOutboxChip("o1", "c1", quebra), null);
});

// ---------------------------------------------------------------------------
// Despachante com a chave ligada (banco falso mínimo)
// ---------------------------------------------------------------------------

function dispatchDeps(over: Partial<DispatchDeps> = {}) {
  const now = new Date("2026-12-15T15:00:00Z").getTime();
  const lead = {
    clientId: "c1", id: "L1", formId: "F1", name: "Ana", email: null, phone: "+5511988887777", createdTime: new Date(now - 60_000),
    campaignName: null, adsetName: null, adName: null, platform: "ig", isOrganic: false, fieldData: [],
    syncedAt: new Date(now - 30_000), notifyAttempts: 0, notifiedAt: null, notifyStatus: "PENDING", notifyNextAt: null as Date | null, routingState: "OWNED", routingReleasedAt: null,
  };
  const writes: Array<Record<string, unknown>> = [];
  const queued: QueueLeadInput[] = [];
  let directSends = 0;
  const deps: DispatchDeps = {
    db: {
      adsLead: {
        findMany: async () => [lead],
        updateMany: async (a: { data: Record<string, unknown> }) => { writes.push(a.data); if (a.data.notifyNextAt instanceof Date) lead.notifyNextAt = a.data.notifyNextAt; return { count: 1 }; },
      },
      client: { findMany: async () => [CLIENT] },
      adsLeadForm: { findMany: async () => [] },
      leadNotifyForm: { findMany: async () => [] },
    },
    send: async (c, l, o) => {
      if (o.outbox) return ln.sendLeadNotification(c, l, { ...o, channels: { ...o.channels, app: false } });
      directSends++;
      return { app: false, whatsapp: { sent: 2, failed: 0, skipped: null }, email: { sent: 0, failed: 0, skipped: ln.SKIP.NO_EMAIL } };
    },
    loadOrg: async () => ORG,
    questionKeys: async () => [],
    now: () => now,
    hold: async () => null,
    hours: () => false,
    outboxChip: async () => "chip-aviso",
    queueLead: async (i) => { queued.push(i); return true; },
    ...over,
  };
  return { deps, writes, queued, lead, direct: () => directSends, lease: () => lead.notifyNextAt };
}

test("chave desligada: despachante não consulta chip nem fila (caminho de hoje)", async () => {
  delete process.env.LEAD_NOTIFY_OUTBOX_ENABLED;
  let chips = 0;
  const t = dispatchDeps({ outboxChip: async () => { chips++; return "chip-aviso"; } });
  const s = await ln.runLeadNotifyOnce(t.deps);
  assert.equal(chips, 0);
  assert.equal(t.queued.length, 0);
  assert.equal(t.direct(), 1);
  assert.deepEqual(s, { sent: 1, partial: 0, retry: 0, failed: 0, skipped: 0, held: 0, expired: 0 });
});

test("chave ligada: lead vai para a fila com o aluguel do ciclo, destinos e texto de hoje", async () => {
  const t = dispatchDeps({ outboxOn: () => true });
  const s = await ln.runLeadNotifyOnce(t.deps);
  assert.equal(t.direct(), 0);
  assert.equal(s.queued, 1);
  assert.equal(s.sent, 0);
  assert.equal(t.queued.length, 1);
  const q = t.queued[0];
  assert.equal(q.sourceId, "L1");
  assert.equal(q.instanceKey, "chip-aviso");
  assert.deepEqual(q.phones, ["5511999990001", "5511999990002"]);
  assert.deepEqual(q.guard, { notifyNextAt: t.lease() });
  assert.equal(q.text, ln.buildWhatsappText("Cliente", { ...t.lead, formName: null, formQuestions: [] }, []));
  // só o claim foi escrito pelo despachante; o estado QUEUED é da transação da fila
  assert.equal(t.writes.length, 1);
  assert.equal(t.writes[0].notifyStatus, "SENDING");
});

test("chave ligada sem chip do aviso: segue o envio direto de hoje", async () => {
  const t = dispatchDeps({ outboxOn: () => true, outboxChip: async () => null });
  const s = await ln.runLeadNotifyOnce(t.deps);
  assert.equal(t.queued.length, 0);
  assert.equal(t.direct(), 1);
  assert.equal(s.sent, 1);
  assert.equal(s.queued, undefined);
});

test("chave ligada e aluguel perdido: nada gravado depois (outra réplica é dona)", async () => {
  const t = dispatchDeps({ outboxOn: () => true, queueLead: async () => false });
  const s = await ln.runLeadNotifyOnce(t.deps);
  assert.equal(s.queued, undefined);
  assert.equal(t.writes.length, 1);
});

test("chave ligada e erro ao gravar a fila: lead volta a RETRY como no erro de hoje", async () => {
  const t = dispatchDeps({ outboxOn: () => true, queueLead: async () => { throw new Error("db caiu"); } });
  const s = await ln.runLeadNotifyOnce(t.deps);
  assert.equal(s.retry, 1);
  assert.equal(t.writes.at(-1)!.notifyStatus, "RETRY");
});

test("QUEUED fica fora dos estados que o despachante pega", () => {
  assert.equal(ln.OPEN_STATUSES.includes("QUEUED"), false);
});

process.on("beforeExit", () => void prisma.$disconnect().catch(() => undefined));
