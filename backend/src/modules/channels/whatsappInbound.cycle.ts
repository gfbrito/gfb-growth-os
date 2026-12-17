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

/** Tratamentos sempre prontos: eco (1.9/2) e status (1.8a-status). */
export const TRATAMENTOS_PRONTOS: readonly TratamentoEntrada[] = ["echo", "status"];

/**
 * Prontos agora. "optout" (1.10b-1, pedido com confirmação) só com WHATSAPP_SUPPRESSIONS_ENABLED=1 e
 * WHATSAPP_SUPPRESSION_REVOKE_ENABLED=1; sem as duas, o ciclo segue travado como antes.
 */
export function tratamentosProntos(): TratamentoEntrada[] {
  const optout = process.env.WHATSAPP_SUPPRESSIONS_ENABLED === "1" && process.env.WHATSAPP_SUPPRESSION_REVOKE_ENABLED === "1";
  return optout ? [...TRATAMENTOS_PRONTOS, "optout"] : [...TRATAMENTOS_PRONTOS];
}

/** O que ainda falta para ligar; vazio = pode ligar. */
export function tratamentosFaltando(prontos: readonly TratamentoEntrada[] = tratamentosProntos()): TratamentoEntrada[] {
  return TRATAMENTOS_EXIGIDOS.filter((t) => !prontos.includes(t));
}

/**
 * Chave WHATSAPP_INBOUND_CYCLE_ENABLED=1 e nenhum tratamento faltando. Com a chave ligada e a trava,
 * só avisa no log (não lança: pode ser chamado no boot) e devolve false.
 */
export function entradaWhatsappPodeRodar(prontos: readonly TratamentoEntrada[] = tratamentosProntos()): boolean {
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
  prontos: readonly TratamentoEntrada[] = tratamentosProntos(),
): Promise<T | null> {
  if (!entradaWhatsappPodeRodar(prontos)) return null;
  return run({ handlers: new Map([["whatsapp", handler]]) });
}
