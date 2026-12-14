/**
 * V3.2-b: provedor do chip pela configuração do gateway. Sem banco, sem rede.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { provedorDoChip } = await import("./chipConta.js");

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
