/**
 * V3.2-b/V3.2-c: provedor do chip pela configuração do gateway. Sem banco, sem rede.
 * chipConta não importa env.ts nem services/db.ts: carrega sem JWT_*, COOKIE_SECRET nem DATABASE_URL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

for (const k of ["DATABASE_URL", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "COOKIE_SECRET", "EVOLUTION_API_URL", "EVOLUTION_API_KEY"]) delete process.env[k];

const { provedorDoChip, codigoPg, envGatewayDoProcesso } = await import("./chipConta.js");

const semAmbiente = {};
const ambiente = { url: "https://evolution.exemplo.com", key: "chave" };
const evogo = { provider: "evogo", url: "https://evogo.exemplo.com", token: "t", instanceKey: "chipA" };

test("EvoGo do mesmo chip: evogo", () => {
  assert.equal(provedorDoChip(evogo, "chipA", semAmbiente), "evogo");
});

test("EvoGo de outro chip: desconhecido", () => {
  assert.equal(provedorDoChip(evogo, "chipB", semAmbiente), null);
});

test("Evolution da organização: evolution para qualquer chip", () => {
  const cfg = { provider: "evolution", url: "https://evo.exemplo.com", token: "t" };
  assert.equal(provedorDoChip(cfg, "chipB", semAmbiente), "evolution");
});

test("sem configuração: Evolution do ambiente ou desconhecido", () => {
  assert.equal(provedorDoChip({}, "chipA", ambiente), "evolution");
  assert.equal(provedorDoChip(null, "chipA", ambiente), "evolution");
  assert.equal(provedorDoChip({}, "chipA", semAmbiente), null);
  assert.equal(provedorDoChip(undefined, "chipA", semAmbiente), null);
});

test("cloud_api nunca vira provedor do chip", () => {
  assert.equal(provedorDoChip({ ...evogo, provider: "cloud_api" }, "chipA", ambiente), null);
});

test("configuração incompleta: desconhecido", () => {
  assert.equal(provedorDoChip({ provider: "evogo", instanceKey: "chipA" }, "chipA", ambiente), null);
});

test("sem envCfg usa EVOLUTION_API_URL/KEY de process.env (sem dotenv)", () => {
  assert.deepEqual(envGatewayDoProcesso(), { url: undefined, key: undefined });
  assert.equal(provedorDoChip({}, "chipA"), null);
  process.env.EVOLUTION_API_URL = "https://evo.exemplo.com";
  process.env.EVOLUTION_API_KEY = "k";
  try {
    assert.equal(provedorDoChip({}, "chipA"), "evolution");
  } finally {
    delete process.env.EVOLUTION_API_URL;
    delete process.env.EVOLUTION_API_KEY;
  }
});

test("codigoPg lê o SQLSTATE do erro do Prisma no SQL cru", () => {
  assert.equal(codigoPg({ code: "P2010", meta: { code: "23505", message: "dup" } }), "23505");
  assert.equal(codigoPg({ code: "55P03" }), "55P03");
  assert.equal(codigoPg({ code: "P2010", message: "Raw query failed. Code: `23505`. Message: `dup`" }), "23505");
  assert.equal(codigoPg({ code: "P2002" }), null);
  assert.equal(codigoPg(new Error("x")), null);
  assert.equal(codigoPg(null), null);
});
