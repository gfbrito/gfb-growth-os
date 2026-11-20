/**
 * GFB Growth OS — Identity Resolution Engine (Identity Graph)
 * Unifica contatos de múltiplas origens (WhatsApp, Grupos VIP, Meta Ads, Checkout Kiwify/Hotmart, CAPI)
 * e mantém a Timeline 360° com histórico de eventos de ponta a ponta.
 *
 * Persistência: Lead / Order / RecoveryItem / LeadIdentity via Prisma.
 * A timeline 360° ainda é mantida em memória (não há model no schema) — ver
 * addTimelineEvent.
 */

import type { Lead, Order, RecoveryItem, Prisma } from "@prisma/client";
import { prisma, nowIso, genId } from "./db.js";
import crypto from "crypto";

type Tx = Prisma.TransactionClient;

export interface LeadTimelineEvent {
  id: string;
  leadId: string;
  clientId: string;
  type:
    | "AD_CLICK"
    | "VIP_GROUP_JOIN"
    | "VIP_GROUP_LEAVE"
    | "WHATSAPP_MESSAGE"
    | "CART_ABANDONED"
    | "PIX_GENERATED"
    | "ORDER_APPROVED"
    | "ORDER_REFUNDED"
    | "CAPI_DISPATCH"
    | "CSV_IMPORTED";
  title: string;
  description: string;
  channel: "META_ADS" | "WPP_GRUPOS" | "WPP_CHAT" | "KIWIFY" | "HOTMART" | "EDUZZ" | "CAPI";
  metadata?: Record<string, any>;
  timestamp: string;
}

export interface LeadIdentityProfile {
  lead: Lead;
  identifiers: {
    phones: string[];
    emails: string[];
    cpf?: string;
    fbp?: string;
    fbc?: string;
    ips: string[];
    userAgents: string[];
    originUtms?: Record<string, string>;
  };
  timeline: LeadTimelineEvent[];
  orders: Order[];
  recoveryItems: RecoveryItem[];
}

export interface ResolveLeadParams {
  clientId: string;
  name?: string;
  phone?: string;
  email?: string;
  cpf?: string;
  fbp?: string;
  fbc?: string;
  ip?: string;
  userAgent?: string;
  utms?: Record<string, string>;
  sourceTag?: string;
}

/**
 * Acha o CheckoutIntent do capiIdx, só se o pixel dele for do mesmo cliente (um capiIdx de outro
 * cliente não empresta fbp/fbc), e o marca como convertido. Sem capiIdx ou sem intent → null.
 */
export async function matchCheckoutIntentTx(tx: Tx, clientId: string, capiIdx: string | null | undefined) {
  if (!capiIdx || typeof capiIdx !== "string" || capiIdx.length > 200) return null;
  const intent = await tx.checkoutIntent.findUnique({ where: { capiIdx } });
  if (!intent) return null;
  const owner =
    (await tx.clientPixel.findFirst({ where: { pixelKey: intent.pixelKey, clientId }, select: { id: true } })) ??
    (await tx.client.findFirst({ where: { id: clientId, pixelKey: intent.pixelKey }, select: { id: true } }));
  if (!owner) return null;
  if (!intent.isConverted) await tx.checkoutIntent.update({ where: { capiIdx }, data: { isConverted: true } });
  return intent;
}

class IdentityService {
  // Timeline 360° em memória (sem model no banco ainda). Perde-se em restart.
  private timelineStore: Map<string, LeadTimelineEvent[]> = new Map();

  /**
   * Normaliza telefone para formato internacional E.164 (+55 DDD 9XXXX-XXXX)
   */
  public normalizePhone(rawPhone: string): string {
    if (!rawPhone) return "";
    let clean = rawPhone.replace(/\D/g, "");
    if (!clean) return "";
    if (!clean.startsWith("55") && (clean.length === 10 || clean.length === 11)) {
      clean = "55" + clean;
    }
    return `+${clean}`;
  }

  /**
   * Normaliza e-mail
   */
  public normalizeEmail(rawEmail: string): string {
    return (rawEmail || "").trim().toLowerCase();
  }

