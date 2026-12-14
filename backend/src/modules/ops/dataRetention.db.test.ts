/**
 * Ensaio com banco da limpeza periódica (1B.7): o DELETE em lotes contra um Postgres de verdade.
 *   ALLOW_DB_TESTS=1 NODE_ENV=test node --import tsx --test src/modules/ops/dataRetention.db.test.ts
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const DAY = 86400_000;
const NOW = new Date("2026-12-13T12:00:00.000Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

async function semear(tag: string, velhas: number) {
  const { prisma } = await import("../../services/db.js");
  const orgId = `${tag}-org`;
  const clientId = `${tag}-cli`;
  const launchId = `${tag}-lan`;
  await prisma.organization.create({ data: { id: orgId, name: `${tag} org`, slug: `${tag}-org` } });
  await prisma.client.create({ data: { id: clientId, organizationId: orgId, name: `${tag} cliente`, slug: `${tag}-cli`, createdAt: NOW, updatedAt: NOW } });
  await prisma.launch.create({ data: { id: launchId, clientId, name: `${tag} lançamento`, slug: `${tag}-lan`, groupNamePattern: "Grupo {n}", createdAt: NOW } });
  const entrega = (i: number, occurredAt: Date) => ({ webhookId: `${tag}-wh`, launchId, event: "teste", status: 200, occurredAt, payload: {} });
  const dias = (i: number) => 31 + (i % 30); // 31 a 60 dias
  await prisma.launchWebhookDelivery.createMany({
    data: [
      ...Array.from({ length: velhas }, (_, i) => entrega(i, ago(dias(i)))),
      ...Array.from({ length: 10 }, (_, i) => entrega(i, ago(29))),
      ...Array.from({ length: 10 }, (_, i) => entrega(i, NOW)),
    ],
  });
  const expiresAt = new Date(NOW.getTime() + DAY);
  const linha = (status: string, i: number, createdAt: Date) => ({
    clientId, sourceType: tag, sourceId: `${tag}-${status}-${i}`, recipient: `${tag}-${status}-${i}`, recipientKind: "GROUP", text: "oi", status, expiresAt, createdAt,
  });
  await prisma.whatsAppOutbox.createMany({
    data: [
      ...["SENT", "SENT", "SENT", "FAILED", "FAILED"].map((s, i) => linha(s, i, ago(91))),
      ...["PENDING", "PENDING", "PENDING", "RETRY", "RETRY"].map((s, i) => linha(s, i, ago(91))),
      ...["SENT", "SENT", "SENT", "FAILED", "FAILED"].map((s, i) => linha(s, i + 10, NOW)),
    ],
  });
  return { prisma, orgId, clientId, launchId };
}

async function limpar(tag: string) {
  const { prisma } = await import("../../services/db.js");
  await prisma.whatsAppOutbox.deleteMany({ where: { sourceType: tag } });
  await prisma.launchWebhookDelivery.deleteMany({ where: { launchId: `${tag}-lan` } });
  await prisma.launch.deleteMany({ where: { id: `${tag}-lan` } });
  await prisma.client.deleteMany({ where: { id: `${tag}-cli` } });
  await prisma.organization.deleteMany({ where: { id: `${tag}-org` } });
}

test("limpeza no Postgres: só sai entrega com mais de 30 dias, em 3 lotes, e a fila só é contada", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { runRetentionOnce } = await import("./dataRetention.js");
  const tag = `ret${Date.now().toString(36)}a`;
  try {
    // Linha de base: outros arquivos de teste podem ter deixado linhas velhas no mesmo banco.
    const base = await runRetentionOnce({ deleteEnabled: false, now: NOW });
    const { prisma, launchId, clientId } = await semear(tag, 2500);
    const entregas = () => prisma.launchWebhookDelivery.count({ where: { launchId } });
    const fila = () => prisma.whatsAppOutbox.count({ where: { clientId } });
    assert.equal(await entregas(), 2520);
    assert.equal(await fila(), 15);

    // Só conta
    const conta = await runRetentionOnce({ deleteEnabled: false, now: NOW });
    assert.equal(conta.webhookDeliveriesOld - base.webhookDeliveriesOld, 2500);
    assert.equal(conta.outboxFinalOld - base.outboxFinalOld, 5);
    assert.equal(conta.webhookDeliveriesDeleted, 0);
    assert.equal(conta.webhookBatches, 0);
    assert.equal(await entregas(), 2520);
    assert.equal(await fila(), 15);

    // Apaga: 2.500 velhas, as de 29 dias e as de hoje ficam
    const t0 = Date.now();
    const apaga = await runRetentionOnce({ deleteEnabled: true, now: NOW });
    console.log(`Apagou ${apaga.webhookDeliveriesDeleted} em ${apaga.webhookBatches} lotes, ${Date.now() - t0} ms no total`);
    assert.equal(apaga.webhookDeliveriesDeleted - base.webhookDeliveriesOld, 2500);
    assert.equal(apaga.webhookBatches, Math.ceil(apaga.webhookDeliveriesOld / 1000));
    if (base.webhookDeliveriesOld === 0) {
      assert.equal(apaga.webhookDeliveriesDeleted, 2500);
      assert.equal(apaga.webhookBatches, 3);
    }
    assert.equal(await entregas(), 20);
    const sobraveis = await prisma.launchWebhookDelivery.findMany({ where: { launchId }, select: { occurredAt: true } });
    assert.ok(sobraveis.every((d) => d.occurredAt.getTime() >= ago(30).getTime()));
    assert.equal(await fila(), 15);
    assert.equal(apaga.outboxFinalOld - base.outboxFinalOld, 5);

    // Segunda chamada: nada a apagar nem a contar
    const outra = await runRetentionOnce({ deleteEnabled: true, now: NOW });
    assert.equal(outra.webhookDeliveriesOld, 0);
    assert.equal(outra.webhookDeliveriesDeleted, 0);
    assert.equal(outra.webhookBatches, 0);
    assert.equal(await entregas(), 20);
    assert.equal(await fila(), 15);
  } finally {
    await limpar(tag);
  }
});

test("limpeza no Postgres: o teto de lotes para o ciclo e o resto sai na chamada seguinte", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { runRetentionOnce } = await import("./dataRetention.js");
  const tag = `ret${Date.now().toString(36)}b`;
  try {
    const { prisma, launchId } = await semear(tag, 250);
    const entregas = () => prisma.launchWebhookDelivery.count({ where: { launchId } });
    // Lote 100 e teto 2: 250 velhas pedem 3 lotes, o ciclo para em 2.
    const base = await prisma.launchWebhookDelivery.count({ where: { occurredAt: { lt: ago(30) }, NOT: { launchId } } });
    assert.equal(base, 0, "o banco do ensaio tem entrega velha de outro teste");
    const um = await runRetentionOnce({ deleteEnabled: true, now: NOW, batchSize: 100, maxBatches: 2 });
    assert.equal(um.webhookBatches, 2);
    assert.equal(um.webhookDeliveriesDeleted, 200);
    assert.equal(await entregas(), 70);

    const dois = await runRetentionOnce({ deleteEnabled: true, now: NOW, batchSize: 100, maxBatches: 2 });
    assert.equal(dois.webhookDeliveriesOld, 50);
    assert.equal(dois.webhookDeliveriesDeleted, 50);
    assert.equal(dois.webhookBatches, 1);
    assert.equal(await entregas(), 20);

    const tres = await runRetentionOnce({ deleteEnabled: true, now: NOW, batchSize: 100, maxBatches: 2 });
    assert.equal(tres.webhookDeliveriesDeleted, 0);
    assert.equal(tres.webhookBatches, 0);
  } finally {
    await limpar(tag);
  }
});
