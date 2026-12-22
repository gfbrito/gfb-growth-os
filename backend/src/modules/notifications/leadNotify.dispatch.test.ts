/**
 * Despachante do aviso de novo lead com mocks (sem banco, sem rede).
 *   cd backend && node --import tsx --test src/modules/notifications/leadNotify.dispatch.test.ts
 *
 * O banco é um falso em memória que entende só os filtros que o despachante usa
 * (igualdade, null, { in }, { lte }, OR, { increment }).
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const ln = await import("./leadNotify.js");
const { prisma } = await import("../../services/db.js");
const { enqueueResend, resendPending } = await import("./leadNotify.resend.js");
const nodemailer = (await import("nodemailer")).default;
const { runLeadNotifyOnce, sendLeadNotification, LEASE_MS, MAX_ATTEMPTS, BATCH, SKIP } = ln;
type NotifyResult = import("./leadNotify.js").NotifyResult;
type DispatchDeps = import("./leadNotify.js").DispatchDeps;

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
      const c = cond as { in?: unknown[]; lte?: Date };
      if (c.in && !c.in.includes(v)) return false;
      if (c.lte && !(v instanceof Date && v.getTime() <= c.lte.getTime())) return false;
    } else if (v !== cond) return false;
  }
  return true;
}

/** orderBy do Prisma só com datas asc ({ campo: "asc" } ou { campo: { sort: "asc", nulls: "first" } }). */
function byOrder(order: Row[]) {
  const t = (v: unknown) => (v instanceof Date ? v.getTime() : -Infinity);
  return (x: Row, y: Row) => {
    for (const o of order) {
      const k = Object.keys(o)[0];
      const d = t(x[k]) - t(y[k]);
      if (d) return d;
    }
    return 0;
  };
}

function fakeDb(leads: Row[], clients: Row[] = [CLIENT]) {
  const calls: string[] = [];
  const db = {
    adsLead: {
      findMany: async (a: { where: Row; take: number; orderBy: Row | Row[] }) => {
        calls.push("adsLead.findMany");
        return leads
          .filter((l) => matches(l, a.where))
          .sort(byOrder([a.orderBy].flat()))
          .slice(0, a.take)
          .map((l) => ({ ...l }));
      },
      updateMany: async (a: { where: Row; data: Row }) => {
        calls.push(`adsLead.updateMany:${String(a.data.notifyStatus)}`);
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
    client: { findMany: async () => clients },
    adsLeadForm: { findMany: async () => [{ clientId: "c1", id: "f1", name: "Formulário" }] },
    leadNotifyForm: { findMany: async () => [] },
  };
  return { db, calls };
}

const CLIENT = { id: "c1", organizationId: "o1", name: "Cliente", tradeName: null, leadNotifyEnabled: true, leadNotifyWhatsapp: "64999998888", leadNotifyEmail: null };

function lead(id: string, now: number, o: Row = {}): Row {
  return {
    clientId: "c1", id, formId: "f1", name: `Lead ${id}`, email: null, phone: "+5564996246234", createdTime: new Date(now - 60_000),
    campaignName: null, adsetName: null, adName: null, platform: "ig", isOrganic: false, fieldData: [],
    syncedAt: new Date(now - 30_000), notifiedAt: null, notifyStatus: "PENDING", notifyAttempts: 0, notifyNextAt: null, notifyError: null,
    routingState: "OWNED", routingReleasedAt: null, ...o,
  };
}

const ok = (): NotifyResult => ({ app: true, whatsapp: { sent: 1, failed: 0, skipped: null }, email: { sent: 0, failed: 0, skipped: SKIP.NO_EMAIL } });
const evo500 = (): NotifyResult => ({ app: true, whatsapp: { sent: 0, failed: 1, skipped: null, error: "EvoGo 500: erro" }, email: { sent: 0, failed: 0, skipped: SKIP.NO_EMAIL } });

function deps(db: DispatchDeps["db"], clock: { t: number }, send: (...a: Parameters<DispatchDeps["send"]>) => Promise<NotifyResult>, extra: Partial<DispatchDeps> = {}): DispatchDeps {
  return {
    db,
    send: send as DispatchDeps["send"],
    loadOrg: async () => ({ whatsapp: { url: "http://evo", token: "t" }, smtp: { host: "", port: 587, secure: false, user: "", pass: "", from: "" } }),
    questionKeys: async () => [],
    now: () => clock.t,
    ...extra,
  };
}

test("EvoGo 500: lead não é marcado, attempts=1, volta no ciclo depois de 1 min e então é marcado", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t)];
  const { db } = fakeDb(leads);
  const sent: Array<{ app: boolean }> = [];
  let fail = true;
  const send = async (_c: unknown, _l: unknown, o: { channels: { app: boolean } }) => (sent.push({ app: o.channels.app }), fail ? evo500() : ok());

  const s1 = await runLeadNotifyOnce(deps(db, clock, send as never));
  assert.deepEqual(s1, { sent: 0, partial: 0, retry: 1, failed: 0, skipped: 0, held: 0, expired: 0 });
  assert.equal(leads[0].notifiedAt, null);
  assert.equal(leads[0].notifyAttempts, 1);
  assert.equal(leads[0].notifyStatus, "RETRY");
  assert.equal(leads[0].notifyError, "WhatsApp falhou: EvoGo 500: erro");
  assert.equal((leads[0].notifyNextAt as Date).getTime(), clock.t + 60_000);

  // 30 s depois: ainda não venceu → não envia
  clock.t += 30_000;
  await runLeadNotifyOnce(deps(db, clock, send as never));
  assert.equal(sent.length, 1);

  // depois de 1 min: reenvia, agora com sucesso; o aviso no painel não se repete
  clock.t += 31_000;
  fail = false;
  const s3 = await runLeadNotifyOnce(deps(db, clock, send as never));
  assert.equal(s3.sent, 1);
  assert.deepEqual(sent.map((x) => x.app), [true, false]);
  assert.equal(leads[0].notifyStatus, "SENT");
  assert.equal(leads[0].notifyAttempts, 2);
  assert.equal((leads[0].notifiedAt as unknown as Date).getTime(), clock.t);
  assert.equal(leads[0].notifyNextAt, null);

  // tratado: não volta mais
  clock.t += 3600_000;
  await runLeadNotifyOnce(deps(db, clock, send as never));
  assert.equal(sent.length, 2);
});

