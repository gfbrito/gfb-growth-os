import { test } from "node:test";
import assert from "node:assert/strict";
import { createAiClient, calculateAiCost, runAi, type AiDb } from "./client.js";
import { readAiConfig, type AiConfig } from "../../config/aiSchema.js";
import type { Prisma } from "@prisma/client";

const prices = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }; // tarifas fictícias de teste
const config: AiConfig = { apiKey: "fake-only", model: "fake-model", prices: { "fake-model": prices }, timeoutMs: 100, maxRetries: 2, retryBaseMs: 5 };
const request = { organizationId: "org", clientId: "client", messages: [{ role: "user" as const, content: "teste" }], maxTokens: 10 };
const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 };
const ok = () => Response.json({ content: [{ type: "text", text: "sugestão" }], usage });
function fixture(fetcher: typeof fetch = async () => ok(), overrides: Partial<Parameters<typeof createAiClient>[0]> = {}) {
  const writes: Prisma.AiUsageUpsertArgs[] = [];
  const waits: number[] = [];
  let calls = 0;
  const db: AiDb = { client: { findFirst: async (args) => { assert.deepEqual(args.where, { id: "client", organizationId: "org" }); return { id: "client" }; } },
    aiUsage: { upsert: async (args) => { writes.push(args); } } };
  const run = createAiClient({ db, enabled: () => true, allowed: async () => true, config: () => config,
    sleep: async (ms) => { waits.push(ms); }, now: () => new Date("2026-12-17T10:00:00Z"),
    fetch: async (...args) => { calls++; return fetcher(...args); }, ...overrides });
  return { run, writes, waits, calls: () => calls };
}

test("custo decimal com quatro tarifas e gravação mensal atômica no tenant", async () => {
  const f = fixture(async (url, init) => {
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(JSON.parse(init!.body as string).model, "fake-model");
    assert.equal(init!.redirect, "error");
    return ok();
  });
  const result = await f.run(request);
  assert.equal(result.costUsd.toFixed(8), "0.00043000");
  assert.equal(result.currency, "USD");
  assert.equal(result.text, "sugestão");
  assert.equal(f.writes.length, 1);
  const w = f.writes[0];
  assert.deepEqual(w.where.organizationId_clientId_month, { organizationId: "org", clientId: "client", month: new Date("2026-12-01Z") });
  assert.equal(w.create.inputTokens, 160n);
  assert.equal(w.create.outputTokens, 20n);
  assert.deepEqual(w.update.inputTokens, { increment: 160n });
  assert.deepEqual(w.update.outputTokens, { increment: 20n });
  assert.equal(String((w.update.costUsd as { increment: unknown }).increment), "0.00043");
  assert.equal(calculateAiCost({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, prices).toString(), "0");
});

for (const status of [429, 500, 503, 599]) test(`repete ${status} com espera crescente e limite`, async () => {
  const f = fixture(async () => new Response(null, { status }));
  await assert.rejects(f.run(request), { code: "HTTP", status });
  assert.equal(f.calls(), 3);
  assert.deepEqual(f.waits, [5, 10]);
  assert.equal(f.writes.length, 0);
});
for (const status of [400, 401, 403, 404, 408, 422]) test(`não repete ${status}`, async () => {
  const f = fixture(async () => new Response(null, { status }));
  await assert.rejects(f.run(request), { code: "HTTP", status });
  assert.equal(f.calls(), 1);
  assert.deepEqual(f.waits, []);
  assert.equal(f.writes.length, 0);
});

test("erro de rede seguido de sucesso grava uma única vez", async () => {
  let attempt = 0;
  const f = fixture(async () => { if (!attempt++) throw new TypeError("fetch failed"); return ok(); });
  await f.run(request);
  assert.equal(f.calls(), 2);
  assert.deepEqual(f.waits, [5]);
  assert.equal(f.writes.length, 1);
});

test("timeout aborta fetch e limita novas tentativas", async () => {
  const signals: AbortSignal[] = [];
  const f = fixture(async (_url, init) => {
    signals.push(init!.signal!);
    return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(new TypeError("aborted"))));
  }, { config: () => ({ ...config, timeoutMs: 5 }) });
  await assert.rejects(f.run(request), { code: "TIMEOUT" });
  assert.equal(f.calls(), 3);
  assert.ok(signals.every((s) => s.aborted));
  assert.equal(f.writes.length, 0);
});

test("timeout inclui leitura do corpo", async () => {
  const f = fixture(async () => ({ ok: true, json: () => new Promise(() => {}) }) as unknown as Response,
    { config: () => ({ ...config, timeoutMs: 5, maxRetries: 0 }) });
  await assert.rejects(f.run(request), { code: "TIMEOUT" });
  assert.equal(f.calls(), 1);
});

test("pausa e falha da leitura da pausa bloqueiam fetch", async () => {
  for (const allowed of [async () => false, async () => { throw new Error("db indisponível"); }]) {
    const f = fixture(undefined, { allowed });
    await assert.rejects(f.run(request));
    assert.equal(f.calls(), 0);
    assert.equal(f.writes.length, 0);
  }
});

