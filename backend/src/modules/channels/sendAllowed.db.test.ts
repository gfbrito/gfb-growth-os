/**
 * Tempo do freio com banco: 300 linhas na fila, `sends.all` desliga depois da linha 100.
 * Passa pelo caminho real do executor (processOutboxRow com SEND_SWITCHES_ENABLED=1) e pelo Postgres.
 *   ALLOW_DB_TESTS=1 NODE_ENV=test node --import tsx --test src/modules/channels/sendAllowed.db.test.ts
 * Sem ALLOW_DB_TESTS=1 pula; com ele, banco fora do padrão (_test, host local) fica vermelho.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const TOTAL = 300;
const BATCH = 10;
const CUT = 100;
const LIMIT_MS = 5_000;

test("sends.all desligada no meio de 300 linhas: nada sai depois do UPDATE e nada se perde", { skip: enabled ? false : "sem ALLOW_DB_TESTS=1" }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { prisma } = await import("../../services/db.js");
  const { SYSTEM_ORG } = await import("../push/push.vapid.js");
  const { sendAllowed, setSwitch, switchHoldText } = await import("./sendAllowed.js");
  const { processOutboxRow } = await import("../whatsapp/outbox.executor.js");
  const { TickContext } = await import("../whatsapp/tickContext.js");

  const tag = `v31db${Date.now().toString(36)}`;
  // Dentro da janela 08h-21h (0.17-b: tipo fora da tabela respeita a janela); sem isso o teste falha de noite.
  const MEIO_DIA_BRT = new Date(`${new Date().toISOString().slice(0, 10)}T15:00:00.000Z`);
  const orgId = `${tag}-org`;
  const clientId = `${tag}-cli`;
  const who = { userId: `${tag}-teste`, motivo: "prova do freio" };
  const prevFlag = process.env.SEND_SWITCHES_ENABLED;
  process.env.SEND_SWITCHES_ENABLED = "1";

  const systemOrgExisted = !!(await prisma.organization.findUnique({ where: { id: SYSTEM_ORG }, select: { id: true } }));
  const sentAt: number[] = []; // hora de cada chamada ao gateway
  const gateway = {
    provider: "TESTE",
    sendText: async () => {
      sentAt.push(Date.now());
      return { providerMessageId: `${tag}-msg` };
    },
  };
  const ctx = new TickContext(async () => gateway as never);
  const deps = { ...(await import("../whatsapp/outbox.executor.js")).defaultOutboxDeps(), db: prisma, sendAllowed: (a: Parameters<typeof sendAllowed>[0]) => sendAllowed(a, prisma) };

  const loadRows = () =>
    prisma.whatsAppOutbox.findMany({ where: { sourceType: tag }, orderBy: { recipient: "asc" } });
  const run = async (rows: Awaited<ReturnType<typeof loadRows>>) => {
    const out: string[] = [];
    for (let i = 0; i < rows.length; i += BATCH) {
      for (const row of rows.slice(i, i + BATCH)) out.push(await processOutboxRow(row, ctx, MEIO_DIA_BRT, deps));
    }
    return out;
  };

  try {
    if (!systemOrgExisted) await prisma.organization.create({ data: { id: SYSTEM_ORG, name: `${tag} sistema`, slug: `${tag}-sistema` } });
    await prisma.organization.create({ data: { id: orgId, name: `${tag} org`, slug: `${tag}-org` } });
    await prisma.client.create({ data: { id: clientId, organizationId: orgId, name: `${tag} cliente`, slug: `${tag}-cli`, createdAt: new Date(), updatedAt: new Date() } });
    await prisma.whatsAppInstance.createMany({
      data: Array.from({ length: TOTAL }, (_, i) => ({
        clientId, name: `${tag} chip ${i}`, instanceKey: `${tag}-chip-${String(i).padStart(3, "0")}`, status: "CONNECTED",
      })),
    });
    const expiresAt = new Date(Date.now() + 24 * 3600_000);
    await prisma.whatsAppOutbox.createMany({
      data: Array.from({ length: TOTAL }, (_, i) => ({
        clientId, instanceKey: `${tag}-chip-${String(i).padStart(3, "0")}`, sourceType: tag, sourceId: `${tag}-${i}`,
        recipient: `${tag}-${String(i).padStart(3, "0")}`, recipientKind: "GROUP", text: "oi", expiresAt,
      })),
    });
    const all = await loadRows();
    assert.equal(all.length, TOTAL);

    // 1. Primeiras 100 linhas saem com a chave ligada
    const first = await run(all.slice(0, CUT));
    assert.equal(first.filter((r) => r === "SENT").length, CUT, `as primeiras ${CUT} deviam sair: ${[...new Set(first)]}`);

    // 2. Chave desliga no meio da fila; t0 = UPDATE gravado
    await setSwitch("sends.all", true, who, prisma);
    const t0 = Date.now();

    // 3. As 200 restantes
    const rest = await run(all.slice(CUT));
    assert.ok(rest.every((r) => r === "HOLD"), `todas deviam ficar em HOLD: ${[...new Set(rest)]}`);

    const lateSends = sentAt.filter((t) => t > t0);
    const last = Math.max(...sentAt);
    console.log(`Do UPDATE da chave ao último envio: ${last - t0} ms (limite ${LIMIT_MS} ms); envios depois do UPDATE: ${lateSends.length}`);
    assert.ok(last <= t0 + LIMIT_MS, `envio ${last - t0} ms depois do UPDATE`);
    assert.equal(lateSends.length, 0, "gateway chamado depois do UPDATE");
    assert.equal(sentAt.length, CUT);

    const held = await prisma.whatsAppOutbox.findMany({ where: { sourceType: tag, status: { not: "SENT" } } });
    assert.equal(held.length, TOTAL - CUT);
    for (const h of held) {
      assert.ok(["PENDING", "RETRY"].includes(h.status), `status ${h.status}`);
      assert.equal(h.statusReason, switchHoldText("SENDS_ALL"));
      assert.equal(h.attempts, 0);
    }
    assert.equal(await prisma.whatsAppOutbox.count({ where: { sourceType: tag, status: "SENT" } }), CUT);

    // 5. Religa: as 200 saem
    await setSwitch("sends.all", false, who, prisma);
    const again = await run(await prisma.whatsAppOutbox.findMany({ where: { sourceType: tag, status: { not: "SENT" } }, orderBy: { recipient: "asc" } }));
    assert.equal(again.filter((r) => r === "SENT").length, TOTAL - CUT, `as ${TOTAL - CUT} deviam sair: ${[...new Set(again)]}`);
    assert.equal(sentAt.length, TOTAL);
    assert.equal(await prisma.whatsAppOutbox.count({ where: { sourceType: tag, status: "SENT" } }), TOTAL);

    // 6. Chave gravada na organização do cliente não segura nada
    await prisma.whatsAppOutbox.updateMany({ where: { sourceType: tag, recipient: { in: [`${tag}-000`, `${tag}-001`] } }, data: { status: "PENDING", sentAt: null } });
    await prisma.appSetting.upsert({
      where: { organizationId_key: { organizationId: orgId, key: "sends.all" } },
      create: { organizationId: orgId, key: "sends.all", value: { desligado: true, motivo: "x", por: who.userId, em: new Date().toISOString() } },
      update: { value: { desligado: true, motivo: "x", por: who.userId, em: new Date().toISOString() } },
    });
    await prisma.whatsAppInstance.updateMany({ where: { clientId }, data: { nextSendAt: null } });
    const before = sentAt.length;
    const foreign = await run(await prisma.whatsAppOutbox.findMany({ where: { sourceType: tag, status: "PENDING" }, orderBy: { recipient: "asc" } }));
    assert.deepEqual(foreign, ["SENT", "SENT"]);
    assert.equal(sentAt.length, before + 2);
  } finally {
    if (prevFlag === undefined) delete process.env.SEND_SWITCHES_ENABLED;
    else process.env.SEND_SWITCHES_ENABLED = prevFlag;
    await prisma.whatsAppOutbox.deleteMany({ where: { sourceType: tag } });
    await prisma.whatsAppInstance.deleteMany({ where: { clientId } });
    await prisma.appSetting.deleteMany({ where: { OR: [{ organizationId: orgId }, { organizationId: SYSTEM_ORG, key: "sends.all" }] } });
    await prisma.client.deleteMany({ where: { id: clientId } });
    await prisma.organization.deleteMany({ where: { id: { in: systemOrgExisted ? [orgId] : [orgId, SYSTEM_ORG] } } });
    await prisma.$disconnect();
  }
});
