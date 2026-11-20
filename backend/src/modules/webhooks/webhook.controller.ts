/**
 * GFB Growth OS — Webhooks de Pagamento & Recuperação em Tempo Real
 * Processa eventos oficiais da Kiwify, Hotmart, Eduzz e dispara o cruzamento
 * no Identity Graph, CAPI Server e fechamento de itens de recuperação.
 */

import { Request, Response } from "express";
import { identityService } from "../../services/identityService.js";
import { isScopedUser } from "../../middlewares/access.js";
import { authenticateSalesWebhook, type SalesPlatform } from "./webhookAuth.js";
import { parseEduzz, parseHotmart, parseKiwify, validateSaleEvent, type SaleEvent } from "./platforms.js";
import { ingestSaleEvent } from "./salesIngest.js";
import { logger } from "../../utils/logger.js";

/** Simulação (usuário logado): cliente só pela URL (?clientId=), nunca pelo corpo. */
function resolveSimulationClientId(req: Request): string {
  return typeof req.query.clientId === "string" ? req.query.clientId : "";
}

/**
 * Webhook de venda (único caminho, SA-2): autentica, lê o payload da plataforma num formato
 * único, valida sem inventar nada e grava. Responde depois de gravar; erro nosso vira 5xx para a
 * plataforma reenviar (o pedido é idempotente por cliente + plataforma + id do pedido).
 */
function salesWebhookHandler(platform: SalesPlatform, parse: (body: any) => SaleEvent) {
  return async (req: Request, res: Response) => {
    const auth = await authenticateSalesWebhook(req, platform);
    if (!auth.ok) return res.status(auth.status).json({ success: false, error: auth.error });
    const ev = parse(req.body || {});
    const valid = validateSaleEvent(ev);
    if (!valid.ok) {
      logger.warn({ clientId: auth.clientId, platform, rawStatus: ev.rawStatus, orderId: ev.externalOrderId }, `Webhook de venda recusado: ${valid.error}`);
      return res.status(valid.status).json({ success: false, error: valid.error });
    }
    try {
      const result = await ingestSaleEvent(auth.clientId, ev);
      if (result.action === "IGNORED") logger.warn({ clientId: auth.clientId, platform, rawStatus: ev.rawStatus, orderId: ev.externalOrderId }, `Webhook de venda ignorado: ${result.reason}`);
      return res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      logger.error({ clientId: auth.clientId, platform, orderId: ev.externalOrderId, err: error?.message }, "Erro no webhook de venda");
      return res.status(500).json({ success: false, error: "Erro ao processar a venda; tente de novo." });
    }
  };
}

export const handleKiwifyWebhook = salesWebhookHandler("KIWIFY", parseKiwify);
export const handleHotmartWebhook = salesWebhookHandler("HOTMART", parseHotmart);
export const handleEduzzWebhook = salesWebhookHandler("EDUZZ", parseEduzz);

/**
 * Endpoint de Simulação em 1 Clique para Teste da Agência/Cliente
 */
export const simulateWebhook = async (req: Request, res: Response) => {
  try {
    // Usuário restrito só simula no cliente-alvo (ignora header/body)
    const clientId = isScopedUser(req.user) ? req.user?.clientId || "" : resolveSimulationClientId(req);
    if (!clientId) {
      return res.status(400).json({ error: "Informe o cliente (?clientId=...)" });
    }
    const {
      type = "PURCHASE",
      customerName = "Marcos Vinicius Teste",
      customerEmail = "marcos.teste@gmail.com",
      customerPhone = "+5511995544332",
      productName = "Programa Primeira Página (PPP)",
      amountCents = 99700,
      platform = "KIWIFY",
    } = req.body;

    if (type === "PURCHASE") {
      const result = await identityService.processApprovedPurchase({
        clientId,
        customerName,
        customerEmail,
        customerPhone,
        productName,
        amountCents: BigInt(amountCents),
        platform: platform as any,
        externalOrderId: `sim_ord_${Date.now()}`,
        utms: {
          utm_source: "instagram",
          utm_medium: "stories",
          utm_campaign: "[CBO] Escala Simulada",
        },
      });

      return res.status(200).json({
        success: true,
        action: "COMPRA_SIMULADA_COM_SUCESSO",
        lead: {
          id: result.lead.id,
          name: result.lead.name,
          stage: result.lead.stage,
          temperature: result.lead.temperature,
          rfmPoints: result.lead.rfmPoints,
          totalSpent: Number(result.lead.totalSpentCents) / 100,
        },
        order: {
          id: result.order.id,
          product: result.order.productName,
          value: Number(result.order.grossAmountCents) / 100,
          platform: result.order.platform,
        },
        recoveryClosed: result.closedRecoveryItem
          ? {
              id: result.closedRecoveryItem.id,
              type: result.closedRecoveryItem.type,
              status: result.closedRecoveryItem.status,
            }
          : null,
        capiEvent: result.capiPayload,
      });
    }

    if (type === "CART_ABANDONED") {
      const result = await identityService.processAbandonedCart({
        clientId,
        customerName,
        customerEmail,
        customerPhone,
        productName,
        amountCents: BigInt(amountCents),
        platform: platform as any,
        utms: {
          utm_source: "google_ads",
          utm_campaign: "Search_PPP",
        },
      });

      return res.status(200).json({
        success: true,
        action: "CARRINHO_ABANDONADO_SIMULADO",
        lead: result.lead,
        recoveryItem: result.recoveryItem,
        deduplicated: result.isDuplicate,
      });
    }

    return res.status(400).json({ success: false, message: "Tipo de simulação desconhecido" });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Retorna perfil 360° completo e Timeline de um Lead
 */
export const getLeadTimeline = async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    const profile = await identityService.getLeadProfile(id);

    // Usuário de cliente só enxerga leads do próprio cliente
    const user = req.user;
    // Usuário restrito (inclusive GESTOR) só enxerga leads do cliente-alvo
    if (!profile || (isScopedUser(user) && profile.lead.clientId !== user?.clientId)) {
      return res.status(404).json({ success: false, message: "Lead não encontrado" });
    }

    return res.status(200).json({
      success: true,
      lead: profile.lead,
      identifiers: profile.identifiers,
      timeline: profile.timeline,
      orders: profile.orders,
      recoveryItems: profile.recoveryItems,
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
};
