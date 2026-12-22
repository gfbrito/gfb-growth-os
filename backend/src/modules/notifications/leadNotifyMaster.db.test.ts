/**
 * V3.16b: aviso de lead pelo número mestre contra o Postgres de teste, com Meta SIMULADA (nunca a real).
 * Despachante real (runLeadNotifyOnce), fila real e executor real (processOutboxRow); EvoGo e Meta falsas.
 * Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";
import { setEncryptionKeyForTests } from "../../utils/crypto.js";
import { metaFixtures } from "../../test-fixtures/meta/fixtures.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const RUN = `v316b${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const TOKEN = `EAA${randomBytes(16).toString("hex")}`;
const P1 = "5511999990001";
const P2 = "5511999990002";
const LEAD_NAME = "Ana Sigilo V316b";
const LEAD_PHONE = "+5511988887777";

const FLAGS = ["LEAD_NOTIFY_MASTER_ENABLED", "LEAD_NOTIFY_OUTBOX_ENABLED", "WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED", "WHATSAPP_TEMPLATES_ENABLED"] as const;
const saved = Object.fromEntries(FLAGS.map((k) => [k, process.env[k]]));
const setFlags = (on: Partial<Record<(typeof FLAGS)[number], boolean>>) => {
  for (const k of FLAGS) {
    if (on[k]) process.env[k] = "1";
    else delete process.env[k];
  }
};
const ALL_ON = { LEAD_NOTIFY_MASTER_ENABLED: true, LEAD_NOTIFY_OUTBOX_ENABLED: true, WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED: true, WHATSAPP_TEMPLATES_ENABLED: true };

const f = enabled ? novaFabrica() : null;
type Prisma = (typeof import("../../services/db.js"))["prisma"];
let p: Prisma;

type Cli = { id: string; organizationId: string };
let cliA: Cli; // organização A, com número mestre e modelo aprovado
let cliB: Cli; // organização B, sem número mestre
let cliC: Cli; // organização C, mestre com modelo PENDING
let cliD: Cli; // organização D, com mestre próprio e modelo aprovado
let chipD: string;
const caMD = `${RUN}-ca-md`;
const waMD = `${RUN}-wa-md`;
let chipA: string;
let chipB: string;
let chipC: string;
const caMA = `${RUN}-ca-ma`;
const waMA = `${RUN}-wa-ma`;
const caMC = `${RUN}-ca-mc`;
const waMC = `${RUN}-wa-mc`;

const TPL = (status: string) => ({
  status: 200,
  body: {
    data: [{
      id: `9${status.length}0001`, name: "aviso_lead_novo", language: "pt_BR", category: "UTILITY", status,
      components: [
        { type: "BODY", text: "Novo lead: {{1}}\nRecebido em {{2}}\n\nNome: {{3}}\nTelefone: {{4}}\nE-mail: {{5}}\nRespostas: {{6}}\n\nChamar no WhatsApp: {{7}}\n\nFale com o lead o quanto antes." },
        { type: "FOOTER", text: "Este número não lê respostas. Fale com a agência." },
      ],
    }],
    paging: {},
  },
});
const fakeFetch = (page: { status: number; body: unknown }): typeof fetch => (async () => new Response(JSON.stringify(page.body), { status: page.status })) as unknown as typeof fetch;

const logs: string[] = [];
const captureLog = {
  info: (o: Record<string, unknown>, m: string) => { logs.push(JSON.stringify(o) + m); },
  warn: (o: Record<string, unknown>, m: string) => { logs.push(JSON.stringify(o) + m); },
  error: (o: Record<string, unknown>, m: string) => { logs.push(JSON.stringify(o) + m); },
};

before(async () => {
  if (!enabled) return;
  assertTestDatabase(process.env.DATABASE_URL);
  setEncryptionKeyForTests(randomBytes(32).toString("base64"), { kid: "v316b-k1" });
  p = (await import("../../services/db.js")).prisma;
  const mk = async (org?: unknown) => {
    const c = (await f!.cliente(org as never)) as unknown as Cli;
    await p.client.update({ where: { id: c.id }, data: { leadNotifyEnabled: true, leadNotifyWhatsapp: `${P1}, ${P2}`, leadNotifyEmail: null } });
    return c;
  };
  cliA = await mk(await f!.organizacao());
  cliB = await mk(await f!.organizacao());
  cliC = await mk(await f!.organizacao());
  cliD = await mk(await f!.organizacao());
  chipD = (await f!.chip(cliD, { status: "CONNECTED", organizationId: cliD.organizationId })).instanceKey as string;
  chipA = (await f!.chip(cliA, { status: "CONNECTED", organizationId: cliA.organizationId })).instanceKey as string;
  chipB = (await f!.chip(cliB, { status: "CONNECTED", organizationId: cliB.organizationId })).instanceKey as string;
  chipC = (await f!.chip(cliC, { status: "CONNECTED", organizationId: cliC.organizationId })).instanceKey as string;

  await p.$executeRaw`INSERT INTO channel_accounts (id, channel, external_id, client_id, organization_id, scope, meta_app_key, login_type)
    VALUES (${caMA}, 'whatsapp', '1000000000301', NULL, ${cliA.organizationId}, 'MASTER', 'whatsapp_cloud', 'whatsapp'),
           (${caMC}, 'whatsapp', '1000000000302', NULL, ${cliC.organizationId}, 'MASTER', 'whatsapp_cloud', 'whatsapp'),
           (${caMD}, 'whatsapp', '1000000000304', NULL, ${cliD.organizationId}, 'MASTER', 'whatsapp_cloud', 'whatsapp')`;
  await p.$executeRaw`INSERT INTO whatsapp_cloud_accounts (id, channel_account_id, waba_id, status, updated_at)
    VALUES (${waMA}, ${caMA}, '102290129340301', 'CONNECTED', now()), (${waMC}, ${caMC}, '102290129340302', 'CONNECTED', now()),
           (${waMD}, ${caMD}, '102290129340304', 'CONNECTED', now())`;
  await p.whatsAppCloudAccount.update({ where: { id: waMD }, data: { accessToken: TOKEN } });
  await p.whatsAppCloudAccount.update({ where: { id: waMA }, data: { accessToken: TOKEN } });
  await p.whatsAppCloudAccount.update({ where: { id: waMC }, data: { accessToken: TOKEN } });
  const { syncWhatsAppTemplates } = await import("../channels/whatsappTemplates.js");
  assert.equal((await syncWhatsAppTemplates(waMA, { fetch: fakeFetch(TPL("APPROVED")), log: captureLog, enabled: () => true })).ok, true);
  assert.equal((await syncWhatsAppTemplates(waMC, { fetch: fakeFetch(TPL("PENDING")), log: captureLog, enabled: () => true })).ok, true);
  assert.equal((await syncWhatsAppTemplates(waMD, { fetch: fakeFetch(TPL("APPROVED")), log: captureLog, enabled: () => true })).ok, true);
});

after(async () => {
  for (const k of FLAGS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  if (!enabled) return;
  await p.appSetting.deleteMany({ where: { organizationId: { in: [cliA, cliB, cliC, cliD].map((c) => c.organizationId) } } });
  for (const c of [cliA, cliB, cliC, cliD]) {
    await p.whatsAppOutbox.deleteMany({ where: { clientId: c.id } });
    await p.operationalNotification.deleteMany({ where: { clientId: c.id } });
    await p.adsLead.deleteMany({ where: { clientId: c.id } });
    await p.adsCreative.deleteMany({ where: { clientId: c.id } });
  }
  await p.$executeRaw`DELETE FROM whatsapp_templates WHERE whatsapp_cloud_account_id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM whatsapp_cloud_accounts WHERE id LIKE ${`${RUN}%`}`;
  await p.$executeRaw`DELETE FROM channel_accounts WHERE id LIKE ${`${RUN}%`}`;
  await f!.limpar();
  setEncryptionKeyForTests(undefined);
  await p.$disconnect();
});

let seq = 0;
async function limparA() {
  await p.whatsAppOutbox.deleteMany({ where: { clientId: cliA.id } });
  await p.adsLead.deleteMany({ where: { clientId: cliA.id } });
}
/** FIX-lead-cliente: o lead fica numa página só deste cliente (sem referência, o roteamento o poria em quarentena). */
async function paginaDo(c: Cli): Promise<string> {
  const pageId = `9${[...c.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 1e9, 7)}`;
  await p.adsCreative.upsert({ where: { clientId_id: { clientId: c.id, id: `${RUN}-cr` } }, create: { clientId: c.id, id: `${RUN}-cr`, adAccountId: "act_1", pageId }, update: {} });
  return pageId;
}
async function novoLead(c: Cli): Promise<string> {
  const id = `${RUN}-L${++seq}`;
  await p.adsLead.create({ data: { clientId: c.id, id, formId: "F1", pageId: await paginaDo(c), routingState: "OWNED", name: LEAD_NAME, phone: LEAD_PHONE, createdTime: new Date(), syncedAt: new Date() } });
  return id;
}

