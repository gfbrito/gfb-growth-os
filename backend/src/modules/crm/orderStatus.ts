/**
 * Status de pedido (Order.status). Os nomes são o contrato com o dashboard (soma só CONFIRMED;
 * REFUNDED, CHARGEBACK e CANCELED trocam o status do mesmo pedido e saem da soma).
 * TEST = venda de simulação: nunca entra em receita.
 */
export type OrderStatus = "CONFIRMED" | "PENDING" | "REFUNDED" | "CHARGEBACK" | "CANCELED";
export const ORDER_STATUSES: readonly OrderStatus[] = ["CONFIRMED", "PENDING", "REFUNDED", "CHARGEBACK", "CANCELED"];

/**
 * Transições aceitas (PAY-3, PAY-8, ARQ-7, WF-6, WF-8): evento atrasado ou repetido não regride
 * o pedido. CONFIRMED nunca volta a PENDING; reembolso e chargeback são finais (reembolso ainda
 * pode virar chargeback); cancelado pode ser pago depois (pix/boleto pago após expirar).
 */
const ALLOWED: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING: ["CONFIRMED", "CANCELED"],
  CONFIRMED: ["REFUNDED", "CHARGEBACK", "CANCELED"],
  CANCELED: ["CONFIRMED"],
  REFUNDED: ["CHARGEBACK"],
  CHARGEBACK: [],
};

export function isOrderStatus(v: unknown): v is OrderStatus {
  return typeof v === "string" && (ORDER_STATUSES as readonly string[]).includes(v);
}

export interface TransitionPlan {
  apply: boolean;
  /** +1 = a venda passa a contar no LTV do lead; -1 = deixa de contar (desconta uma vez); 0 = nada */
  countDelta: -1 | 0 | 1;
  reason?: string;
}

/**
 * Helper único de transição. "Conta no LTV" = status CONFIRMED: assim a venda soma uma vez ao
 * confirmar e desconta uma vez ao sair de CONFIRMED (reenvio do mesmo evento não muda nada).
 * `prev` null = pedido novo. Status fora da lista (ex.: TEST da simulação) nunca muda.
 */
export function planOrderTransition(prev: string | null, next: OrderStatus): TransitionPlan {
  if (prev === null) return { apply: true, countDelta: next === "CONFIRMED" ? 1 : 0 };
  if (prev === next) return { apply: false, countDelta: 0, reason: "mesmo status (reenvio)" };
  if (!isOrderStatus(prev)) return { apply: false, countDelta: 0, reason: `pedido em ${prev} não muda por webhook` };
  if (!ALLOWED[prev].includes(next)) return { apply: false, countDelta: 0, reason: `transição ${prev} → ${next} ignorada (evento fora de ordem)` };
  if (next === "CONFIRMED") return { apply: true, countDelta: 1 };
  if (prev === "CONFIRMED") return { apply: true, countDelta: -1 };
  return { apply: true, countDelta: 0 };
}

/** Pontos de engajamento por compra (um valor só para todos os caminhos de venda, DRIFT-9). */
export const PURCHASE_POINTS = 50;

/** Estágio do contato pelo número de compras que contam. */
export function stageForPurchaseCount(n: number): "LEAD" | "BUYER" | "RECURRING" | "VIP" {
  if (n <= 0) return "LEAD";
  if (n === 1) return "BUYER";
  if (n === 2) return "RECURRING";
  return "VIP";
}

/** Novo estado de métricas do lead depois de somar/descontar uma venda. Pura. */
export function applyLeadDelta(
  lead: { purchaseCount: number; totalSpentCents: bigint; rfmPoints: number; stage: string },
  delta: -1 | 1,
  amountCents: bigint
): { purchaseCount: number; totalSpentCents: bigint; rfmPoints: number; stage: string } {
  const purchaseCount = Math.max(0, lead.purchaseCount + delta);
  let totalSpentCents = lead.totalSpentCents + (delta === 1 ? amountCents : -amountCents);
  if (totalSpentCents < 0n) totalSpentCents = 0n;
  const rfmPoints = Math.max(0, lead.rfmPoints + delta * PURCHASE_POINTS);
  // Estágio manual acima do calculado (ex.: VIP marcado à mão) só é rebaixado quando a compra é desfeita.
  const computed = stageForPurchaseCount(purchaseCount);
  const stage = delta === 1 && rank(lead.stage) > rank(computed) ? lead.stage : computed;
  return { purchaseCount, totalSpentCents, rfmPoints, stage };
}

function rank(stage: string): number {
  return ["LEAD", "BUYER", "RECURRING", "VIP"].indexOf(stage);
}
