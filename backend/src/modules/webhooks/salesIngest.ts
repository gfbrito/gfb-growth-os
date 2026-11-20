/**
 * Gravação de um evento de venda já autenticado e validado (webhooks Kiwify/Hotmart/Eduzz).
 */
import { identityService } from "../../services/identityService.js";
import type { SaleEvent } from "./platforms.js";

export type IngestResult =
  | { action: "ORDER_CONFIRMED"; orderId: string; leadId: string; duplicate: boolean; recoveryClosed: boolean }
  | { action: "CART_ABANDONED"; leadId: string; recoveryId: string; deduplicated: boolean }
  | { action: "IGNORED"; reason: string };

export async function ingestSaleEvent(clientId: string, ev: SaleEvent): Promise<IngestResult> {
  const c = ev.customer;
  if (ev.kind === "ABANDONED") {
    const r = await identityService.processAbandonedCart({
      clientId,
      customerName: c.name || "",
      customerEmail: c.email || "",
      customerPhone: c.phone || "",
      productName: ev.productName || "Produto não informado",
      amountCents: ev.grossCents ?? 0n,
      platform: ev.platform,
      checkoutUrl: ev.checkoutUrl || undefined,
      utms: ev.utms,
    });
    return { action: "CART_ABANDONED", leadId: r.lead.id, recoveryId: r.recoveryItem.id, deduplicated: r.isDuplicate };
  }
  if (ev.status !== "CONFIRMED") return { action: "IGNORED", reason: `status "${ev.rawStatus}" não tratado` };
  const r = await identityService.processApprovedPurchase({
    clientId,
    customerName: c.name || "",
    customerEmail: c.email || "",
    customerPhone: c.phone || "",
    customerCpf: c.cpf || undefined,
    productName: ev.productName || "Produto não informado",
    amountCents: ev.grossCents!,
    netAmountCents: ev.netCents,
    currency: ev.currency,
    approvedAt: ev.approvedAt,
    paymentMethod: ev.paymentMethod,
    platform: ev.platform,
    externalOrderId: ev.externalOrderId!,
    utms: ev.utms,
    capiIdx: ev.capiIdx,
  });
  return { action: "ORDER_CONFIRMED", orderId: r.order.id, leadId: r.lead.id, duplicate: false, recoveryClosed: !!r.closedRecoveryItem };
}
