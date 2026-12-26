/**
 * IG.poll: o processador do Instagram só entra no ciclo com IG_INBOUND_PROCESS_ENABLED=1 e sem o freio.
 *   cd backend && node --import tsx --test src/modules/instagram/igInbound.agenda.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

const { iniciarEntradaInstagram, igInboundProcessOn, TICK_MS } = await import("./igInbound.agenda.js");

function deps() {
  const log: string[] = [];
  return {
    log,
    d: {
      register: (canal: string, _fn: unknown, o?: { exigeMotor?: boolean }) => void log.push(`register:${canal}${o?.exigeMotor ? ":exigeMotor" : ""}`),
      registerScheduler: (nome: string, o: { intervalMs: number }) => void log.push(`scheduler:${nome}:${o.intervalMs}`),
      agendar: () => (log.push("agendar"), {}),
      repetir: () => ({}),
      rodada: async () => undefined,
    } as any,
  };
}

test("chave: só \"1\" liga", () => {
  assert.equal(igInboundProcessOn({}), false);
  assert.equal(igInboundProcessOn({ IG_INBOUND_PROCESS_ENABLED: "true" }), false);
  assert.equal(igInboundProcessOn({ IG_INBOUND_PROCESS_ENABLED: "1" }), true);
});

test("desligada ou com freio: não registra processador, agendador nem timer", () => {
  for (const env of [{}, { IG_INBOUND_PROCESS_ENABLED: "0" }, { IG_INBOUND_PROCESS_ENABLED: "1", IG_INBOUND_PROCESS_DISABLED: "1" }]) {
    const { log, d } = deps();
    assert.equal(iniciarEntradaInstagram(d, env), false);
    assert.deepEqual(log, []);
  }
});

test("ligada: registra o processador do Instagram e agenda a rodada", () => {
  const { log, d } = deps();
  assert.equal(iniciarEntradaInstagram(d, { IG_INBOUND_PROCESS_ENABLED: "1" }), true);
  assert.deepEqual(log, ["register:instagram:exigeMotor", `scheduler:ig-inbound:${TICK_MS}`, "agendar"]);
});

test("motor e fila do Instagram: só sobem com a própria chave e sem o freio", async () => {
  const { iniciarMotor } = await import("../ops/motorAutomacoes.agenda.js");
  const { iniciarFilaInstagram } = await import("./igOutbox.agenda.js");
  const casos: Array<[typeof iniciarMotor, string, string]> = [
    [iniciarMotor, "AUTOMATIONS_ENGINE_ENABLED", "AUTOMATIONS_ENGINE_DISABLED"],
    [iniciarFilaInstagram, "IG_OUTBOX_ENABLED", "IG_OUTBOX_DISABLED"],
  ];
  for (const [iniciar, liga, freio] of casos) {
    for (const env of [{}, { [liga]: "0" }, { [liga]: "1", [freio]: "1" }]) {
      const { log, d } = deps();
      assert.equal(iniciar(d, env), false, liga);
      assert.deepEqual(log, []);
    }
    const { log, d } = deps();
    assert.equal(iniciar(d, { [liga]: "1" }), true, liga);
    assert.equal(log.length, 2);
    assert.equal(log[1], "agendar");
  }
});