test("pausa é consultada novamente antes da nova tentativa", async () => {
  let checks = 0;
  const f = fixture(async () => new Response(null, { status: 429 }), { allowed: async () => ++checks === 1 });
  await assert.rejects(f.run(request), { code: "PAUSED" });
  assert.equal(f.calls(), 1);
});

test("desligado, inclusive entrada de produção, não consulta banco nem fetch", async () => {
  const f = fixture(undefined, { enabled: () => false });
  await assert.rejects(f.run(request), { code: "DISABLED" });
  assert.equal(f.calls(), 0);
  const previous = process.env.AI_CLIENT_ENABLED;
  try { delete process.env.AI_CLIENT_ENABLED; await assert.rejects(runAi(request), { code: "DISABLED" }); }
  finally { if (previous !== undefined) process.env.AI_CLIENT_ENABLED = previous; }
});

test("cliente de outra organização não chama IA", async () => {
  const f = fixture(undefined, { db: { client: { findFirst: async () => null }, aiUsage: { upsert: async () => assert.fail() } } });
  await assert.rejects(f.run(request), { code: "CLIENT" });
  assert.equal(f.calls(), 0);
});

test("falha de persistência não repete chamada paga", async () => {
  const f = fixture(undefined, { db: { client: { findFirst: async () => ({ id: "client" }) }, aiUsage: { upsert: async () => { throw new Error("write failed"); } } } });
  await assert.rejects(f.run(request), /write failed/);
  assert.equal(f.calls(), 1);
});

test("resposta sem usage válido não é repetida nem tem custo inventado", async () => {
  for (const body of [{ content: [] }, { content: [], usage: { input_tokens: -1, output_tokens: 1 } }]) {
    const f = fixture(async () => Response.json(body));
    await assert.rejects(f.run(request), { code: "RESPONSE" });
    assert.equal(f.calls(), 1);
    assert.equal(f.writes.length, 0);
  }
});

test("sem cache na resposta usa zero", async () => {
  const f = fixture(async () => Response.json({ content: [], usage: { input_tokens: 100, output_tokens: 20 } }));
  const result = await f.run(request);
  assert.equal(result.usage.cacheReadTokens, 0);
  assert.equal(result.costUsd.toFixed(8), "0.00040000");
});

test("configuração sem tarifa é recusada; modelo e preços mudam sem build", () => {
  const names = ["ANTHROPIC_API_KEY", "AI_MODEL", "AI_MODEL_PRICES_JSON", "AI_TIMEOUT_MS", "AI_MAX_RETRIES", "AI_RETRY_BASE_MS"];
  const before = names.map((name) => process.env[name]);
  try {
    names.forEach((name) => delete process.env[name]);
    assert.throws(readAiConfig, /Configuração/);
    process.env.ANTHROPIC_API_KEY = "fake-only";
    process.env.AI_MODEL = "fake-model";
    process.env.AI_MODEL_PRICES_JSON = "{}";
    assert.throws(readAiConfig, /tarifa/);
    process.env.AI_MODEL_PRICES_JSON = JSON.stringify({ "fake-model": prices, other: { ...prices, input: 3 } });
    assert.equal(readAiConfig().model, "fake-model");
    process.env.AI_MODEL = "other";
    assert.equal(readAiConfig().prices.other.input, 3);
    process.env.AI_MAX_RETRIES = "6";
    assert.throws(readAiConfig, /Configuração/);
    delete process.env.AI_MAX_RETRIES;
    process.env.AI_MODEL_PRICES_JSON = JSON.stringify({ other: { ...prices, input: -1 } });
    assert.throws(readAiConfig, /Configuração/);
  } finally {
    names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
  }
});

test("corpo interrompido por rede pode repetir; JSON inválido não repete", async () => {
  let attempt = 0;
  const f = fixture(async () => {
    if (!attempt++) return { ok: true, json: async () => { throw new TypeError("terminated"); } } as unknown as Response;
    return ok();
  });
  await f.run(request);
  assert.equal(f.calls(), 2);
  assert.equal(f.writes.length, 1);
  const invalid = fixture(async () => new Response("not-json", { status: 200 }));
  await assert.rejects(invalid.run(request), { code: "RESPONSE" });
  assert.equal(invalid.calls(), 1);
});

test("maxRetries zero e erro não transitório não repetem", async () => {
  const f = fixture(async () => new Response(null, { status: 503 }), { config: () => ({ ...config, maxRetries: 0 }) });
  await assert.rejects(f.run(request), { code: "HTTP", status: 503 });
  assert.equal(f.calls(), 1);
  const unexpected = fixture(async () => { throw new Error("programming error"); });
  await assert.rejects(unexpected.run(request), /programming error/);
  assert.equal(unexpected.calls(), 1);
});

test("descarte do corpo com erro não transforma 4xx em nova tentativa", async () => {
  const f = fixture(async () => ({ ok: false, status: 422, body: { cancel: async () => { throw new TypeError("closed"); } } }) as unknown as Response);
  await assert.rejects(f.run(request), { code: "HTTP", status: 422 });
  assert.equal(f.calls(), 1);
});