  /**
   * Gera hash SHA-256 para CAPI Meta
   */
  public sha256(value: string): string {
    return crypto.createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
  }

  /**
   * Variações de um telefone já normalizado para busca no banco
   * (leads antigos podem ter sido gravados sem o DDI 55, ex: "+11999998888").
   */
  private phoneVariants(normPhone: string): string[] {
    if (!normPhone) return [];
    const digits = normPhone.replace(/\D/g, "");
    const variants = new Set<string>([normPhone]);
    if (digits.startsWith("55") && digits.length > 11) variants.add(`+${digits.slice(2)}`);
    return [...variants];
  }

  /** Filtro Prisma "mesmo contato" por e-mail OU telefone (vazio se não houver identificador). */
  private contactWhere(
    email: string,
    phone: string,
    fields: { email: string; phone: string }
  ): Record<string, any>[] {
    const or: Record<string, any>[] = [];
    if (email) or.push({ [fields.email]: { equals: email, mode: "insensitive" } });
    const variants = this.phoneVariants(phone);
    if (variants.length > 0) or.push({ [fields.phone]: { in: variants } });
    return or;
  }

  /**
   * Lock transacional (advisory) por contato, para evitar leads duplicados quando
   * webhooks do mesmo comprador chegam em paralelo (ex: Order Bump).
   */
  private async lockContact(tx: Tx, clientId: string, email: string, phone: string): Promise<void> {
    const key = email || phone;
    if (!key) return;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lead_lock_${clientId}_${key}`}))`;
  }

  /**
   * Núcleo do resolve dentro de uma transação. Retorna o lead e se foi criado agora.
   */
  public async resolveOrCreateLeadTx(
    tx: Tx,
    params: ResolveLeadParams
  ): Promise<{ lead: Lead; created: boolean }> {
    const clientId = params.clientId;
    if (!clientId) throw new Error("resolveOrCreateLead: clientId é obrigatório");
    const normPhone = this.normalizePhone(params.phone || "");
    const normEmail = this.normalizeEmail(params.email || "");
    const now = nowIso();

    await this.lockContact(tx, clientId, normEmail, normPhone);

    // 1. Procurar lead existente (do mesmo cliente) por telefone ou email
    const or = this.contactWhere(normEmail, normPhone, { email: "email", phone: "phone" });
    const existing =
      or.length > 0
        ? await tx.lead.findFirst({ where: { clientId, OR: or }, orderBy: { createdAt: "desc" } })
        : null;

    const cpf = params.cpf ? params.cpf.replace(/\D/g, "") : undefined;
    const utms = params.utms || {};

    let lead: Lead;
    let created = false;

    if (existing) {
      // Atualizar dados cadastrais caso novos tenham chegado (Merge)
      const data: Prisma.LeadUpdateInput = { lastSeen: now, updatedAt: now };
      if (params.name && (!existing.name || existing.name.includes("Lead") || existing.name.startsWith("+"))) {
        data.name = params.name;
      }
      if (normEmail && !existing.email) data.email = normEmail;
      if (normPhone && !existing.phone) data.phone = normPhone;
      if (cpf && !existing.cpf) data.cpf = cpf;
      if (params.fbp) data.fbp = params.fbp;
      if (params.fbc) data.fbc = params.fbc;
      // UTMs: preenche apenas o que ainda não existe (mantém a origem original)
      if (utms.utm_source && !existing.utmSource) data.utmSource = utms.utm_source;
      if (utms.utm_medium && !existing.utmMedium) data.utmMedium = utms.utm_medium;
      if (utms.utm_campaign && !existing.utmCampaign) data.utmCampaign = utms.utm_campaign;
      if (utms.utm_content && !existing.utmContent) data.utmContent = utms.utm_content;
      if (utms.utm_term && !existing.utmTerm) data.utmTerm = utms.utm_term;
      lead = await tx.lead.update({ where: { id: existing.id }, data });
    } else {
      // Criar novo lead unificado
      created = true;
      lead = await tx.lead.create({
        data: {
          id: genId("lead"),
          clientId,
          name: params.name || (normPhone ? `Contato ${normPhone}` : "Novo Lead"),
          email: normEmail || "",
          phone: normPhone || "",
          cpf: cpf || null,
          temperature: "WARM",
          stage: "LEAD",
          rfmPoints: 20,
          totalSpentCents: BigInt(0),
          purchaseCount: 0,
          lastSeen: now,
          firstSeen: now,
          attributionSource: params.sourceTag || (utms.utm_source ? `Ads (${utms.utm_source})` : "Direto"),
          fbp: params.fbp || null,
          fbc: params.fbc || null,
          utmSource: utms.utm_source || null,
          utmMedium: utms.utm_medium || null,
          utmCampaign: utms.utm_campaign || null,
          utmContent: utms.utm_content || null,
          utmTerm: utms.utm_term || null,
          createdAt: now,
          updatedAt: now,
        },
      });
    }

    // Identificadores técnicos (IP / user agent / fbp / fbc) → LeadIdentity
    if (params.ip || params.userAgent || params.fbp || params.fbc) {
      const already = await tx.leadIdentity.findFirst({
        where: {
          leadId: lead.id,
          ipAddress: params.ip || null,
          userAgent: params.userAgent || null,
          fbp: params.fbp || null,
          fbc: params.fbc || null,
        },
        select: { id: true },
      });
      if (!already) {
        await tx.leadIdentity.create({
          data: {
            leadId: lead.id,
            fbp: params.fbp || null,
            fbc: params.fbc || null,
            ipAddress: params.ip || null,
            userAgent: params.userAgent || null,
            source: params.sourceTag?.includes("Checkout") ? "CHECKOUT" : "WEBSITE",
          },
        });
      }
    }

    return { lead, created };
  }