test("sucesso: notified_at e SENT na primeira passada", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t)];
  const { db } = fakeDb(leads);
  await runLeadNotifyOnce(deps(db, clock, async () => ok()));
  assert.equal(leads[0].notifyStatus, "SENT");
  assert.equal(leads[0].notifyAttempts, 1);
  assert.ok(leads[0].notifiedAt instanceof Date);
  assert.equal(leads[0].notifyError, null); // cliente sem e-mail é escolha, não ressalva
});

test("4 falhas seguidas: FAILED, sai da fila sem notified_at (fica para o reenvio manual)", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t)];
  const { db } = fakeDb(leads);
  let n = 0;
  const send = async () => (n++, evo500());
  for (let i = 0; i < 10; i++) {
    await runLeadNotifyOnce(deps(db, clock, send));
    clock.t += 16 * 60_000;
  }
  assert.equal(n, MAX_ATTEMPTS);
  assert.equal(leads[0].notifyStatus, "FAILED");
  assert.equal(leads[0].notifiedAt, null);
  assert.equal(leads[0].notifyNextAt, null);
  assert.match(String(leads[0].notifyError), /^WhatsApp falhou: EvoGo 500/);
});

test("erro antes do envio (configuração da organização) não perde o lead", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t)];
  const { db } = fakeDb(leads);
  let called = false;
  await runLeadNotifyOnce(deps(db, clock, async () => ((called = true), ok()), { loadOrg: async () => { throw new Error("banco caiu"); } }));
  assert.equal(called, false);
  assert.equal(leads[0].notifyStatus, "RETRY");
  assert.equal(leads[0].notifiedAt, null);
  assert.equal(leads[0].notifyError, "Erro interno: banco caiu");
});

test("reinício no meio do envio: o aluguel vence e o lead volta", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  // ficou SENDING com aluguel até agora + 5 min (o processo morreu antes de gravar o resultado)
  const leads = [lead("L1", clock.t, { notifyStatus: "SENDING", notifyAttempts: 1, notifyNextAt: new Date(clock.t + 5 * 60_000) })];
  const { db } = fakeDb(leads);
  let n = 0;
  const send = async () => (n++, ok());
  await runLeadNotifyOnce(deps(db, clock, send));
  assert.equal(n, 0);
  clock.t += 5 * 60_000;
  await runLeadNotifyOnce(deps(db, clock, send));
  assert.equal(n, 1);
  assert.equal(leads[0].notifyStatus, "SENT");
  assert.equal(leads[0].notifyAttempts, 2);
});

