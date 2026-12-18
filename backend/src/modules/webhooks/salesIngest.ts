/**
 * Gravação de um evento de venda já autenticado e validado (webhooks Kiwify/Hotmart/Eduzz e simulação).
 *
 * Tudo numa transação, com lock por pedido:
 * - contato via identityService.resolveOrCreateLeadTx (ponto único, SA-3);
 * - casamento com o CheckoutIntent (fbp/fbc/IP/UA do checkout, SA-2);
 * - pedido idempotente por (cliente, plataforma, id do pedido);
 * - status pelo helper único `planOrderTransition` (precedência, reembolso/chargeback/cancelamento
 *   descontando o LTV uma vez);
 * - recuperação: pendente abre PENDING_PIX_BOLETO, aprovado fecha as abertas do contato.
 */
import type { Lead, Order, Prisma } from "@prisma/client";
import { prisma, genId, toDateOrNull } from "../../services/db.js";
import { identityService, marcarIntentConvertidaTx, matchCheckoutIntentTx } from "../../services/identityService.js";
import { applyLeadDelta, planOrderTransition, type OrderStatus } from "../crm/orderStatus.js";
import type { SaleEvent } from "./platforms.js";
import { enqueueCapiEventTx, kickCapiSender } from "../capi/capi.outbox.js";
import { buildUserData } from "../capi/capi.userData.js";

type Tx = Prisma.TransactionClient;

export type IngestResult =
  | { action: "ORDER_CREATED" | "ORDER_UPDATED"; orderId: string; leadId: string; status: string; previousStatus: string | null; recoveryClosed: boolean }
  | { action: "CART_ABANDONED"; leadId: string; recoveryId: string; deduplicated: boolean }
  | { action: "IGNORED"; reason: string; orderId?: string };

/** Soma ou desconta a venda nas métricas do lead (uma vez por transição). */
export async function applyLeadSaleDelta(tx: Tx, leadId: string, delta: -1 | 1, amountCents: bigint): Promise<Lead | null> {
  const lead = await tx.lead.findUnique({ where: { id: leadId } });
  if (!lead) return null;
  const next = applyLeadDelta(lead, delta, amountCents);
  return tx.lead.update({
    where: { id: leadId },
    data: {
      ...next,
      temperature: delta === 1 ? "HOT" : next.purchaseCount === 0 ? "COLD" : lead.temperature,
      lastSeen: new Date(),
      updatedAt: new Date(),
    },
  });
}

/** Fecha as recuperações abertas do contato (compra aprovada interrompe a régua). */
async function closeOpenRecoveries(tx: Tx, clientId: string, lead: Lead): Promise<boolean> {
  const or = identityService.contactFilter(lead.email, lead.phone, { email: "customerEmail", phone: "customerPhone" });
  if (!or.length) return false;
  const { count } = await tx.recoveryItem.updateMany({
    where: { clientId, status: { in: ["PENDING", "CONTACTED"] }, OR: or },
    data: { status: "RECOVERED" },
  });
  return count > 0;
}

async function openPendingPaymentRecovery(tx: Tx, clientId: string, lead: Lead, ev: SaleEvent, amountCents: bigint): Promise<void> {
  const or = identityService.contactFilter(lead.email, lead.phone, { email: "customerEmail", phone: "customerPhone" });
  if (!or.length) return;
  const productName = ev.productName || "Produto não informado";
  const open = await tx.recoveryItem.findFirst({
    where: { clientId, type: "PENDING_PIX_BOLETO", productName, status: { in: ["PENDING", "CONTACTED"] }, OR: or },
    select: { id: true },
  });
  if (open) return;
  await tx.recoveryItem.create({
    data: {
      id: genId("rec"),
      clientId,
      customerName: lead.name,
      customerPhone: lead.phone,
      customerEmail: lead.email,
      productName,
      amountCents,
      type: "PENDING_PIX_BOLETO",
      status: "PENDING",
      platform: ev.platform,
      createdAt: new Date(),
    },
  });
}

export interface IngestOptions {
  /** Status gravado no lugar do status do evento (simulação grava TEST, que nunca conta nem vai à Meta). */
  forceStatus?: "TEST";
}

/** event_id estável do Purchase de uma venda (a Meta deduplica reenvios). */
export function purchaseEventId(platform: string, platformOrderId: string): string {
  return `pur_${platform.toLowerCase()}_${platformOrderId}`;
}

