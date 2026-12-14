/**
 * Classe do erro de envio do gateway (0.8), com fetch falso.
 *   cd backend && node --import tsx --test src/modules/whatsapp/gateway.errors.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { createGateway, GatewayUnsupportedError, ProviderSendError } = await import("./gateway.js");
type GatewayConfig = import("./gateway.js").GatewayConfig;

const TOKEN = "tok-secreto-123";
const cfg = (provider: "evogo" | "evolution"): GatewayConfig => ({ provider, url: "https://gw.example", token: TOKEN });

type Falha = { status: number } | { lanca: () => unknown };
const fetchFalso = (f: Falha) =>
  (async () => {
    if ("lanca" in f) throw f.lanca();
    return new Response(`{"error":"corpo ${f.status}"}`, { status: f.status });
  }) as unknown as typeof fetch;

const CASOS: Array<[string, Falha, string, number | null]> = [
  ["400", { status: 400 }, "RECIPIENT", 400],
  ["422", { status: 422 }, "RECIPIENT", 422],
  ["401", { status: 401 }, "AUTH_OR_CONFIG", 401],
  ["403", { status: 403 }, "AUTH_OR_CONFIG", 403],
  ["404", { status: 404 }, "AUTH_OR_CONFIG", 404],
  ["429", { status: 429 }, "RATE", 429],
  ["500", { status: 500 }, "SERVER", 500],
  ["503", { status: 503 }, "SERVER", 503],
  ["tempo esgotado", { lanca: () => new DOMException("The operation was aborted due to timeout", "TimeoutError") }, "TIMEOUT", null],
  ["fetch failed", { lanca: () => new TypeError("fetch failed") }, "TIMEOUT", null],
];

const ENVIOS: Array<[string, "evogo" | "evolution", string, (g: ReturnType<typeof createGateway>) => Promise<unknown>]> = [
  ["EvoGo sendText", "evogo", "EvoGo", (g) => g.sendText("chip1", "+55 64 99999-8888", "oi")],
  ["Evolution sendText", "evolution", "Evolution", (g) => g.sendText("chip1", "+55 64 99999-8888", "oi")],
  ["Evolution sendMedia imagem", "evolution", "Evolution", (g) => g.sendMedia("chip1", "+5564999998888", { kind: "IMAGE", url: "https://x/a.png", caption: "c" })],
  ["Evolution sendMedia áudio", "evolution", "Evolution", (g) => g.sendMedia("chip1", "+5564999998888", { kind: "AUDIO", url: "https://x/a.ogg", caption: "" })],
];

for (const [nome, provider, label, enviar] of ENVIOS) {
  for (const [caso, falha, kind, status] of CASOS) {
    test(`${nome}: ${caso} vira ${kind}`, async () => {
      const err = await enviar(createGateway(cfg(provider), fetchFalso(falha))).then(
        () => assert.fail("devia lançar"),
        (e: unknown) => e,
      );
      assert.ok(err instanceof ProviderSendError, `esperava ProviderSendError, veio ${String(err)}`);
      assert.ok(err instanceof Error);
      assert.equal(err.kind, kind);
      assert.equal(err.status, status);
      // Mesma mensagem de antes da 0.8
      if (status !== null) assert.equal(err.message, `${label} ${status}: {"error":"corpo ${status}"}`);
      else assert.equal(err.message, caso === "fetch failed" ? "fetch failed" : "The operation was aborted due to timeout");
      assert.ok(!err.message.includes(TOKEN));
    });
  }
}

test("EvoGo sendMedia continua GatewayUnsupportedError, sem chamar o fetch", async () => {
  let chamadas = 0;
  const g = createGateway(cfg("evogo"), (async () => (chamadas++, new Response("{}"))) as unknown as typeof fetch);
  const err = await g.sendMedia("chip1", "5564999998888", { kind: "IMAGE", url: "https://x/a.png", caption: "" }).catch((e: unknown) => e);
  assert.ok(err instanceof GatewayUnsupportedError);
  assert.ok(!(err instanceof ProviderSendError));
  assert.equal(chamadas, 0);
});

test("status fora da tabela (409) vira OTHER e mantém a mensagem", async () => {
  const err = await createGateway(cfg("evogo"), fetchFalso({ status: 409 })).sendText("c", "5564999998888", "oi").catch((e: unknown) => e);
  assert.ok(err instanceof ProviderSendError);
  assert.equal(err.kind, "OTHER");
  assert.equal(err.message, `EvoGo 409: {"error":"corpo 409"}`);
});
