/**
 * V3.17 (C8): rotina sob demanda de conferência de cost_rates com banco real.
 * Prova: chave desligada = nada muda; chave ligada abre tarefa para ausentes/vencidos e resolve quando atualizadas.
 */
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { assertTestDatabase } from "../../test/dbGuard.js";

const enabled = process.env.ALLOW_DB_TESTS === "1";
const skip = enabled ? false : "sem ALLOW_DB_TESTS=1";
const c8 = () => import("./costRatesCheck.js");
const RUN = `v317c8${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
// Usa moeda dedicada de teste (XTS = código ISO de teste) para isolar de qualquer linha pré-existente em cost_rates.
const TEST_CURRENCY = "XTS";
const SOURCE_REF = `cost-rates-review:meta_whatsapp:BR:${TEST_CURRENCY}`;

type Prisma = (typeof import("../../services/db.js"))["prisma"];
async function db(): Promise<Prisma> {
  assertTestDatabase(process.env.DATABASE_URL);
  return (await import("../../services/db.js")).prisma;
}

afterEach(() => {
  delete process.env.COST_RATES_CHECK_ENABLED;
});

after(async () => {
  if (!enabled) return;
  const p = await db();
  await p.$executeRaw`DELETE FROM cost_rates WHERE id LIKE ${`${RUN}%`}`;
  await p.task.deleteMany({ where: { sourceRef: SOURCE_REF } });
  await p.$disconnect();
});

test("chave desligada: não cria tarefa mesmo com tarifas ausentes", { skip }, async () => {
  const { runCostRatesCheck } = await c8();
  const p = await db();
  const r = await runCostRatesCheck({ at: "2027-01-01", currency: TEST_CURRENCY, db: p });
  assert.equal(r.executado, false);
  const tasks = await p.task.findMany({ where: { sourceRef: SOURCE_REF, deletedAt: null } });
  assert.equal(tasks.length, 0);
});

test("chave ligada: marca ausentes/vencidos com 1 tarefa de sistema e resolve quando as 4 categorias ficam vigentes", { skip }, async () => {
  process.env.COST_RATES_CHECK_ENABLED = "1";
  const { META_WHATSAPP_CATEGORIES, runCostRatesCheck } = await c8();
  const p = await db();

  // 1) Sem linhas: todas ausentes -> abre 1 tarefa
  const r1 = await runCostRatesCheck({ at: "2027-01-01", currency: TEST_CURRENCY, db: p });
  assert.equal(r1.executado, true);
  assert.equal(r1.audit?.ok, false);
  assert.deepEqual(r1.audit?.ausentes, [...META_WHATSAPP_CATEGORIES]);
  assert.equal(r1.tarefaAberta, true);

  // Rodar de novo não duplica tarefa
  await runCostRatesCheck({ at: "2027-01-01", currency: TEST_CURRENCY, db: p });
  const abertas = await p.task.findMany({ where: { sourceRef: SOURCE_REF, status: { not: "DONE" }, deletedAt: null } });
  assert.equal(abertas.length, 1);

  // 2) Insere 4 tarifas antigas (2026): em 2027-01-01 ficam vencidas
  for (const cat of META_WHATSAPP_CATEGORIES) {
    await p.$executeRaw`
      INSERT INTO cost_rates (id, provider, category, country, amount, currency, valid_from, read_at, source_url)
      VALUES (${`${RUN}-old-${cat}`}, 'meta_whatsapp', ${cat}, 'BR', 0.01::numeric, ${TEST_CURRENCY}, '2026-07-01'::date, '2026-12-15'::date, 'https://exemplo.invalid/old')`;
  }
  const r2 = await runCostRatesCheck({ at: "2027-01-01", currency: TEST_CURRENCY, db: p });
  assert.equal(r2.audit?.ok, false);
  assert.deepEqual(r2.audit?.ausentes, []);
  assert.deepEqual(r2.audit?.vencidos, [...META_WHATSAPP_CATEGORIES]);

  // 3) Insere 4 tarifas vigentes de 2027-01-01: resolve a tarefa para DONE
  for (const cat of META_WHATSAPP_CATEGORIES) {
    await p.$executeRaw`
      INSERT INTO cost_rates (id, provider, category, country, amount, currency, valid_from, read_at, source_url)
      VALUES (${`${RUN}-new-${cat}`}, 'meta_whatsapp', ${cat}, 'BR', 0.02::numeric, ${TEST_CURRENCY}, '2027-01-01'::date, '2027-01-01'::date, 'https://exemplo.invalid/new')`;
  }
  const r3 = await runCostRatesCheck({ at: "2027-01-01", currency: TEST_CURRENCY, db: p });
  assert.equal(r3.audit?.ok, true);
  assert.equal(r3.tarefaResolvida, true);

  const abertasDepois = await p.task.findMany({ where: { sourceRef: SOURCE_REF, status: { not: "DONE" }, deletedAt: null } });
  assert.equal(abertasDepois.length, 0);
  const concluidas = await p.task.findMany({ where: { sourceRef: SOURCE_REF, status: "DONE", deletedAt: null } });
  assert.equal(concluidas.length, 1);
});