test("aluguel: outra réplica já pegou (count 0) → não envia", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t)];
  const { db } = fakeDb(leads);
  const real = db.adsLead.findMany;
  // a outra réplica aluga entre a leitura e a reserva
  db.adsLead.findMany = async (a) => {
    const r = await real(a);
    Object.assign(leads[0], { notifyStatus: "SENDING", notifyAttempts: 1, notifyNextAt: new Date(clock.t + LEASE_MS) });
    return r;
  };
  let n = 0;
  await runLeadNotifyOnce(deps(db, clock, async () => (n++, ok())));
  assert.equal(n, 0);
  assert.equal(leads[0].notifyStatus, "SENDING");
});

test("pulados: aviso desligado (sem motivo) e lead histórico (com motivo), sem envio", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [
    lead("OLD", clock.t, { createdTime: new Date(clock.t - 30 * 86400_000), syncedAt: new Date(clock.t) }),
    lead("LATE", clock.t, { createdTime: new Date(clock.t - 8 * 3600_000), syncedAt: new Date(clock.t - 60_000) }),
  ];
  const { db } = fakeDb(leads);
  const got: string[] = [];
  await runLeadNotifyOnce(deps(db, clock, async (_c, l) => (got.push(String(l.name)), ok())));
  assert.deepEqual(got, ["Lead LATE"]); // sync atrasou 8 h, mas o lead acabou de chegar → avisa
  assert.equal(leads[0].notifyStatus, "SKIPPED");
  assert.match(String(leads[0].notifyError), /lead antigo/);
  assert.ok(leads[0].notifiedAt instanceof Date);

  const off = [lead("X", clock.t)];
  const f = fakeDb(off, [{ ...CLIENT, leadNotifyEnabled: false }]);
  await runLeadNotifyOnce(deps(f.db, clock, async () => assert.fail("não deveria enviar")));
  assert.equal(off[0].notifyStatus, "SKIPPED");
  assert.equal(off[0].notifyError, null);
});

test("lote por ciclo limitado a BATCH", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = Array.from({ length: BATCH + 5 }, (_, i) => lead(`L${i}`, clock.t));
  const { db } = fakeDb(leads);
  let n = 0;
  await runLeadNotifyOnce(deps(db, clock, async () => (n++, ok())));
  assert.equal(n, BATCH);
  await runLeadNotifyOnce(deps(db, clock, async () => (n++, ok())));
  assert.equal(n, BATCH + 5);
});

