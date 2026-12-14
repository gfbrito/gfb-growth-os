/**
 * Caracterização de processOutboxRow contra o banco de teste (0.26a).
 * Fixa o que o executor faz HOJE com SQL de verdade: reserveSlot, recordInstanceResult, updateMany com
 * filtro de estado e syncSource. Gateway e ctx são falsos; reserveSlot, recordInstanceResult e isOptedOut são os reais.
 * Linhas "// HOJE:" marcam comportamento que a 0.26b ou a 0.8 vão mudar; "// 0.8:" marca o que a 0.8 já mudou.
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";

type Fabrica = ReturnType<typeof novaFabrica>;
type OutboxDeps = import("./outbox.executor.js").OutboxDeps;
type TickContext = import("./tickContext.js").TickContext;

const fabricas: Fabrica[] = [];
after(async () => {
  if (!enabled) return;
  const { prisma } = await import("../../services/db.js");
  for (const f of fabricas) {
    await prisma.launchInboxMessage.deleteMany({ where: { id: { startsWith: f.prefixo } } });
    await f.limpar();
  }
  await prisma.$disconnect();
});

async function carregar() {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const ex = await import("./outbox.executor.js");
  const gate = await import("./sendGate.js");
  const { GatewayUnsupportedError } = await import("./gateway.js");
  return { prisma, ex, gate, GatewayUnsupportedError };
}

type Envio = (n: number) => Promise<{ providerMessageId: string | null }>;

/** Gateway falso: conta chamadas; `envio` decide o que cada chamada devolve ou lança. */
function gatewayFalso(envio: Envio = async (n) => ({ providerMessageId: `pm-${n}` })) {
  const g = {
    chamadas: 0,
    sendText: async () => envio(++g.chamadas),
    sendMedia: async () => envio(++g.chamadas),
  };
  return g;
}

/** ctx falso: cliente lido do banco (pausa inclusa), gateway sempre carregado. */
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

async function depsReais(db?: OutboxDeps["db"]): Promise<OutboxDeps> {
  const { prisma, gate } = await carregar();
  return {
    db: db ?? prisma,
    gate: { reserveSlot: gate.reserveSlot, recordInstanceResult: gate.recordInstanceResult, isOptedOut: gate.isOptedOut },
    sendAllowed: async () => ({ ok: true }) as never,
    ensureSystemTask: (async () => undefined) as never,
  };
}

/** Cliente, chip conectado (novo a cada caso, por causa do intervalo mínimo) e linha da fila. */
async function cenario(extraLinha: Record<string, unknown> = {}, extraCliente: Record<string, unknown> = {}) {
  const f = novaFabrica();
  fabricas.push(f);
  const cli = await f.cliente(null, extraCliente);
  const chip = await f.chip(cli, { status: "CONNECTED" });
  const linha = await f.linhaFila(cli, { instanceKey: chip.instanceKey, ...extraLinha });
  return { f, cli, chip, linha };
}

async function lerChip(instanceKey: string) {
  const { prisma } = await import("../../services/db.js");
  return prisma.whatsAppInstance.findUniqueOrThrow({ where: { instanceKey } });
}

async function lerLinha(id: string) {
  const { prisma } = await import("../../services/db.js");
  return prisma.whatsAppOutbox.findUniqueOrThrow({ where: { id } });
}

/** Mensagem de chat ligada à linha (outboxId), em QUEUED. */
async function mensagemDaLinha(f: Fabrica, cli: { id: string }, linhaId: string) {
  const conv = await f.conversa(cli);
  return f.mensagemChat(conv, { sender: "AGENT", status: "QUEUED", outboxId: linhaId });
}

/** Resposta da inbox de lançamento (sem chave estrangeira; o after apaga pelo prefixo). */
async function respostaInbox(f: Fabrica, n: number) {
  const { prisma } = await import("../../services/db.js");
  return prisma.launchInboxMessage.create({
    data: {
      id: `${f.prefixo}-inbox-${n}`,
      launchId: `${f.prefixo}-launch`,
      participantPhone: "5511955550000",
      origin: "PRIVATE",
      messageText: "pergunta",
      status: "QUEUED",
      receivedAt: new Date(),
    },
  });
}

test("1. envio ok: SENT com sentAt e providerMessageId, chip zera falhas e soma 1, chat SENT", { skip }, async () => {
  const { prisma, ex } = await carregar();
  const { f, cli, chip, linha } = await cenario();
  await prisma.whatsAppInstance.update({ where: { id: chip.id }, data: { consecutiveFailures: 2 } });
  const msg = await mensagemDaLinha(f, cli, linha.id);
  const gw = gatewayFalso();

  const r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais());

  assert.equal(r, "SENT");
  assert.equal(gw.chamadas, 1);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "SENT");
  assert.equal(l.attempts, 1);
  assert.ok(l.sentAt instanceof Date);
  assert.equal(l.providerMessageId, "pm-1");
  assert.equal(l.statusReason, null);
  const c = await lerChip(chip.instanceKey);
  assert.equal(c.consecutiveFailures, 0);
  assert.equal(c.sentTodayCount, 1);
  assert.ok(c.nextSendAt && c.nextSendAt.getTime() > Date.now());
  const m = await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } });
  assert.equal(m.status, "SENT");
  assert.equal(m.statusReason, null);
});

