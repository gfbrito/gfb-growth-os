/**
 * V3.16b: ramos novos do despachante (masterOn, queueMaster, masterSent), sem banco e sem rede.
 *   cd backend && node --import tsx --test src/modules/notifications/leadNotifyMaster.dispatch.test.ts
 * Mesmo padrão de leadNotify.outbox.test.ts: o despachante vive em leadNotify.ts, que importa o prisma; o banco
 * aqui é um falso em memória e as variáveis têm valor de teste (npm test roda sem variáveis). Nenhuma consulta sai.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const ln = await import("./leadNotify.js");
type DispatchDeps = import("./leadNotify.js").DispatchDeps;
type NotifyResult = import("./leadNotify.js").NotifyResult;
type QueueMasterInput = import("./leadNotify.outbox.js").QueueMasterInput;
type QueueLeadInput = import("./leadNotify.outbox.js").QueueLeadInput;

const NOW = Date.UTC(2026, 11, 16, 15, 0, 0);
const P1 = "5511999990001";
const P2 = "5511999990002";
const CLIENT = { id: "c1", organizationId: "o1", name: "Cliente", tradeName: null, leadNotifyEnabled: true, leadNotifyWhatsapp: `${P1}, ${P2}`, leadNotifyEmail: "eq@exemplo.com" };

type Row = Record<string, unknown>;
function lead(extra: Row = {}): Row {
  return {
    clientId: "c1", id: "L1", formId: "F1", name: "Ana", email: null, phone: "+5511988887777", createdTime: new Date(NOW - 60_000),
    campaignName: null, adsetName: null, adName: null, platform: "ig", isOrganic: false, fieldData: [], syncedAt: new Date(NOW - 60_000),
    notifyAttempts: 0, notifyStatus: "PENDING", notifyNextAt: null, notifiedAt: null, notifyChannels: null, routingState: "OWNED", routingReleasedAt: null, ...extra,
  };
}

/** Banco falso: um lead; updateMany sempre acha a linha e grava os dados (o suficiente para estes ramos). */
function fakeDb(l: Row) {
  const updates: Row[] = [];
  return {
    updates,
    lead: l,
    db: {
      adsLead: {
        findMany: async () => [l],
        updateMany: async ({ data }: { data: Row }) => {
          updates.push(data);
          for (const [k, v] of Object.entries(data)) {
            if (v && typeof v === "object" && "increment" in (v as Row)) l[k] = (l[k] as number) + ((v as { increment: number }).increment);
            else l[k] = v;
          }
          return { count: 1 };
        },
      },
      client: { findMany: async () => [CLIENT] },
      adsLeadForm: { findMany: async () => [] },
      leadNotifyForm: { findMany: async () => [] },
    },
  };
}

interface SendCall { channels: Row; outbox: boolean; skipPhones?: string[] }
/** send falso: chama o outbox (se houver) com os destinos que sobram; senão "manda" direto com o resultado pedido. */
function fakeSend(direct: (phones: string[]) => { sent: number; failed: number }) {
  const calls: SendCall[] = [];
  const send = (async (_c: unknown, l: Parameters<typeof ln.sendLeadNotification>[1], opts: Parameters<typeof ln.sendLeadNotification>[2]) => {
    calls.push({ channels: opts.channels as unknown as Row, outbox: !!opts.outbox, skipPhones: opts.skipPhones });
    const skip = new Set(opts.skipPhones ?? []);
    const phones = [P1, P2].filter((p) => !skip.has(p));
    const r: NotifyResult = { app: false, whatsapp: { sent: 0, failed: 0, skipped: null }, email: { sent: 0, failed: 0, skipped: null } };
    if (!opts.channels.whatsapp) r.whatsapp.skipped = ln.SKIP.CHANNEL_OFF;
    else if (!phones.length) r.whatsapp.skipped = ln.SKIP.NO_PHONE;
    else if (opts.outbox) { opts.outbox(phones, "texto", ln.buildMasterParams("Cliente", l)); r.whatsapp.queued = phones.length; }
    else { const d = direct(phones); r.whatsapp.sent = d.sent; r.whatsapp.failed = d.failed; if (d.failed) r.whatsapp.error = "EvoGo 500"; }
    if (!opts.channels.email) r.email.skipped = ln.SKIP.CHANNEL_OFF;
    else r.email.sent = 1;
    return r;
  }) as unknown as DispatchDeps["send"];
  return { calls, send };
}

function deps(f: ReturnType<typeof fakeDb>, s: ReturnType<typeof fakeSend>, extra: Partial<DispatchDeps> = {}): DispatchDeps {
  return {
    db: f.db as never, send: s.send, loadOrg: async () => ({ whatsapp: { url: "https://evogo.invalid", token: "t" }, smtp: ln.parseSmtpSettings({}) }),
    questionKeys: async () => [], now: () => NOW, hold: async () => null, hours: () => false, outboxOn: () => true, ...extra,
  };
}