test("sendLeadNotification passa pelo portão antes de cada número do WhatsApp", async () => {
  const realFetch = globalThis.fetch;
  const order: string[] = [];
  globalThis.fetch = (async (url: string) => (order.push(`fetch ${url}`), new Response("falhou", { status: 500 }))) as typeof fetch;
  try {
    const r = await sendLeadNotification(
      { ...CLIENT, leadNotifyWhatsapp: "64999998888, 64988887777" },
      lead("L1", Date.now()) as never,
      {
        channels: { app: false, whatsapp: true, email: false },
        fields: [],
        org: { whatsapp: { url: "http://evo", token: "t" }, smtp: { host: "", port: 587, secure: false, user: "", pass: "", from: "" } },
        pace: async () => void order.push("pace"),
      }
    );
    assert.deepEqual(order, ["pace", "fetch http://evo/send/text", "pace", "fetch http://evo/send/text"]);
    assert.equal(r.whatsapp.failed, 2);
    assert.match(String(r.whatsapp.error), /^EvoGo 500: falhou/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("V4-2a: prova perdida entre um canal e o seguinte: o 2º número e o e-mail não saem (revoked)", async () => {
  const realFetch = globalThis.fetch;
  const order: string[] = [];
  globalThis.fetch = (async (url: string) => (order.push(`fetch ${url}`), new Response("{}", { status: 200 }))) as typeof fetch;
  let checks = 0;
  try {
    const r = await sendLeadNotification(
      { ...CLIENT, leadNotifyWhatsapp: "64999998888, 64988887777", leadNotifyEmail: "dono@exemplo.com" },
      lead("L1", Date.now()) as never,
      {
        channels: { app: false, whatsapp: true, email: true },
        fields: [],
        org: { whatsapp: { url: "http://evo", token: "t" }, smtp: { host: "127.0.0.1", port: 1, secure: false, user: "u", pass: "p", from: "x@exemplo.com" } },
        pace: async () => void order.push("pace"),
        // a retenção confirma depois do 1º número (conferências: antes do WhatsApp; antes do 1º número; dentro do
        // envio, logo antes do POST)
        authorize: async () => checks++ < 3,
      } as never
    );
    assert.deepEqual(order, ["pace", "fetch http://evo/send/text", "pace"], "saiu canal depois da retenção");
    assert.equal(r.whatsapp.sent, 1);
    assert.equal(r.email.sent + r.email.failed, 0, "o e-mail da cópia bloqueada foi tentado");
    assert.equal((r as { revoked?: boolean }).revoked, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------------------------------------------------------------------------
// Web Push do lead (deps.push)
// ---------------------------------------------------------------------------

test("push: 1x por lead (só na 1ª tentativa), com cliente e formulário", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t)];
  const { db } = fakeDb(leads);
  const pushes: Array<Record<string, unknown>> = [];
  const push = async (p: Record<string, unknown>) => void pushes.push(p);
  let fail = true;
  const send = async () => (fail ? evo500() : ok());
  await runLeadNotifyOnce(deps(db, clock, send as never, { push: push as never }));
  clock.t += 61_000;
  fail = false;
  await runLeadNotifyOnce(deps(db, clock, send as never, { push: push as never }));
  assert.equal(leads[0].notifyStatus, "SENT");
  assert.equal(pushes.length, 1);
  const { authorize, ...rest } = pushes[0];
  assert.deepEqual(rest, { clientId: "c1", organizationId: "o1", clientName: "Cliente", leadId: "L1", leadName: "Lead L1", formName: "Formulário" });
  assert.equal(typeof authorize, "function");
});

test("V6-6: o push leva a conferência do dono; lead que perdeu a prova depois do disparo recusa (também com o aviso do cliente desligado)", async () => {
  for (const enabled of [true, false]) {
    const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
    const leads = [lead("L1", clock.t, { routingVersion: 7n })];
    const { db } = fakeDb(leads, [{ ...CLIENT, leadNotifyEnabled: enabled }]);
    const pushes: Array<{ authorize?: () => Promise<boolean> }> = [];
    await runLeadNotifyOnce(deps(db, clock, ok as never, { push: (async (p: { authorize?: () => Promise<boolean> }) => void pushes.push(p)) as never }));
    assert.equal(pushes.length, 1, `enabled=${enabled}`);
    assert.equal(typeof pushes[0].authorize, "function", `enabled=${enabled}: sem conferência no push`);
    assert.equal(await pushes[0].authorize!(), true);
    // O roteamento retém o lead (ou muda a versão) depois do disparo: a conferência recusa
    leads[0].routingState = null;
    assert.equal(await pushes[0].authorize!(), false);
    leads[0].routingState = "OWNED";
    leads[0].routingVersion = 8n;
    assert.equal(await pushes[0].authorize!(), false);
  }
});

test("push: sai mesmo com o aviso do cliente desligado; lead antigo e formulário desativado não", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const off = { ...CLIENT, leadNotifyEnabled: false };
  const leads = [
    lead("NOVO", clock.t),
    lead("VELHO", clock.t, { createdTime: new Date(clock.t - 72 * 3600_000), syncedAt: new Date(clock.t - 60_000) }),
    lead("FILA", clock.t, { syncedAt: new Date(clock.t - 7 * 3600_000) }),
  ];
  const { db } = fakeDb(leads, [off]);
  const pushes: string[] = [];
  const push = async (p: { leadId: string }) => void pushes.push(p.leadId);
  let sends = 0;
  const s = await runLeadNotifyOnce(deps(db, clock, (async () => (sends++, ok())) as never, { push: push as never }));
  assert.equal(sends, 0);
  assert.equal(s.skipped, 3);
  assert.deepEqual(pushes, ["NOVO"]);
  assert.ok(leads.every((l) => l.notifyStatus === "SKIPPED"));

  // Formulário desativado: nem aviso nem push
  const leads2 = [lead("F", clock.t)];
  const f = fakeDb(leads2, [off]);
  f.db.leadNotifyForm.findMany = async () => [{ clientId: "c1", formId: "f1", enabled: false, channels: {}, fields: [] }] as never;
  const pushes2: string[] = [];
  await runLeadNotifyOnce(deps(f.db, clock, ok as never, { push: (async (p: { leadId: string }) => void pushes2.push(p.leadId)) as never }));
  assert.deepEqual(pushes2, []);
});

test("push: falha no push não atrapalha o aviso nem a marcação", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t)];
  const { db } = fakeDb(leads);
  const s = await runLeadNotifyOnce(deps(db, clock, ok as never, { push: (async () => { throw new Error("push fora"); }) as never }));
  assert.equal(s.sent, 1);
  assert.equal(leads[0].notifyStatus, "SENT");
});

// ---------------------------------------------------------------------------
// Freio (DIRECT_SEND_BRAKE_ENABLED=1): lead inteiro segurado
// ---------------------------------------------------------------------------

const ENV_KEYS = ["DIRECT_SEND_BRAKE_ENABLED", "WHATSAPP_SENDS_DISABLED"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const restores: Array<() => void> = [];
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  while (restores.length) restores.pop()!();
});