test("2. HOLD de linha em SENDING (aluguel vencido, cliente pausado): volta a RETRY, attempts igual, sem gateway", { skip }, async () => {
  const { ex } = await carregar();
  const { linha, chip } = await cenario({ status: "SENDING", attempts: 2 }, { whatsappSendsPausedAt: new Date() });
  const gw = gatewayFalso();
  const now = new Date();

  const r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), now, await depsReais());

  assert.equal(r, "HOLD");
  assert.equal(gw.chamadas, 0);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "RETRY");
  assert.equal(l.attempts, 2);
  assert.equal(l.statusReason, "envios do cliente pausados (freio de emergência)");
  assert.equal(l.nextAttemptAt.getTime(), now.getTime() + 5 * 60_000);
  assert.equal((await lerChip(chip.instanceKey)).sentTodayCount, 0);
});

test("3. SENDING com attempts >= MAX_ATTEMPTS: FAILED com o motivo de reinício, sem gateway", { skip }, async () => {
  const { prisma, ex } = await carregar();
  const { f, cli, linha, chip } = await cenario({ status: "SENDING", attempts: ex.MAX_ATTEMPTS });
  const msg = await mensagemDaLinha(f, cli, linha.id);
  const gw = gatewayFalso();

  const r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais());

  assert.equal(r, "FAILED");
  assert.equal(gw.chamadas, 0);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "FAILED");
  assert.equal(l.attempts, ex.MAX_ATTEMPTS);
  assert.equal(l.statusReason, "envio interrompido (reinício do servidor) na última tentativa");
  const m = await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } });
  assert.equal(m.status, "FAILED");
  assert.equal(m.statusReason, "envio interrompido (reinício do servidor) na última tentativa");
  assert.equal((await lerChip(chip.instanceKey)).sentTodayCount, 0);
});

test("4. claim concorrente: SKIP_CLAIM, zero chamadas ao gateway, vaga do chip já gasta", { skip }, async () => {
  const { prisma, ex } = await carregar();
  const { linha, chip } = await cenario();
  // Outro executor pegou a linha depois da leitura: o objeto em mãos ficou velho
  await prisma.whatsAppOutbox.update({ where: { id: linha.id }, data: { status: "SENDING", attempts: 1 } });
  const gw = gatewayFalso();

  const r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais());

  assert.equal(r, "SKIP_CLAIM");
  assert.equal(gw.chamadas, 0);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "SENDING");
  assert.equal(l.attempts, 1);
  // HOJE: reserveSlot vem antes do claim, então a vaga conta sem envio
  assert.equal((await lerChip(chip.instanceKey)).sentTodayCount, 1);
});

test("5. expiração: expiresAt no passado vira NOT_SENT sem gateway", { skip }, async () => {
  const { ex } = await carregar();
  const { linha, chip } = await cenario({ expiresAt: new Date(Date.now() - 60_000) });
  const gw = gatewayFalso();

  const r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais());

  assert.equal(r, "NOT_SENT");
  assert.equal(gw.chamadas, 0);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "NOT_SENT");
  assert.equal(l.attempts, 0);
  assert.equal(l.statusReason, "não enviado: ficou segurado até expirar");
  assert.equal((await lerChip(chip.instanceKey)).sentTodayCount, 0);
});

// Base da 0.17: resultado por sourceType às 23h de Brasília (fora da janela 08h–21h).
// sourceType existentes hoje (grep em src): CHAT, LAUNCH_INBOX, LAUNCH_MESSAGE, CRM_BROADCAST.
const JANELA_23H: Array<{ sourceType: string; retorno: string; status: string; chamadas: number }> = [
  { sourceType: "CHAT", retorno: "SENT", status: "SENT", chamadas: 1 },
  { sourceType: "LAUNCH_INBOX", retorno: "SENT", status: "SENT", chamadas: 1 },
  { sourceType: "LAUNCH_MESSAGE", retorno: "HOLD", status: "PENDING", chamadas: 0 },
  { sourceType: "CRM_BROADCAST", retorno: "HOLD", status: "PENDING", chamadas: 0 },
];

