import { test } from "node:test";
import assert from "node:assert/strict";
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "x".repeat(40);
process.env.JWT_REFRESH_SECRET ||= "y".repeat(40);
process.env.COOKIE_SECRET ||= "z".repeat(20);

test("ciclo de WhatsApp é desligado por padrão e independe do envio lento", async () => {
  const { runWhatsAppInboundOnce } = await import("./whatsappInbound.cycle.js");
  let runs = 0;
  const handler = async () => "feito" as const;
  const run = async (options: { handlers?: ReadonlyMap<string, unknown> }) => { runs++; assert.equal(options.handlers?.get("whatsapp"), handler); assert.equal(options.handlers?.size, 1); return { alugados: 1 }; };
  delete process.env.WHATSAPP_INBOUND_CYCLE_ENABLED;
  assert.equal(await runWhatsAppInboundOnce(handler, run), null);
  assert.equal(runs, 0);
  process.env.WHATSAPP_INBOUND_CYCLE_ENABLED = "1";
  try {
    const { runExecutorTick } = await import("../whatsapp/outbox.executor.js");
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>(r => { release = r; });
    const startedPromise = new Promise<void>(r => { started = r; });
    const executor = runExecutorTick({ launch: async () => ({}), outbox: async () => { started(); await pending; return {}; }, finalize: async () => ({}) });
    await startedPromise;
    try {
      // Com a trava (tratamentos faltando) o ciclo não roda; com todos prontos, roda
      assert.equal(await runWhatsAppInboundOnce(handler, run), null);
      assert.equal(runs, 0);
      const { TRATAMENTOS_EXIGIDOS } = await import("./whatsappInbound.cycle.js");
      assert.deepEqual(await runWhatsAppInboundOnce(handler, run, TRATAMENTOS_EXIGIDOS), { alugados: 1 });
      assert.equal(runs, 1);
    } finally { release(); await executor; }
  } finally { delete process.env.WHATSAPP_INBOUND_CYCLE_ENABLED; }
});
