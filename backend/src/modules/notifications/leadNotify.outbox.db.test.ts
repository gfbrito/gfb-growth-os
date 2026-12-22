/**
 * V3.16a: aviso de lead pela fila do WhatsApp contra o banco de teste.
 * Fila real (whatsapp_outbox + ads_leads), executor real (processOutboxRow) com gateway falso.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

type Fabrica = ReturnType<typeof novaFabrica>;
type TickContext = import("../whatsapp/tickContext.js").TickContext;
type OutboxDeps = import("../whatsapp/outbox.executor.js").OutboxDeps;

const fabricas: Fabrica[] = [];
after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  for (const f of fabricas) {
    await prisma.adsLead.deleteMany({ where: { clientId: { startsWith: f.prefixo } } });
    await prisma.appSetting.deleteMany({ where: { organizationId: { startsWith: f.prefixo } } });
    await f.limpar();
  }
  await prisma.$disconnect();
});

async function carregar() {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const lo = await import("./leadNotify.outbox.js");
  const ex = await import("../whatsapp/outbox.executor.js");
  const gate = await import("../whatsapp/sendGate.js");
  return { prisma, lo, ex, gate };
}

function gatewayFalso(envio: (n: number) => Promise<{ providerMessageId: string | null }> = async (n) => ({ providerMessageId: `pm-${n}` })) {
  const g = {
    chamadas: 0,
    textos: [] as string[],
    sendText: async (_k: string, _to: string, text: string) => { g.textos.push(text); return envio(++g.chamadas); },
    sendMedia: async () => envio(++g.chamadas),
  };
  return g;
}

async function ctxFalso(gw: ReturnType<typeof gatewayFalso>): Promise<TickContext> {
  const { prisma } = await import("../../services/db.js");
  return {
    client: async (id: string) => {
      const c = await prisma.client.findUnique({ where: { id }, select: { organizationId: true, whatsappSendsPausedAt: true } });
      return c ? { organizationId: c.organizationId, paused: !!c.whatsappSendsPausedAt } : null;
    },
    gateway: async () => ({ ok: true, gateway: gw }),
  } as unknown as TickContext;
}

async function depsReais(): Promise<OutboxDeps> {
  const { prisma, gate } = await carregar();
  return {
    db: prisma,
    gate: { reserveSlot: gate.reserveSlot, recordInstanceResult: gate.recordInstanceResult, isOptedOut: gate.isOptedOut },
    sendAllowed: async () => ({ ok: true }) as never,
    ensureSystemTask: (async () => undefined) as never,
  };
}

const TEXTO = "*Novo lead: FORM*\nNome: *Ana {nome} {a|b}*\nChamar no WhatsApp: https://wa.me/5511988887777";

/** Cliente, chip conectado e lead em SENDING (como o despachante deixa depois do claim). */
async function cenario() {
  const { prisma } = await carregar();
  const f = novaFabrica();
  fabricas.push(f);
  const cli = await f.cliente();
  const chip = await f.chip(cli, { status: "CONNECTED", organizationId: cli.organizationId });
  const lease = new Date(Date.now() + 10 * 60_000);
  const lead = await prisma.adsLead.create({
    data: { clientId: cli.id, id: `${f.prefixo}-L1`, formId: "F1", routingState: "OWNED", createdTime: new Date(), notifyStatus: "SENDING", notifyAttempts: 1, notifyNextAt: lease },
  });
  return { f, cli, chip, lead, lease };
}

async function linhas(clientId: string) {
  const { prisma } = await carregar();
  return prisma.whatsAppOutbox.findMany({ where: { clientId, sourceType: "LEAD_NOTIFY" }, orderBy: { recipient: "asc" } });
}
async function lerLead(clientId: string, id: string) {
  const { prisma } = await carregar();
  return prisma.adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId, id } } });
}

/** 12h BRT: dentro da janela do executor. */
const MEIO_DIA = () => { const d = new Date(); d.setUTCHours(15, 0, 0, 0); return d; };