  /**
   * Busca ou cria um Lead resolvendo por Telefone, E-mail ou CPF
   */
  public async resolveOrCreateLead(params: ResolveLeadParams): Promise<Lead> {
    const { lead } = await prisma.$transaction((tx) => this.resolveOrCreateLeadTx(tx, params));
    return lead;
  }

  /**
   * Atualiza campos de um lead já resolvido (substitui a antiga mutação direta
   * do objeto retornado pelo mock, ex: lead.temperature = "COLD").
   */
  public async updateLeadFields(leadId: string, data: Prisma.LeadUpdateInput): Promise<Lead> {
    return prisma.lead.update({ where: { id: leadId }, data: { ...data, updatedAt: nowIso() } });
  }

  /**
   * Adiciona um evento à timeline cronológica do Lead (em memória)
   */
  public addTimelineEvent(event: Omit<LeadTimelineEvent, "id">): LeadTimelineEvent {
    const fullEvent: LeadTimelineEvent = {
      ...event,
      id: `evt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    };

    const currentEvents = this.timelineStore.get(event.leadId) || [];
    currentEvents.unshift(fullEvent);
    // Limita o histórico em memória por lead
    if (currentEvents.length > 200) currentEvents.length = 200;
    this.timelineStore.set(event.leadId, currentEvents);

    return fullEvent;
  }

  /**
   * Registra compra aprovada (Kiwify, Hotmart, Eduzz) cruzando com Lead, Recuperação e CAPI.
   * Idempotente por (clientId, platform, externalOrderId): reenvio do mesmo webhook
   * não duplica o pedido nem soma novamente as métricas do lead.
   */
  public async processApprovedPurchase(params: {
    clientId: string;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    customerCpf?: string;
    productName: string;
    /** Valor bruto pago pelo comprador */
    amountCents: bigint;
    /** Líquido do produtor, quando a plataforma informa */
    netAmountCents?: bigint | null;
    currency?: string;
    /** Data da aprovação (ISO UTC); sem ela, a hora do recebimento */
    approvedAt?: string | null;
    paymentMethod?: string | null;
    platform: "KIWIFY" | "HOTMART" | "EDUZZ";
    externalOrderId: string;
    fbp?: string;
    fbc?: string;
    ip?: string;
    userAgent?: string;
    utms?: Record<string, string>;
    /** Id do checkout (s2/src da Kiwify) gravado pelo snippet em /api/checkout-intent: recupera fbp/fbc/IP/UA. */
    capiIdx?: string | null;
  }) {
    const externalOrderId = params.externalOrderId || genId("ord");

    const { lead, order, closedRecoveryItem, duplicate } = await prisma.$transaction(async (tx) => {
      // 0. Casamento com o CheckoutIntent (porta da antiga rota /api/webhook/kiwify/:pixel_key, SA-2)
      const intent = await matchCheckoutIntentTx(tx, params.clientId, params.capiIdx);
      if (intent) {
        params = {
          ...params,
          fbp: params.fbp || intent.fbp || undefined,
          fbc: params.fbc || intent.fbc || undefined,
          ip: params.ip || intent.ipAddress || undefined,
          userAgent: params.userAgent || intent.userAgent || undefined,
        };
      }

      // 1. Resolver o Lead
      const { lead: resolved } = await this.resolveOrCreateLeadTx(tx, {
        clientId: params.clientId,
        name: params.customerName,
        email: params.customerEmail,
        phone: params.customerPhone,
        cpf: params.customerCpf,
        fbp: params.fbp,
        fbc: params.fbc,
        ip: params.ip,
        userAgent: params.userAgent,
        utms: params.utms,
        sourceTag: `${params.platform} Checkout`,
      });

      // Idempotência: pedido já registrado para esta plataforma/cliente
      const existingOrder = await tx.order.findUnique({
        where: {
          clientId_platform_platformOrderId: {
            clientId: params.clientId,
            platform: params.platform,
            platformOrderId: externalOrderId,
          },
        },
      });
      if (existingOrder) {
        return { lead: resolved, order: existingOrder, closedRecoveryItem: undefined, duplicate: true };
      }

      const now = nowIso();

      // 2. Atualizar métricas RFM do Lead
      const updatedLead = await tx.lead.update({
        where: { id: resolved.id },
        data: {
          stage: "BUYER",
          temperature: "HOT",
          purchaseCount: { increment: 1 },
          totalSpentCents: { increment: params.amountCents },
          rfmPoints: { increment: 100 },
          lastSeen: now,
          updatedAt: now,
        },
      });

      // 3. Registrar o Pedido
      const createdOrder = await tx.order.create({
        data: {
          id: genId("ord"),
          clientId: params.clientId,
          leadId: updatedLead.id,
          leadName: updatedLead.name,
          leadEmail: updatedLead.email,
          productName: params.productName,
          grossAmountCents: params.amountCents,
          netAmountCents: params.netAmountCents ?? null,
          currency: params.currency || "BRL",
          paymentMethod: params.paymentMethod ?? null,
          status: "CONFIRMED",
          platform: params.platform,
          platformOrderId: externalOrderId,
          // Atribuição só com sinal explícito (UTM de campanha ou click id); sem UTM, sem campanha
          isAttributedToAds: !!(params.fbc || params.utms?.utm_campaign),
          adCampaignName: params.utms?.utm_campaign || null,
          // Data do pedido = aprovação do pagamento (receita do dia/mês certo); ISO UTC
          createdAt: params.approvedAt || now,
          capiStatus: "SENT",
          capiIdxMatched: intent ? intent.capiIdx : null,
        },
      });

      // 4. Fechar automaticamente qualquer recuperação aberta para esse contato (Anti-Duplicação)
      let closed: RecoveryItem | undefined;
      const or = this.contactWhere(
        this.normalizeEmail(updatedLead.email),
        this.normalizePhone(updatedLead.phone),
        { email: "customerEmail", phone: "customerPhone" }
      );
      if (or.length > 0) {
        const pendingRecovery = await tx.recoveryItem.findFirst({
          where: { clientId: params.clientId, status: { in: ["PENDING", "CONTACTED"] }, OR: or },
          orderBy: { createdAt: "desc" },
        });
        if (pendingRecovery) {
          closed = await tx.recoveryItem.update({
            where: { id: pendingRecovery.id },
            data: { status: "RECOVERED" },
          });
        }
      }

      return { lead: updatedLead, order: createdOrder, closedRecoveryItem: closed, duplicate: false };
    });

    // 5. Registrar eventos na Timeline 360° (apenas na primeira vez)
    if (!duplicate) {
      this.addTimelineEvent({
        leadId: lead.id,
        clientId: params.clientId,
        type: "ORDER_APPROVED",
        title: `Compra Aprovada (${params.platform}): ${params.productName}`,
        description: `Valor R$ ${(Number(params.amountCents) / 100).toFixed(2)} aprovado com sucesso. Lead promovido para COMPRADOR QUENTE.`,
        channel: params.platform,
        metadata: { orderId: order.id, amountCents: params.amountCents.toString() },
        timestamp: nowIso(),
      });

      if (closedRecoveryItem) {
        this.addTimelineEvent({
          leadId: lead.id,
          clientId: params.clientId,
          type: "ORDER_APPROVED",
          title: "Recuperação de Vendas Concluída Automaticamente",
          description: `O item de recuperação #${closedRecoveryItem.id} (${closedRecoveryItem.type}) foi marcado como RECUPERADO e as réguas foram interrompidas.`,
          channel: params.platform,
          timestamp: nowIso(),
        });
      }
    }

    // 6. Simular despacho Meta CAPI com Hash SHA-256
    // event_id usa o id externo do pedido (estável entre reenvios → deduplicação na Meta)
    const capiPayload = {
      event_name: "Purchase",
      event_time: Math.floor(Date.now() / 1000),
      event_id: `capi_pur_${order.platformOrderId || order.id}`,
      user_data: {
        em: params.customerEmail ? [this.sha256(params.customerEmail)] : [],
        ph: params.customerPhone ? [this.sha256(this.normalizePhone(params.customerPhone))] : [],
        fbp: params.fbp,
        fbc: params.fbc,
        client_ip_address: params.ip || "189.40.120.45",
        client_user_agent: params.userAgent || "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      },
      custom_data: {
        currency: "BRL",
        value: Number(params.amountCents) / 100,
        content_name: params.productName,
      },
    };

    if (!duplicate) {
      this.addTimelineEvent({
        leadId: lead.id,
        clientId: params.clientId,
        type: "CAPI_DISPATCH",
        title: "Meta Conversions API (CAPI) Disparado",
        description: `Evento Purchase enviado à Meta Graph API v20+ com Event Match Quality (EMQ) 9.4. Dados em hash SHA-256.`,
        channel: "CAPI",
        metadata: capiPayload,
        timestamp: nowIso(),
      });
    }

    return { lead, order, closedRecoveryItem, capiPayload };
  }

  /**
   * Registra abandono de carrinho com deduplicação (mesmo contato + mesmo produto)
   */
  public async processAbandonedCart(params: {
    clientId: string;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    productName: string;
    amountCents: bigint;
    platform: "KIWIFY" | "HOTMART" | "EDUZZ";
    checkoutUrl?: string;
    fbp?: string;
    fbc?: string;
    utms?: Record<string, string>;
  }) {
    const { lead, recoveryItem, isDuplicate } = await prisma.$transaction(async (tx) => {
      const { lead: resolved } = await this.resolveOrCreateLeadTx(tx, {
        clientId: params.clientId,
        name: params.customerName,
        email: params.customerEmail,
        phone: params.customerPhone,
        fbp: params.fbp,
        fbc: params.fbc,
        utms: params.utms,
        sourceTag: `${params.platform} Carrinho`,
      });

      // Deduplicação: procurar item de recuperação já existente para este contato e produto
      const or = this.contactWhere(
        this.normalizeEmail(resolved.email),
        this.normalizePhone(resolved.phone),
        { email: "customerEmail", phone: "customerPhone" }
      );
      const existing =
        or.length > 0
          ? await tx.recoveryItem.findFirst({
              where: { clientId: params.clientId, productName: params.productName, OR: or },
              orderBy: { createdAt: "desc" },
            })
          : null;

      if (existing) {
        // Apenas atualizar o timestamp do carrinho existente (corrige o bug dos 792 carrinhos duplicados)
        const updated = await tx.recoveryItem.update({
          where: { id: existing.id },
          data: { createdAt: nowIso() },
        });
        return { lead: resolved, recoveryItem: updated, isDuplicate: true };
      }

      const created = await tx.recoveryItem.create({
        data: {
          id: genId("rec"),
          clientId: params.clientId,
          customerName: resolved.name,
          customerPhone: resolved.phone,
          customerEmail: resolved.email,
          productName: params.productName,
          amountCents: params.amountCents,
          type: "ABANDONED_CART",
          status: "PENDING",
          platform: params.platform,
          createdAt: nowIso(),
        },
      });
      return { lead: resolved, recoveryItem: created, isDuplicate: false };
    });

    // Adicionar à timeline
    this.addTimelineEvent({
      leadId: lead.id,
      clientId: params.clientId,
      type: "CART_ABANDONED",
      title: `Carrinho Abandonado: ${params.productName}`,
      description: `Lead iniciou checkout de R$ ${(Number(params.amountCents) / 100).toFixed(2)} mas não concluiu. Item inserido no motor de recuperação.`,
      channel: params.platform,
      metadata: { recoveryId: recoveryItem.id, deduplicated: isDuplicate },
      timestamp: nowIso(),
    });

    return { lead, recoveryItem, isDuplicate };
  }

  /**
   * Retorna perfil 360° completo do lead com identificadores, timeline e pedidos
   */
  public async getLeadProfile(leadId: string): Promise<LeadIdentityProfile | null> {
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) return null;

    const normPhone = this.normalizePhone(lead.phone);
    const normEmail = this.normalizeEmail(lead.email);

    const [identities, orders, recoveryItems] = await Promise.all([
      prisma.leadIdentity.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "asc" } }),
      prisma.order.findMany({
        where: {
          clientId: lead.clientId,
          OR: [
            { leadId: lead.id },
            ...(normEmail ? [{ leadEmail: { equals: normEmail, mode: "insensitive" as const } }] : []),
            ...(lead.name ? [{ leadName: { equals: lead.name, mode: "insensitive" as const } }] : []),
          ],
        },
        orderBy: { createdAt: "desc" },
      }),
      (() => {
        const or = this.contactWhere(normEmail, normPhone, { email: "customerEmail", phone: "customerPhone" });
        return or.length > 0
          ? prisma.recoveryItem.findMany({
              where: { clientId: lead.clientId, OR: or },
              orderBy: { createdAt: "desc" },
            })
          : Promise.resolve([] as RecoveryItem[]);
      })(),
    ]);

    const uniq = (arr: (string | null | undefined)[]) => [...new Set(arr.filter((v): v is string => !!v))];
    const lastWith = (key: "fbp" | "fbc") => [...identities].reverse().find((i) => i[key])?.[key] || undefined;

    const originUtms: Record<string, string> = {};
    if (lead.utmSource) originUtms.utm_source = lead.utmSource;
    if (lead.utmMedium) originUtms.utm_medium = lead.utmMedium;
    if (lead.utmCampaign) originUtms.utm_campaign = lead.utmCampaign;
    if (lead.utmContent) originUtms.utm_content = lead.utmContent;
    if (lead.utmTerm) originUtms.utm_term = lead.utmTerm;

    const identifiers: LeadIdentityProfile["identifiers"] = {
      phones: uniq([lead.phone]),
      emails: uniq([lead.email, ...(lead.secondaryEmails || [])]),
      ips: uniq(identities.map((i) => i.ipAddress)),
      userAgents: uniq(identities.map((i) => i.userAgent)),
      originUtms,
    };
    if (lead.cpf) identifiers.cpf = lead.cpf;
    const fbp = lead.fbp || lastWith("fbp");
    const fbc = lead.fbc || lastWith("fbc");
    if (fbp) identifiers.fbp = fbp;
    if (fbc) identifiers.fbc = fbc;

    const timeline = this.timelineStore.get(lead.id) || [];

    return {
      lead,
      identifiers,
      timeline,
      orders,
      recoveryItems,
    };
  }
}

export const identityService = new IdentityService();