test("6. janela de horário por sourceType às 23h de Brasília", { skip }, async () => {
  const { ex, gate } = await carregar();
  const now = new Date("2026-12-14T02:00:00.000Z"); // 23:00 BRT de 13/12
  assert.equal(gate.brtHour(now), 23);
  const obtido: typeof JANELA_23H = [];
  for (const esperado of JANELA_23H) {
    const { linha } = await cenario({ sourceType: esperado.sourceType, expiresAt: new Date(now.getTime() + 24 * 3600_000) });
    const gw = gatewayFalso();
    const retorno = await ex.processOutboxRow(linha as never, await ctxFalso(gw), now, await depsReais());
    const l = await lerLinha(linha.id);
    obtido.push({ sourceType: esperado.sourceType, retorno, status: l.status, chamadas: gw.chamadas });
    if (retorno === "HOLD") {
      assert.equal(l.statusReason, "fora da janela de envio (08h–21h)");
      assert.equal(l.nextAttemptAt.toISOString(), "2026-12-14T11:05:00.000Z"); // 08:05 BRT
    }
  }
  assert.deepEqual(obtido, JANELA_23H);
});

test("7. syncSource: NOT_SENT e FAILED chegam ao chat e à inbox com o motivo; SENT na inbox grava repliedAt", { skip }, async () => {
  const { prisma, ex } = await carregar();
  const boom = () => gatewayFalso(async () => {
    throw new Error("boom");
  });
  const passado = new Date(Date.now() - 60_000);
  const expirou = "não enviado: ficou segurado até expirar";
  const falhou = `falhou ${ex.MAX_ATTEMPTS} vezes: boom`;

  // CHAT
  for (const [extra, gw, status, motivo] of [
    [{ expiresAt: passado }, gatewayFalso(), "NOT_SENT", expirou],
    [{ status: "RETRY", attempts: ex.MAX_ATTEMPTS - 1 }, boom(), "FAILED", falhou],
  ] as const) {
    const { f, cli, linha } = await cenario(extra);
    const msg = await mensagemDaLinha(f, cli, linha.id);
    assert.equal(await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais()), status);
    const m = await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } });
    assert.deepEqual({ status: m.status, statusReason: m.statusReason }, { status, statusReason: motivo }, `CHAT ${status}`);
  }

  // LAUNCH_INBOX
  for (const [extra, gw, status, motivo] of [
    [{ expiresAt: passado }, gatewayFalso(), "NOT_SENT", expirou],
    [{ status: "RETRY", attempts: ex.MAX_ATTEMPTS - 1 }, boom(), "FAILED", falhou],
    [{}, gatewayFalso(), "SENT", null],
  ] as const) {
    const f = novaFabrica();
    fabricas.push(f);
    const inbox = await respostaInbox(f, 1);
    const cli = await f.cliente();
    const chip = await f.chip(cli, { status: "CONNECTED" });
    const linha = await f.linhaFila(cli, { instanceKey: chip.instanceKey, sourceType: "LAUNCH_INBOX", sourceId: inbox.id, ...extra });
    const antes = Date.now();
    assert.equal(await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais()), status);
    const m = await prisma.launchInboxMessage.findUniqueOrThrow({ where: { id: inbox.id } });
    assert.deepEqual({ status: m.status, statusReason: m.statusReason }, { status, statusReason: motivo }, `LAUNCH_INBOX ${status}`);
    if (status === "SENT") assert.ok(m.repliedAt && m.repliedAt.getTime() >= antes, "repliedAt gravado");
    else assert.equal(m.repliedAt, null);
  }
});

test("8. NOT_SENT por GatewayUnsupportedError: a vaga reservada no chip não volta", { skip }, async () => {
  const { ex, GatewayUnsupportedError } = await carregar();
  const { linha, chip } = await cenario();
  const gw = gatewayFalso(async () => {
    throw new GatewayUnsupportedError("gateway sem suporte a isto");
  });

  const r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais());

  assert.equal(r, "NOT_SENT");
  assert.equal(gw.chamadas, 1);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "NOT_SENT");
  assert.equal(l.statusReason, "não enviado: gateway sem suporte a isto");
  const c = await lerChip(chip.instanceKey);
  // HOJE: a vaga do dia fica gasta mesmo sem envio
  assert.equal(c.sentTodayCount, 1);
  assert.equal(c.consecutiveFailures, 0);
});

test("9. erro do gateway na 1ª tentativa: RETRY em 1 min, chip com 1 falha", { skip }, async () => {
  const { ex } = await carregar();
  const { linha, chip } = await cenario();
  const gw = gatewayFalso(async () => {
    throw new Error("timeout");
  });

  const antes = Date.now();
  const r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais());
  const depois = Date.now();

  assert.equal(r, "RETRY");
  assert.equal(gw.chamadas, 1);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "RETRY");
  assert.equal(l.attempts, 1);
  assert.equal(l.statusReason, "falhou (tentativa 1): timeout");
  const t = l.nextAttemptAt.getTime();
  assert.ok(t >= antes + 60_000 && t <= depois + 60_000, `nextAttemptAt ${l.nextAttemptAt.toISOString()} fora de agora + 1 min`);
  const c = await lerChip(chip.instanceKey);
  assert.equal(c.consecutiveFailures, 1);
  assert.equal(c.status, "CONNECTED");
});