test("1. fila: lead QUEUED e uma linha por destino na mesma transação; repetir não cria linha nova", { skip }, async () => {
  const { lo } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  const base = {
    clientId: cli.id, leadId: lead.id, sourceId: lo.leadSourceId(lead.id), instanceKey: chip.instanceKey,
    phones: ["5511999990001", "5511999990002"], text: TEXTO, email: { sent: 0, failed: 0 }, note: null, now: MEIO_DIA(),
  };
  assert.equal(await lo.queueLeadNotify({ ...base, guard: { notifyNextAt: lease } }), true);
  const l = await lerLead(cli.id, lead.id);
  assert.equal(l.notifyStatus, "QUEUED");
  assert.equal(l.notifiedAt, null);
  const r = await linhas(cli.id);
  assert.equal(r.length, 2);
  for (const x of r) {
    assert.equal(x.sourceId, lead.id);
    assert.equal(x.instanceKey, chip.instanceKey);
    assert.equal(x.recipientKind, "TEAM");
    assert.equal(x.text, TEXTO);
    assert.equal(x.status, "PENDING");
  }
  // mesmo lead de novo (reinício, outra réplica): nenhuma linha a mais
  assert.equal(await lo.queueLeadNotify({ ...base, guard: {} }), true);
  assert.equal((await linhas(cli.id)).length, 2);
  // aluguel que não é mais deste ciclo: nada gravado
  assert.equal(await lo.queueLeadNotify({ ...base, sourceId: lo.leadSourceId(lead.id, "x"), guard: { notifyNextAt: new Date(0) } }), false);
  assert.equal((await linhas(cli.id)).length, 2);
});

