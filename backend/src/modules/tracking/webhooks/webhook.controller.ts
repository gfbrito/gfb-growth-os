import { Request, Response } from "express";
import { prisma } from "../../../services/prisma.js";
import { logger } from "../../../utils/logger.js";
import { metaCapiService } from "../capi/metaCapiService.js";
import { sha256, normalizeEmail, normalizePhoneBR } from "../normalize.js";
import { nowIso, genId } from "../../../services/db.js";

/** Status de pedido (Order.status é String; mesmos valores do CRM + CANCELED). */
type OrderStatus = "CONFIRMED" | "PENDING" | "REFUNDED" | "CHARGEBACK" | "CANCELED";
const OrderStatus = {
  CONFIRMED: "CONFIRMED",
  PENDING: "PENDING",
  REFUNDED: "REFUNDED",
  CHARGEBACK: "CHARGEBACK",
  CANCELED: "CANCELED",
} as const;

/**
 * Normalizes payment platform status into system standard OrderStatus
 */
function normalizeOrderStatus(rawStatus: unknown): OrderStatus {
  const s = String(rawStatus ?? "").toLowerCase().trim();

  if (["paid", "approved", "completo", "aprovado", "compra_aprovada"].includes(s)) {
    return OrderStatus.CONFIRMED;
  }
  if (["waiting_payment", "pending", "aguardando_pagamento", "boleto_impresso", "pix_gerado"].includes(s)) {
    return OrderStatus.PENDING;
  }
  if (["refunded", "reembolsado", "reembolso"].includes(s)) {
    return OrderStatus.REFUNDED;
  }
  if (["chargedback", "chargeback", "dispute", "contestacao"].includes(s)) {
    return OrderStatus.CHARGEBACK;
  }
  return OrderStatus.CANCELED;
}

/**
 * Valor em reais (número ou texto numérico) → centavos. Ausente = 0.
 * Devolve null quando o valor não é um número finito e não negativo.
 */
export function parseAmountCents(raw: unknown): bigint | null {
  if (raw === undefined || raw === null || raw === "") return 0n;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 1e10) return null;
  return BigInt(Math.round(n * 100));
}

/**
 * Kiwify Webhook Handler
 */
