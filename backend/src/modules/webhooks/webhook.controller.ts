import { requireOrganization, scopedClient } from "../../middlewares/orgScope.js";
/**
 * GFB Growth OS — Webhooks de Pagamento & Recuperação em Tempo Real
 * Processa eventos oficiais da Kiwify, Hotmart, Eduzz e dispara o cruzamento
 * no Identity Graph, CAPI Server e fechamento de itens de recuperação.
 */

import { podeVerQualificacao, qualificacoesDosLeads, qualifyUiEnabled } from "../ai/qualify.leitura.js";
import { Request, Response } from "express";
import { identityService } from "../../services/identityService.js";
import { isScopedUser, isUnrestrictedRole } from "../../middlewares/access.js";
import { centsToBigInt } from "../../utils/money.js";
import { authenticateSalesWebhook, type SalesPlatform } from "./webhookAuth.js";
import { parseEduzz, parseHotmart, parseKiwify, validateSaleEvent, type SaleEvent } from "./platforms.js";
import { ingestSaleEvent } from "./salesIngest.js";
import { logger } from "../../utils/logger.js";
import { prisma } from "../../services/db.js";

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
 * Simulação de venda (botão do CRM). Só agência irrestrita (OWNER/ADMIN): grava um pedido com
 * status TEST, que não entra em receita, não soma no LTV e não vai para a Meta (PAY-10, IAM-3).
 */
export const simulateWebhook = async (req: Request, res: Response) => {
  if (!requireOrganization(req, res)) return;
  if (!req.user || isScopedUser(req.user) || !isUnrestrictedRole(req.user.role)) {
    return res.status(403).json({ success: false, error: "Só a agência (dono ou administrador) pode simular vendas." });
  }
  const clientId = resolveSimulationClientId(req);
  if (!clientId) return res.status(400).json({ success: false, error: "Informe o cliente (?clientId=...)" });
  const client = await scopedClient(req, clientId);
  if (!client) return res.status(404).json({ success: false, error: "Cliente não encontrado" });

  const b = req.body || {};
  const type = b.type === "CART_ABANDONED" ? "CART_ABANDONED" : b.type === "PURCHASE" || b.type === undefined ? "PURCHASE" : null;
  if (!type) return res.status(400).json({ success: false, error: "Tipo de simulação desconhecido" });
  const platform = b.platform ?? "KIWIFY";
  if (!["KIWIFY", "HOTMART", "EDUZZ"].includes(platform)) return res.status(400).json({ success: false, error: "Plataforma inválida" });
  const amountCents = centsToBigInt(b.amountCents ?? 0);
  if (amountCents === null || amountCents <= 0n) return res.status(422).json({ success: false, error: "Valor da simulação inválido" });
  const str = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : fallback);

  const ev: SaleEvent = {
    platform,
    kind: type === "PURCHASE" ? "ORDER" : "ABANDONED",
    externalOrderId: `sim_ord_${Date.now()}`,
    status: type === "PURCHASE" ? "CONFIRMED" : null,
    rawStatus: "simulado",
    grossCents: amountCents,
    netCents: null,
    currency: "BRL",
    customer: { name: str(b.customerName, "Contato de teste"), email: str(b.customerEmail, ""), phone: str(b.customerPhone, ""), cpf: null },
    productName: `[TESTE] ${str(b.productName, "Produto de teste")}`,
    paymentMethod: null,
    approvedAt: null,
    utms: {},
    capiIdx: null,
    checkoutUrl: null,
  };
  const valid = validateSaleEvent(ev);
  if (!valid.ok) return res.status(valid.status).json({ success: false, error: valid.error });
  try {
    const result = await ingestSaleEvent(clientId, ev, { forceStatus: "TEST" });
    return res.status(200).json({ success: true, simulated: true, result });
  } catch (error: any) {
    logger.error({ clientId, err: error?.message }, "Erro na simulação de venda");
    return res.status(500).json({ success: false, error: "Erro ao simular a venda." });
  }
};

/**
 * Retorna perfil 360° completo e Timeline de um Lead
 */
export const getLeadTimeline = async (req: Request, res: Response) => {
  if (!requireOrganization(req, res)) return;
  try {
    const id = String(req.params.id);
    const profile = await identityService.getLeadProfile(id);

    // Usuário de cliente só enxerga leads do próprio cliente
    const user = req.user;
    // Usuário restrito (inclusive GESTOR) só enxerga leads do cliente-alvo
    if (!profile || !(await scopedClient(req, profile.lead.clientId)) || (isScopedUser(user) && profile.lead.clientId !== user?.clientId)) {
      return res.status(404).json({ success: false, message: "Lead não encontrado" });
    }

    // 6.5/2: só a nota aprovada vira dado do lead; a pendente aparece como "aguardando aprovação".
    let lead: typeof profile.lead & { qualificacao?: unknown; qualificacaoPendente?: boolean } = profile.lead;
    if (qualifyUiEnabled() && podeVerQualificacao(user?.role)) {
      const q = (await qualificacoesDosLeads(prisma, [profile.lead.clientId], [profile.lead.id])).get(profile.lead.id);
      lead = { ...profile.lead, qualificacao: q?.aprovada ?? null, qualificacaoPendente: q?.aguardandoAprovacao ?? false };
    }
    return res.status(200).json({
      success: true,
      lead,
      identifiers: profile.identifiers,
      timeline: profile.timeline,
      orders: profile.orders,
      recoveryItems: profile.recoveryItems,
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
};