test("masterOn desligado: queueMaster nunca é chamado (caminho de hoje)", async () => {
  const f = fakeDb(lead());
  const s = fakeSend((p) => ({ sent: p.length, failed: 0 }));
  let qm = 0;
  const st = await ln.runLeadNotifyOnce(deps(f, s, { masterOn: () => false, outboxChip: async () => null, queueMaster: async () => { qm++; return { ok: true }; } }));
  assert.equal(qm, 0);
  assert.equal(st.sent, 1);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].outbox, false);
});

test("masterOn: aviso vai para queueMaster com os 7 parâmetros, sem chip e sem envio direto", async () => {
  const f = fakeDb(lead());
  const s = fakeSend(() => { throw new Error("não deveria mandar direto"); });
  const got: QueueMasterInput[] = [];
  let ql = 0;
  const st = await ln.runLeadNotifyOnce(deps(f, s, {
    masterOn: () => true, outboxChip: async () => "chip-1",
    queueMaster: async (i) => { got.push(i); return { ok: true }; },
    queueLead: async () => { ql++; return true; },
  }));
  assert.equal(st.queued, 1);
  assert.equal(ql, 0);
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].phones, [P1, P2]);
  assert.equal(got[0].sourceId, "L1");
  assert.equal(got[0].organizationId, "o1");
  assert.equal(got[0].params.leadName, "Ana");
  assert.equal(s.calls.length, 1);
});

test("mestre recusa antes da fila com chip: mesmo ciclo pela fila V3.16a (sourceId do lead)", async () => {
  const f = fakeDb(lead());
  const s = fakeSend(() => { throw new Error("não deveria mandar direto"); });
  const ql: QueueLeadInput[] = [];
  await ln.runLeadNotifyOnce(deps(f, s, {
    masterOn: () => true, outboxChip: async () => "chip-1",
    queueMaster: async () => ({ ok: false, motivo: "modelo não aprovado na Meta (PENDING)" }),
    queueLead: async (i) => { ql.push(i); return true; },
  }));
  assert.equal(ql.length, 1);
  assert.equal(ql[0].sourceId, "L1");
  assert.equal(ql[0].instanceKey, "chip-1");
  assert.equal(ql[0].fallback, undefined);
});

test("mestre recusa antes da fila sem chip: WhatsApp direto só (sem e-mail de novo)", async () => {
  const f = fakeDb(lead());
  const s = fakeSend((p) => ({ sent: p.length, failed: 0 }));
  const st = await ln.runLeadNotifyOnce(deps(f, s, {
    masterOn: () => true, outboxChip: async () => null, queueMaster: async () => ({ ok: false, motivo: "nenhum número mestre ativo na organização" }),
  }));
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.calls[1].channels, { app: false, whatsapp: true, email: false });
  assert.equal(st.sent, 1);
});

test("lead que não é mais do ciclo (lost): nada mais acontece", async () => {
  const f = fakeDb(lead());
  const s = fakeSend(() => { throw new Error("não"); });
  let ql = 0;
  await ln.runLeadNotifyOnce(deps(f, s, {
    masterOn: () => true, outboxChip: async () => "chip-1",
    queueMaster: async () => ({ ok: false, motivo: "lead não é mais deste ciclo", lost: true }), queueLead: async () => { ql++; return true; },
  }));
  assert.equal(ql, 0);
  assert.equal(s.calls.length, 1);
});

const RESERVA = { email: { status: "SENT" }, whatsapp: { via: "mestre", reserva: true, status: "RESERVA", sourceId: "L1" } };

test("reserva sem chip: só WhatsApp, pula o que o mestre entregou e conta no resultado (mestre A ok, B falhou = PARTIAL)", async () => {
  const f = fakeDb(lead({ notifyStatus: "RETRY", notifyAttempts: 1, notifyChannels: RESERVA }));
  const s = fakeSend((p) => ({ sent: 0, failed: p.length }));
  let qm = 0;
  const st = await ln.runLeadNotifyOnce(deps(f, s, {
    masterOn: () => true, outboxChip: async () => null, masterSent: async () => [P1], queueMaster: async () => { qm++; return { ok: true }; },
  }));
  assert.equal(qm, 0, "reserva nunca volta ao mestre");
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.calls[0].skipPhones, [P1]);
  assert.equal(s.calls[0].channels.email, false);
  assert.equal(s.calls[0].channels.app, false);
  assert.equal(st.partial, 1);
  assert.equal(st.failed + st.retry, 0);
  assert.equal(f.lead.notifyStatus, "PARTIAL");
});