export async function handleKiwifyWebhook(req: Request, res: Response): Promise<void> {
  const pixelKey = String(req.params.pixel_key);
  const payload = req.body;

  // Always respond 200 fast to acknowledge webhook receipt
  res.status(200).json({ received: true });

  if (!payload || !payload.order_id) {
    logger.warn({ pixelKey }, "Received empty or invalid Kiwify webhook");
    return;
  }

  const orderId = String(payload.order_id);
  const orderStatus = normalizeOrderStatus(payload.order_status || payload.status || "");

  const customer = payload.Customer || payload.customer || {};
  const email = normalizeEmail(customer.email);
  const phone = normalizePhoneBR(customer.mobile || customer.phone);
  const name = customer.full_name || customer.name || null;

  // Extract tracking parameters passed in checkout URL (s2 carries capi_idx, s3 carries external_id)
  const trackingParams = payload.TrackingParameters || payload.tracking_parameters || {};
  const capiIdx = trackingParams.s2 || trackingParams.src || trackingParams.capi_idx || null;
  const externalId = trackingParams.s3 || customer.external_id || null;

  logger.info({ pixelKey, orderId, orderStatus, capiIdx }, "Processing Kiwify purchase webhook");

  try {
    // Dentro do try: valor fora do formato (ex.: "abc") vira BigInt(NaN) e lançaria
    // RangeError depois do 200, derrubando o processo.
    const grossAmountCents = parseAmountCents(payload.order_ref_amount || payload.amount);
    if (grossAmountCents === null) {
      logger.warn({ pixelKey, orderId }, "Kiwify webhook com valor inválido; ignorado");
      return;
    }

    const pixel = await prisma.clientPixel.findUnique({
      where: { pixelKey },
      include: { client: true },
    });

    if (!pixel) {
      logger.error({ pixelKey }, "Client pixel not found for Kiwify webhook");
      return;
    }

    const clientId = pixel.clientId;
    const productName: string =
      payload.Product?.product_name || payload.product?.product_name || payload.product_name || "Produto Kiwify";

    // Transação com advisory lock por contato para proteger contra race de Order Bump.
    // O disparo CAPI (HTTP externo) acontece DEPOIS do commit, fora da transação.
    const result = await prisma.$transaction(async (tx) => {
      // 1. Lock transacional por e-mail (ou telefone)
      const lockKey = email || phone;
      if (lockKey) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lead_lock_${clientId}_${lockKey}`}))`;
      }

      // Idempotência: pedido já existente para (cliente, plataforma, id externo)
      const existingOrder = await tx.order.findUnique({
        where: {
          clientId_platform_platformOrderId: { clientId, platform: "KIWIFY", platformOrderId: orderId },
        },
      });
      const alreadyConfirmed = existingOrder?.status === OrderStatus.CONFIRMED;
      const countsAsNewPurchase = orderStatus === OrderStatus.CONFIRMED && !alreadyConfirmed;

      // 2. Lookup existing checkout intent to recover fbp and fbc
      let fbp: string | null = null;
      let fbc: string | null = null;
      let resolvedExternalId: string | null = externalId;

      if (capiIdx) {
        const intent = await tx.checkoutIntent.findUnique({
          where: { capiIdx },
        });

        if (intent) {
          fbp = intent.fbp;
          fbc = intent.fbc;
          resolvedExternalId = resolvedExternalId || intent.externalId;

          await tx.checkoutIntent.update({
            where: { capiIdx },
            data: { isConverted: true },
          });
        }
      }

      // 3. Find or Create Lead
      const now = nowIso();
      const contactOr = [
        ...(email ? [{ email: { equals: email, mode: "insensitive" as const } }] : []),
        ...(phone ? [{ phone }] : []),
      ];
      let lead = contactOr.length
        ? await tx.lead.findFirst({ where: { clientId, OR: contactOr } })
        : null;

      if (!lead) {
        lead = await tx.lead.create({
          data: {
            id: genId("lead"),
            clientId,
            name: name || (phone ? `Contato ${phone}` : "Novo Lead"),
            email: email || "",
            phone: phone || "",
            temperature: "HOT",
            stage: countsAsNewPurchase ? "BUYER" : "LEAD",
            totalSpentCents: countsAsNewPurchase ? grossAmountCents : BigInt(0),
            purchaseCount: countsAsNewPurchase ? 1 : 0,
            rfmPoints: countsAsNewPurchase ? 50 : 10,
            lastSeen: now,
            firstSeen: now,
            attributionSource: "KIWIFY Checkout",
            fbp,
            fbc,
            createdAt: now,
            updatedAt: now,
          },
        });
      } else if (countsAsNewPurchase) {
        // Increment buyer stats
        lead = await tx.lead.update({
          where: { id: lead.id },
          data: {
            name: name || lead.name,
            temperature: "HOT",
            stage: lead.purchaseCount >= 1 ? "RECURRING" : "BUYER",
            totalSpentCents: { increment: grossAmountCents },
            purchaseCount: { increment: 1 },
            rfmPoints: { increment: 50 },
            lastSeen: now,
            updatedAt: now,
            ...(fbp ? { fbp } : {}),
            ...(fbc ? { fbc } : {}),
          },
        });
      }

      // 4. Save Lead Identity if fbc or fbp exists
      if (fbc || fbp || resolvedExternalId) {
        await tx.leadIdentity.create({
          data: {
            leadId: lead.id,
            fbp,
            fbc,
            capiUid: capiIdx,
            source: "CHECKOUT",
          },
        });
      }

      // 5. Handle Recoveries (RecoveryItem não tem leadId: casa por e-mail/telefone do contato)
      const recoveryContactOr = [
        ...(lead.email ? [{ customerEmail: { equals: lead.email, mode: "insensitive" as const } }] : []),
        ...(lead.phone ? [{ customerPhone: lead.phone }] : []),
      ];
      if (orderStatus === OrderStatus.CONFIRMED) {
        // Automatically close open recoveries for this lead
        if (recoveryContactOr.length) {
          await tx.recoveryItem.updateMany({
            where: {
              clientId,
              status: { in: ["PENDING", "CONTACTED"] },
              OR: recoveryContactOr,
            },
            data: { status: "RECOVERED" },
          });
        }
      } else if (orderStatus === OrderStatus.PENDING && !existingOrder) {
        // Open Recovery opportunity (Pix/Boleto pendente). Obs: checkoutUrl/pixCode
        // não têm coluna em RecoveryItem e não são persistidos.
        await tx.recoveryItem.create({
          data: {
            id: genId("rec"),
            clientId,
            customerName: lead.name,
            customerPhone: lead.phone,
            customerEmail: lead.email,
            productName,
            amountCents: grossAmountCents,
            type: "PENDING_PIX_BOLETO",
            status: "PENDING",
            platform: "KIWIFY",
            createdAt: now,
          },
        });
      }

      // 6. Record or Update Order
      const order = existingOrder
        ? await tx.order.update({
            where: { id: existingOrder.id },
            data: { status: orderStatus, grossAmountCents },
          })
        : await tx.order.create({
            data: {
              id: genId("ord"),
              clientId,
              leadId: lead.id,
              leadName: lead.name,
              leadEmail: lead.email,
              productName,
              platform: "KIWIFY",
              platformOrderId: orderId,
              status: orderStatus,
              grossAmountCents,
              netAmountCents: grossAmountCents, // can be updated when fee is known
              paymentMethod: payload.payment_method || null,
              capiIdxMatched: capiIdx,
              isAttributedToAds: !!(fbc || trackingParams.utm_source),
              adCampaignName: trackingParams.utm_campaign || null,
              createdAt: now,
              capiStatus: "PENDING",
            },
          });

      return { order, fbp, fbc, resolvedExternalId, countsAsNewPurchase };
    });

    // 7. Dispatch Meta CAPI Purchase Event if confirmed (apenas na primeira confirmação)
    const { order, fbp, fbc, resolvedExternalId, countsAsNewPurchase } = result;
    if (countsAsNewPurchase && pixel.capiToken) {
      const eventId = `pur_kiwi_${orderId}`;

      try {
        const capiResponse = await metaCapiService.sendEventsBatch(
          pixel.pixelId,
          pixel.capiToken,
          [
            {
              eventName: "Purchase",
              eventId,
              actionSource: "website",
              userData: {
                email,
                phone,
                name,
                fbp,
                fbc,
                externalId: resolvedExternalId,
              },
              customData: {
                currency: "BRL",
                value: Number(grossAmountCents) / 100,
                order_id: orderId,
              },
            },
          ],
          pixel.testCode || undefined
        );

        if (capiResponse) {
          await prisma.order.update({
            where: { id: order.id },
            data: {
              capiStatus: "SENT",
              capiFbTraceId: capiResponse.fbtrace_id,
            },
          });
        }
      } catch (err: any) {
        logger.error({ err: err.message, orderId }, "Failed to send CAPI Purchase event");
        await prisma.order.update({
          where: { id: order.id },
          data: { capiStatus: "FAILED" },
        });
      }
    }

    logger.info({ orderId, orderStatus }, "Kiwify webhook processed successfully");
  } catch (err: any) {
    logger.error({ err: err.message, orderId }, "Error processing Kiwify webhook");
  }
}
