/**
 * V3.13b (C2): categoria e "cobrável" que o status da Meta traz em `pricing`, ligados ao status certo.
 * Puro: sem banco e sem env (testável sem variáveis). Atrás de WHATSAPP_PRICING_METER_ENABLED.
 * Nunca guarda telefone nem texto: só a categoria (minúscula) e o sim/não de cobrança.
 */
export interface PrecoStatus {
  category: string | null;
  billable: boolean | null;
}

export function pricingMeterEnabled(): boolean {
  return process.env.WHATSAPP_PRICING_METER_ENABLED === "1";
}

const CATEGORIA_RE = /^[a-z][a-z_-]{0,39}$/;
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** `pricing` bruto do status. Nulo se não houver categoria válida nem booleano (desconhecido continua desconhecido). */
export function normalizarPreco(pricing: unknown): PrecoStatus | null {
  if (!obj(pricing)) return null;
  const bruta = typeof pricing.category === "string" ? pricing.category.trim().toLowerCase() : "";
  const category = CATEGORIA_RE.test(bruta) ? bruta : null;
  const billable = typeof pricing.billable === "boolean" ? pricing.billable : null;
  return category === null && billable === null ? null : { category, billable };
}

/**
 * Acha, no corpo do webhook, o preço do status (número, id da mensagem, estado) pedido.
 * Cada status do lote tem o seu preço: a busca é pela chave inteira, nunca pelo primeiro status do corpo.
 * Status repetido com o mesmo (número, id, estado): vale o primeiro que traz preço, como a deduplicação mantém o primeiro item.
 */
export function precoDoStatus(body: unknown, alvo: { phoneNumberId: string; providerMessageId: string; estado: string }): PrecoStatus | null {
  if (!obj(body) || !Array.isArray(body.entry)) return null;
  for (const entry of body.entry) {
    if (!obj(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      const value = obj(change) ? change.value : null;
      if (!obj(value) || !obj(value.metadata) || value.metadata.phone_number_id !== alvo.phoneNumberId) continue;
      if (!Array.isArray(value.statuses)) continue;
      for (const s of value.statuses) {
        if (!obj(s) || s.id !== alvo.providerMessageId || s.status !== alvo.estado) continue;
        const preco = normalizarPreco(s.pricing);
        if (preco) return preco;
      }
    }
  }
  return null;
}