/** Despachante real com EvoGo direta desligada (sem url) e chip do aviso por cliente. */
async function despachar(chips: Record<string, string | null>, counter?: { sends: number }, evoGo = false) {
  const ln = await import("./leadNotify.js");
  return ln.runLeadNotifyOnce({
    db: p as never,
    send: async (...a: Parameters<typeof ln.sendLeadNotification>) => { if (counter) counter.sends++; return ln.sendLeadNotification(...a); },
    loadOrg: async () => ({ whatsapp: ln.parseWhatsappSettings(evoGo ? { url: "https://evogo.invalid", token: "t" } : {}), smtp: ln.parseSmtpSettings({}) }),
    questionKeys: async () => [],
    now: Date.now,
    hold: async () => null,
    hours: () => false,
    outboxOn: () => process.env.LEAD_NOTIFY_OUTBOX_ENABLED === "1",
    outboxChip: async (_o: string, clientId: string) => chips[clientId] ?? null,
  });
}

const linhas = (c: Cli) => p.whatsAppOutbox.findMany({ where: { clientId: c.id, sourceType: "LEAD_NOTIFY" }, orderBy: [{ sourceId: "asc" }, { recipient: "asc" }] });
const lerLead = (c: Cli, id: string) => p.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId: c.id, id } } });

