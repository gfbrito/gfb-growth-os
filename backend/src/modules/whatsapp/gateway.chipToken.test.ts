/**
 * 1.2-b: EvoGo envia com o token do chip da linha (fetch falso, sem banco nem rede).
 *   cd backend && node --import tsx --test src/modules/whatsapp/gateway.chipToken.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

// gateway.ts pode ser importado antes de chipToken.ts
const gw = await import("./gateway.js");
const { createGateway, evoGoTokenFor, ChipSemTokenError, GatewayUnsupportedError, parseGatewayConfig } = gw;
type GatewayConfig = import("./gateway.js").GatewayConfig;

const base: GatewayConfig = { provider: "evogo", url: "https://evogo.teste", token: "tGeral", instanceKey: "A" };

function fakeFetch() {
  const calls: Array<{ url: string; apikey: string }> = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, apikey: (init.headers as Record<string, string>).apikey });
    return new Response(JSON.stringify({ data: { key: { id: "wamid-x" } } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

test("evoGoTokenFor: tabela", () => {
  const tokens = { B: "tB" };
  const casos: Array<[GatewayConfig, string, string | null]> = [
    [base, "A", "tGeral"],
    [base, "Z", "tGeral"],
    [{ ...base, chipTokens: tokens }, "B", "tB"],
    [{ ...base, chipTokens: tokens }, "A", "tGeral"],
    [{ ...base, chipTokens: tokens }, "Z", null],
    [{ ...base, instanceKey: undefined, chipTokens: tokens }, "A", null],
    [{ ...base, chipTokens: { A: "tA" } }, "A", "tA"],
    [{ ...base, chipTokens: {} }, "toString", null],
    [{ ...base, chipTokens: {} }, "__proto__", null],
  ];
  for (const [cfg, k, esperado] of casos) assert.equal(evoGoTokenFor(cfg, k), esperado, `${k}`);
});

test("parseGatewayConfig não lê chipTokens do banco", () => {
  const c = parseGatewayConfig({ provider: "evogo", url: "https://x.y", token: "t", chipTokens: { A: "invasor" } });
  assert.equal("chipTokens" in c, false);
});

test("com chipTokens, cada chip sai com o próprio token", async () => {
  const f = fakeFetch();
  const g = createGateway({ ...base, chipTokens: { A: "tA", B: "tB" } }, f.fn);
  await g.sendText("A", "+5564999998888", "oi");
  await g.sendText("B", "+5564999998888", "oi");
  assert.deepEqual(f.calls.map((c) => c.apikey), ["tA", "tB"]);
  assert.equal(g.servesChip?.("A"), true);
  assert.equal(g.servesChip?.("B"), true);
});

test("chip sem token: servesChip false e sendText rejeita sem chamar o fetch", async () => {
  const f = fakeFetch();
  const g = createGateway({ ...base, chipTokens: { A: "tA", B: "tB" } }, f.fn);
  assert.equal(g.servesChip?.("C"), false);
  await assert.rejects(g.sendText("C", "+5564999998888", "oi"), (err: unknown) => {
    assert.ok(err instanceof ChipSemTokenError);
    assert.ok(err instanceof GatewayUnsupportedError);
    assert.ok(!String((err as Error).message).includes("tA"));
    return true;
  });
  assert.equal(f.calls.length, 0);
});

test("sem chipTokens (chave desligada): todo chip usa o token geral e servesChip não existe", async () => {
  const f = fakeFetch();
  const g = createGateway(base, f.fn);
  assert.equal(g.servesChip, undefined);
  await g.sendText("A", "+5564999998888", "oi");
  await g.sendText("C", "+5564999998888", "oi");
  assert.deepEqual(f.calls.map((c) => c.apikey), ["tGeral", "tGeral"]);
});

test("Evolution não ganha servesChip, mesmo com chipTokens", async () => {
  const f = fakeFetch();
  const g = createGateway({ provider: "evolution", url: "https://evo.teste", token: "global", chipTokens: { A: "tA" } }, f.fn);
  assert.equal(g.servesChip, undefined);
  await g.sendText("C", "+5564999998888", "oi");
  assert.equal(f.calls[0].apikey, "global");
});

test("chave lida só com \"1\"", () => {
  const prev = process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
  try {
    delete process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
    assert.equal(gw.evoGoTokenByChipEnabled(), false);
    process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED = "true";
    assert.equal(gw.evoGoTokenByChipEnabled(), false);
    process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED = "1";
    assert.equal(gw.evoGoTokenByChipEnabled(), true);
  } finally {
    if (prev === undefined) delete process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
    else process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED = prev;
  }
});


test("getStatus usa o mesmo token de sendText e falha fechado sem token", async () => {
  const calls: string[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    calls.push((init.headers as Record<string, string>).apikey);
    return new Response(JSON.stringify({ data: { Connected: true, LoggedIn: true } }), { status: 200 });
  }) as unknown as typeof fetch;
  const off = createGateway(base, fetchFn);
  await off.getStatus("C");
  assert.deepEqual(calls, ["tGeral"]);
  const on = createGateway({ ...base, chipTokens: { A: "tA", B: "tB" } }, fetchFn);
  await on.sendText("A", "+5564999998888", "oi");
  await on.getStatus("A");
  await on.getStatus("B");
  await assert.rejects(on.getStatus("C"), ChipSemTokenError);
  assert.deepEqual(calls, ["tGeral", "tA", "tA", "tB"]);
});

test("configuração sem demanda não consulta tokens corrompidos", async () => {
  const prev = process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
  process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED = "1";
  let calls = 0;
  const load = async () => { calls++; throw new Error("token corrompido"); };
  try {
    assert.equal(await gw.gatewayConfigWithChipTokens(base, {}, load), base);
    assert.equal(calls, 0);
    await assert.rejects(gw.gatewayConfigWithChipTokens(base, { withChipTokens: true }, load), /token corrompido/);
    assert.equal(calls, 1);
  } finally {
    if (prev === undefined) delete process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED;
    else process.env.WHATSAPP_EVOGO_TOKEN_BY_CHIP_ENABLED = prev;
  }
});
