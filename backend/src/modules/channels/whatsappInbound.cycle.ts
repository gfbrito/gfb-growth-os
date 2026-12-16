/** Uma rodada explícita, independente do executor de envio. Nada é agendado no boot. */
import { logger } from "../../utils/logger.js";
import { runInboundCycleOnce, type InboundHandler, type InboundCycleOptions, type InboundCycleCounts } from "./inbound.cycle.js";

type Runner<T> = (options: InboundCycleOptions) => Promise<T>;

/**
 * Tratamentos que a entrada do WhatsApp precisa ter antes de ligar o ciclo (revisão da 1.9/1):
 * echo = eco fromMe (1.9/2), status = Receipt/status (1.9/3), optout = pedido de descadastro (1.10b).
 * Sem eles, esses itens seriam fechados como ignorados e nunca tratados.
 */
export const TRATAMENTOS_EXIGIDOS = ["echo", "status", "optout"] as const;
export type TratamentoEntrada = (typeof TRATAMENTOS_EXIGIDOS)[number];

/** Tratamentos prontos. A 1.10b acrescenta o seu aqui. Hoje: eco (1.9/2) e status (1.8a-status). */
export const TRATAMENTOS_PRONTOS: readonly TratamentoEntrada[] = ["echo", "status"];

/** O que ainda falta para ligar; vazio = pode ligar. */
export function tratamentosFaltando(prontos: readonly TratamentoEntrada[] = TRATAMENTOS_PRONTOS): TratamentoEntrada[] {
  return TRATAMENTOS_EXIGIDOS.filter((t) => !prontos.includes(t));
}

/**
 * Chave WHATSAPP_INBOUND_CYCLE_ENABLED=1 e nenhum tratamento faltando. Com a chave ligada e a trava,
 * só avisa no log (não lança: pode ser chamado no boot) e devolve false.
 */
export function entradaWhatsappPodeRodar(prontos: readonly TratamentoEntrada[] = TRATAMENTOS_PRONTOS): boolean {
  if (process.env.WHATSAPP_INBOUND_CYCLE_ENABLED !== "1") return false;
  const faltam = tratamentosFaltando(prontos);
  if (faltam.length === 0) return true;
  logger.warn({ faltam, motivo: "tratamento_faltando" }, "Entrada WhatsApp: chave ligada, mas o ciclo fica parado");
  return false;
}

/** O processador deve ser fornecido pelo futuro consumidor; não registra handlers globais. */
export async function runWhatsAppInboundOnce<T = InboundCycleCounts>(
  handler: InboundHandler,
  run: Runner<T> = runInboundCycleOnce as Runner<T>,
  prontos: readonly TratamentoEntrada[] = TRATAMENTOS_PRONTOS,
): Promise<T | null> {
  if (!entradaWhatsappPodeRodar(prontos)) return null;
  return run({ handlers: new Map([["whatsapp", handler]]) });
}