/** Grava o evento. Lança em erro de banco (o webhook responde 5xx e a plataforma reenvia). */
export async function ingestSaleEvent(clientId: string, ev: SaleEvent, opts: IngestOptions = {}): Promise<IngestResult> {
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
  if (!ev.status) return { action: "IGNORED", reason: `status "${ev.rawStatus}" não tratado` };
  const nextStatus: OrderStatus = ev.status;
  const externalOrderId = ev.externalOrderId!;

  const result = await prisma.$transaction(async (tx) => {
    // Eventos do mesmo pedido chegam em paralelo (pix gerado + aprovado): um de cada vez.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order|${clientId}|${ev.platform}|${externalOrderId}`}))`;
    const existing = await tx.order.findUnique({
      where: { clientId_platform_platformOrderId: { clientId, platform: ev.platform, platformOrderId: externalOrderId } },
    });
    const plan = planOrderTransition(existing ? existing.status : null, nextStatus);
    if (!plan.apply) return { action: "IGNORED" as const, reason: plan.reason || "sem mudança", orderId: existing?.id };

    // Pedido novo que não seja aprovado/pendente (ex.: reembolso de pedido que nunca chegou) só é
    // gravado se o evento trouxer valor; sem valor não há o que registrar.
    if (!existing && ev.grossCents === null) return { action: "IGNORED" as const, reason: `pedido ${externalOrderId} desconhecido e sem valor` };

    // rev3: só lê a intenção aqui; marca depois de resolver o lead (ordem canônica cliente, lead, resto).
    const intent = await matchCheckoutIntentTx(tx, clientId, ev.capiIdx, { marcar: false });
    const fbp = intent?.fbp ?? null;
    const fbc = intent?.fbc ?? null;
    const { lead: resolved } = await identityService.resolveOrCreateLeadTx(tx, {
      clientId,
      name: c.name || undefined,
      email: c.email || undefined,
      phone: c.phone || undefined,
      cpf: c.cpf || undefined,
      fbp: fbp || undefined,
      fbc: fbc || undefined,
      ip: intent?.ipAddress || undefined,
      userAgent: intent?.userAgent || undefined,
      utms: ev.utms,
      sourceTag: `${ev.platform} Checkout`,
      // Comprador: base legal = execução de contrato
      legalBasis: "CONTRATO",
    });
    await marcarIntentConvertidaTx(tx, intent);

    const now = new Date();
    const status = opts.forceStatus ?? nextStatus;
    const gross = ev.grossCents ?? existing?.grossAmountCents ?? 0n;
    let order: Order;
    if (!existing) {
      order = await tx.order.create({
        data: {
          id: genId("ord"),
          clientId,
          leadId: resolved.id,
          leadName: resolved.name,
          leadEmail: resolved.email,
          productName: ev.productName || "Produto não informado",
          grossAmountCents: gross,
          netAmountCents: ev.netCents,
          currency: ev.currency,
          paymentMethod: ev.paymentMethod,
          status,
          platform: ev.platform,
          platformOrderId: externalOrderId,
          isAttributedToAds: !!(fbc || ev.utms.utm_campaign),
          adCampaignName: ev.utms.utm_campaign || null,
          capiIdxMatched: intent?.capiIdx ?? null,
          // Data do pedido = aprovação do pagamento quando houver (receita no dia/mês certo)
          createdAt: (nextStatus === "CONFIRMED" && toDateOrNull(ev.approvedAt)) || now,
          capiStatus: status === "CONFIRMED" ? "PENDING" : "NOT_SENT",
        },
      });
    } else {
      const data: Prisma.OrderUpdateInput = { status };
      if (ev.grossCents !== null && nextStatus === "CONFIRMED") data.grossAmountCents = ev.grossCents;
      if (ev.netCents !== null) data.netAmountCents = ev.netCents;
      if (!existing.leadId) data.leadId = resolved.id;
      if (intent && !existing.capiIdxMatched) data.capiIdxMatched = intent.capiIdx;
      // Pendente que foi pago: a data do pedido passa a ser a do pagamento
      if (nextStatus === "CONFIRMED" && existing.status !== "CONFIRMED") {
        data.createdAt = toDateOrNull(ev.approvedAt) ?? now;
        if (existing.capiStatus === "NOT_SENT") data.capiStatus = "PENDING";
      }
      order = await tx.order.update({ where: { id: existing.id }, data });
    }

    // LTV: soma uma vez ao confirmar, desconta uma vez ao sair de CONFIRMED (TEST nunca conta)
    let lead: Lead = resolved;
    if (plan.countDelta !== 0 && status !== "TEST") {
      lead = (await applyLeadSaleDelta(tx, order.leadId || resolved.id, plan.countDelta, order.grossAmountCents)) ?? resolved;
    }

    let recoveryClosed = false;
    if (nextStatus === "CONFIRMED") recoveryClosed = await closeOpenRecoveries(tx, clientId, lead);
    else if (nextStatus === "PENDING" && !existing) await openPendingPaymentRecovery(tx, clientId, lead, ev, gross);

    // Primeira confirmação: Purchase na fila da Meta, na mesma transação do pedido (SA-1 passo 4)
    let queued = false;
    if (nextStatus === "CONFIRMED" && status === "CONFIRMED") {
      queued = await enqueueCapiEventTx(tx, {
        clientId,
        kind: "web",
        source: "ORDER",
        sourceId: order.id,
        eventId: purchaseEventId(order.platform, order.platformOrderId),
        eventName: "Purchase",
        eventTime: order.createdAt,
        event: {
          action_source: "website",
          ...(intent?.landingUrl ? { event_source_url: intent.landingUrl } : {}),
          user_data: buildUserData({
            email: lead.email,
            phone: lead.phone,
            name: lead.name,
            fbp,
            fbc,
            ip: intent?.ipAddress,
            userAgent: intent?.userAgent,
            externalId: intent?.externalId,
          }),
          custom_data: {
            currency: order.currency,
            value: Number(order.grossAmountCents) / 100,
            order_id: order.platformOrderId,
            content_name: order.productName,
          },
        },
      });
      if (queued && order.capiStatus !== "PENDING") order = await tx.order.update({ where: { id: order.id }, data: { capiStatus: "PENDING" } });
    }

    return {
      action: existing ? ("ORDER_UPDATED" as const) : ("ORDER_CREATED" as const),
      orderId: order.id,
      leadId: lead.id,
      status: order.status,
      previousStatus: existing?.status ?? null,
      recoveryClosed,
    };
  });
  if (result.action === "ORDER_CREATED" || result.action === "ORDER_UPDATED") kickCapiSender(clientId);
  return result;
}