/** Executor real; Meta simulada por destino (falha = código 131026 permanente). */
async function executar(c: Cli, metaFalhaPara: string[] = [], now = new Date(), paralelo = false, guarda = false) {
  const { processOutboxRow } = await import("../whatsapp/outbox.executor.js");
  const gate = await import("../whatsapp/sendGate.js");
  const { sendTemplate } = await import("../channels/cloudApiGateway.js");
  const meta = { chamadas: 0, corpos: [] as unknown[] };
  const metaFetch: typeof fetch = async (_url, init) => {
    meta.chamadas++;
    const body = JSON.parse(String(init?.body));
    meta.corpos.push(body);
    const r = metaFalhaPara.includes(body.to) ? metaFixtures.apiErrors[131026] : metaFixtures.sendTemplateOkResponse;
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  };
  const evo = { chamadas: 0 };
  const gw = { sendText: async () => ({ providerMessageId: `pm-${++evo.chamadas}` }), sendMedia: async () => ({ providerMessageId: "x" }) };
  const ctx = {
    client: async (id: string) => {
      const x = await p.client.findUnique({ where: { id }, select: { organizationId: true, whatsappSendsPausedAt: true } });
      return x ? { organizationId: x.organizationId, paused: !!x.whatsappSendsPausedAt } : null;
    },
    gateway: async () => ({ ok: true, gateway: gw }),
  };
  const deps = {
    db: p,
    gate: { reserveSlot: async () => ({ ok: true }), recordInstanceResult: gate.recordInstanceResult, isOptedOut: gate.isOptedOut },
    sendAllowed: async () => ({ ok: true }),
    ensureSystemTask: async () => undefined,
    ...(guarda ? { leadOwner: async (cid: string, sid: string) => (await import("./leadNotify.js")).queuedLeadOwnerHold(cid, sid) } : {}),
    utilityTemplate: {
      log: captureLog,
      sendTemplate: (acc: never, inp: never) => sendTemplate(acc, inp, { fetch: metaFetch, log: captureLog, sendAllowed: async () => ({ ok: true }), templatesEnabled: () => false }),
    },
  };
  const rows = await p.whatsAppOutbox.findMany({ where: { clientId: c.id, status: { in: ["PENDING", "RETRY"] } } });
  if (paralelo) await Promise.all(rows.map((row) => processOutboxRow(row as never, ctx as never, now, deps as never)));
  else for (const row of rows) await processOutboxRow(row as never, ctx as never, now, deps as never);
  return { meta, evo };
}

