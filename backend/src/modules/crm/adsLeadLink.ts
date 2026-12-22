/**
 * Ligação lead de anúncio (AdsLead, funil do tráfego) ↔ contato do CRM (Lead) ↔ venda (Order) (SA-4, WF-13).
 *
 * Chamado por traffic.pipeline (sincronizarCrm), DEPOIS do commit da mudança de etapa, em transação própria
 * (falha aqui não derruba o funil: o lead fica com crm_sync_pending_at e é reprocessado):
 * - chegou a VENDA com valor (ou a correção trouxe o valor): resolve o contato do CRM pelo
 *   identityService, grava ads_leads.crm_lead_id e cria um Order CONFIRMED (platform META_LEADS);
 * - correção do valor com a venda já registrada: ajusta o valor do pedido e o LTV;
 * - saiu de VENDA: o pedido vira REFUNDED e sai do LTV (helper único de status).
 * O Purchase desse caso vai à Meta pela fila do próprio funil (leadsMeta), não pela capi_outbox:
 * o pedido só espelha o status do evento no momento.
 */
import type { Prisma } from "@prisma/client";
import { identityService, travarClienteELeadTx } from "../../services/identityService.js";
import { applyLeadSaleDelta } from "../webhooks/salesIngest.js";
import { planOrderTransition } from "./orderStatus.js";
import { recordSaleTx } from "./sales.service.js";
import { gravarProvaLeadTx, provaDoFormularioMeta } from "./permissaoWhatsapp.js";
import { isReleased } from "../traffic/leadRouting.js";

type Tx = Prisma.TransactionClient;

export const META_LEADS_PLATFORM = "META_LEADS";

export interface AdsLeadStageChange {
  clientId: string;
  adsLeadId: string;
  from: string;
  to: string;
  correcao: boolean;
  value: number | null;
  currency: string | null;
  /** id do AdsLeadStageEvent recém-criado (parte da chave do pedido) */
  stageEventId: string;
  metaStatus: string;
}

/** Status de envio do pedido a partir do status do evento do funil. Pura. */
export function capiStatusFromFunnel(metaStatus: string): string {
  if (metaStatus === "ENVIADO") return "SENT";
  if (metaStatus === "PENDENTE") return "PENDING";
  return "NOT_SENT";
}

/** O que fazer com o pedido para esta mudança de etapa. Pura (testada em adsLeadLink.test.ts). */
export function decideAdsLeadSale(ch: Pick<AdsLeadStageChange, "from" | "to" | "correcao" | "value">): "CREATE_OR_UPDATE" | "REFUND" | "NONE" {
  if (ch.to === "VENDA" && ch.value !== null && ch.value > 0) return "CREATE_OR_UPDATE";
  if (!ch.correcao && ch.from === "VENDA" && ch.to !== "VENDA") return "REFUND";
  return "NONE";
}

/**
 * Mudança equivalente ao ESTADO ATUAL do lead, para (re)ligar o CRM depois do commit. Pura (testada).
 * VENDA com valor > 0 → cria/atualiza o pedido; qualquer outra etapa → estorno (no-op se não há pedido).
 */
export function changeFromLeadState(
  lead: { stage: string; saleValue: number | null; saleCurrency: string | null },
  ctx: { clientId: string; adsLeadId: string; stageEventId: string; metaStatus: string }
): AdsLeadStageChange {
  const emVenda = lead.stage === "VENDA";
  return {
    clientId: ctx.clientId,
    adsLeadId: ctx.adsLeadId,
    from: "VENDA",
    to: lead.stage,
    correcao: emVenda,
    value: emVenda ? lead.saleValue : null,
    currency: emVenda ? lead.saleCurrency : null,
    stageEventId: ctx.stageEventId,
    metaStatus: ctx.metaStatus,
  };
}

/**
 * "retido" = o lead não tem prova de dono (FIX-lead-cliente): nada foi gravado no CRM (nem pedido, nem reembolso,
 * nem contato) e quem chama deixa a pendência (crm_sync_pending_at) como está.
 */