test("2. prioridade alta (resposta) com a chave da prioridade ligada", { skip }, async () => {
  const { lo } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  const old = process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED;
  process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = "1";
  try {
    await lo.queueLeadNotify({ clientId: cli.id, leadId: lead.id, sourceId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001"], text: TEXTO, guard: { notifyNextAt: lease }, email: { sent: 0, failed: 0 }, note: null, now: MEIO_DIA() });
  } finally {
    if (old === undefined) delete process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED; else process.env.WHATSAPP_OUTBOX_PRIORITY_ENABLED = old;
  }
  assert.equal((await linhas(cli.id))[0].priority, 0);
});

test("3. reenvio: linha nova com o vínculo do lead, sem tocar a do 1º aviso", { skip }, async () => {
  const { lo } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  const base = { clientId: cli.id, leadId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001"], text: TEXTO, email: { sent: 0, failed: 0 }, note: null, now: MEIO_DIA() };
  await lo.queueLeadNotify({ ...base, sourceId: lead.id, guard: { notifyNextAt: lease } });
  await lo.queueLeadNotify({ ...base, sourceId: lo.leadSourceId(lead.id, "abc"), guard: {} });
  const r = await linhas(cli.id);
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((x) => lo.leadIdOfSource(x.sourceId)), [lead.id, lead.id]);
  assert.equal(new Set(r.map((x) => x.sourceId)).size, 2);
});

test("4. executor envia o texto sem mudar nada ({nome} e {a|b} ficam) e o resultado volta ao lead: SENT", { skip }, async () => {
  const { lo, ex } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  await lo.queueLeadNotify({ clientId: cli.id, leadId: lead.id, sourceId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001"], text: TEXTO, guard: { notifyNextAt: lease }, email: { sent: 0, failed: 0 }, note: null, now: MEIO_DIA() });
  const gw = gatewayFalso();
  const [row] = await linhas(cli.id);
  const k = await ex.processOutboxRow(row, await ctxFalso(gw), MEIO_DIA(), await depsReais());
  assert.equal(k, "SENT");
  assert.deepEqual(gw.textos, [TEXTO]);
  const l = await lerLead(cli.id, lead.id);
  assert.equal(l.notifyStatus, "SENT");
  assert.ok(l.notifiedAt);
  assert.equal(l.notifyNextAt, null);
  assert.equal((l.notifyChannels as { whatsapp: { status: string } }).whatsapp.status, "SENT");
});

test("5. dois destinos, um falha de vez: lead só fecha com as duas linhas fechadas, PARTIAL", { skip }, async () => {
  const { prisma, lo, ex } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  await lo.queueLeadNotify({ clientId: cli.id, leadId: lead.id, sourceId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001", "5511999990002"], text: TEXTO, guard: { notifyNextAt: lease }, email: { sent: 0, failed: 0 }, note: null, now: MEIO_DIA() });
  const [a, b] = await linhas(cli.id);
  // a 2ª linha já na última tentativa
  await prisma.whatsAppOutbox.update({ where: { id: b.id }, data: { attempts: 3 } });
  await ex.processOutboxRow(a, await ctxFalso(gatewayFalso()), MEIO_DIA(), await depsReais());
  assert.equal((await lerLead(cli.id, lead.id)).notifyStatus, "QUEUED");
  const b2 = await prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id: b.id } });
  const k = await ex.processOutboxRow(b2, await ctxFalso(gatewayFalso(async () => { throw new Error("EvoGo 500"); })), new Date(MEIO_DIA().getTime() + 3600_000), await depsReais());
  assert.equal(k, "FAILED");
  const l = await lerLead(cli.id, lead.id);
  assert.equal(l.notifyStatus, "PARTIAL");
  assert.match(l.notifyError ?? "", /^WhatsApp falhou: .*EvoGo 500.*\(1 de 2 destinos\)$/);
});

test("6. único destino falha de vez e e-mail não saiu: FAILED, sem notified_at", { skip }, async () => {
  const { prisma, lo, ex } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  await lo.queueLeadNotify({ clientId: cli.id, leadId: lead.id, sourceId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001"], text: TEXTO, guard: { notifyNextAt: lease }, email: { sent: 0, failed: 1 }, note: "E-mail falhou: smtp", now: MEIO_DIA() });
  const [row] = await linhas(cli.id);
  await prisma.whatsAppOutbox.update({ where: { id: row.id }, data: { attempts: 3 } });
  const r2 = await prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id: row.id } });
  await ex.processOutboxRow(r2, await ctxFalso(gatewayFalso(async () => { throw new Error("EvoGo 500"); })), MEIO_DIA(), await depsReais());
  const l = await lerLead(cli.id, lead.id);
  assert.equal(l.notifyStatus, "FAILED");
  assert.equal(l.notifiedAt, null);
  assert.match(l.notifyError ?? "", /^WhatsApp falhou: .* · E-mail falhou: smtp$/);
});

test("7. lead às 23h com a chave de horário desligada: a linha sai no mesmo ciclo do executor (sem janela)", { skip }, async () => {
  const { lo, ex } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  const noite = new Date(MEIO_DIA().getTime() + 11 * 3600_000); // 23h BRT
  await lo.queueLeadNotify({ clientId: cli.id, leadId: lead.id, sourceId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001"], text: TEXTO, guard: { notifyNextAt: lease }, email: { sent: 0, failed: 0 }, note: null, now: noite });
  const gw = gatewayFalso();
  const [row] = await linhas(cli.id);
  assert.equal(row.nextAttemptAt.getTime(), noite.getTime());
  // o executor roda a cada 5 s: a linha vencida às 23h é enviada já no primeiro ciclo
  assert.equal(await ex.processOutboxRow(row, await ctxFalso(gw), new Date(noite.getTime() + 5_000), await depsReais()), "SENT");
  assert.equal(gw.chamadas, 1);
  assert.equal((await lerLead(cli.id, lead.id)).notifyStatus, "SENT");
});

test("7b. linha que entra às 20:58 e espera o chip passa das 21h e sai, sem virar NOT_SENT", { skip }, async () => {
  const { prisma, lo, ex } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  await prisma.whatsAppInstance.update({ where: { id: chip.id }, data: { status: "DISCONNECTED" } });
  const t0 = new Date(MEIO_DIA().getTime() + 8 * 3600_000 + 58 * 60_000); // 20:58 BRT
  await lo.queueLeadNotify({ clientId: cli.id, leadId: lead.id, sourceId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001"], text: TEXTO, guard: { notifyNextAt: lease }, email: { sent: 0, failed: 0 }, note: null, now: t0 });
  const gw = gatewayFalso();
  const [row] = await linhas(cli.id);
  assert.equal(await ex.processOutboxRow(row, await ctxFalso(gw), t0, await depsReais()), "HOLD");
  await prisma.whatsAppInstance.update({ where: { id: chip.id }, data: { status: "CONNECTED" } });
  const [segurada] = await linhas(cli.id);
  const t1 = new Date(t0.getTime() + 32 * 60_000); // 21:30 BRT
  assert.equal(await ex.processOutboxRow(segurada, await ctxFalso(gw), t1, await depsReais()), "SENT");
  assert.equal(gw.chamadas, 1);
  assert.equal((await lerLead(cli.id, lead.id)).notifyStatus, "SENT");
});

test("8. varredura: QUEUED sem linha volta a RETRY; QUEUED com linhas fechadas grava o resultado", { skip }, async () => {
  const { prisma, lo } = await carregar();
  const { cli, chip, lead } = await cenario();
  const vencido = new Date(Date.now() - 60_000);
  await prisma.adsLead.update({ where: { clientId_id: { clientId: cli.id, id: lead.id } }, data: { notifyStatus: "QUEUED", notifyNextAt: vencido } });
  const l2 = await prisma.adsLead.create({ data: { clientId: cli.id, id: `${lead.id}-2`, formId: "F1", routingState: "OWNED", createdTime: new Date(), notifyStatus: "QUEUED", notifyNextAt: vencido } });
  await prisma.whatsAppOutbox.create({
    data: { id: `${cli.id}-wob-x`, clientId: cli.id, instanceKey: chip.instanceKey, sourceType: "LEAD_NOTIFY", sourceId: l2.id, recipient: "5511999990001", recipientKind: "TEAM", text: TEXTO, status: "SENT", expiresAt: new Date(Date.now() + 3600_000) },
  });
  const r = await lo.reconcileQueuedLeads(new Date());
  assert.ok(r.devolvidos >= 1 && r.finalizados >= 1);
  const a = await lerLead(cli.id, lead.id);
  assert.equal(a.notifyStatus, "RETRY");
  assert.equal(a.notifyAttempts, 1);
  assert.equal((await lerLead(cli.id, l2.id)).notifyStatus, "SENT");
});

test("9. resolveOutboxChip com o banco: chip apontado do cliente serve; sem apontamento, null", { skip }, async () => {
  const { prisma, lo } = await carregar();
  const { cli, chip } = await cenario();
  assert.equal(await lo.resolveOutboxChip(cli.organizationId, cli.id), null);
  await prisma.appSetting.create({ data: { organizationId: cli.organizationId, key: lo.OUTBOX_CHIP_KEY, value: { instanceKey: chip.instanceKey } } });
  assert.equal(await lo.resolveOutboxChip(cli.organizationId, cli.id), chip.instanceKey);
});

test("10. reenvio com o lead ainda em QUEUED: o lead fica com o resultado do reenvio, não com o do 1º aviso", { skip }, async () => {
  const { prisma, lo, ex } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  const base = { clientId: cli.id, leadId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001"], text: TEXTO, email: { sent: 0, failed: 0 }, note: null, now: MEIO_DIA() };
  await lo.queueLeadNotify({ ...base, sourceId: lead.id, guard: { notifyNextAt: lease } });
  const reenvio = lo.leadSourceId(lead.id, "abc");
  await lo.queueLeadNotify({ ...base, sourceId: reenvio, guard: {} });
  const todas = await linhas(cli.id);
  const primeira = todas.find((x) => x.sourceId === lead.id)!;
  const segunda = todas.find((x) => x.sourceId === reenvio)!;
  // reenvio falha de vez
  await prisma.whatsAppOutbox.update({ where: { id: segunda.id }, data: { attempts: 3 } });
  const s2 = await prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id: segunda.id } });
  await ex.processOutboxRow(s2, await ctxFalso(gatewayFalso(async () => { throw new Error("EvoGo 500"); })), MEIO_DIA(), await depsReais());
  assert.equal((await lerLead(cli.id, lead.id)).notifyStatus, "FAILED");
  // a linha do 1º aviso fecha depois: não muda o lead
  await ex.processOutboxRow(primeira, await ctxFalso(gatewayFalso()), new Date(MEIO_DIA().getTime() + 3600_000), await depsReais());
  assert.equal((await lerLead(cli.id, lead.id)).notifyStatus, "FAILED");
});

test("10b. reenvio em QUEUED: a linha do 1º aviso fechando antes não fecha o lead; o reenvio fecha", { skip }, async () => {
  const { lo, ex } = await carregar();
  const { cli, chip, lead, lease } = await cenario();
  const base = { clientId: cli.id, leadId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001"], text: TEXTO, email: { sent: 0, failed: 0 }, note: null, now: MEIO_DIA() };
  await lo.queueLeadNotify({ ...base, sourceId: lead.id, guard: { notifyNextAt: lease } });
  const reenvio = lo.leadSourceId(lead.id, "def");
  await lo.queueLeadNotify({ ...base, sourceId: reenvio, guard: {} });
  const todas = await linhas(cli.id);
  await ex.processOutboxRow(todas.find((x) => x.sourceId === lead.id)!, await ctxFalso(gatewayFalso()), MEIO_DIA(), await depsReais());
  assert.equal((await lerLead(cli.id, lead.id)).notifyStatus, "QUEUED");
  await ex.processOutboxRow(todas.find((x) => x.sourceId === reenvio)!, await ctxFalso(gatewayFalso()), new Date(MEIO_DIA().getTime() + 3600_000), await depsReais());
  const l = await lerLead(cli.id, lead.id);
  assert.equal(l.notifyStatus, "SENT");
  assert.equal(lo.currentSourceId(l.notifyChannels), reenvio);
});

test("11. chave desligada: lead QUEUED vencido sem linha volta a RETRY pela varredura (caminho de hoje)", { skip }, async () => {
  const { prisma, lo } = await carregar();
  const old = process.env.LEAD_NOTIFY_OUTBOX_ENABLED;
  delete process.env.LEAD_NOTIFY_OUTBOX_ENABLED;
  try {
    const { cli, lead } = await cenario();
    await prisma.adsLead.update({
      where: { clientId_id: { clientId: cli.id, id: lead.id } },
      data: { notifyStatus: "QUEUED", notifyNextAt: new Date(Date.now() - 60_000), notifyChannels: { whatsapp: { status: "QUEUED", sourceId: lead.id } } },
    });
    await lo.reconcileQueuedLeads(new Date());
    const l = await lerLead(cli.id, lead.id);
    assert.equal(l.notifyStatus, "RETRY");
    assert.equal(l.notifiedAt, null);
    assert.ok(l.notifyNextAt && l.notifyNextAt.getTime() <= Date.now());
  } finally {
    if (old !== undefined) process.env.LEAD_NOTIFY_OUTBOX_ENABLED = old;
  }
});

test("V7-3: finalizador da geração antiga não sobrescreve o reenvio que confirmou no meio; a linha do reenvio sai", { skip }, async () => {
  const { prisma, lo } = await carregar();
  const ln = await import("./leadNotify.js");
  const { cli, chip, lead, lease } = await cenario();
  const old = lo.leadSourceId(lead.id, "rotold1");
  const base = { clientId: cli.id, leadId: lead.id, instanceKey: chip.instanceKey, phones: ["5511999990001"], text: TEXTO, email: { sent: 0, failed: 0 }, note: null, now: MEIO_DIA() };
  await lo.queueLeadNotify({ ...base, sourceId: old, guard: { notifyNextAt: lease } });
  await prisma.whatsAppOutbox.updateMany({ where: { clientId: cli.id, sourceId: old }, data: { status: "SENT" } });
  const manual = lo.leadSourceId(lead.id, "manual1");
  let raced = false;
  const db = {
    whatsAppOutbox: prisma.whatsAppOutbox,
    adsLead: {
      findUnique: (a: never) => prisma.adsLead.findUnique(a),
      updateMany: async (a: never) => {
        if (!raced) {
          raced = true;
          // o reenvio manual confirma entre a leitura do finalizador e a escrita dele
          assert.equal(await lo.queueLeadNotify({ ...base, sourceId: manual, guard: {} }), true);
        }
        return prisma.adsLead.updateMany(a);
      },
    },
  };
  await lo.syncLeadNotify(db as never, { clientId: cli.id, sourceId: old });
  assert.ok(raced);
  const l = await lerLead(cli.id, lead.id);
  assert.equal((l.notifyChannels as { whatsapp: { sourceId: string } }).whatsapp.sourceId, manual, "finalizador antigo repôs a geração dele");
  assert.equal(l.notifyStatus, "QUEUED");
  assert.equal(await ln.queuedLeadOwnerHold(cli.id, manual), null, "a guarda cancelou o reenvio manual");
});
