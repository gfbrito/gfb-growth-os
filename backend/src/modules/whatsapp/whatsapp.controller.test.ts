/**
 * Proxy mascarado e LeadRadar sem base fictícia (puros, sem banco).
 *   cd backend && node --import tsx --test src/modules/whatsapp/whatsapp.controller.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { maskProxy } = await import("./whatsapp.controller.js");
const { leadRadarService, SOURCE_NOT_CONFIGURED } = await import("../../services/leadRadarService.js");

test("proxy: credenciais mascaradas; usuário restrito não vê", () => {
  assert.equal(maskProxy("http://user:senha@proxy.br:3128", false), "http://***@proxy.br:3128");
  assert.equal(maskProxy("user:senha@proxy.br:3128", false), "***@proxy.br:3128");
  assert.equal(maskProxy("proxy.br:3128", false), "proxy.br:3128");
  assert.equal(maskProxy("http://user:senha@proxy.br:3128", true), null);
  assert.equal(maskProxy(null, false), null);
});

test("LeadRadar sem fonte: nada encontrado e nada importado", async () => {
  const r = await leadRadarService.search({ clientId: "c1", niche: "Acupuntura" });
  assert.equal(r.configured, false);
  assert.equal(r.message, SOURCE_NOT_CONFIGURED);
  assert.deepEqual(r.results, []);
  const imp = await leadRadarService.importToCrm([{ phone: "+5511999990000" }], "c1");
  assert.equal(imp.ok, false);
});
