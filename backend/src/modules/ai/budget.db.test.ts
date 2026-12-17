/**
 * 6.3 com banco: reserva atômica do teto de IA (duas e N reservas ao mesmo tempo não passam do teto),
 * reserva fora de ai_usage (só custo real lá), reserva órfã vencida como possível cobrança, pausa só com o
 * uso registrado em 100% e retomada humana. Cada teste usa um mês próprio.
 *   ALLOW_DB_TESTS=1 DATABASE_URL=..._test node --import tsx --test src/modules/ai/budget.db.test.ts
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { assertTestDatabase } from "../../test/dbGuard.js";
import { novaFabrica } from "../../test/factory.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const f = enabled ? novaFabrica() : null;
const SYS = "_system";
let sysCriada = false;
let budgetAntes: unknown = undefined;
let aiRunAntes: unknown = undefined;
const D = (v: number | string) => new Prisma.Decimal(v);
// Meses longe do presente, um por teste, para não somar com outros testes.
let mesSeq = 0;

async function db() {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}
const store = async () => (await import("./budget.store.js"));
const who = { userId: "teste", motivo: "teste 6.3" };

async function preparar() {
  const p = await db();
  if (!(await p.organization.findUnique({ where: { id: SYS } }))) {
    await p.organization.create({ data: { id: SYS, name: "sistema", slug: `${f!.prefixo}-sys` } });
    sysCriada = true;
  }
  if (budgetAntes === undefined) {
    budgetAntes = (await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: "ai.budget" } } }))?.value ?? null;
    aiRunAntes = (await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: "ai.run" } } }))?.value ?? null;
  }
  const org = await f!.organizacao();
  const cli = await f!.cliente(org);
  const month = new Date(Date.UTC(2031, mesSeq++, 1));
  return { p, identity: { organizationId: org.id as string, clientId: cli.id as string, month } };
}

async function usado(identity: { organizationId: string; clientId: string; month: Date }) {
  return (await (await db()).aiUsage.findUnique({ where: { organizationId_clientId_month: identity } }))?.costUsd;
}

after(async () => {
  if (!f) return;
  const p = await db();
  const like = `${f.prefixo}%`;
  await p.$executeRaw`DELETE FROM ai_usage WHERE client_id LIKE ${like}`;
  await p.$executeRaw`DELETE FROM app_settings WHERE organization_id = ${SYS} AND (key LIKE ${`ai.budget.client:${like}`} OR key LIKE ${`ai.paused.client:${like}`} OR key LIKE ${`ai.possivel:${like}`} OR key LIKE ${`ai.alerta.naocabe:${like}`} OR key LIKE 'ai.alerta.naocabe:global:2031-%' OR key LIKE 'ai.reserva:2020-%' OR (key LIKE 'ai.reserva:%' AND value->>'clientId' LIKE ${like}))`;
  for (const [key, v] of [["ai.budget", budgetAntes], ["ai.run", aiRunAntes]] as const) {
    if (v === null) await p.appSetting.deleteMany({ where: { organizationId: SYS, key } });
    else if (v !== undefined) await p.appSetting.update({ where: { organizationId_key: { organizationId: SYS, key } }, data: { value: v as Prisma.InputJsonValue } });
  }
  await f.limpar();
  if (sysCriada) await p.$executeRaw`DELETE FROM organizations WHERE id = ${SYS}`;
  await p.$disconnect();
});

const reservaOk = (r: { ok: boolean }) => { assert.ok(r.ok); return (r as unknown as { reservaId: string }).reservaId; };
const possivel = async (p: Awaited<ReturnType<typeof db>>, clientId: string, month: Date) =>
  ((await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: `ai.possivel:${clientId}:${month.toISOString().slice(0, 7)}` } } }))?.value as { usd?: string } | undefined)?.usd;

test("duas reservas ao mesmo tempo não estouram o teto; recusa sem pausar; reserva fora de ai_usage", { skip }, async () => {
  const { p, identity } = await preparar();
  const s = await store();
  await s.setAiBudget(p, { globalUsd: 1_000_000, fxBrlPerUsd: 5.5, marginPct: 6 }, who);
  await s.setAiClientCap(p, identity.clientId, 1, who);
  const b = s.createPrismaBudgetStore(p);
  const r = await Promise.all([b.reserve(identity, D("0.6")), b.reserve(identity, D("0.6"))]);
  assert.equal(r.filter((x) => x.ok).length, 1);
  const negada = r.find((x) => !x.ok)!;
  assert.ok(!negada.ok && negada.denial.motivo === "NAO_CABE" && negada.denial.pausou === null);
  // Primeira recusa "não cabe" do mês avisa (marca em app_settings); a segunda não.
  assert.ok(negada.denial.alerta && negada.denial.alerta.chave.startsWith(`ai.alerta.naocabe:${identity.clientId}:`));
  assert.equal(await usado(identity), undefined, "reserva não entra em ai_usage");
  assert.equal(await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: `ai.paused.client:${identity.clientId}` } } }), null);
  // Fecha com o custo real: ai_usage só com o real; a reserva some e libera saldo.
  await b.settle(reservaOk(r.find((x) => x.ok)!), identity, D("0.3"), { inputTokens: 10n, outputTokens: 5n });
  const row = await p.aiUsage.findUnique({ where: { organizationId_clientId_month: identity } });
  assert.equal(row!.costUsd.toString(), "0.3");
  assert.equal(row!.inputTokens, 10n);
  assert.equal(row!.outputTokens, 5n);
  const outra = await b.reserve(identity, D("0.8"));
  assert.ok(!outra.ok && outra.denial.motivo === "NAO_CABE" && !outra.denial.alerta, "alerta deduplicado pelo mês no banco");
  const id2 = reservaOk(await b.reserve(identity, D("0.6")));
  await b.release(id2, identity);
  assert.equal((await usado(identity))!.toString(), "0.3", "devolução não grava custo");
});

test("N reservas concorrentes: soma reservada nunca passa do teto", { skip }, async () => {
  const { p, identity } = await preparar();
  const s = await store();
  await s.setAiBudget(p, { globalUsd: 1_000_000 }, who);
  await s.setAiClientCap(p, identity.clientId, 1.05, who);
  const b = s.createPrismaBudgetStore(p);
  const r = await Promise.all(Array.from({ length: 8 }, () => b.reserve(identity, D("0.25"))));
  assert.equal(r.filter((x) => x.ok).length, 4);
  assert.ok(r.every((x) => x.ok || x.denial.motivo === "NAO_CABE"));
});

test("pausa do cliente só com o registrado em 100%; retomada humana", { skip }, async () => {
  const { p, identity } = await preparar();
  const s = await store();
  await s.setAiBudget(p, { globalUsd: 1_000_000 }, who);
  await s.setAiClientCap(p, identity.clientId, 1, who);
  const b = s.createPrismaBudgetStore(p);
  await b.settle(reservaOk(await b.reserve(identity, D("0.5"))), identity, D("0.5"), { inputTokens: 1n, outputTokens: 1n });
  // Registrado em 50%: uma chamada grande não cabe, mas nada é pausado.
  const grande = await b.reserve(identity, D("0.6"));
  assert.ok(!grande.ok && grande.denial.motivo === "NAO_CABE" && grande.denial.pausou === null);
  await b.settle(reservaOk(await b.reserve(identity, D("0.5"))), identity, D("0.5"), { inputTokens: 1n, outputTokens: 1n });
  const r = await b.reserve(identity, D("0.01"));
  assert.ok(!r.ok && r.denial.motivo === "TETO_CLIENTE" && r.denial.pausou === "cliente" && !!r.denial.alerta);
  const pausa = await p.appSetting.findUnique({ where: { organizationId_key: { organizationId: SYS, key: `ai.paused.client:${identity.clientId}` } } });
  assert.equal((pausa!.value as { desligado: boolean }).desligado, true);
  const pequena = await b.reserve(identity, D("0.01"));
  assert.ok(!pequena.ok && pequena.denial.motivo === "CLIENTE_PAUSADO");
  await s.setAiClientCap(p, identity.clientId, 2, who);
  await s.resumeAiClient(p, identity.clientId, who);
  assert.equal((await b.reserve(identity, D("0.5"))).ok, true);
  await assert.rejects(s.resumeAiClient(p, identity.clientId, { userId: "x", motivo: " " }), /motivo/);
});

test("reserva órfã vence e vira possível cobrança à parte; acerto tardio desconta; tempo limite soma", { skip }, async () => {
  const { p, identity } = await preparar();
  const s = await store();
  await s.setAiBudget(p, { globalUsd: 1_000_000 }, who);
  await s.setAiClientCap(p, identity.clientId, 1, who);
  const t0 = new Date("2031-06-15T10:00:00Z");
  const antes = s.createPrismaBudgetStore(p, () => t0);
  const depois = s.createPrismaBudgetStore(p, () => new Date(t0.getTime() + 11 * 60_000));
  const orfa = reservaOk(await antes.reserve(identity, D("0.4")));
  // Ainda dentro do prazo: 0,4 aberta + 0,7 não cabe.
  assert.equal((await antes.reserve(identity, D("0.7"))).ok, false);
  // Vencida: vira possível cobrança (conta no teto, fora de ai_usage).
  const nova = reservaOk(await depois.reserve(identity, D("0.5")));
  assert.equal(await possivel(p, identity.clientId, identity.month), "0.4");
  assert.equal(await usado(identity), undefined);
  assert.equal((await depois.reserve(identity, D("0.2"))).ok, false, "0,4 possível + 0,5 aberta + 0,2 passa de 1");
  // Acerto tardio da órfã: sai da possível cobrança e entra como custo real.
  await depois.settle(orfa, identity, D("0.1"), { inputTokens: 1n, outputTokens: 1n });
  assert.equal(await possivel(p, identity.clientId, identity.month), "0");
  assert.equal((await usado(identity))!.toString(), "0.1");
  // Tempo limite: a reserva vira possível cobrança na hora.
  await depois.keepAsPossibleCharge(nova, identity);
  assert.equal(await possivel(p, identity.clientId, identity.month), "0.5");
  assert.equal((await usado(identity))!.toString(), "0.1");
});

test("teto global: só pausa ai.run com o registrado em 100%; sem teto do cliente recusa", { skip }, async () => {
  const { p, identity } = await preparar();
  const s = await store();
  const b = s.createPrismaBudgetStore(p);
  await s.setAiBudget(p, { globalUsd: 1_000_000 }, who);
  const semTeto = await b.reserve(identity, D("0.1"));
  assert.ok(!semTeto.ok && semTeto.denial.motivo === "SEM_TETO");
  await s.setAiClientCap(p, identity.clientId, 100, who);
  await s.setAiBudget(p, { globalUsd: 0.3 }, who);
  const r = await Promise.all([b.reserve(identity, D("0.2")), b.reserve(identity, D("0.2"))]);
  assert.equal(r.filter((x) => x.ok).length, 1);
  assert.ok(r.some((x) => !x.ok && x.denial.motivo === "NAO_CABE"));
  const { aiRunAllowed } = await import("../channels/sendAllowed.js");
  assert.equal(await aiRunAllowed(p), true, "não cabe não pausa");
  await b.settle(reservaOk(r.find((x) => x.ok)!), identity, D("0.3"), { inputTokens: 1n, outputTokens: 1n });
  const g = await b.reserve(identity, D("0.01"));
  assert.ok(!g.ok && g.denial.motivo === "TETO_GLOBAL" && g.denial.pausou === "global");
  assert.equal(await aiRunAllowed(p), false);
});

test("acerto idempotente: acertar duas vezes conta uma só", { skip }, async () => {
  const { p, identity } = await preparar();
  const s = await store();
  await s.setAiBudget(p, { globalUsd: 1_000_000 }, who);
  await s.setAiClientCap(p, identity.clientId, 1, who);
  const b = s.createPrismaBudgetStore(p);
  const id = reservaOk(await b.reserve(identity, D("0.5")));
  await b.settle(id, identity, D("0.2"), { inputTokens: 3n, outputTokens: 2n });
  await b.settle(id, identity, D("0.2"), { inputTokens: 3n, outputTokens: 2n });
  const row = await p.aiUsage.findUnique({ where: { organizationId_clientId_month: identity } });
  assert.equal(row!.costUsd.toString(), "0.2");
  assert.equal(row!.inputTokens, 3n);
});

test("limpeza oportunista e limitada de meses fechados; o mês passado fica", { skip }, async () => {
  const { p, identity } = await preparar();
  const s = await store();
  await s.setAiBudget(p, { globalUsd: 1_000_000 }, who);
  await s.setAiClientCap(p, identity.clientId, 1, who);
  const mesPassado = new Date(Date.UTC(identity.month.getUTCFullYear(), identity.month.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const velhas = [`ai.reserva:2020-01:${f!.prefixo}`, `ai.possivel:${identity.clientId}:2020-01`, `ai.alerta.naocabe:${identity.clientId}:2020-01`];
  const fica = `ai.possivel:${identity.clientId}:${mesPassado}`;
  for (const key of [...velhas, fica]) {
    await p.appSetting.create({ data: { organizationId: SYS, key, value: { usd: "0.9", clientId: identity.clientId } } });
  }
  const b = s.createPrismaBudgetStore(p);
  assert.equal((await b.reserve(identity, D("0.5"))).ok, true, "possível cobrança de outro mês não conta");
  const restantes = await p.appSetting.findMany({ where: { organizationId: SYS, key: { in: [...velhas, fica] } }, select: { key: true } });
  assert.deepEqual(restantes.map((r) => r.key), [fica]);
  const { LIMPEZA_LOTE } = await store();
  assert.ok(LIMPEZA_LOTE > 0 && LIMPEZA_LOTE <= 100);
});
