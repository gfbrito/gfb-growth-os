/**
 * 1.9-boot sem banco: o agendador do boot registra o processador do WhatsApp e agenda as rodadas só com
 * WHATSAPP_INBOUND_CYCLE_ENABLED=1 e o SAIR tratado (WHATSAPP_SUPPRESSIONS_ENABLED=1); senão nada.
 *   cd backend && node --import tsx --test src/modules/channels/whatsappInbound.agenda.test.ts
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const KEYS = [
  "WHATSAPP_INBOUND_CYCLE_ENABLED", "WHATSAPP_INBOUND_CYCLE_DISABLED",
  "WHATSAPP_SUPPRESSIONS_ENABLED", "WHATSAPP_SUPPRESSION_REVOKE_ENABLED",
] as const;
const antes = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k];
});

function falsos() {
  const log = { registrados: [] as Array<[string, unknown]>, agendas: [] as string[], timers: [] as Array<[string, number]>, rodadas: 0 };
  let primeiro: (() => void) | null = null;
  const deps = {
    register: ((c: string, fn: unknown) => { log.registrados.push([c, fn]); }) as any,
    registerScheduler: ((name: string) => { log.agendas.push(name); }) as any,
    agendar: (fn: () => void, ms: number) => { log.timers.push(["timeout", ms]); primeiro = fn; return {}; },
    repetir: (_fn: () => void, ms: number) => { log.timers.push(["interval", ms]); return {}; },
    rodada: async () => { log.rodadas++; },
  };
  return { log, deps, dispararPrimeiro: () => primeiro?.() };
}

function semChaves() {
  for (const k of KEYS) delete process.env[k];
}

test("chave desligada: nada registrado, nenhum heartbeat, nenhum timer", async () => {
  const { iniciarEntradaWhatsapp } = await import("./whatsappInbound.agenda.js");
  semChaves();
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  const { log, deps } = falsos();
  assert.equal(iniciarEntradaWhatsapp(deps), false);
  assert.deepEqual(log, { registrados: [], agendas: [], timers: [], rodadas: 0 });
});

test("chave ligada sem o tratamento do SAIR (WHATSAPP_SUPPRESSIONS_ENABLED): travado, nada registrado", async () => {
  const { iniciarEntradaWhatsapp } = await import("./whatsappInbound.agenda.js");
  semChaves();
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  const { log, deps } = falsos();
  assert.equal(iniciarEntradaWhatsapp(deps), false);
  // Só REVOKE, sem SUPPRESSIONS: também travado (REVOKE sozinho não tem efeito)
  process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
  assert.equal(iniciarEntradaWhatsapp(deps), false);
  assert.deepEqual(log, { registrados: [], agendas: [], timers: [], rodadas: 0 });
});

test("freio WHATSAPP_INBOUND_CYCLE_DISABLED=1 ganha da chave ligada", async () => {
  const { iniciarEntradaWhatsapp } = await import("./whatsappInbound.agenda.js");
  semChaves();
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  process.env.WHATSAPP_INBOUND_CYCLE_DISABLED = "1";
  const { log, deps } = falsos();
  assert.equal(iniciarEntradaWhatsapp(deps), false);
  assert.deepEqual(log, { registrados: [], agendas: [], timers: [], rodadas: 0 });
});

test("chave ligada e SAIR tratado (direto, sem REVOKE): registra só o WhatsApp e agenda as rodadas", async () => {
  const { iniciarEntradaWhatsapp, NOME_AGENDA_ENTRADA, TICK_ENTRADA_MS, PRIMEIRO_TICK_ENTRADA_MS } = await import("./whatsappInbound.agenda.js");
  const { processarItemWhatsapp } = await import("../whatsapp/entradaMensagem.js");
  semChaves();
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  const { log, deps, dispararPrimeiro } = falsos();
  assert.equal(iniciarEntradaWhatsapp(deps), true);
  assert.deepEqual(log.registrados, [["whatsapp", processarItemWhatsapp]], "Instagram não é registrado");
  assert.deepEqual(log.agendas, [NOME_AGENDA_ENTRADA]);
  assert.deepEqual(log.timers, [["timeout", PRIMEIRO_TICK_ENTRADA_MS]]);
  assert.equal(log.rodadas, 0, "nada roda antes do primeiro tick");
  dispararPrimeiro();
  assert.equal(log.rodadas, 1);
  assert.deepEqual(log.timers, [["timeout", PRIMEIRO_TICK_ENTRADA_MS], ["interval", TICK_ENTRADA_MS]]);
});

test("com a confirmação (REVOKE) também liga", async () => {
  const { iniciarEntradaWhatsapp } = await import("./whatsappInbound.agenda.js");
  semChaves();
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED = "1";
  const { log, deps } = falsos();
  assert.equal(iniciarEntradaWhatsapp(deps), true);
  assert.equal(log.registrados.length, 1);
});

test("startEntradaWhatsapp em teste não sobe nada", async () => {
  const { startEntradaWhatsapp } = await import("./whatsappInbound.agenda.js");
  const { heartbeatSnapshot } = await import("../ops/heartbeat.js");
  semChaves();
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  process.env.WHATSAPP_SUPPRESSIONS_ENABLED = "1";
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  try {
    startEntradaWhatsapp();
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = nodeEnv;
  }
  assert.ok(!heartbeatSnapshot().some((s) => s.name === "whatsapp-inbound"));
});

test("R4: a limpeza dos corpos roda no máximo uma vez por minuto", async () => {
  const { vezDeLimpar, resetLimpezaParaTeste, LIMPEZA_CORPOS_MS } = await import("./whatsappInbound.agenda.js");
  resetLimpezaParaTeste();
  const t0 = 10_000_000;
  assert.equal(LIMPEZA_CORPOS_MS, 60_000);
  assert.equal(vezDeLimpar(t0), true);
  assert.equal(vezDeLimpar(t0 + 5_000), false);
  assert.equal(vezDeLimpar(t0 + 59_999), false);
  assert.equal(vezDeLimpar(t0 + 60_000), true);
  assert.equal(vezDeLimpar(t0 + 61_000), false);
});

test("R4: rodada sem limpeza não chama cleanupInboundBodies", async () => {
  const { runInboundCycleOnce } = await import("./inbound.cycle.js");
  // Sem processadores e sem limpeza, a rodada não toca no banco
  const db = new Proxy({}, { get: () => { throw new Error("tocou no banco"); } }) as any;
  const r = await runInboundCycleOnce({ db, handlers: new Map(), limparCorpos: false });
  assert.equal(r.alugados, 0);
  assert.equal(r.corposLimpos, 0);
});