test("1. chave nova desligada (dependentes ligadas): exatamente o caminho de hoje (fila V3.16a pelo chip)", { skip }, async () => {
  setFlags({ ...ALL_ON, LEAD_NOTIFY_MASTER_ENABLED: false });
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  const r = (await linhas(cliA)).filter((x) => x.sourceId === id);
  assert.equal(r.length, 2);
  for (const x of r) {
    assert.equal(x.instanceKey, chipA);
    assert.equal(x.mediaType, null);
    assert.equal(x.channelAccountId, null);
  }
  await p.whatsAppOutbox.deleteMany({ where: { clientId: cliA.id } });
  await p.adsLead.deleteMany({ where: { clientId: cliA.id } });
});

test("2. chave ligada sem uma dependente: caminho de hoje", { skip }, async () => {
  setFlags({ ...ALL_ON, WHATSAPP_TEMPLATES_ENABLED: false });
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  const r = (await linhas(cliA)).filter((x) => x.sourceId === id);
  assert.equal(r.length, 2);
  assert.ok(r.every((x) => x.mediaType === null && x.instanceKey === chipA));
  await p.whatsAppOutbox.deleteMany({ where: { clientId: cliA.id } });
  await p.adsLead.deleteMany({ where: { clientId: cliA.id } });
});

test("3. chave ligada: aviso pelo mestre com aviso_lead_novo, um por lead e destino; executor manda e o lead fica SENT", { skip }, async () => {
  setFlags(ALL_ON);
  logs.length = 0;
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  let r = await linhas(cliA);
  assert.equal(r.length, 2);
  for (const x of r) {
    assert.equal(x.sourceId, id);
    assert.equal(x.mediaType, "TEMPLATE");
    assert.equal(x.instanceKey, null);
    assert.equal(x.channelAccountId, caMA);
    assert.equal(x.recipientKind, "TEAM");
    const pl = JSON.parse(x.text);
    assert.equal(pl.templateName, "aviso_lead_novo");
    assert.equal(pl.languageCode, "pt_BR");
    const params = pl.components[0].parameters.map((q: { text: string }) => q.text);
    assert.equal(params.length, 7);
    assert.equal(params[2], LEAD_NAME);
    assert.equal(params[6], "https://wa.me/5511988887777");
    assert.ok(!params.some((t: string) => /[\n\t]/.test(t)));
  }
  const l = await lerLead(cliA, id);
  assert.equal(l.notifyStatus, "QUEUED");
  assert.equal((l.notifyChannels as { whatsapp: { via: string } }).whatsapp.via, "mestre");
  // o lead já está QUEUED: outra passada não cria linha
  await despachar({ [cliA.id]: chipA });
  assert.equal((await linhas(cliA)).length, 2);

  const { meta, evo } = await executar(cliA);
  assert.equal(meta.chamadas, 2);
  assert.equal(evo.chamadas, 0);
  r = await linhas(cliA);
  assert.ok(r.every((x) => x.status === "SENT"));
  const fim = await lerLead(cliA, id);
  assert.equal(fim.notifyStatus, "SENT");
  assert.ok(fim.notifiedAt);
  const all = logs.join("\n");
  for (const s of [P1, P2, LEAD_NAME, "5511988887777", TOKEN]) assert.ok(!all.includes(s), "nada de telefone, nome ou token em log");
  await p.whatsAppOutbox.deleteMany({ where: { clientId: cliA.id } });
  await p.adsLead.deleteMany({ where: { clientId: cliA.id } });
});

