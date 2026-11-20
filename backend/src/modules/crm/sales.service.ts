/**
 * Registro de venda (SA-5): o Order é a fonte única de venda e faturamento. Venda manual do CRM,
 * "Marcar venda" do atendimento e a etapa VENDA do funil de tráfego passam por aqui. O webhook de
 * plataforma usa o mesmo helper de status/LTV (modules/webhooks/salesIngest.ts).
 * Contrato com o dashboard: status CONFIRMED conta; createdAt é timestamptz (Date); valor bruto em grossAmountCents.
 */
import type { Order, Prisma } from "@prisma/client";
import { genId, toDateOrNull } from "../../services/db.js";
import { identityService } from "../../services/identityService.js";
import { applyLeadSaleDelta } from "../webhooks/salesIngest.js";

type Tx = Prisma.TransactionClient;

export interface RecordSaleInput {
  clientId: string;
  /** Lead do CRM já conhecido; sem ele, o contato é resolvido/criado pelo identityService */
  leadId?: string | null;
  contact?: { name?: string | null; email?: string | null; phone?: string | null; sourceTag?: string };
  productName: string;
  amountCents: bigint;
  currency?: string;
  status: "CONFIRMED" | "PENDING";
  platform: string;
  /** Chave de idempotência; sem ela, o id do pedido */
  platformOrderId?: string;
  isAttributedToAds?: boolean;
  adCampaignName?: string | null;
  createdAt?: string | Date;
  capiStatus?: string;
}

/**
 * Cria o pedido e soma no LTV do lead se CONFIRMED (uma vez). Idempotente por
 * (cliente, plataforma, platformOrderId): se já existe, devolve o existente sem somar de novo.
 */
export async function recordSaleTx(tx: Tx, input: RecordSaleInput): Promise<{ order: Order; created: boolean; leadId: string }> {
  let leadId = input.leadId ?? null;
  let leadName = input.contact?.name ?? "";
  let leadEmail = input.contact?.email ?? "";
  if (leadId) {
    const l = await tx.lead.findUnique({ where: { id: leadId }, select: { name: true, email: true, clientId: true } });
    if (!l || l.clientId !== input.clientId) throw Object.assign(new Error("Lead não encontrado"), { status: 404 });
    leadName = l.name;
    leadEmail = l.email;
  } else {
    const { lead } = await identityService.resolveOrCreateLeadTx(tx, {
      clientId: input.clientId,
      name: input.contact?.name || undefined,
      email: input.contact?.email || undefined,
      phone: input.contact?.phone || undefined,
      sourceTag: input.contact?.sourceTag || "Venda Manual",
      legalBasis: "CONTRATO",
    });
    leadId = lead.id;
    leadName = lead.name;
    leadEmail = lead.email;
  }

  const id = genId("ord");
  const platformOrderId = input.platformOrderId || id;
  const existing = await tx.order.findUnique({
    where: { clientId_platform_platformOrderId: { clientId: input.clientId, platform: input.platform, platformOrderId } },
  });
  if (existing) return { order: existing, created: false, leadId: existing.leadId || leadId };

  const order = await tx.order.create({
    data: {
      id,
      clientId: input.clientId,
      leadId,
      leadName,
      leadEmail,
      productName: input.productName,
      grossAmountCents: input.amountCents,
      currency: input.currency || "BRL",
      status: input.status,
      platform: input.platform,
      platformOrderId,
      isAttributedToAds: Boolean(input.isAttributedToAds),
      adCampaignName: input.adCampaignName ?? null,
      createdAt: toDateOrNull(input.createdAt) ?? new Date(),
      capiStatus: input.capiStatus || "NOT_SENT",
    },
  });
  if (input.status === "CONFIRMED") await applyLeadSaleDelta(tx, leadId, 1, input.amountCents);
  return { order, created: true, leadId };
}