function patch<T extends object, K extends keyof T>(obj: T, key: K, fn: T[K]) {
  const real = obj[key];
  obj[key] = fn;
  restores.push(() => void (obj[key] = real));
}

const W = { url: "http://evo", token: "t" };
const SMTP = { host: "smtp.teste", port: 587, secure: false, user: "", pass: "", from: "aviso@gfb.teste" };
const BRAKED = { ...CLIENT, leadNotifyWhatsapp: "64999998888, 64988887777", leadNotifyEmail: "dono@cliente.teste" };

// getMailer guarda o transporte entre testes: o e-mail vai sempre para os contadores do teste atual
let mailSink: string[] = [];
nodemailer.createTransport = (() => ({ sendMail: async (m: { to: string }) => void mailSink.push(m.to) })) as never;

/** fetch, e-mail, painel e chaves falsos; devolve os contadores. */
function fakeChannels(paused = false, client: Row = BRAKED) {
  const out = { fetch: [] as string[], mails: [] as string[], panel: 0 };
  mailSink = out.mails;
  patch(globalThis, "fetch", (async (url: string) => (out.fetch.push(String(url)), new Response("{}", { status: 200 }))) as typeof fetch);
  const p = prisma as unknown as Record<string, Record<string, unknown>>;
  patch(p.operationalNotification, "create", async () => void out.panel++);
  patch(p.appSetting, "findMany", async (a: { where: { key: { in: string[] } } }) => (a.where.key.in.includes(ln.WA_KEY) ? [{ key: ln.WA_KEY, value: W }, { key: ln.SMTP_KEY, value: SMTP }] : []));
  patch(p.client, "findUnique", async () => ({ ...client, whatsappSendsPausedAt: paused ? new Date() : null }));
  return out;
}

function brakedDeps(db: DispatchDeps["db"], clock: { t: number }, pushes: string[]): DispatchDeps {
  return {
    ...deps(db, clock, (c, l, o) => sendLeadNotification(c, l, { ...o, pace: async () => {} })),
    loadOrg: async () => ({ whatsapp: W, smtp: SMTP }),
    push: async (p) => void pushes.push(p.leadId),
  };
}

test("freio ligado 30 min: nada sai, tentativa não soma, 1 push; freio desligado no minuto 31: uma vez por destino", async () => {
  process.env.DIRECT_SEND_BRAKE_ENABLED = "1";
  process.env.WHATSAPP_SENDS_DISABLED = "1";
  const out = fakeChannels();
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t)];
  const { db } = fakeDb(leads, [BRAKED]);
  const pushes: string[] = [];

  let held = 0;
  for (let i = 0; i < 30; i++) {
    held += (await runLeadNotifyOnce(brakedDeps(db, clock, pushes))).held ?? 0;
    clock.t += 60_000;
  }
  assert.equal(leads[0].notifyAttempts, 0);
  assert.equal(pushes.length, 1);
  assert.deepEqual(out.fetch, []);
  assert.deepEqual(out.mails, []);
  assert.equal(out.panel, 0);
  assert.equal(held, 30);
  assert.equal(leads[0].notifiedAt, null);
  assert.equal(leads[0].notifyStatus, "RETRY");
  assert.equal(leads[0].notifyError, "segurado pelo freio");
  assert.equal((leads[0].notifyNextAt as Date).getTime(), clock.t);

  delete process.env.WHATSAPP_SENDS_DISABLED;
  const s = await runLeadNotifyOnce(brakedDeps(db, clock, pushes));
  assert.equal(s.sent, 1);
  assert.deepEqual(out.fetch, ["http://evo/send/text", "http://evo/send/text"]);
  assert.deepEqual(out.mails, ["dono@cliente.teste"]);
  assert.equal(out.panel, 1);
  assert.equal(pushes.length, 1);
  assert.equal(leads[0].notifyStatus, "SENT");
  assert.equal(leads[0].notifyAttempts, 1);

  clock.t += 60_000;
  await runLeadNotifyOnce(brakedDeps(db, clock, pushes));
  assert.equal(out.fetch.length, 2);
  assert.equal(out.mails.length, 1);
});