test("4. mestre recusa no envio um destino: reserva pelo caminho de hoje só para ele, uma vez, sem refazer o resto", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  const id = await novoLead(cliA);
  const painel0 = await p.operationalNotification.count({ where: { clientId: cliA.id } });
  await despachar({ [cliA.id]: chipA });
  await executar(cliA, [P2]);
  let l = await lerLead(cliA, id);
  assert.equal(l.notifyStatus, "RETRY");
  assert.equal(l.notifiedAt, null);
  assert.equal((l.notifyChannels as { whatsapp: { reserva: boolean } }).whatsapp.reserva, true);

  const c = { sends: 0 };
  await despachar({ [cliA.id]: chipA }, c);
  let r = await linhas(cliA);
  const reserva = r.filter((x) => x.sourceId === `${id}#rmestre`);
  assert.equal(reserva.length, 1, "só o destino que o mestre não entregou");
  assert.equal(reserva[0].recipient, P2);
  assert.equal(reserva[0].instanceKey, chipA);
  assert.equal(reserva[0].mediaType, null);
  assert.equal(c.sends, 1);
  assert.equal(await p.operationalNotification.count({ where: { clientId: cliA.id } }), painel0 + 1, "painel não repete");

  const { meta, evo } = await executar(cliA);
  assert.equal(meta.chamadas, 0, "mestre não é chamado de novo");
  assert.equal(evo.chamadas, 1);
  l = await lerLead(cliA, id);
  assert.equal(l.notifyStatus, "SENT");
  assert.equal((l.notifyChannels as { whatsapp: { via: string } }).whatsapp.via, "reserva");

  // nenhuma segunda reserva
  await despachar({ [cliA.id]: chipA });
  r = await linhas(cliA);
  assert.equal(r.length, 3);
  await p.whatsAppOutbox.deleteMany({ where: { clientId: cliA.id } });
  await p.adsLead.deleteMany({ where: { clientId: cliA.id } });
});

test("5. reserva sem chip: EvoGo direta só para o destino que o mestre não entregou; falha dela = PARCIAL, não FAILED", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  await executar(cliA, [P2]);
  assert.equal((await lerLead(cliA, id)).notifyStatus, "RETRY");
  const realFetch = globalThis.fetch;
  const evo: string[] = [];
  globalThis.fetch = (async (_u: unknown, init?: { body?: unknown }) => {
    evo.push(JSON.parse(String(init?.body)).number);
    return new Response("erro", { status: 500 });
  }) as typeof fetch;
  try {
    await despachar({ [cliA.id]: null }, undefined, true);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(evo, [P2], "pula o destino que o mestre entregou");
  assert.equal((await linhas(cliA)).length, 2, "nenhuma linha nova");
  const l = await lerLead(cliA, id);
  assert.equal(l.notifyStatus, "PARTIAL");
  assert.ok(inFallbackOf(l.notifyChannels));
  await limparA();
});
const inFallbackOf = (v: unknown) => (v as { whatsapp?: { reserva?: boolean } })?.whatsapp?.reserva === true;

test("6. recusa antes da fila: organização sem mestre (isolamento: não usa o mestre de outra) e modelo não aprovado", { skip }, async () => {
  setFlags(ALL_ON);
  const idB = await novoLead(cliB);
  const idC = await novoLead(cliC);
  await despachar({ [cliB.id]: chipB, [cliC.id]: chipC });
  for (const [c, id, chip] of [[cliB, idB, chipB], [cliC, idC, chipC]] as const) {
    const r = await linhas(c);
    assert.equal(r.length, 2);
    for (const x of r) {
      assert.equal(x.sourceId, id, "mesmo ciclo, sem marca de reserva");
      assert.equal(x.instanceKey, chip);
      assert.equal(x.mediaType, null);
      assert.equal(x.channelAccountId, null);
    }
    assert.equal((await lerLead(c, id)).notifyStatus, "QUEUED");
  }
  assert.equal(await p.whatsAppOutbox.count({ where: { channelAccountId: caMA, clientId: { in: [cliB.id, cliC.id] } } }), 0);
});

