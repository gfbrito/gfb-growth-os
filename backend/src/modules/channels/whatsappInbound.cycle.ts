/** Uma rodada explícita, independente do executor de envio. Nada é agendado no boot. */
import { runInboundCycleOnce, type InboundHandler, type InboundCycleOptions, type InboundCycleCounts } from "./inbound.cycle.js";

type Runner<T> = (options: InboundCycleOptions) => Promise<T>;

/** O processador deve ser fornecido pelo futuro consumidor; não registra handlers globais. */
export async function runWhatsAppInboundOnce<T = InboundCycleCounts>(
  handler: InboundHandler,
  run: Runner<T> = runInboundCycleOnce as Runner<T>,
): Promise<T | null> {
  if (process.env.WHATSAPP_INBOUND_CYCLE_ENABLED !== "1") return null;
  return run({ handlers: new Map([["whatsapp", handler]]) });
}