test("reserva com a chave do mestre desligada depois: continua reserva (não repete e-mail)", async () => {
  const f = fakeDb(lead({ notifyStatus: "RETRY", notifyAttempts: 1, notifyChannels: RESERVA }));
  const s = fakeSend((p) => ({ sent: p.length, failed: 0 }));
  await ln.runLeadNotifyOnce(deps(f, s, { masterOn: () => false, outboxChip: async () => null, masterSent: async () => [] }));
  assert.equal(s.calls[0].channels.email, false);
  assert.equal(f.lead.notifyStatus, "SENT");
});

test("reserva com chip: linha da reserva com sourceId <lead>#rmestre e e-mail do 1º envio", async () => {
  const f = fakeDb(lead({ notifyStatus: "RETRY", notifyAttempts: 1, notifyChannels: RESERVA }));
  const s = fakeSend(() => { throw new Error("não"); });
  const ql: QueueLeadInput[] = [];
  await ln.runLeadNotifyOnce(deps(f, s, { masterOn: () => true, outboxChip: async () => "chip-1", masterSent: async () => [P1], queueLead: async (i) => { ql.push(i); return true; } }));
  assert.equal(ql.length, 1);
  assert.equal(ql[0].sourceId, "L1#rmestre");
  assert.deepEqual(ql[0].phones, [P2]);
  assert.equal(ql[0].fallback, true);
  assert.equal(ql[0].email.sent, 1);
});

test("reserva com notifyAttempts >= MAX_ATTEMPTS: a reserva sai (não vira 'Envio interrompido')", async () => {
  const f = fakeDb(lead({ notifyStatus: "RETRY", notifyAttempts: ln.MAX_ATTEMPTS, notifyChannels: RESERVA }));
  const s = fakeSend((p) => ({ sent: p.length, failed: 0 }));
  await ln.runLeadNotifyOnce(deps(f, s, { masterOn: () => true, outboxChip: async () => null, masterSent: async () => [] }));
  assert.equal(s.calls.length, 1);
  assert.equal(f.lead.notifyStatus, "SENT");
  // sem reserva, o mesmo número de tentativas encerra como hoje
  const g = fakeDb(lead({ notifyStatus: "RETRY", notifyAttempts: ln.MAX_ATTEMPTS }));
  const s2 = fakeSend(() => ({ sent: 2, failed: 0 }));
  await ln.runLeadNotifyOnce(deps(g, s2, { masterOn: () => true, outboxChip: async () => null }));
  assert.equal(s2.calls.length, 0);
  assert.equal(g.lead.notifyStatus, "FAILED");
});

test("reserva de lead com mais de 6 h na fila: não é descartada por idade", async () => {
  const old = new Date(NOW - 8 * 3600_000);
  const f = fakeDb(lead({ notifyStatus: "RETRY", notifyAttempts: 1, notifyChannels: RESERVA, createdTime: old, syncedAt: old }));
  const s = fakeSend((p) => ({ sent: p.length, failed: 0 }));
  const st = await ln.runLeadNotifyOnce(deps(f, s, { masterOn: () => true, outboxChip: async () => null, masterSent: async () => [] }));
  assert.equal(st.skipped, 0);
  assert.equal(f.lead.notifyStatus, "SENT");
  // sem reserva, a regra de hoje descarta
  const g = fakeDb(lead({ createdTime: old, syncedAt: old }));
  const st2 = await ln.runLeadNotifyOnce(deps(g, fakeSend(() => ({ sent: 2, failed: 0 })), { masterOn: () => true, outboxChip: async () => null }));
  assert.equal(st2.skipped, 1);
});

test("reserva com mais de 24 h (freio do cliente segurou por dias): SKIPPED com o motivo de idade, sem envio", async () => {
  const old = new Date(NOW - 25 * 3600_000);
  const f = fakeDb(lead({ notifyStatus: "RETRY", notifyAttempts: 1, notifyChannels: RESERVA, createdTime: old, syncedAt: old }));
  const s = fakeSend((p) => ({ sent: p.length, failed: 0 }));
  const st = await ln.runLeadNotifyOnce(deps(f, s, { masterOn: () => true, outboxChip: async () => null, masterSent: async () => [] }));
  assert.equal(s.calls.length, 0);
  assert.equal(st.skipped, 1);
  assert.equal(st.expired, 1);
  assert.equal(f.lead.notifyStatus, "SKIPPED");
  assert.match(String(f.lead.notifyError), /^Não avisado: ficou 25 h na fila sem envio$/);
  assert.equal(ln.RESERVA_MAX_AGE_MS, 24 * 3600_000);
});
