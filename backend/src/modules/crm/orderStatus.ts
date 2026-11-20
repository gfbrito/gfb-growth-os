/**
 * Status de pedido (Order.status). Os nomes são o contrato com o dashboard (soma só CONFIRMED;
 * REFUNDED, CHARGEBACK e CANCELED trocam o status do mesmo pedido e saem da soma).
 * TEST = venda de simulação: nunca entra em receita.
 */
export type OrderStatus = "CONFIRMED" | "PENDING" | "REFUNDED" | "CHARGEBACK" | "CANCELED";
export const ORDER_STATUSES: readonly OrderStatus[] = ["CONFIRMED", "PENDING", "REFUNDED", "CHARGEBACK", "CANCELED"];
