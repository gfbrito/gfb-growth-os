/**
 * Ensaio com banco da guarda automática (2.5): Postgres de verdade, SQL de verdade.
 *   ALLOW_DB_TESTS=1 NODE_ENV=test node --import tsx --test src/modules/ops/guardaAutomatica.db.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const VELHO = new Date(Date.now() - 40 * 86400_000);

async function semear(tag: string) {
  const { prisma } = await import("../../services/db.js");
  const orgId = `${tag}-org`;
  const vivo = `${tag}-vivo`;
  const sumido = `${tag}-sumido`; // sem linha em clients
  await prisma.organization.create({ data: { id: orgId, name: `${tag} org`, slug: `${tag}-org` } });
  await prisma.client.create({ data: { id: vivo, organizationId: orgId, name: `${tag} vivo`, slug: `${tag}-vivo`, createdAt: new Date(), updatedAt: new Date() } });
  const conversa = (id: string, clientId: string) =>
    prisma.chatConversation.create({ data: { id, clientId, phone: "0", contactName: "x", contactPhone: "0", chipKey: "k", stage: "novo" } });
  const msgs = (conversationId: string, clientId: string | null, n: number) =>
    prisma.chatMessage.createMany({ data: Array.from({ length: n }, (_, i) => ({ id: `${conversationId}-m${i}`, conversationId, clientId, sender: "CONTACT", text: "", status: "RECEIVED", createdAt: VELHO })) });
  await conversa(`${tag}-cv1`, vivo);
  await msgs(`${tag}-cv1`, vivo, 3);
  await prisma.chatConversationNote.create({ data: { clientId: vivo, organizationId: orgId, conversationId: `${tag}-cv1`, text: "nota" } });
  await conversa(`${tag}-cs1`, sumido);
  await msgs(`${tag}-cs1`, sumido, 7);
  await conversa(`${tag}-cs2`, sumido);
  await msgs(`${tag}-cs2`, null, 2);
  await conversa(`${tag}-cs3`, sumido);
  // Conversa recente do cliente sumido: mensagem de hoje, não sai (30 dias).
  await conversa(`${tag}-cs4`, sumido);
  await prisma.chatMessage.create({ data: { id: `${tag}-cs4-hoje`, conversationId: `${tag}-cs4`, clientId: sumido, sender: "CONTACT", text: "", status: "RECEIVED" } });
  return { prisma, orgId, vivo, sumido };
}

async function limpar(tag: string) {
  const { prisma } = await import("../../services/db.js");
  await prisma.chatConversationNote.deleteMany({ where: { conversationId: { startsWith: tag } } });
  await prisma.chatMessage.deleteMany({ where: { conversationId: { startsWith: tag } } });
  await prisma.chatConversation.deleteMany({ where: { id: { startsWith: tag } } });
  await prisma.client.deleteMany({ where: { id: { in: [`${tag}-vivo`, `${tag}-sumido`] } } });
  await prisma.organization.deleteMany({ where: { id: `${tag}-org` } });
}

test("guarda no Postgres: simular não apaga; apagar tira só o cliente sumido, em lotes, e para no teto", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { runGuardaOnce } = await import("./guardaAutomatica.js");
  const tag = `gua${Date.now().toString(36)}a`;
  try {
    const { prisma, vivo, sumido } = await semear(tag);
    const db = prisma as never;
    const contar = async (clientId: string) => ({
      conversas: await prisma.chatConversation.count({ where: { clientId } }),
      mensagens: await prisma.chatMessage.count({ where: { conversationId: { startsWith: tag }, OR: [{ clientId }, { clientId: null }] } }),
    });

    const sim = await runGuardaOnce({ modo: "simular", db });
    assert.ok(sim.clientes.includes(sumido));
    assert.ok(!sim.clientes.includes(vivo));
    assert.ok(sim.conversas >= 3 && sim.mensagens >= 9);
    assert.deepEqual(await contar(sumido), { conversas: 4, mensagens: 10 });

    // Teto: lote de 2 e um lote só por ciclo.
    const um = await runGuardaOnce({ modo: "apagar", db, lote: 2, maxLotes: 1 });
    assert.equal(um.lotes, 1);
    assert.equal(um.noTeto, true);

    for (let i = 0; i < 50; i++) {
      const s = await runGuardaOnce({ modo: "apagar", db, lote: 2, maxLotes: 5 });
      if (!s.noTeto) break;
    }
    // Só a conversa recente ficou, com a mensagem de hoje.
    assert.deepEqual(await contar(sumido), { conversas: 1, mensagens: 1 });
    assert.equal(await prisma.chatConversation.count({ where: { id: `${tag}-cs4` } }), 1);
    assert.equal(await prisma.chatConversation.count({ where: { clientId: vivo } }), 1);
    assert.equal(await prisma.chatMessage.count({ where: { conversationId: `${tag}-cv1` } }), 3);
    assert.equal(await prisma.chatConversationNote.count({ where: { conversationId: `${tag}-cv1` } }), 1);
  } finally {
    await limpar(tag);
  }
});

test("guarda no Postgres: mensagem de outro cliente segura a conversa e o ciclo não gira à toa", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { runGuardaOnce } = await import("./guardaAutomatica.js");
  const tag = `gua${Date.now().toString(36)}b`;
  try {
    const { prisma, vivo, sumido } = await semear(tag);
    await prisma.chatMessage.create({ data: { id: `${tag}-alheia`, conversationId: `${tag}-cs3`, clientId: vivo, sender: "CONTACT", text: "", status: "RECEIVED", createdAt: VELHO } });
    const s = await runGuardaOnce({ modo: "apagar", db: prisma as never, lote: 500, maxLotes: 20 });
    assert.equal(s.noTeto, false);
    assert.equal(await prisma.chatMessage.count({ where: { id: `${tag}-alheia` } }), 1);
    assert.deepEqual((await prisma.chatConversation.findMany({ where: { clientId: sumido }, select: { id: true }, orderBy: { id: "asc" } })).map((c) => c.id), [`${tag}-cs3`, `${tag}-cs4`]);
  } finally {
    await limpar(tag);
  }
});

test("guarda no Postgres: com a trava ocupada por outra conexão, nada é apagado", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { runGuardaOnce } = await import("./guardaAutomatica.js");
  const tag = `gua${Date.now().toString(36)}c`;
  try {
    const { prisma, sumido } = await semear(tag);
    let s: Awaited<ReturnType<typeof runGuardaOnce>> | undefined;
    await prisma.$transaction(async (outra) => {
      await outra.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"guarda-automatica"}, 0))`;
      s = await runGuardaOnce({ modo: "apagar", db: prisma as never });
    }, { timeout: 30_000 });
    assert.equal(s!.travado, true);
    assert.equal(await prisma.chatConversation.count({ where: { clientId: sumido } }), 4);
  } finally {
    await limpar(tag);
  }
});

test("guarda no Postgres: cliente criado entre o SELECT e o DELETE não perde nada", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { runGuardaOnce } = await import("./guardaAutomatica.js");
  const tag = `gua${Date.now().toString(36)}d`;
  try {
    const { prisma, orgId, sumido } = await semear(tag);
    let ganchos = 0;
    const s = await runGuardaOnce({
      modo: "apagar", db: prisma as never,
      antesDoDelete: async (clientId) => {
        if (clientId !== sumido) return;
        ganchos++;
        await prisma.client.create({ data: { id: sumido, organizationId: orgId, name: `${tag} volta`, slug: `${tag}-volta`, createdAt: new Date(), updatedAt: new Date() } });
      },
    });
    assert.equal(ganchos, 1);
    assert.ok(s.clientes.includes(sumido));
    assert.equal(await prisma.chatConversation.count({ where: { clientId: sumido } }), 4);
    assert.equal(await prisma.chatMessage.count({ where: { conversationId: { startsWith: `${tag}-cs` } } }), 10);
  } finally {
    await limpar(tag);
  }
});

test("guarda no Postgres: mais de 5 clientes sumidos aborta sem apagar", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { runGuardaOnce, GuardaAbortada, GUARDA_MAX_ORFAOS } = await import("./guardaAutomatica.js");
  const tag = `gua${Date.now().toString(36)}e`;
  try {
    const { prisma, sumido } = await semear(tag);
    for (let i = 0; i < GUARDA_MAX_ORFAOS; i++) {
      await prisma.chatConversation.create({ data: { id: `${tag}-extra${i}`, clientId: `${tag}-sumido-x${i}`, phone: "0", contactName: "x", contactPhone: "0", chipKey: "k", stage: "novo" } });
    }
    await assert.rejects(runGuardaOnce({ modo: "apagar", db: prisma as never }), GuardaAbortada);
    assert.equal(await prisma.chatConversation.count({ where: { clientId: sumido } }), 4);
    assert.equal(await prisma.chatConversation.count({ where: { id: { startsWith: `${tag}-extra` } } }), GUARDA_MAX_ORFAOS);
    // Simular continua contando e mostra quantos sumidos há.
    const sim = await runGuardaOnce({ modo: "simular", db: prisma as never });
    assert.ok(sim.clientesOrfaos > GUARDA_MAX_ORFAOS);
  } finally {
    await limpar(tag);
  }
});

test("guardaTick lê GUARDA_AUTOMATICA_ENABLED de verdade: desligada não consulta; simular bate o heartbeat", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { guardaTick } = await import("./dataRetention.js");
  const hb = await import("./heartbeat.js");
  const { GUARDA_NOME } = await import("./guardaAutomatica.js");
  const antes = process.env.GUARDA_AUTOMATICA_ENABLED;
  hb.resetHeartbeatsForTests();
  hb.registerScheduler(GUARDA_NOME, { intervalMs: 86400_000 });
  let chamadas = 0;
  const conta = {
    $queryRaw: async () => { chamadas++; return [{ n: 0 }]; },
    $executeRaw: async () => { chamadas++; return 0; },
    $transaction: async () => { chamadas++; return null; },
  };
  try {
    delete process.env.GUARDA_AUTOMATICA_ENABLED;
    await guardaTick({ db: conta as never });
    process.env.GUARDA_AUTOMATICA_ENABLED = "true";
    await guardaTick({ db: conta as never });
    assert.equal(chamadas, 0);
    process.env.GUARDA_AUTOMATICA_ENABLED = "simular";
    await guardaTick({ db: conta as never });
    assert.ok(chamadas > 0);
    let st = hb.heartbeatSnapshot().find((x) => x.name === GUARDA_NOME)!;
    assert.equal(st.ticks, 1);
    assert.equal(st.consecutiveFails, 0);
    // "1" com clients vazia (o falso devolve 0): o freio vira beatFail.
    process.env.GUARDA_AUTOMATICA_ENABLED = "1";
    await guardaTick({ db: conta as never });
    st = hb.heartbeatSnapshot().find((x) => x.name === GUARDA_NOME)!;
    assert.equal(st.consecutiveFails, 1);
    assert.match(st.lastError ?? "", /clients vazia/);
  } finally {
    if (antes === undefined) delete process.env.GUARDA_AUTOMATICA_ENABLED;
    else process.env.GUARDA_AUTOMATICA_ENABLED = antes;
    hb.resetHeartbeatsForTests();
  }
});