test("7. linha do mestre segurada pelo freio geral até vencer (20 min) vai para a reserva, não ao SKIPPED", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  const r0 = await linhas(cliA);
  assert.ok(r0.every((x) => x.expiresAt.getTime() - x.createdAt.getTime() <= 21 * 60_000), "prazo curto");
  process.env.WHATSAPP_SENDS_DISABLED = "1";
  try {
    await executar(cliA);
    assert.ok((await linhas(cliA)).every((x) => x.status === "PENDING"), "segurada");
    assert.equal((await lerLead(cliA, id)).notifyStatus, "QUEUED");
    await executar(cliA, [], new Date(Date.now() + 25 * 60_000));
  } finally {
    delete process.env.WHATSAPP_SENDS_DISABLED;
  }
  assert.ok((await linhas(cliA)).every((x) => x.status === "NOT_SENT"));
  assert.equal((await lerLead(cliA, id)).notifyStatus, "RETRY");
  await despachar({ [cliA.id]: chipA });
  assert.equal((await linhas(cliA)).filter((x) => x.sourceId === `${id}#rmestre`).length, 2);
  assert.equal((await lerLead(cliA, id)).notifyStatus, "QUEUED");
  await limparA();
});

test("8. dependente desligada com linhas na fila: fecha na hora e vai para a reserva (não segura nem SKIPPED)", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  setFlags({ ...ALL_ON, WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED: false });
  const { meta } = await executar(cliA);
  assert.equal(meta.chamadas, 0);
  assert.ok((await linhas(cliA)).every((x) => x.status === "NOT_SENT"));
  assert.equal((await lerLead(cliA, id)).notifyStatus, "RETRY");
  await despachar({ [cliA.id]: chipA });
  const r = (await linhas(cliA)).filter((x) => x.sourceId === `${id}#rmestre`);
  assert.equal(r.length, 2);
  assert.ok(r.every((x) => x.instanceKey === chipA && x.mediaType === null));
  assert.notEqual((await lerLead(cliA, id)).notifyStatus, "SKIPPED");
  await limparA();
});

test("9. pela fila: mestre entregou A e a reserva de B falhou = PARCIAL, não FAILED", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  await executar(cliA, [P2]);
  await despachar({ [cliA.id]: chipA });
  // a linha da reserva vence sem sair (6 h)
  await executar(cliA, [], new Date(Date.now() + 7 * 3600_000));
  const res = (await linhas(cliA)).filter((x) => x.sourceId === `${id}#rmestre`);
  assert.equal(res.length, 1);
  assert.equal(res[0].status, "NOT_SENT");
  const l = await lerLead(cliA, id);
  assert.equal(l.notifyStatus, "PARTIAL");
  assert.ok(l.notifiedAt);
  await limparA();
});

test("10. duas linhas do mestre fechando ao mesmo tempo: uma reserva só", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  await executar(cliA, [P1, P2], new Date(), true);
  assert.equal((await lerLead(cliA, id)).notifyStatus, "RETRY");
  await despachar({ [cliA.id]: chipA });
  await despachar({ [cliA.id]: chipA });
  assert.equal((await linhas(cliA)).filter((x) => x.sourceId === `${id}#rmestre`).length, 2, "uma por destino");
  assert.equal((await linhas(cliA)).length, 4);
  await limparA();
});

test("11. reenvio manual com o lead QUEUED pelo mestre: sai pela fila de hoje e o mestre não dispara reserva", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  await p.appSetting.upsert({
    where: { organizationId_key: { organizationId: cliA.organizationId, key: "leadNotify.outboxChip" } },
    create: { organizationId: cliA.organizationId, key: "leadNotify.outboxChip", value: { instanceKey: chipA } },
    update: { value: { instanceKey: chipA } },
  });
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  assert.equal((await lerLead(cliA, id)).notifyStatus, "QUEUED");
  const rs = await import("./leadNotify.resend.js");
  rs.enqueueResend(cliA.id, [id]);
  for (let i = 0; i < 100 && rs.resendPending(cliA.id) > 0; i++) await new Promise((r) => setTimeout(r, 100));
  const reenvio = (await linhas(cliA)).filter((x) => x.sourceId.startsWith(`${id}#r`) && x.sourceId !== `${id}#rmestre`);
  assert.equal(reenvio.length, 2);
  assert.ok(reenvio.every((x) => x.instanceKey === chipA && x.mediaType === null));
  await executar(cliA, [P1, P2]);
  const l = await lerLead(cliA, id);
  assert.equal(l.notifyStatus, "SENT");
  await despachar({ [cliA.id]: chipA });
  assert.equal((await linhas(cliA)).filter((x) => x.sourceId === `${id}#rmestre`).length, 0);
  await p.appSetting.deleteMany({ where: { organizationId: cliA.organizationId } });
  await limparA();
});

