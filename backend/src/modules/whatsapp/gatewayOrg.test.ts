/**
 * Gateway nunca procurado com organização vazia (sem banco).
 *   cd backend && node --import tsx --test src/modules/whatsapp/gatewayOrg.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);
process.env.EVOLUTION_API_URL = "http://evolution.exemplo.test";
process.env.EVOLUTION_API_KEY = "chave-de-teste";

const { loadGatewayConfig, loadGateway, GatewaySemOrganizacaoError } = await import("./gateway.js");
const { orgDoUsuario } = await import("./whatsapp.controller.js");

test("a classe de erro existe", () => {
  assert.equal(typeof GatewaySemOrganizacaoError, "function");
});

test("loadGatewayConfig com organização vazia rejeita antes do banco", async () => {
  for (const org of ["", "   ", undefined, null, 5]) {
    await assert.rejects(loadGatewayConfig(org as never), GatewaySemOrganizacaoError);
  }
});

test("loadGateway com organização só de espaços rejeita", async () => {
  await assert.rejects(loadGateway("  "), GatewaySemOrganizacaoError);
});

test("orgDoUsuario: sem organização dá null, com organização devolve", () => {
  assert.equal(orgDoUsuario({} as never), null);
  assert.equal(orgDoUsuario({ user: {} } as never), null);
  assert.equal(orgDoUsuario({ user: { organizationId: " " } } as never), null);
  assert.equal(orgDoUsuario({ user: { organizationId: "org1" } } as never), "org1");
});

test("controlador não usa organizationId ?? \"\"", () => {
  const src = readFileSync(new URL("./whatsapp.controller.ts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /organizationId\s*\?\?\s*(""|'')/);
});