test("freio ligado: lead segurado por mais de 6 h desde o sync é descartado", async () => {
  process.env.DIRECT_SEND_BRAKE_ENABLED = "1";
  process.env.WHATSAPP_SENDS_DISABLED = "1";
  const out = fakeChannels();
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t, { syncedAt: new Date(clock.t - ln.MAX_AGE_MS + 60_000) })];
  const { db } = fakeDb(leads, [BRAKED]);
  const pushes: string[] = [];
  await runLeadNotifyOnce(brakedDeps(db, clock, pushes));
  assert.equal(leads[0].notifyStatus, "RETRY");
  clock.t += 61_000;
  const s = await runLeadNotifyOnce(brakedDeps(db, clock, pushes));
  assert.equal(s.skipped, 1);
  assert.equal(leads[0].notifyStatus, "SKIPPED");
  assert.match(String(leads[0].notifyError), /na fila sem envio/);
  assert.deepEqual(out.fetch, []);
  assert.deepEqual(out.mails, []);
  assert.equal(leads[0].notifyAttempts, 0);
});

test("chave desligada e freio ligado: o ciclo manda como hoje", async () => {
  delete process.env.DIRECT_SEND_BRAKE_ENABLED;
  process.env.WHATSAPP_SENDS_DISABLED = "1";
  const out = fakeChannels(true);
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t)];
  const { db } = fakeDb(leads, [BRAKED]);
  const s = await runLeadNotifyOnce(brakedDeps(db, clock, []));
  assert.equal(s.sent, 1);
  assert.equal(out.fetch.length, 2);
  assert.deepEqual(out.mails, ["dono@cliente.teste"]);
  assert.equal(leads[0].notifyStatus, "SENT");
  assert.equal(leads[0].notifyAttempts, 1);
});

