import { prisma } from "../../services/db.js";
import { brtDay, brtDayRangeIso, brtMonthRangeIso } from "./dashboard.metrics.js";

/**
 * Faturamento a partir da tabela Order.
 *
 * Suposições (valores já existentes em Order.status: CONFIRMED | PENDING | REFUNDED | CHARGEBACK | CANCELED):
 *  - Só CONFIRMED conta como faturado. Reembolso, chargeback e cancelamento mudam o status do mesmo
 *    pedido, então já saem da soma; PENDING ainda não é receita.
 *  - Valor = grossAmountCents (bruto pago pelo comprador).
 *  - Order.createdAt é string ISO em UTC; o mês e o dia são os de Brasília (UTC-3 fixo).
 */
export const REVENUE_STATUS = "CONFIRMED";
const DEDUCTION_STATUSES = ["REFUNDED", "CHARGEBACK", "CANCELED"];

export type RevenueSource = "orders" | "manual" | "none";

export interface ClientRevenue {
  source: RevenueSource;
  /** Faturamento confirmado no mês (reais). */
  monthRevenue: number;
  monthOrders: number;
  /** Faturamento confirmado hoje (reais). */
  todayRevenue: number;
  todayOrders: number;
  /** Pedidos do mês que NÃO entraram (reembolso, chargeback, cancelamento) e o valor deles. */
  deducted: { orders: number; amount: number };
  /** Pedidos ainda pendentes no mês. */
  pendingOrders: number;
  month: string;
  today: string;
}

const toReais = (cents: bigint | null | undefined): number => Number(cents ?? BigInt(0)) / 100;

export async function getClientRevenue(
  client: { id: string; currentRevenueCents: bigint; todayRevenueCents: bigint },
  now: Date = new Date(),
  /** AAAA-MM (BRT). Padrão: o mês de `now`. Mês passado não usa o valor digitado à mão (ele é do mês atual). */
  month?: string,
): Promise<ClientRevenue> {
  const b = brtDay(now);
  const mes = month ?? b.month;
  const m = brtMonthRangeIso(mes);
  const d = brtDayRangeIso(b.date);

  const [byStatus, today, anyOrder] = await Promise.all([
    prisma.order.groupBy({
      by: ["status"],
      where: { clientId: client.id, createdAt: { gte: m.from, lt: m.to } },
      _sum: { grossAmountCents: true },
      _count: { _all: true },
    }),
    prisma.order.aggregate({
      where: { clientId: client.id, status: REVENUE_STATUS, createdAt: { gte: d.from, lt: d.to } },
      _sum: { grossAmountCents: true },
      _count: { _all: true },
    }),
    prisma.order.count({ where: { clientId: client.id } }),
  ]);

  if (anyOrder === 0) {
    // Nenhum pedido registrado: o campo digitado à mão é só um fallback e é rotulado como tal na tela.
    const past = mes !== b.month;
    const manualMonth = past ? 0 : toReais(client.currentRevenueCents);
    const manualToday = past ? 0 : toReais(client.todayRevenueCents);
    return {
      source: manualMonth > 0 || manualToday > 0 ? "manual" : "none",
      monthRevenue: manualMonth,
      monthOrders: 0,
      todayRevenue: manualToday,
      todayOrders: 0,
      deducted: { orders: 0, amount: 0 },
      pendingOrders: 0,
      month: mes,
      today: b.date,
    };
  }

  const row = (s: string) => byStatus.find((g) => g.status === s);
  const ded = byStatus.filter((g) => DEDUCTION_STATUSES.includes(g.status));
  return {
    source: "orders",
    monthRevenue: toReais(row(REVENUE_STATUS)?._sum.grossAmountCents),
    monthOrders: row(REVENUE_STATUS)?._count._all ?? 0,
    todayRevenue: toReais(today._sum.grossAmountCents),
    todayOrders: today._count._all,
    deducted: {
      orders: ded.reduce((a, g) => a + g._count._all, 0),
      amount: ded.reduce((a, g) => a + toReais(g._sum.grossAmountCents), 0),
    },
    pendingOrders: row("PENDING")?._count._all ?? 0,
    month: mes,
    today: b.date,
  };
}

/** Faturamento do mês e do dia por cliente (reais), em 3 consultas, para a visão da agência. Mesmas regras de getClientRevenue. */
export async function getRevenueByClient(
  clients: Array<{ id: string; currentRevenueCents: bigint; todayRevenueCents: bigint }>,
  now: Date = new Date(),
): Promise<Map<string, { source: RevenueSource; month: number; today: number }>> {
  const out = new Map<string, { source: RevenueSource; month: number; today: number }>();
  if (clients.length === 0) return out;
  const ids = clients.map((c) => c.id);
  const b = brtDay(now);
  const m = brtMonthRangeIso(b.month);
  const d = brtDayRangeIso(b.date);
  const [month, today, totals] = await Promise.all([
    prisma.order.groupBy({
      by: ["clientId"],
      where: { clientId: { in: ids }, status: REVENUE_STATUS, createdAt: { gte: m.from, lt: m.to } },
      _sum: { grossAmountCents: true },
    }),
    prisma.order.groupBy({
      by: ["clientId"],
      where: { clientId: { in: ids }, status: REVENUE_STATUS, createdAt: { gte: d.from, lt: d.to } },
      _sum: { grossAmountCents: true },
    }),
    prisma.order.groupBy({ by: ["clientId"], where: { clientId: { in: ids } }, _count: { _all: true } }),
  ]);
  const withOrders = new Set(totals.map((t) => t.clientId));
  for (const c of clients) {
    if (!withOrders.has(c.id)) {
      const mm = toReais(c.currentRevenueCents);
      const tt = toReais(c.todayRevenueCents);
      out.set(c.id, { source: mm > 0 || tt > 0 ? "manual" : "none", month: mm, today: tt });
    } else {
      out.set(c.id, {
        source: "orders",
        month: toReais(month.find((r) => r.clientId === c.id)?._sum.grossAmountCents),
        today: toReais(today.find((r) => r.clientId === c.id)?._sum.grossAmountCents),
      });
    }
  }
  return out;
}