test("12. segunda organização com mestre próprio: cada uma usa o seu", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  const idA = await novoLead(cliA);
  const idD = await novoLead(cliD);
  await despachar({ [cliA.id]: chipA, [cliD.id]: chipD });
  const a = await linhas(cliA);
  const d = await linhas(cliD);
  assert.ok(a.length === 2 && a.every((x) => x.sourceId === idA && x.channelAccountId === caMA));
  assert.ok(d.length === 2 && d.every((x) => x.sourceId === idD && x.channelAccountId === caMD));
  await limparA();
});

test("V6-2: aviso reaberto pelo roteamento sai pelo mestre (marca nova), A recebe e B não: a reserva não repete A e conta A no resultado", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  const id = await novoLead(cliA);
  // lead reaberto pelo roteamento (a fila devolveu o aviso com marca nova)
  await p.adsLead.update({ where: { clientId_id: { clientId: cliA.id, id } }, data: { notifyStatus: "PENDING", notifyChannels: { roteamento: { tag: "rotabc1" } } } });
  await despachar({ [cliA.id]: chipA });
  const ger = (await linhas(cliA)).filter((x) => x.sourceId === `${id}#rrotabc1`);
  assert.equal(ger.length, 2, "mestre com a marca nova, um por destino");
  await executar(cliA, [P2]);
  assert.equal((await linhas(cliA)).find((x) => x.sourceId === `${id}#rrotabc1` && x.recipient === P1)?.status, "SENT");
  await despachar({ [cliA.id]: chipA });
  const res = (await linhas(cliA)).filter((x) => x.sourceId.startsWith(`${id}#rmestre`));
  assert.deepEqual(res.map((x) => x.recipient), [P2], "a reserva repetiu o destino já entregue na geração nova");
  // a reserva de B vence sem sair: PARCIAL (A entregue na geração anterior conta), não FAILED
  await executar(cliA, [], new Date(Date.now() + 7 * 3600_000));
  const l = await lerLead(cliA, id);
  assert.equal(l.notifyStatus, "PARTIAL");
  assert.equal((l.notifyChannels as { whatsapp: { destinos: number } }).whatsapp.destinos, 2);
  await limparA();
});

test("V7-2: reserva cancelada pela retenção; nova geração do mestre falha de novo: a segunda reserva entrega (não reaproveita a linha cancelada)", { skip }, async () => {
  setFlags(ALL_ON);
  await limparA();
  const id = await novoLead(cliA);
  await despachar({ [cliA.id]: chipA });
  await executar(cliA, [P2]);
  await despachar({ [cliA.id]: chipA });
  const r1 = (await linhas(cliA)).filter((x) => x.sourceId.startsWith(`${id}#rmestre`));
  assert.deepEqual(r1.map((x) => [x.recipient, x.status]), [[P2, "PENDING"]]);
  // o lead perde a prova antes da reserva sair: a guarda cancela a reserva e reabre o aviso
  await p.adsLead.update({ where: { clientId_id: { clientId: cliA.id, id } }, data: { routingState: null } });
  await executar(cliA, [], new Date(), false, true);
  assert.equal((await linhas(cliA)).find((x) => x.id === r1[0].id)?.status, "CANCELED");
  // volta a ser do mesmo cliente: mestre reaberto (só P2) falha de novo; segunda reserva
  await p.adsLead.update({ where: { clientId_id: { clientId: cliA.id, id } }, data: { routingState: "OWNED" } });
  await despachar({ [cliA.id]: chipA });
  await executar(cliA, [P2], new Date(), false, true);
  await despachar({ [cliA.id]: chipA });
  const abertas = (await linhas(cliA)).filter((x) => x.recipient === P2 && ["PENDING", "RETRY"].includes(x.status));
  assert.equal(abertas.length, 1, "segunda reserva sem linha aberta para P2 (reaproveitou a cancelada)");
  await executar(cliA);
  assert.ok((await linhas(cliA)).some((x) => x.recipient === P2 && x.status === "SENT"), "P2 nunca recebeu");
  const l = await lerLead(cliA, id);
  assert.equal(l.notifyStatus, "SENT");
  await limparA();
});
