/**
 * Prova no Postgres de teste do funil (Fase 5): um evento por mudança, conflito em paralelo e isolamento entre clientes.
 * Só chama aplicarMudanca. Cliente sem leadsDatasetId: nada vai para a Meta. Sem ALLOW_DB_TESTS=1 pula.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabase } from "../../test/dbGuard.js";
import type { EtapaPedido } from "./traffic.pipeline.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const P = `t5adb${Date.now().toString(36)}`;
const orgId = `${P}-org`;
const clienteA = `${P}-a`;
const clienteB = `${P}-b`;
const USER = `${P}-user`;
const ctx = { userId: USER, userName: "Teste", moeda: "BRL" };

const pedido = (etapa: EtapaPedido["etapa"], o: Partial<EtapaPedido> = {}): EtapaPedido => ({ etapa, motivo: null, nota: null, valor: undefined, ...o });

async function db() {
  return (await import("../../services/db.js")).prisma;
}
async function pipe() {
  return await import("./traffic.pipeline.js");
}
async function criarLead(clientId: string, id: string) {
  await (await db()).adsLead.create({ data: { clientId, id, formId: `${P}-form`, routingState: "OWNED", createdTime: new Date("2026-01-01T10:00:00Z") } });
}
async function ler(clientId: string, id: string) {
  return (await db()).adsLead.findUniqueOrThrow({ where: { clientId_id: { clientId, id } } });
}
async function eventos(clientId: string, leadId: string) {
  return (await db()).adsLeadStageEvent.findMany({ where: { clientId, leadId }, orderBy: { createdAt: "asc" } });
}
async function totalEventos(): Promise<number> {
  return (await db()).adsLeadStageEvent.count({ where: { clientId: { in: [clienteA, clienteB] } } });
}

after(async () => {
  if (!enabled) return;
  const prisma = await db();
  await prisma.adsLeadStageEvent.deleteMany({ where: { clientId: { in: [clienteA, clienteB] } } });
  await prisma.adsLead.deleteMany({ where: { clientId: { in: [clienteA, clienteB] } } });
  await prisma.client.deleteMany({ where: { id: { in: [clienteA, clienteB] } } });
  await prisma.organization.deleteMany({ where: { id: orgId } });
  await prisma.$disconnect();
});

test("prepara organização e dois clientes", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const prisma = await db();
  await prisma.organization.create({ data: { id: orgId, name: P, slug: orgId } });
  for (const id of [clienteA, clienteB]) await prisma.client.create({ data: { id, organizationId: orgId, name: id, slug: id, createdAt: new Date(), updatedAt: new Date() } });
});

test("NOVO para CONTATO grava uma linha; repetir CONTATO não grava outra", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { aplicarMudanca } = await pipe();
  const id = `${P}-l1`;
  await criarLead(clienteA, id);
  const r = await aplicarMudanca(clienteA, id, pedido("CONTATO"), ctx);
  assert.equal(r.resultado, "ATUALIZADO");
  const ev = await eventos(clienteA, id);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].fromStage, "NOVO");
  assert.equal(ev[0].toStage, "CONTATO");
  assert.equal(ev[0].metaStatus, "NAO_ENVIA");
  const l = await ler(clienteA, id);
  assert.equal(l.stage, "CONTATO");
  assert.equal(l.stageChangedBy, USER);

  const r2 = await aplicarMudanca(clienteA, id, pedido("CONTATO"), ctx);
  assert.equal(r2.resultado, "SEM_MUDANCA");
  assert.equal((await eventos(clienteA, id)).length, 1);
});

// Segura a linha do lead numa transação do teste: as duas chamadas leem a mesma etapa e esperam no update.
async function emParalelo(clientId: string, id: string, etapas: EtapaPedido["etapa"][]) {
  const prisma = await db();
  const { aplicarMudanca } = await pipe();
  let solta!: () => void;
  const fim = new Promise<void>((ok) => (solta = ok));
  let travou!: () => void;
  const travado = new Promise<void>((ok) => (travou = ok));
  const trava = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM ads_leads WHERE client_id = ${clientId} AND id = ${id} FOR UPDATE`;
    travou();
    await fim;
  });
  await travado;
  const chamadas = etapas.map((e) => aplicarMudanca(clientId, id, pedido(e), ctx));
  for (let n = 0; n < 100; n++) {
    const r = await prisma.$queryRaw<{ c: bigint }[]>`SELECT count(*) AS c FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`;
    if (Number(r[0].c) >= etapas.length) break;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  solta();
  await trava;
  return Promise.all(chamadas);
}

test("menu e arrasto ao mesmo tempo: um ATUALIZADO, um CONFLITO, uma linha (5 vezes)", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  for (let i = 0; i < 5; i++) {
    const id = `${P}-p${i}`;
    await criarLead(clienteA, id);
    const rs = await emParalelo(clienteA, id, ["CONTATO", "QUALIFICADO"]);
    assert.deepEqual(rs.map((r) => r.resultado).sort(), ["ATUALIZADO", "CONFLITO"], `rodada ${i}`);
    const ev = await eventos(clienteA, id);
    assert.equal(ev.length, 1, `rodada ${i}: linhas`);
    assert.equal((await ler(clienteA, id)).stage, ev[0].toStage);
  }
});

test("isolamento: A não mexe em lead de B, mesmo com o mesmo id nos dois", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { aplicarMudanca } = await pipe();
  const soB = `${P}-so-b`;
  await criarLead(clienteB, soB);
  const antes = await totalEventos();
  const r = await aplicarMudanca(clienteA, soB, pedido("CONTATO"), ctx);
  assert.equal(r.resultado, "NAO_ENCONTRADO");
  assert.equal(await totalEventos(), antes);
  const b = await ler(clienteB, soB);
  assert.equal(b.stage, "NOVO");
  assert.equal(b.stageChangedBy, null);

  const igual = `${P}-igual`;
  await criarLead(clienteA, igual);
  await criarLead(clienteB, igual);
  assert.equal((await aplicarMudanca(clienteA, igual, pedido("QUALIFICADO"), ctx)).resultado, "ATUALIZADO");
  assert.equal((await ler(clienteA, igual)).stage, "QUALIFICADO");
  assert.equal((await ler(clienteB, igual)).stage, "NOVO");
  assert.equal((await eventos(clienteA, igual)).length, 1);
  assert.equal((await eventos(clienteB, igual)).length, 0);
});

test("lote em 3 leads grava 3 linhas, uma por lead", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { aplicarMudanca } = await pipe();
  const ids = [0, 1, 2].map((n) => `${P}-lote${n}`);
  for (const id of ids) await criarLead(clienteA, id);
  for (const id of ids) assert.equal((await aplicarMudanca(clienteA, id, pedido("CONTATO"), { ...ctx, lote: true })).resultado, "ATUALIZADO");
  const prisma = await db();
  const linhas = await prisma.adsLeadStageEvent.findMany({ where: { clientId: clienteA, leadId: { in: ids } } });
  assert.equal(linhas.length, 3);
  assert.deepEqual(linhas.map((e) => e.leadId).sort(), [...ids].sort());
});

test("DESQUALIFICADO grava o motivo; VENDA sem valor grava uma linha só", { skip }, async () => {
  assertTestDatabase(process.env.DATABASE_URL);
  const { aplicarMudanca } = await pipe();
  const d = `${P}-desq`;
  await criarLead(clienteA, d);
  assert.equal((await aplicarMudanca(clienteA, d, pedido("DESQUALIFICADO", { motivo: "SEM_PERFIL" }), ctx)).resultado, "ATUALIZADO");
  const evd = await eventos(clienteA, d);
  assert.equal(evd.length, 1);
  assert.equal(evd[0].toStage, "DESQUALIFICADO");
  assert.equal(evd[0].reason, "SEM_PERFIL");
  assert.equal((await ler(clienteA, d)).disqualifyReason, "SEM_PERFIL");

  // Sem dataset a compra nasce sem envio (holdPurchaseWithoutValue só segura o que seria PENDENTE).
  const v = `${P}-venda`;
  await criarLead(clienteA, v);
  assert.equal((await aplicarMudanca(clienteA, v, pedido("VENDA"), ctx)).resultado, "ATUALIZADO");
  const evv = await eventos(clienteA, v);
  assert.equal(evv.length, 1);
  assert.equal(evv[0].toStage, "VENDA");
  assert.equal(evv[0].value, null);
  assert.equal(evv[0].metaStatus, "NAO_ENVIA");
  assert.equal((await ler(clienteA, v)).stage, "VENDA");
});
