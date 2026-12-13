/**
 * Proxy mascarado (puros, sem banco).
 *   cd backend && node --import tsx --test src/modules/whatsapp/whatsapp.controller.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(32);
process.env.JWT_REFRESH_SECRET ||= "x".repeat(32);
process.env.COOKIE_SECRET ||= "x".repeat(16);

const { maskProxy } = await import("./whatsapp.controller.js");

test("proxy: credenciais mascaradas; usuário restrito não vê", () => {
  assert.equal(maskProxy("http://user:senha@proxy.br:3128", false), "http://***@proxy.br:3128");
  assert.equal(maskProxy("user:senha@proxy.br:3128", false), "***@proxy.br:3128");
  assert.equal(maskProxy("proxy.br:3128", false), "proxy.br:3128");
  assert.equal(maskProxy("http://user:senha@proxy.br:3128", true), null);
  assert.equal(maskProxy(null, false), null);
});

const { planToggle } = await import("./instanceToggle.js");

test("planToggle: sair de QUARANTINED zera falhas e fecha a tarefa", () => {
  assert.deepEqual(planToggle("QUARANTINED", "CONNECTED"), { status: "CONNECTED", zerarFalhas: true, fecharTarefa: true });
  assert.deepEqual(planToggle("QUARANTINED", "DISCONNECTED"), { status: "DISCONNECTED", zerarFalhas: true, fecharTarefa: true });
  assert.deepEqual(planToggle("QUARANTINED", undefined), { status: "CONNECTED", zerarFalhas: true, fecharTarefa: true });
});

test("planToggle: troca comum não mexe nas falhas", () => {
  assert.deepEqual(planToggle("CONNECTED", "DISCONNECTED"), { status: "DISCONNECTED", zerarFalhas: false, fecharTarefa: false });
  assert.deepEqual(planToggle("CONNECTED", "QUARANTINED"), { status: "QUARANTINED", zerarFalhas: false, fecharTarefa: false });
  assert.deepEqual(planToggle("QUARANTINED", "QUARANTINED"), { status: "QUARANTINED", zerarFalhas: false, fecharTarefa: false });
});

test("planToggle: status fora da lista é erro", () => {
  assert.deepEqual(planToggle("CONNECTED", "XYZ"), { erro: "INVALID_STATUS" });
  assert.deepEqual(planToggle("CONNECTED", 5), { erro: "INVALID_STATUS" });
  assert.deepEqual(planToggle("QUARANTINED", "connected"), { erro: "INVALID_STATUS" });
});

test("planToggle: corpo sem status mantém a alternância", () => {
  assert.deepEqual(planToggle("CONNECTED", undefined), { status: "DISCONNECTED", zerarFalhas: false, fecharTarefa: false });
  assert.deepEqual(planToggle("DISCONNECTED", ""), { status: "CONNECTED", zerarFalhas: false, fecharTarefa: false });
  assert.deepEqual(planToggle("QR_READY", null), { status: "CONNECTED", zerarFalhas: false, fecharTarefa: false });
});