test("10. settle lança depois do envio ok: 1 chamada ao gateway, chip sem falha, linha em SENDING", { skip }, async () => {
  const { prisma, ex } = await carregar();
  const { f, cli, linha, chip } = await cenario();
  const msg = await mensagemDaLinha(f, cli, linha.id);
  const db = {
    whatsAppInstance: prisma.whatsAppInstance,
    chatMessage: prisma.chatMessage,
    launchInboxMessage: prisma.launchInboxMessage,
    whatsAppOutbox: {
      updateMany: async (a: { data: { status?: string } }) => {
        if (a.data.status === "SENT") throw new Error("banco caiu no settle");
        return prisma.whatsAppOutbox.updateMany(a as never);
      },
    },
  };
  const gw = gatewayFalso();

  const r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais(db));

  // 0.8: envio aceito e não gravado não conta como falha do chip; a linha espera o aluguel vencer (D22)
  assert.equal(r, "SENT_UNSAVED");
  assert.equal(gw.chamadas, 1);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "SENDING");
  assert.equal(l.attempts, 1);
  assert.equal(l.statusReason, null);
  assert.equal(l.sentAt, null);
  assert.equal(l.providerMessageId, null);
  const c = await lerChip(chip.instanceKey);
  assert.equal(c.consecutiveFailures, 0);
  assert.equal(c.sentTodayCount, 1);
  assert.equal((await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } })).status, "QUEUED");
});

test("10b. 0.8 chave ligada: RECIPIENT vira NOT_SENT, chip sem falha nova e vaga do dia gasta", { skip }, async () => {
  const { prisma, ex } = await carregar();
  const { ProviderSendError } = await import("./gateway.js");
  const { f, cli, linha, chip } = await cenario();
  const msg = await mensagemDaLinha(f, cli, linha.id);
  await prisma.whatsAppInstance.update({ where: { instanceKey: chip.instanceKey }, data: { consecutiveFailures: 2 } });
  const gw = gatewayFalso(async () => {
    throw new ProviderSendError("EvoGo 400: numero invalido", 400, "RECIPIENT");
  });

  process.env.PROVIDER_ERROR_CLASSES_ENABLED = "1";
  let r: string;
  try {
    r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais());
  } finally {
    delete process.env.PROVIDER_ERROR_CLASSES_ENABLED;
  }

  assert.equal(r, "NOT_SENT");
  assert.equal(gw.chamadas, 1);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "NOT_SENT");
  assert.equal(l.attempts, 1);
  assert.equal(l.statusReason, "não enviado: o WhatsApp recusou o número (erro 400)");
  const c = await lerChip(chip.instanceKey);
  assert.equal(c.consecutiveFailures, 2);
  // A vaga reservada não volta (como no caso 8)
  assert.equal(c.sentTodayCount, 1);
  assert.equal(c.status, "CONNECTED");
  const m = await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } });
  assert.equal(m.status, "NOT_SENT");
  assert.equal(m.statusReason, "não enviado: o WhatsApp recusou o número (erro 400)");
});

test("11. settle devolve false depois do envio ok (aluguel mudou): retorno SENT, linha fica em SENDING", { skip }, async () => {
  const { prisma, ex } = await carregar();
  const { f, cli, linha, chip } = await cenario();
  const msg = await mensagemDaLinha(f, cli, linha.id);
  const outroAluguel = new Date(Date.now() + 10 * 60_000);
  const gw = gatewayFalso(async (n) => {
    await prisma.whatsAppOutbox.update({ where: { id: linha.id }, data: { nextAttemptAt: outroAluguel } });
    return { providerMessageId: `pm-${n}` };
  });

  const r = await ex.processOutboxRow(linha as never, await ctxFalso(gw), new Date(), await depsReais());

  // HOJE: devolve SENT, mas nada foi gravado como enviado
  assert.equal(r, "SENT");
  assert.equal(gw.chamadas, 1);
  const l = await lerLinha(linha.id);
  assert.equal(l.status, "SENDING");
  assert.equal(l.attempts, 1);
  assert.equal(l.nextAttemptAt.getTime(), outroAluguel.getTime());
  assert.equal(l.sentAt, null);
  assert.equal(l.providerMessageId, null);
  const c = await lerChip(chip.instanceKey);
  assert.equal(c.consecutiveFailures, 0);
  assert.equal(c.sentTodayCount, 1);
  assert.equal((await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } })).status, "QUEUED");
});