test("reenvio manual com cliente pausado e chave ligada: nenhum fetch para a EvoGo", async () => {
  process.env.DIRECT_SEND_BRAKE_ENABLED = "1";
  // Este teste é do freio; o roteamento do reenvio tem teste próprio (sem página nem anúncio a linha cairia em quarentena)
  process.env.LEAD_OWNER_GUARD_DISABLED = "1";
  restores.push(() => delete process.env.LEAD_OWNER_GUARD_DISABLED);
  delete process.env.WHATSAPP_SENDS_DISABLED;
  // um número só: o portão real (waPace) espera 3 s entre números
  const out = fakeChannels(true, { ...BRAKED, leadNotifyWhatsapp: "64999998888" });
  const clock = { t: Date.now() };
  const row = lead("L1", clock.t);
  const writes: Array<Record<string, unknown>> = [];
  const p = prisma as unknown as Record<string, Record<string, unknown>>;
  patch(p.adsLead, "findUnique", async () => row);
  patch(p.adsLead, "updateMany", async (a: { data: Record<string, unknown> }) => (writes.push(a.data), { count: 1 }));
  patch(p.adsLeadForm, "findUnique", async () => ({ name: "Formulário" }));
  patch(p.leadNotifyForm, "findUnique", async () => null);
  patch(prisma as unknown as Record<string, unknown>, "$queryRaw", (async () => []) as unknown);

  enqueueResend("c1", ["L1"]);
  for (let i = 0; i < 200 && (resendPending("c1") || writes.length < 2); i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(out.fetch, []);
  assert.deepEqual(out.mails, ["dono@cliente.teste"]);
  assert.equal(writes.length, 2);
  assert.match(String(writes[1].notifyError), /WhatsApp não enviado: segurado pelo freio/);
});

test("freio: cliente pausado com mais de BATCH leads não trava o lead de outro cliente; freio lido 1x por cliente", async () => {
  process.env.DIRECT_SEND_BRAKE_ENABLED = "1";
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [
    ...Array.from({ length: BATCH + 5 }, (_, i) => lead(`P${i}`, clock.t, { createdTime: new Date(clock.t - 3600_000 + i) })),
    lead("C2", clock.t, { clientId: "c2" }),
  ];
  const { db } = fakeDb(leads, [CLIENT, { ...CLIENT, id: "c2" }]);
  const reads: string[] = [];
  const hold = async (id: string) => (reads.push(id), id === "c1" ? "cliente pausado" : null);
  const sent: string[] = [];
  const send = async (_c: unknown, l: { id: string }) => (sent.push(l.id), ok());

  const c2 = leads.at(-1)!;
  for (let i = 0; i < 3 && c2.notifyStatus !== "SENT"; i++) {
    reads.length = 0;
    await runLeadNotifyOnce(deps(db, clock, send as never, { hold }));
    assert.ok(reads.filter((id) => id === "c1").length <= 1, "freio lido mais de 1x por cliente no ciclo");
    clock.t += 60_000;
  }
  assert.equal(c2.notifyStatus, "SENT");
  assert.deepEqual(sent, ["C2"]);
  assert.ok(leads.slice(0, -1).every((l) => l.notifyStatus !== "SENT" && l.notifyAttempts === 0));
});

// ---------------------------------------------------------------------------
// Horário 08h-21h (LEAD_NOTIFY_HOURS_ENABLED)
// ---------------------------------------------------------------------------

const BRT_23H = Date.parse("2026-11-21T02:00:00Z");
const BRT_0805 = Date.parse("2026-11-21T11:05:00Z");

test("horário ligado às 23h: nada sai, lead volta às 08:05 sem gastar tentativa; às 08:05 sai e o push não repete", async () => {
  const clock = { t: BRT_23H };
  const leads = [lead("H1", clock.t)];
  const { db } = fakeDb(leads);
  const sent: string[] = [];
  const pushes: string[] = [];
  const send = async (_c: unknown, l: { id: string }) => (sent.push(l.id), ok());
  const d = () => deps(db, clock, send as never, { hours: () => true, push: async (p) => void pushes.push(p.leadId) });

  const s1 = await runLeadNotifyOnce(d());
  assert.equal(s1.held, 1);
  assert.deepEqual(sent, []);
  assert.equal(pushes.length, 1);
  assert.equal(leads[0].notifyStatus, "RETRY");
  assert.equal(leads[0].notifyAttempts, 0);
  assert.equal(leads[0].notifyError, "Aguardando o horário de envio (08h às 21h)");
  assert.equal((leads[0].notifyNextAt as Date).getTime(), BRT_0805);
  assert.equal(leads[0].notifiedAt, null);

  // De madrugada não pega o lead
  clock.t = BRT_0805 - 60_000;
  await runLeadNotifyOnce(d());
  assert.deepEqual(sent, []);

  clock.t = BRT_0805;
  const s2 = await runLeadNotifyOnce(d());
  assert.equal(s2.sent, 1);
  assert.deepEqual(sent, ["H1"]);
  assert.equal(pushes.length, 1);
  assert.equal(leads[0].notifyStatus, "SENT");
  assert.equal(leads[0].notifyAttempts, 1);
});

test("horário desligado às 23h: sai como hoje", async () => {
  const clock = { t: BRT_23H };
  const leads = [lead("H2", clock.t)];
  const { db } = fakeDb(leads);
  const s = await runLeadNotifyOnce(deps(db, clock, async () => ok(), { hours: () => false }));
  assert.equal(s.sent, 1);
  assert.equal(leads[0].notifyStatus, "SENT");
});

test("horário ligado: lead que chegou às 21:30 sai às 08:05 e não é descartado pelo limite de 6 h", async () => {
  const clock = { t: BRT_0805 };
  const synced = Date.parse("2026-11-21T00:30:00Z"); // 21:30 BRT
  const leads = [lead("H3", synced, { syncedAt: new Date(synced), notifyStatus: "RETRY", notifyNextAt: new Date(BRT_0805) })];
  const { db } = fakeDb(leads);
  const s = await runLeadNotifyOnce(deps(db, clock, async () => ok(), { hours: () => true }));
  assert.equal(s.skipped, 0);
  assert.equal(leads[0].notifyStatus, "SENT");
});

test("horário e freio juntos às 23h: vale o texto do freio, sem gastar tentativa", async () => {
  const clock = { t: BRT_23H };
  const leads = [lead("H4", clock.t)];
  const { db } = fakeDb(leads);
  const sent: string[] = [];
  const s = await runLeadNotifyOnce(deps(db, clock, async () => (sent.push("x"), ok()), { hours: () => true, hold: async () => "cliente pausado" }));
  assert.equal(s.held, 1);
  assert.deepEqual(sent, []);
  assert.equal(leads[0].notifyError, "segurado pelo freio");
  assert.equal(leads[0].notifyAttempts, 0);
  assert.equal(leads[0].notifyStatus, "RETRY");
});

// 0.21-a: sinal depois do 1º lead, com e sem SHUTDOWN_WAIT_TICKS=1
const { resetShutdownForTest, stopTrackedTimers } = await import("../../utils/shutdown.js");

async function threeLeadsSignalAfterFirst(key: string | undefined) {
  const prev = process.env.SHUTDOWN_WAIT_TICKS;
  if (key === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
  else process.env.SHUTDOWN_WAIT_TICKS = key;
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t), lead("L2", clock.t), lead("L3", clock.t)];
  const { db, calls } = fakeDb(leads);
  try {
    const stats = await runLeadNotifyOnce(deps(db, clock, async () => (stopTrackedTimers(), ok())));
    return { stats, leads, claims: calls.filter((c) => c === "adsLead.updateMany:SENDING").length };
  } finally {
    if (prev === undefined) delete process.env.SHUTDOWN_WAIT_TICKS;
    else process.env.SHUTDOWN_WAIT_TICKS = prev;
    resetShutdownForTest();
  }
}

