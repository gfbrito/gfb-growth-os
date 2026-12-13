/** Validação do PATCH de regra de automação antiga. Sem banco. */
export const MAX_DELAY_MINUTES = 10080; // 7 dias
export const TRIGGER_TYPES = ["ABANDONED_CART", "PENDING_PIX_BOLETO", "PAYMENT_REFUSED", "NEW_LEAD", "BIRTHDAY"] as const;

export type AutomationPatchOk = { delayMinutes?: number };
export type AutomationPatchErro = { erro: string; campo: string };

export function validateAutomationPatch(body: unknown): AutomationPatchOk | AutomationPatchErro {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: AutomationPatchOk = {};

  if (b.delayMinutes !== undefined) {
    const v = b.delayMinutes;
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    if (!Number.isInteger(n) || n < 0 || n > MAX_DELAY_MINUTES) return { erro: "delayMinutes inválido", campo: "delayMinutes" };
    out.delayMinutes = n;
  }

  // A rota não grava o gatilho; só recusa valor fora da lista.
  if (b.triggerType !== undefined && !(TRIGGER_TYPES as readonly unknown[]).includes(b.triggerType)) {
    return { erro: "triggerType inválido", campo: "triggerType" };
  }
  return out;
}
