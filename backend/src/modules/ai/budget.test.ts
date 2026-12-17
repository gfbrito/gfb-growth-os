/** 6.3 sem banco: decisão da reserva, estimativa, Retry-After, espera e o cliente com teto (store falso). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import {
  brlEstimate, decideReserve, estimateMaxCostUsd, maxTokensCap, parseBudgetGlobal, parseRetryAfter, parseTetoCliente,
  retryDelayMs, type AiBudgetStore, type BudgetIdentity, type Decisao,
} from "./budget.js";
import { createAiClient, type AiDb } from "./client.js";
import type { AiConfig } from "../../config/aiSchema.js";

const D = (v: number | string) => new Prisma.Decimal(v);
const identity: BudgetIdentity = { organizationId: "org", clientId: "client", month: new Date("2026-12-01Z") };
const base = { identity, estimateUsd: D(1), global: parseBudgetGlobal({ globalUsd: 100, fxBrlPerUsd: 5, marginPct: 10 }), tetoCliente: D(10), pausado: false,
  registradoGlobal: D(0), abertasGlobal: D(0), registradoCliente: D(0), abertasCliente: D(0) };

type Ok = Extract<Decisao, { ok: true }>;
test("decisão: sem teto, pausado, teto registrado pausa, saldo que não cabe só recusa, aviso de 80%", () => {
  assert.deepEqual(decideReserve(base), { ok: true, avisos: [] });
  const semTeto = decideReserve({ ...base, tetoCliente: parseTetoCliente(undefined) });
  assert.ok(!semTeto.ok && semTeto.denial.motivo === "SEM_TETO" && semTeto.denial.pausou === null);
  const semGlobal = decideReserve({ ...base, global: parseBudgetGlobal({ globalUsd: "x" }) });
  assert.ok(!semGlobal.ok && semGlobal.denial.motivo === "SEM_TETO");
  const pausado = decideReserve({ ...base, pausado: true });
  assert.ok(!pausado.ok && pausado.denial.motivo === "CLIENTE_PAUSADO" && !pausado.denial.alerta);
  // Pausa só com o REGISTRADO em 100%.
  const global = decideReserve({ ...base, registradoGlobal: D(100) });
  assert.ok(!global.ok && global.denial.motivo === "TETO_GLOBAL" && global.denial.pausou === "global");
  assert.match(global.denial.texto, /US\$ 100,00 registrados de US\$ 100,00 \(cerca de R\$ 550,00, estimativa\)/);
  assert.match(global.denial.alerta!.mensagem, /ai\.run/);
  const cliente = decideReserve({ ...base, registradoCliente: D(10) });
  assert.ok(!cliente.ok && cliente.denial.motivo === "TETO_CLIENTE" && cliente.denial.pausou === "cliente");
  assert.match(cliente.denial.alerta!.mensagem, /ai\.paused\.client:client/);
  // Registrado abaixo do teto, mas a chamada não cabe (estimativa ou reservas abertas): recusa sem pausar.
  for (const caso of [{ registradoGlobal: D("99.5") }, { registradoCliente: D("9.5") }, { abertasCliente: D("9.5") }, { registradoCliente: D(5), abertasCliente: D("4.5") }]) {
    const r = decideReserve({ ...base, ...caso });
    assert.ok(!r.ok && r.denial.motivo === "NAO_CABE" && r.denial.pausou === null && !r.denial.alerta, JSON.stringify(caso));
    assert.match(r.denial.texto, /não cabe.*nada foi pausado/);
  }
  // Exatamente no teto passa; um centavo acima não.
  assert.equal(decideReserve({ ...base, registradoCliente: D(9) }).ok, true);
  assert.equal(decideReserve({ ...base, registradoCliente: D("9.01") }).ok, false);
  const aviso = decideReserve({ ...base, registradoCliente: D(5), abertasCliente: D("2.5") }) as Ok;
  assert.deepEqual(aviso.avisos.map((a) => a.chave), ["ai.budget.client.80:client:2026-12"]);
  assert.equal((decideReserve({ ...base, registradoCliente: D("8.5") }) as Ok).avisos.length, 0);
});

test("estimativa é teto do custo real e câmbio só gera estimativa em reais", () => {
  const prices = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
  const est = estimateMaxCostUsd("abc", 100, prices);
  assert.equal(est.toString(), String((259 * 3.75 + 100 * 15) / 1e6));
  assert.equal(brlEstimate(D(10), { fxBrlPerUsd: null, marginPct: null }), "");
  assert.equal(brlEstimate(D(10), { fxBrlPerUsd: D("5.5"), marginPct: null }), " (cerca de R$ 55,00, estimativa)");
});

test("R1: Retry-After em segundos e data, espera com variação, teto e recusa acima do teto", () => {
  const now = new Date("2026-12-17T10:00:00Z");
  assert.equal(parseRetryAfter("3", now), 3000);
  assert.equal(parseRetryAfter("Thu, 17 Dec 2026 10:00:10 GMT", now), 10_000);
  assert.equal(parseRetryAfter("lixo", now), null);
  assert.equal(parseRetryAfter(null, now), null);
  assert.equal(retryDelayMs(0, 500, null, () => 0), 250);
  assert.equal(retryDelayMs(0, 500, null, () => 1), 500);
  assert.equal(retryDelayMs(3, 500, null, () => 1), 4000);
  assert.equal(retryDelayMs(20, 500, null, () => 1), 60_000);
  assert.equal(retryDelayMs(0, 500, 3000, () => 0), 3000);
  assert.equal(retryDelayMs(0, 500, 61_000, () => 0), null);
});

test("R4: teto do maxTokens por env com padrão", () => {
  assert.equal(maxTokensCap({}), 4096);
  assert.equal(maxTokensCap({ AI_MAX_TOKENS_CAP: "1000" }), 1000);
  assert.equal(maxTokensCap({ AI_MAX_TOKENS_CAP: "999999" }), 4096);
});

// ---- cliente com teto (store falso, sem banco) ----
const prices = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }; // tarifas fictícias de teste
const config: AiConfig = { apiKey: "fake-only", model: "fake-model", prices: { "fake-model": prices }, timeoutMs: 100, maxRetries: 2, retryBaseMs: 5 };
const request = { organizationId: "org", clientId: "client", messages: [{ role: "user" as const, content: "teste" }], maxTokens: 10 };
const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 };
const ok = () => Response.json({ content: [{ type: "text", text: "sugestão" }], usage });

function fixture(fetcher: typeof fetch, over: Partial<Parameters<typeof createAiClient>[0]> = {}, reserve?: AiBudgetStore["reserve"], settleFails = 0) {
  const reserves: Prisma.Decimal[] = [];
  const settles: Array<{ id: string; cost: string; tokens: unknown }> = [];
  const releases: string[] = [];
  const possiveis: string[] = [];
  const waits: number[] = [];
  const alerts: string[] = [];
  const logs: Array<Record<string, unknown>> = [];
  let calls = 0;
  let falhas = settleFails;
  const budget: AiBudgetStore = {
    reserve: reserve ?? (async (_id, est) => { reserves.push(est); return { ok: true, avisos: [], reservaId: `r${reserves.length}` }; }),
    settle: async (id, _i, cost, tokens) => {
      if (falhas-- > 0) throw new Error("db fora");
      settles.push({ id, cost: cost.toString(), tokens });
    },
    release: async (id) => { releases.push(id); },
    keepAsPossibleCharge: async (id) => { possiveis.push(id); },
  };
  const db: AiDb = { client: { findFirst: async () => ({ id: "client" }) }, aiUsage: { upsert: async () => assert.fail("com teto não usa upsert") } };
  const run = createAiClient({ db, enabled: () => true, allowed: async () => true, config: () => config, budgetEnabled: () => true, budget,
    maxTokensCap: () => 100, random: () => 0, sleep: async (ms) => { waits.push(ms); }, now: () => new Date("2026-12-17T10:00:00Z"),
    alert: (chave) => alerts.push(chave), log: (_l, f) => logs.push(f),
    fetch: async (...a) => { calls++; return fetcher(...a); }, ...over });
  return { run, reserves, settles, releases, possiveis, waits, alerts, logs, calls: () => calls };
}

test("sucesso: reserva antes e fecha com o custo real e tokens", async () => {
  const f = fixture(async () => ok());
  const r = await f.run(request);
  assert.equal(r.costUsd.toString(), "0.00043");
  assert.equal(f.reserves.length, 1);
  assert.ok(r.costUsd.lte(f.reserves[0]), "reserva é teto do custo real");
  assert.deepEqual(f.settles, [{ id: "r1", cost: "0.00043", tokens: { inputTokens: 160n, outputTokens: 20n } }]);
});

test("recusa do teto não chama o provedor, traz motivo legível e avisa", async () => {
  const f = fixture(async () => ok(), {}, async () => ({ ok: false, denial: { motivo: "TETO_CLIENTE", pausou: "cliente", texto: "teto de IA do cliente client atingido", alerta: { chave: "k100", mensagem: "m" } } }));
  await assert.rejects(f.run(request), (e: { code: string; motivo: string; message: string }) =>
    e.code === "BUDGET" && e.motivo.includes("teto de IA do cliente") && e.message.includes("atingido"));
  assert.equal(f.calls(), 0);
  assert.deepEqual(f.alerts, ["k100"]);
  assert.equal(f.logs[0].ai, "budget_denied");
});

test("R4: maxTokens acima do teto é recusado sem reserva", async () => {
  const f = fixture(async () => ok());
  await assert.rejects(f.run({ ...request, maxTokens: 101 }), { code: "CLIENT" });
  assert.equal(f.reserves.length, 0);
  assert.equal(f.calls(), 0);
});

test("R1: 429 com Retry-After espera o pedido; acima do teto não tenta de novo; HTTP devolve a reserva", async () => {
  let n = 0;
  const f = fixture(async () => (n++ === 0 ? new Response(null, { status: 429, headers: { "retry-after": "2" } }) : ok()));
  await f.run(request);
  assert.deepEqual(f.waits, [2000]);
  assert.equal(f.reserves.length, 2);
  assert.deepEqual(f.releases, ["r1"], "reserva da tentativa recusada volta");
  assert.deepEqual(f.settles.map((x) => x.id), ["r2"]);
  const g = fixture(async () => new Response(null, { status: 429, headers: { "retry-after": "120" } }));
  await assert.rejects(g.run(request), { code: "HTTP", status: 429 });
  assert.equal(g.calls(), 1);
  assert.deepEqual(g.waits, []);
});

test("R1: sem Retry-After a espera cresce com variação", async () => {
  const f = fixture(async () => new Response(null, { status: 503 }), { random: () => 1 });
  await assert.rejects(f.run(request), { code: "HTTP", status: 503 });
  assert.deepEqual(f.waits, [5, 10]);
});

test("R3: tempo limite mantém a reserva (possível cobrança) e a nova tentativa reserva de novo", async () => {
  let n = 0;
  const f = fixture(async (_u, init) => {
    if (n++ === 0) return new Promise<Response>((_r, rej) => init!.signal!.addEventListener("abort", () => rej(new TypeError("aborted"))));
    return ok();
  }, { config: () => ({ ...config, timeoutMs: 5 }) });
  await f.run(request);
  assert.equal(f.reserves.length, 2);
  assert.deepEqual(f.possiveis, ["r1"], "a do tempo limite vira possível cobrança");
  assert.deepEqual(f.settles.map((x) => x.id), ["r2"]);
  assert.ok(f.logs.some((l) => l.ai === "possible_charge" && l.code === "TIMEOUT"));
});

test("R2: acerto que falha tenta de novo; falha persistente não perde custo nem a resposta", async () => {
  const f = fixture(async () => ok(), {}, undefined, 2);
  await f.run(request);
  assert.equal(f.settles.length, 1, "terceira tentativa do acerto grava");
  const g = fixture(async () => ok(), {}, undefined, 9);
  const r = await g.run(request);
  assert.equal(r.text, "sugestão");
  assert.equal(g.calls(), 1, "chamada paga não é repetida");
  assert.equal(g.reserves.length, 1, "reserva (teto do custo) segue aberta até vencer");
  assert.ok(g.logs.some((l) => l.ai === "settle_pending" && l.costUsd === "0.00043" && l.reservaId === "r1"));
  assert.equal(g.alerts.length, 1);
});

test("com teto ligado e sem store, não chama nada", async () => {
  const f = fixture(async () => ok(), { budget: undefined });
  await assert.rejects(f.run(request), { code: "DISABLED" });
  assert.equal(f.calls(), 0);
});

test("R7: com a chave desligada o Retry-After não é lido", async () => {
  const f = fixture(async () => ({ ok: false, status: 429, body: null, headers: { get: () => { throw new Error("Retry-After lido"); } } }) as unknown as Response, { budgetEnabled: () => false,
    db: { client: { findFirst: async () => ({ id: "client" }) }, aiUsage: { upsert: async () => undefined } } });
  await assert.rejects(f.run(request), { code: "HTTP", status: 429 });
  assert.deepEqual(f.waits, [5, 10]);
});