export async function syncAdsLeadSaleTx(tx: Tx, ch: AdsLeadStageChange): Promise<"retido" | void> {
  const action = decideAdsLeadSale(ch);
  if (action === "NONE") return;
  // FIX-lead-cliente: antes de qualquer escrita (pedido existente, reembolso ou contato novo)
  const own = await tx.adsLead.findUnique({ where: { clientId_id: { clientId: ch.clientId, id: ch.adsLeadId } }, select: { routingState: true } });
  if (own && !isReleased(own.routingState)) return "retido";
  const prefix = `${ch.adsLeadId}:`;
  const current = await tx.order.findFirst({
    where: { clientId: ch.clientId, platform: META_LEADS_PLATFORM, platformOrderId: { startsWith: prefix }, status: "CONFIRMED" },
    orderBy: { createdAt: "desc" },
  });

  if (action === "REFUND") {
    if (!current || !planOrderTransition(current.status, "REFUNDED").apply) return;
    // rev3: cliente e lead travados antes do pedido (ordem canônica da exclusão LGPD e do offboarding).
    if (current.leadId) await travarClienteELeadTx(tx, ch.clientId, current.leadId);
    await tx.order.update({ where: { id: current.id }, data: { status: "REFUNDED" } });
    if (current.leadId) await applyLeadSaleDelta(tx, current.leadId, -1, current.grossAmountCents);
    return;
  }

  const amountCents = BigInt(Math.round((ch.value as number) * 100));
  if (current) {
    if (current.grossAmountCents === amountCents) return;
    if (current.leadId) await travarClienteELeadTx(tx, ch.clientId, current.leadId);
    await tx.order.update({ where: { id: current.id }, data: { grossAmountCents: amountCents } });
    if (current.leadId) {
      await applyLeadSaleDelta(tx, current.leadId, -1, current.grossAmountCents);
      await applyLeadSaleDelta(tx, current.leadId, 1, amountCents);
    }
    return;
  }

  const ads = await tx.adsLead.findUnique({
    where: { clientId_id: { clientId: ch.clientId, id: ch.adsLeadId } },
    select: { name: true, email: true, phone: true, crmLeadId: true, campaignName: true, formId: true, createdTime: true, fieldData: true },
  });
  if (!ads) return;
  let crmLeadId = ads.crmLeadId;
  if (crmLeadId && !(await tx.lead.findFirst({ where: { id: crmLeadId, clientId: ch.clientId }, select: { id: true } }))) crmLeadId = null;
  if (!crmLeadId) {
    // 1.21: o formulário da Meta sozinho não é consentimento. Só a pergunta de permissão respondida
    // (permissaoWhatsapp.ts) vira CONSENTIMENTO e prova; sem ela, a base é a venda (CONTRATO), sem prova.
    const prova = provaDoFormularioMeta(ads.fieldData, { formId: ads.formId, respondidoEm: ads.createdTime });
    const { lead } = await identityService.resolveOrCreateLeadTx(tx, {
      clientId: ch.clientId,
      name: ads.name || undefined,
      email: ads.email || undefined,
      phone: ads.phone || undefined,
      sourceTag: "META_LEAD_FORM",
      legalBasis: prova ? "CONSENTIMENTO" : "CONTRATO",
    });
    crmLeadId = lead.id;
    if (prova) await gravarProvaLeadTx(tx, { clientId: ch.clientId, leadId: lead.id }, prova);
    await tx.adsLead.update({ where: { clientId_id: { clientId: ch.clientId, id: ch.adsLeadId } }, data: { crmLeadId } });
  }
  await recordSaleTx(tx, {
    clientId: ch.clientId,
    leadId: crmLeadId,
    productName: "Venda do funil de leads",
    amountCents,
    currency: (ch.currency || "BRL").toUpperCase(),
    status: "CONFIRMED",
    platform: META_LEADS_PLATFORM,
    platformOrderId: `${prefix}${ch.stageEventId}`,
    isAttributedToAds: true,
    adCampaignName: ads.campaignName ?? null,
    capiStatus: capiStatusFromFunnel(ch.metaStatus),
  });
}
