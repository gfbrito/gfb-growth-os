/**
 * V3.17 (C8): conferência sob demanda dos preços da Meta em cost_rates (sem banco).
 * Prova: ausentes e vencidos (virada de trimestre / 01/01/2027 / >90 dias),
 * chave desligada = nada muda, tarefa de sistema aberta ou resolvida conforme o resultado.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CostRate } from "./costRates.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);
process.env.NODE_ENV ||= "test";

const {
  META_WHATSAPP_CATEGORIES,
  COST_RATES_TASK_TITLE,
  costRatesCheckEnabled,
  quarterStart,
  daysBetween,
  checkMetaCostRates,
  runCostRatesCheck,
} = await import("./costRatesCheck.js");

const comChave = async (valor: string | undefined, fn: () => unknown) => {
  const antes = process.env.COST_RATES_CHECK_ENABLED;
  if (valor === undefined) delete process.env.COST_RATES_CHECK_ENABLED;
  else process.env.COST_RATES_CHECK_ENABLED = valor;
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env.COST_RATES_CHECK_ENABLED;
    else process.env.COST_RATES_CHECK_ENABLED = antes;
  }
};

function todasCategorias(validFrom: string, readAt: string): CostRate[] {
  return META_WHATSAPP_CATEGORIES.map((category) => ({
    provider: "meta_whatsapp",
    category,
    country: "BR",
    currency: "BRL",
    amount: "0.010000",
    validFrom,
    readAt,
    sourceUrl: "https://exemplo.invalid/tarifas-meta",
  }));
}

test("chave COST_RATES_CHECK_ENABLED só liga com '1'", async () => {
  assert.equal(await comChave("1", costRatesCheckEnabled), true);
  for (const v of [undefined, "", "0", "true"]) {
    assert.equal(await comChave(v, costRatesCheckEnabled), false, String(v));
  }
});

test("quarterStart e daysBetween nas bordas de trimestre", () => {
  assert.equal(quarterStart("2026-12-31"), "2026-10-01");
  assert.equal(quarterStart("2027-01-01"), "2027-01-01");
  assert.equal(quarterStart("2027-03-31"), "2027-01-01");
  assert.equal(quarterStart("2027-04-01"), "2027-04-01");
  assert.equal(quarterStart("2027-07-15"), "2027-07-01");
  assert.equal(quarterStart("2027-10-01"), "2027-10-01");
  assert.equal(daysBetween("2026-12-22", "2027-01-01"), 10);
  assert.equal(daysBetween("2027-01-01", "2027-04-01"), 90);
});

test("tabela vazia marca todas as 4 categorias da Meta como ausentes", () => {
  const res = checkMetaCostRates([], { at: "2027-01-01" });
  assert.equal(res.ok, false);
  assert.deepEqual(res.ausentes, ["marketing", "utility", "authentication", "service"]);
  assert.deepEqual(res.vencidos, []);
  assert.deepEqual(res.vigentes, []);
});

test("tarifa de 2026 fica vigente em dez/2026 e vencida na virada de 01/01/2027", () => {
  const rates = todasCategorias("2026-07-01", "2026-12-15");
  const dez = checkMetaCostRates(rates, { at: "2026-12-20" });
  assert.equal(dez.ok, true);
  assert.equal(dez.vigentes.length, 4);

  const jan = checkMetaCostRates(rates, { at: "2027-01-01" });
  assert.equal(jan.ok, false);
  assert.deepEqual(jan.vencidos, ["marketing", "utility", "authentication", "service"]);
  assert.deepEqual(jan.ausentes, []);
});

test("tarifa de 01/01/2027 importada em 22/12/2026 vale em 01/01/2027 e vence em 01/04/2027", () => {
  const rates = todasCategorias("2027-01-01", "2026-12-22");
  // Antes da vigência: ausente
  assert.equal(checkMetaCostRates(rates, { at: "2026-12-25" }).ausentes.length, 4);
  // Na vigência (Q1 2027): vigente
  const q1 = checkMetaCostRates(rates, { at: "2027-01-01" });
  assert.equal(q1.ok, true);
  assert.equal(q1.vigentes.length, 4);
  // Na virada do Q2 (01/04/2027): vencido
  const q2 = checkMetaCostRates(rates, { at: "2027-04-01" });
  assert.equal(q2.ok, false);
  assert.equal(q2.vencidos.length, 4);
});

test("mistura de vigente, vencido e ausente classifica cada categoria separadamente", () => {
  const rates: CostRate[] = [
    { provider: "meta_whatsapp", category: "utility", country: "BR", currency: "BRL", amount: "0.01", validFrom: "2027-01-01", readAt: "2027-01-01", sourceUrl: "https://exemplo.invalid/1" },
    { provider: "meta_whatsapp", category: "marketing", country: "BR", currency: "BRL", amount: "0.02", validFrom: "2026-07-01", readAt: "2026-08-01", sourceUrl: "https://exemplo.invalid/2" },
  ];
  const res = checkMetaCostRates(rates, { at: "2027-01-10" });
  assert.equal(res.ok, false);
  assert.deepEqual(res.vigentes, ["utility"]);
  assert.deepEqual(res.vencidos, ["marketing"]);
  assert.deepEqual(res.ausentes, ["authentication", "service"]);
});

test("runCostRatesCheck com chave desligada: zero consultas e zero tarefas", async () => {
  let sql = 0;
  let ensured = 0;
  let resolved = 0;
  const db = { $queryRaw: async () => (sql++, []) };
  const r = await comChave(undefined, () =>
    runCostRatesCheck({
      at: "2027-01-01",
      db: db as any,
      ensure: (async () => (ensured++, {} as any)),
      resolve: (async () => (resolved++, [])),
    }),
  ) as any;
  assert.equal(r.executado, false);
  assert.equal(r.audit, null);
  assert.equal(sql, 0);
  assert.equal(ensured, 0);
  assert.equal(resolved, 0);
});

test("runCostRatesCheck com chave ligada abre tarefa quando há ausentes/vencidos e resolve quando todas vigentes", async () => {
  const tarefas: any[] = [];
  const resolvidas: string[] = [];

  const dbVazio = { $queryRaw: async () => [] };
  const r1 = await comChave("1", () =>
    runCostRatesCheck({
      at: "2027-01-01",
      organizationId: "org-agencia",
      db: dbVazio as any,
      ensure: async (p) => (tarefas.push(p), {} as any),
      resolve: async (ref) => (resolvidas.push(ref), []),
    }),
  ) as any;
  assert.equal(r1.executado, true);
  assert.equal(r1.audit.ok, false);
  assert.equal(r1.tarefaAberta, true);
  assert.equal(r1.tarefaResolvida, false);
  assert.equal(tarefas.length, 1);
  assert.equal(tarefas[0].title, COST_RATES_TASK_TITLE);
  assert.equal(tarefas[0].sourceRef, "cost-rates-review:meta_whatsapp:BR:BRL");
  assert.equal(tarefas[0].priority, "HIGH");
  assert.equal(tarefas[0].clientId, null);
  assert.equal(tarefas[0].organizationId, "org-agencia");
  assert.equal(resolvidas.length, 0);

  const dbAtualizado = {
    $queryRaw: async () =>
      META_WHATSAPP_CATEGORIES.map((category) => ({
        provider: "meta_whatsapp",
        category,
        country: "BR",
        currency: "BRL",
        amount: "0.010000",
        valid_from: "2027-01-01",
        read_at: "2027-01-01",
        source_url: "https://exemplo.invalid/tarifas",
      })),
  };
  const r2 = await comChave("1", () =>
    runCostRatesCheck({
      at: "2027-01-01",
      db: dbAtualizado as any,
      ensure: async (p) => (tarefas.push(p), {} as any),
      resolve: async (ref) => (resolvidas.push(ref), []),
    }),
  ) as any;
  assert.equal(r2.executado, true);
  assert.equal(r2.audit.ok, true);
  assert.equal(r2.tarefaAberta, false);
  assert.equal(r2.tarefaResolvida, true);
  assert.deepEqual(resolvidas, ["cost-rates-review:meta_whatsapp:BR:BRL"]);
});
