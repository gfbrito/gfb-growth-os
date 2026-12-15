/**
 * Status do chip pelo gateway: parsers com a resposta real da EvoGo (mascarada) e regras do job. Sem banco, sem rede.
 *   cd backend && node --import tsx --test src/modules/whatsapp/chipStatus.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { parseEvoGoStatus, parseEvolutionState, gatewayReportsStatusFor, parseGatewayConfig, createGateway } = await import("./gateway.js");
const { decideChipStatus, chipsToProbe, refreshChipStatuses } = await import("./chipStatus.job.js");

// Resposta real de GET /instance/status (EvoGo no VPS, 2026-11-20); só o nome da instância é fictício
const REAL = { data: { Connected: true, LoggedIn: true, Name: "Chip - Exemplo" }, message: "success" };

test("EvoGo: resposta real = CONNECTED", () => {
  assert.equal(parseEvoGoStatus(REAL).state, "CONNECTED");
});
test("EvoGo: Connected sem LoggedIn = aguardando QR; Connected=false = desconectado", () => {
  assert.equal(parseEvoGoStatus({ data: { Connected: true, LoggedIn: false } }).state, "QR_READY");
  assert.equal(parseEvoGoStatus({ data: { Connected: false, LoggedIn: false } }).state, "DISCONNECTED");
});
test("EvoGo: formato desconhecido lança (status não muda)", () => {
  assert.throws(() => parseEvoGoStatus({}));
  assert.throws(() => parseEvoGoStatus({ data: { Connected: "yes" } }));
  assert.throws(() => parseEvoGoStatus(null));
});
test("Evolution: open/connecting/close", () => {
  assert.equal(parseEvolutionState({ instance: { instanceName: "a", state: "open" } }).state, "CONNECTED");
  assert.equal(parseEvolutionState({ instance: { state: "connecting" } }).state, "QR_READY");
  assert.equal(parseEvolutionState({ state: "close" }).state, "DISCONNECTED");
  assert.throws(() => parseEvolutionState({ instance: { state: "???" } }));
});

test("getStatus nos adaptadores (fetch simulado, GET sem corpo, apikey no cabeçalho)", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const mk = (body: unknown): typeof fetch => (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as never;
  const evogo = createGateway({ provider: "evogo", url: "http://x:8080", token: "T" }, mk(REAL));
  assert.equal((await evogo.getStatus("qualquer")).state, "CONNECTED");
  assert.equal(calls[0].url, "http://x:8080/instance/status");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.body, undefined);
  const evo = createGateway({ provider: "evolution", url: "http://y", token: "K" }, mk({ instance: { state: "close" } }));
  assert.equal((await evo.getStatus("chip 1")).state, "DISCONNECTED");
  assert.equal(calls[1].url, "http://y/instance/connectionState/chip%201");
});

test("config: instanceKey opcional e mapeamento do chip", () => {
  const evogo = parseGatewayConfig({ provider: "evogo", url: "http://x", token: "T", instanceKey: "chip-1" });
  assert.equal(evogo.instanceKey, "chip-1");
  assert.equal("instanceKey" in parseGatewayConfig({ url: "http://x", token: "T" }), false);
  assert.equal(gatewayReportsStatusFor(evogo, "chip-1"), true);
  assert.equal(gatewayReportsStatusFor(evogo, "outro"), false);
  assert.equal(gatewayReportsStatusFor({ provider: "evogo", url: "u", token: "t" }, "chip-1"), false);
  assert.equal(gatewayReportsStatusFor({ provider: "evolution", url: "u", token: "t" }, "qualquer"), true);
  assert.equal(gatewayReportsStatusFor(null, "x"), false);
});

test("decideChipStatus: quarentena é preservada; transições down/up", () => {
  assert.deepEqual(decideChipStatus("QUARANTINED", "CONNECTED"), { next: null, transition: null });
  assert.deepEqual(decideChipStatus("QUARANTINED", "DISCONNECTED"), { next: null, transition: null });
  assert.deepEqual(decideChipStatus("CONNECTED", "CONNECTED"), { next: null, transition: null });
  assert.deepEqual(decideChipStatus("CONNECTED", "DISCONNECTED"), { next: "DISCONNECTED", transition: "down" });
  assert.deepEqual(decideChipStatus("CONNECTED", "QR_READY"), { next: "QR_READY", transition: "down" });
  assert.deepEqual(decideChipStatus("DISCONNECTED", "CONNECTED"), { next: "CONNECTED", transition: "up" });
  assert.deepEqual(decideChipStatus("QR_READY", "DISCONNECTED"), { next: "DISCONNECTED", transition: null });
  assert.deepEqual(decideChipStatus("DISCONNECTED", "DISCONNECTED"), { next: null, transition: null });
});

test("chipsToProbe: EvoGo só o chip do token", () => {
  const chips = [{ instanceKey: "a" }, { instanceKey: "b" }];
  assert.deepEqual(chipsToProbe({ provider: "evogo", url: "u", token: "t", instanceKey: "b" }, chips), [{ instanceKey: "b" }]);
  assert.deepEqual(chipsToProbe({ provider: "evogo", url: "u", token: "t" }, chips), []);
  assert.equal(chipsToProbe({ provider: "evolution", url: "u", token: "t" }, chips).length, 2);
  assert.deepEqual(chipsToProbe(null, chips), []);
});

test("refreshChipStatuses: grava, alerta a queda, mantém manual e erro", async () => {
  const rows = [
    { instanceKey: "e", name: "E", clientId: null, status: "CONNECTED" },
    { instanceKey: "a", name: "A", clientId: null, status: "CONNECTED" },
    { instanceKey: "b", name: "B", clientId: null, status: "DISCONNECTED" },
    { instanceKey: "q", name: "Q", clientId: null, status: "QUARANTINED" },
  ];
  const saved: string[] = [];
  const down: string[] = [];
  const up: string[] = [];
  const states: Record<string, string | Error> = { a: "DISCONNECTED", b: "CONNECTED", q: "CONNECTED", e: new Error("timeout") };
  const gw = {
    getStatus: async (k: string) => {
      const v = states[k];
      if (v instanceof Error) throw v;
      return { state: v as never, detail: "d" };
    },
  } as never;
  const res = await refreshChipStatuses("org", {}, {
    load: async () => ({ provider: "evolution", url: "u", token: "t" }),
    make: () => gw,
    listChips: async () => rows,
    save: async (k, from, to) => (saved.push(`${k}:${from}>${to}`), true),
    onDown: async (c) => void down.push(c.instanceKey),
    onUp: async (c) => void up.push(c.instanceKey),
  });
  assert.deepEqual(saved, ["a:CONNECTED>DISCONNECTED", "b:DISCONNECTED>CONNECTED"]);
  assert.deepEqual(down, ["a"]);
  assert.deepEqual(up, ["b"]);
  assert.equal(res.find((r) => r.instanceKey === "q")!.status, "QUARANTINED");
  const e = res.find((r) => r.instanceKey === "e")!;
  assert.equal(e.source, "erro");
  assert.equal(e.status, "CONNECTED");
});

test("refreshChipStatuses: sem gateway, tudo manual e sem consulta", async () => {
  const res = await refreshChipStatuses("org", {}, {
    load: async () => null,
    make: () => { throw new Error("não deve criar"); },
    listChips: async () => [{ instanceKey: "a", name: "A", clientId: null, status: "CONNECTED" }],
    save: async () => true, onDown: async () => {}, onUp: async () => {},
  });
  assert.equal(res[0].source, "manual");
});