test("0.21-a desligando com SHUTDOWN_WAIT_TICKS=1: 1 reserva, não 3; os outros seguem PENDING", async () => {
  const r = await threeLeadsSignalAfterFirst("1");
  assert.equal(r.claims, 1);
  assert.equal(r.stats.sent, 1);
  assert.deepEqual(r.leads.map((l) => l.notifyStatus), ["SENT", "PENDING", "PENDING"]);
  assert.deepEqual(r.leads.map((l) => l.notifyAttempts), [1, 0, 0]);
});

test("0.21-a desligando sem a chave: os 3 saem, como hoje", async () => {
  const r = await threeLeadsSignalAfterFirst(undefined);
  assert.equal(r.claims, 3);
  assert.equal(r.stats.sent, 3);
});

test("0.11 expired: 6 h na fila conta; lead antigo (48 h) não", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [
    lead("FILA6", clock.t, { syncedAt: new Date(clock.t - 7 * 3600_000) }),
    lead("OLD", clock.t, { createdTime: new Date(clock.t - 3 * 86400_000), syncedAt: new Date(clock.t) }),
  ];
  const { db } = fakeDb(leads);
  const s = await runLeadNotifyOnce(deps(db, clock, async () => assert.fail("não deveria enviar")));
  assert.equal(s.expired, 1);
  assert.equal(s.skipped, 2);
});

// ---------------------------------------------------------------------------
// FIX-lead-cliente: o aviso só sai se o lead pertence ao cliente do aviso
// ---------------------------------------------------------------------------
test("rodada 3: só lead OWNED é avisado; sem estado, de outro dono ou em quarentena fica PENDING (retido, nada marcado, sem push)", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [
    lead("OUTRO", clock.t, { routingState: "BLOCKED_OTHER_OWNER" }),
    lead("ORG", clock.t, { routingState: "QUARANTINED" }),
    lead("SEMPROVA", clock.t, { routingState: null }),
    lead("MEU", clock.t),
  ];
  const { db } = fakeDb(leads);
  const sent: string[] = [];
  const pushes: string[] = [];
  const send = async (_c: unknown, l: { id: string }) => (sent.push(l.id), ok());
  const s = await runLeadNotifyOnce(deps(db, clock, send as never, { push: async (p) => void pushes.push(p.leadId) }));
  assert.deepEqual(sent, ["MEU"]);
  assert.deepEqual(pushes, ["MEU"]);
  assert.equal(s.skipped, 0, "retenção não é pulo: nada termina por causa do roteamento");
  for (const id of ["OUTRO", "ORG", "SEMPROVA"]) {
    const l = leads.find((x) => x.id === id)!;
    assert.equal(l.notifyStatus, "PENDING", id);
    assert.equal(l.notifiedAt, null, id);
  }
});

test("rodada 3: lead liberado pelo roteamento depois de dias não é 'antigo'; a espera de 6 h conta da liberação", () => {
  const now = Date.parse("2026-11-20T12:00:00Z");
  // gravado (retido) logo depois de criado; a busca regravou há 8 h (synced_at), a prova saiu agora
  const base = { clientEnabled: true, formEnabled: true, createdTime: new Date(now - 5 * 86_400_000), syncedAt: new Date(now - 8 * 3600_000) };
  assert.match(ln.notifySkip(base, now)?.error ?? "", /lead antigo/);
  assert.equal(ln.notifySkip({ ...base, releasedAt: new Date(now - 60_000) }, now), null);
  assert.match(ln.notifySkip({ ...base, releasedAt: new Date(now - 7 * 3600_000) }, now)?.error ?? "", /na fila/);
});

test("V5-6: aviso reaberto pelo roteamento (mesmo dono) não repete o destino que já recebeu", async () => {
  const clock = { t: Date.parse("2026-11-20T12:00:00Z") };
  const leads = [lead("L1", clock.t, { notifyChannels: { roteamento: { tag: "rotabc1" } } })];
  const { db } = fakeDb(leads, [{ ...CLIENT, leadNotifyWhatsapp: "64999998888, 64988887777" }]);
  const skips: Array<string[] | undefined> = [];
  const send = async (_c: unknown, _l: unknown, o: { skipPhones?: string[] }) => (skips.push(o.skipPhones), ok());
  await runLeadNotifyOnce(deps(db, clock, send as never, { leadSent: async () => ["5564999998888"] } as never));
  assert.equal(skips.length, 1);
  assert.deepEqual(skips[0], ["5564999998888"], "o destino já entregue entra de novo no plano");
});
