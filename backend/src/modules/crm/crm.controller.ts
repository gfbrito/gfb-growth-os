import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma, nowIso, genId, toJson } from "../../services/db.js";
import type { MockCrmSettings } from "../../services/domainTypes.js";
import { csvImporterService } from "../../services/csvImporterService.js";
import { resolveSystemTask } from "../tasks/systemTasks.service.js";
import { env } from "../../config/env.js";
import { isScopedUser } from "../../middlewares/access.js";
import { generateWebhookSecret } from "../webhooks/webhookAuth.js";
import { reaisToCents } from "../../utils/money.js";

/** Venda manual: status e plataformas aceitos (o resto é recusado, nada de valor livre). */
const MANUAL_SALE_STATUSES = ["CONFIRMED", "PENDING"];
const MANUAL_SALE_PLATFORMS = ["GENERIC", "KIWIFY", "HOTMART", "EDUZZ", "MANUAL"];

/**
 * Usuário restrito (CLIENT, COLLABORATOR e GESTOR com clientes atribuídos) fica
 * preso ao cliente-alvo escolhido pelo middleware de acesso (user.clientId).
 */
function isClientUser(req: Request): boolean {
  return isScopedUser(req.user);
}

function getEffectiveClientId(req: Request, fallback = ""): string {
  const user = req.user as any;
  if (isClientUser(req)) {
    // Sem cliente-alvo: "__none__" garante resultado vazio (nunca "todos os clientes")
    return user?.clientId || "__none__";
  }
  return (req.query.clientId as string) || fallback;
}

/** clientId para escrita: usuário de cliente sempre grava no próprio cliente. */
function getWriteClientId(req: Request, bodyClientId?: string): string {
  if (isClientUser(req)) {
    const own = (req.user as any)?.clientId;
    if (!own) throw Object.assign(new Error("Usuário sem cliente vinculado"), { status: 403 });
    return own;
  }
  if (!bodyClientId) throw Object.assign(new Error("clientId é obrigatório"), { status: 400 });
  return bodyClientId;
}

/** Registro de outro cliente vira "não encontrado" para usuário restrito. */
function outOfScope(req: Request, recordClientId: string | null | undefined): boolean {
  return isClientUser(req) && recordClientId !== (req.user as any)?.clientId;
}

function normalizeLeadPhone(phone: any): string {
  const digitsOnly = String(phone).replace(/\D/g, "");
  return String(phone).startsWith("+") ? String(phone) : `+${digitsOnly}`;
}

export async function listLeads(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);
  const { temperature, stage, origin, search, tag } = req.query;

  const where: Prisma.LeadWhereInput = {};
  if (clientId) where.clientId = clientId;
  if (temperature && temperature !== "ALL") where.temperature = String(temperature);
  if (stage && stage !== "ALL") where.stage = String(stage);
  if (origin && origin !== "ALL") where.origin = String(origin);
  if (search) {
    const q = String(search);
    where.OR = [
      { name: { contains: q, mode: "insensitive" } },
      { email: { contains: q, mode: "insensitive" } },
      { phone: { contains: q } },
      { cpf: { contains: q } },
    ];
  }

  let leads = await prisma.lead.findMany({
    where,
    orderBy: { createdAt: { sort: "desc", nulls: "last" } },
  });

  // Tag: busca parcial case-insensitive dentro do array (feita em memória)
  if (tag) {
    const t = String(tag).toLowerCase();
    leads = leads.filter((l) => l.tags && l.tags.some((lt) => lt.toLowerCase().includes(t)));
  }

  const enriched = leads.map((l) => ({
    ...l,
    totalSpent: Number(l.totalSpentCents) / 100,
  }));

  res.json({ leads: enriched, total: enriched.length });
}

export async function createLead(req: Request, res: Response): Promise<void> {
  try {
    const {
      clientId: bodyClientId,
      name,
      email,
      secondaryEmails,
      phone,
      cpf,
      birthDate,
      address,
      temperature = "WARM",
      stage = "LEAD",
      tags = [],
      origin = "MANUAL",
      customFields = {},
    } = req.body;

    if (!name || !email || !phone) {
      res.status(400).json({ error: "Nome, e-mail e telefone são obrigatórios" });
      return;
    }

    const clientId = getWriteClientId(req, bodyClientId);
    const now = nowIso();

    const lead = await prisma.lead.create({
      data: {
        id: genId("lead"),
        clientId,
        name,
        email: String(email).trim().toLowerCase(),
        secondaryEmails: Array.isArray(secondaryEmails) ? secondaryEmails : [],
        phone: normalizeLeadPhone(phone),
        cpf: cpf ?? null,
        birthDate: birthDate ?? null,
        address: address !== undefined && address !== null ? toJson(address) : undefined,
        temperature,
        stage,
        rfmPoints: 50,
        totalSpentCents: BigInt(0),
        purchaseCount: 0,
        lastSeen: now,
        firstSeen: now,
        attributionSource: "Cadastro Manual",
        tags: Array.isArray(tags) ? tags : [],
        origin,
        whatsappOptOut: false,
        customFields: toJson(customFields ?? {}),
        createdAt: now,
        updatedAt: now,
      },
    });

    res.status(201).json({ lead: { ...lead, totalSpent: 0 } });
  } catch (err: any) {
    res.status(500).json({ error: "Erro ao criar lead", message: err.message });
  }
}

export async function updateLead(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const existing = await prisma.lead.findUnique({ where: { id } });

  if (!existing || outOfScope(req, existing.clientId)) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }

  const {
    name,
    email,
    secondaryEmails,
    phone,
    cpf,
    birthDate,
    address,
    temperature,
    stage,
    tags,
    origin,
    whatsappOptOut,
    customFields,
  } = req.body;

  const data: Prisma.LeadUpdateInput = {};
  if (name !== undefined) data.name = name;
  if (email !== undefined) data.email = String(email).trim().toLowerCase();
  if (secondaryEmails !== undefined) data.secondaryEmails = secondaryEmails;
  if (phone !== undefined) data.phone = normalizeLeadPhone(phone);
  if (cpf !== undefined) data.cpf = cpf;
  if (birthDate !== undefined) data.birthDate = birthDate;
  if (address !== undefined) data.address = address === null ? Prisma.DbNull : toJson(address);
  if (temperature !== undefined) data.temperature = temperature;
  if (stage !== undefined) data.stage = stage;
  if (tags !== undefined) data.tags = tags;
  if (origin !== undefined) data.origin = origin;
  if (whatsappOptOut !== undefined) {
    data.whatsappOptOut = whatsappOptOut;
    if (whatsappOptOut) data.whatsappOptOutAt = nowIso();
  }
  if (customFields !== undefined) data.customFields = customFields === null ? Prisma.DbNull : toJson(customFields);
  data.updatedAt = nowIso();

  const lead = await prisma.lead.update({ where: { id }, data });

  res.json({ lead: { ...lead, totalSpent: Number(lead.totalSpentCents) / 100 } });
}

export async function deleteLead(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const { count } = await prisma.lead.deleteMany({
    where: { id, ...(isClientUser(req) ? { clientId: (req.user as any)?.clientId || "__none__" } : {}) },
  });

  if (count === 0) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }

  res.json({ success: true, message: "Lead removido com sucesso" });
}

export async function listSales(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);
  const { status, period } = req.query;

  const where: Prisma.OrderWhereInput = {};
  if (clientId) where.clientId = clientId;
  if (status && status !== "ALL") where.status = String(status);

  const now = new Date();
  const daysAgoIso = (days: number) => new Date(now.getTime() - days * 24 * 3600 * 1000).toISOString();

  // Pré-filtro no banco (createdAt é ISO → comparação lexicográfica);
  // TODAY / THIS_MONTH usam data local, refinados em memória abaixo.
  if (period === "7D") where.createdAt = { gte: daysAgoIso(7) };
  else if (period === "30D") where.createdAt = { gte: daysAgoIso(30) };
  else if (period === "TODAY") where.createdAt = { gte: daysAgoIso(2) };
  else if (period === "THIS_MONTH") where.createdAt = { gte: daysAgoIso(32) };

  let orders = await prisma.order.findMany({ where, orderBy: { createdAt: "desc" } });

  if (period === "TODAY") {
    orders = orders.filter((o) => new Date(o.createdAt).toDateString() === now.toDateString());
  } else if (period === "THIS_MONTH") {
    orders = orders.filter((o) => {
      const orderDate = new Date(o.createdAt);
      return orderDate.getMonth() === now.getMonth() && orderDate.getFullYear() === now.getFullYear();
    });
  }

  const enriched = orders.map((o) => ({
    ...o,
    grossAmount: Number(o.grossAmountCents) / 100,
  }));

  const confirmedOrders = enriched.filter((o) => o.status === "CONFIRMED");
  const totalRevenue = confirmedOrders.reduce((acc, curr) => acc + curr.grossAmount, 0);
  const averageTicket = confirmedOrders.length > 0 ? totalRevenue / confirmedOrders.length : 0;
  // Simulações (TEST) não entram em nenhuma métrica
  orders = orders.filter((o) => o.status !== "TEST");
  const approvalRatePct = orders.length > 0 ? Math.round((confirmedOrders.length / orders.length) * 100) : 0;

  res.json({
    sales: enriched,
    metrics: {
      totalRevenue,
      totalCount: confirmedOrders.length,
      averageTicket,
      approvalRatePct,
    },
  });
}

export async function createSale(req: Request, res: Response): Promise<void> {
  try {
    const {
      clientId: bodyClientId,
      leadName,
      leadEmail,
      leadPhone,
      productName,
      amount, // Valor em reais
      platform = "GENERIC",
      status = "CONFIRMED",
      isAttributedToAds = false,
      adCampaignName,
    } = req.body;

    if (!leadName || !leadEmail || !productName || amount === undefined) {
      res.status(400).json({ error: "Nome, e-mail, produto e valor são obrigatórios" });
      return;
    }
    const amountCents = reaisToCents(amount);
    if (amountCents === null || amountCents <= 0n) {
      res.status(422).json({ error: "Valor da venda inválido" });
      return;
    }
    if (!MANUAL_SALE_STATUSES.includes(status)) {
      res.status(400).json({ error: "Status inválido" });
      return;
    }
    if (!MANUAL_SALE_PLATFORMS.includes(platform)) {
      res.status(400).json({ error: "Plataforma inválida" });
      return;
    }

    const clientId = getWriteClientId(req, bodyClientId);
    const isConfirmed = status === "CONFIRMED";

    const order = await prisma.$transaction(async (tx) => {
      const now = nowIso();

      // Atualiza ou cria lead automaticamente
      const lead = await tx.lead.findFirst({
        where: { clientId, email: { equals: String(leadEmail), mode: "insensitive" } },
      });

      if (lead) {
        const data: Prisma.LeadUpdateInput = { lastSeen: now, updatedAt: now };
        if (isConfirmed) {
          const newCount = lead.purchaseCount + 1;
          data.purchaseCount = { increment: 1 };
          data.totalSpentCents = { increment: amountCents };
          data.stage = newCount >= 3 ? "VIP" : "BUYER";
          data.temperature = "HOT";
          data.rfmPoints = { increment: 60 };
        }
        await tx.lead.update({ where: { id: lead.id }, data });
      }

      const leadId =
        lead?.id ??
        (
          await tx.lead.create({
            data: {
              id: genId("lead"),
              clientId,
              name: leadName,
              email: String(leadEmail).toLowerCase(),
              phone: leadPhone || "",
              temperature: "HOT",
              stage: isConfirmed ? "BUYER" : "LEAD",
              rfmPoints: isConfirmed ? 100 : 30,
              totalSpentCents: isConfirmed ? amountCents : BigInt(0),
              purchaseCount: isConfirmed ? 1 : 0,
              lastSeen: now,
              firstSeen: now,
              origin: "MANUAL",
              attributionSource: "Venda Balcão / Manual",
              whatsappOptOut: false,
              createdAt: now,
            },
          })
        ).id;

      const orderId = genId("ord");
      return tx.order.create({
        data: {
          id: orderId,
          platformOrderId: orderId,
          clientId,
          leadId,
          leadName,
          leadEmail,
          productName,
          grossAmountCents: amountCents,
          status,
          platform,
          isAttributedToAds: Boolean(isAttributedToAds),
          adCampaignName: adCampaignName ?? null,
          createdAt: now,
          capiStatus: "NOT_SENT",
        },
      });
    });

    // leadPhone não é coluna de Order, mas o mock o devolvia na resposta
    res.status(201).json({ sale: { ...order, leadPhone, grossAmount: Number(amountCents) / 100 } });
  } catch (err: any) {
    res.status(500).json({ error: "Erro ao registrar venda", message: err.message });
  }
}

export async function listProducts(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);
  const products = await prisma.product.findMany({
    where: clientId ? { clientId } : {},
  });
  const enriched = products.map((p) => ({
    ...p,
    price: Number(p.priceCents) / 100,
  }));
  res.json({ products: enriched });
}

export async function listRecovery(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);
  const { type, status } = req.query;

  const where: Prisma.RecoveryItemWhereInput = {};
  if (clientId) where.clientId = clientId;
  if (type) where.type = String(type);
  if (status) where.status = String(status);

  const items = await prisma.recoveryItem.findMany({ where, orderBy: { createdAt: "desc" } });

  const enriched = items.map((i) => ({
    ...i,
    amount: Number(i.amountCents) / 100,
  }));

  const totalRetainedCents = items.reduce((acc, curr) => acc + curr.amountCents, BigInt(0));

  res.json({
    recoveryItems: enriched,
    totalCount: items.length,
    totalPotential: Number(totalRetainedCents) / 100,
  });
}

export async function updateRecoveryStatus(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const { status } = req.body;

  let item = await prisma.recoveryItem.findUnique({ where: { id } });
  if (!item || outOfScope(req, item.clientId)) {
    res.status(404).json({ error: "Item de recuperação não encontrado" });
    return;
  }

  if (status) {
    item = await prisma.recoveryItem.update({ where: { id }, data: { status } });
  }

  res.json({ success: true, item: { ...item, amount: Number(item.amountCents) / 100 } });
}

export async function importCsv(req: Request, res: Response): Promise<void> {
  try {
    const { rows, clientId: bodyClientId } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ error: "Nenhuma linha enviada para importação" });
      return;
    }

    const clientId = getWriteClientId(req, bodyClientId);
    const summary = await csvImporterService.processStreamBatch(rows, clientId);
    res.json({ success: true, ...summary });
  } catch (err: any) {
    res.status(500).json({ error: "Falha na importação do CSV", message: err.message });
  }
}

// ----------------------------------------------------------------------
// SUBTAB 6: AUTOMATIONS
// ----------------------------------------------------------------------
export async function listAutomations(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);
  const [rules, connectedInstance] = await Promise.all([
    prisma.automationRule.findMany({
      where: { clientId },
      orderBy: { createdAt: { sort: "asc", nulls: "first" } },
    }),
    // Chip conectado do próprio cliente ou chip compartilhado da agência (sem clientId)
    prisma.whatsAppInstance.findFirst({
      where: { status: "CONNECTED", OR: [{ clientId }, { clientId: null }] },
      orderBy: { clientId: { sort: "asc", nulls: "last" } },
    }),
  ]);

  res.json({
    automations: rules,
    isWhatsAppConnected: Boolean(connectedInstance),
    connectedChip: connectedInstance ? { phone: connectedInstance.phone, name: connectedInstance.name } : null,
  });
}

export async function updateAutomation(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const { isActive, delayMinutes, templateMessage } = req.body;

  const rule = await prisma.automationRule.findUnique({ where: { id } });
  if (!rule || outOfScope(req, rule.clientId)) {
    res.status(404).json({ error: "Regra de automação não encontrada" });
    return;
  }

  const data: Prisma.AutomationRuleUpdateInput = {};
  if (isActive !== undefined) data.isActive = Boolean(isActive);
  if (delayMinutes !== undefined) data.delayMinutes = Number(delayMinutes);
  if (templateMessage !== undefined) data.templateMessage = String(templateMessage);

  const updated = Object.keys(data).length > 0 ? await prisma.automationRule.update({ where: { id }, data }) : rule;

  res.json({ success: true, automation: updated });
}

/**
 * Trigger de Aniversário — regra estrita:
 * 1. Compara apenas mês e dia (MM-DD) do birthDate fazendo split('-') (sem new Date()).
 * 2. Se for 29 de fevereiro em ano não bissexto, dispara em 28 de fevereiro.
 * 3. Anti-duplicação: verifica se já foi enviado no mesmo ano civil.
 */
export async function checkBirthdayLeads(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = String(now.getMonth() + 1).padStart(2, "0");
  const currentDay = String(now.getDate()).padStart(2, "0");

  const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const currentIsLeap = isLeapYear(currentYear);

  // Pré-filtro no banco pelo sufixo "-MM-DD" (e "-02-29" no dia 28/02 de ano não bissexto)
  const suffixes = [`-${currentMonth}-${currentDay}`];
  if (!currentIsLeap && currentMonth === "02" && currentDay === "28") suffixes.push("-02-29");

  const leads = await prisma.lead.findMany({
    where: { clientId, OR: suffixes.map((s) => ({ birthDate: { endsWith: s } })) },
  });

  const birthdayLeads = leads.filter((l) => {
    if (!l.birthDate) return false;
    const parts = l.birthDate.split("-");
    if (parts.length < 3) return false;
    const bMonth = parts[1];
    const bDay = parts[2];

    // Checagem padrão de aniversário (mesmo mês e dia)
    if (bMonth === currentMonth && bDay === currentDay) {
      return true;
    }

    // Caso 29 de fevereiro em anos não bissextos: disparar no dia 28/02
    if (!currentIsLeap && bMonth === "02" && bDay === "29" && currentMonth === "02" && currentDay === "28") {
      return true;
    }

    return false;
  });

  res.json({
    total: birthdayLeads.length,
    birthdayLeads: birthdayLeads.map((l) => ({
      id: l.id,
      name: l.name,
      phone: l.phone,
      birthDate: l.birthDate,
    })),
  });
}

// ----------------------------------------------------------------------
// SUBTAB 10: SUBSCRIPTIONS
// ----------------------------------------------------------------------
export async function listSubscriptions(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);
  const items = await prisma.subscriptionItem.findMany({ where: { clientId } });

  const enriched = items.map((s) => ({
    ...s,
    amount: Number(s.amountCents) / 100,
  }));

  const activeSubs = enriched.filter((s) => s.status === "ACTIVE" || s.status === "RENEWAL_DUE");
  const mrr = activeSubs.reduce((acc, curr) => acc + curr.amount, 0);

  res.json({
    subscriptions: enriched,
    metrics: {
      totalActive: activeSubs.length,
      mrr,
      renewalDueCount: enriched.filter((s) => s.status === "RENEWAL_DUE").length,
      expiredCount: enriched.filter((s) => s.status === "EXPIRED").length,
    },
  });
}

// ----------------------------------------------------------------------
// SUBTAB 11: NOTIFICATIONS
// ----------------------------------------------------------------------
export async function listNotifications(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);
  const notifs = await prisma.operationalNotification.findMany({
    where: { clientId },
    orderBy: { createdAt: "desc" },
  });
  const unreadCount = notifs.filter((n) => !n.isRead).length;

  res.json({
    notifications: notifs,
    unreadCount,
  });
}

export async function markNotificationRead(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const existing = await prisma.operationalNotification.findUnique({ where: { id } });

  if (!existing || outOfScope(req, existing.clientId)) {
    res.status(404).json({ error: "Notificação não encontrada" });
    return;
  }

  const notif = existing.isRead
    ? existing
    : await prisma.operationalNotification.update({ where: { id }, data: { isRead: true } });
  await resolveSystemTask(`crm-notification:${id}`);
  res.json({ success: true, notification: notif });
}

// ----------------------------------------------------------------------
// SUBTAB 12: SETTINGS (uma linha de CrmSettings por cliente)
// ----------------------------------------------------------------------

/**
 * Padrões da configuração do CRM. As URLs de webhook não moram mais aqui: vêm de
 * GET /api/crm/webhooks (com o segredo do cliente). O campo fica vazio por compatibilidade.
 */
function defaultCrmSettings(clientId: string): MockCrmSettings {
  return {
    clientId,
    rfmWeights: { recency: 40, frequency: 30, monetary: 30 },
    temperatureDays: { warmDays: 14, coldDays: 45, inactiveDays: 90 },
    webhookEndpoints: { kiwify: "", hotmart: "", eduzz: "" },
    customFieldKeys: [],
  };
}

export async function getCrmSettings(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);
  const row = await prisma.crmSettings.findUnique({ where: { clientId } });
  // URLs antigas (?clientId=, sem segredo) não são mais devolvidas: a tela usa /api/crm/webhooks.
  res.json({ settings: { ...(row ?? defaultCrmSettings(clientId)), webhookEndpoints: { kiwify: "", hotmart: "", eduzz: "" } } });
}

export async function updateCrmSettings(req: Request, res: Response): Promise<void> {
  const clientId = getEffectiveClientId(req);
  const { rfmWeights, temperatureDays, customFieldKeys } = req.body;

  const patch: Prisma.CrmSettingsUpdateInput = {};
  if (rfmWeights) patch.rfmWeights = toJson(rfmWeights);
  if (temperatureDays) patch.temperatureDays = toJson(temperatureDays);
  if (customFieldKeys) patch.customFieldKeys = toJson(customFieldKeys);

  const defaults = defaultCrmSettings(clientId);
  const settings = await prisma.crmSettings.upsert({
    where: { clientId },
    update: patch,
    create: {
      clientId,
      rfmWeights: toJson(rfmWeights || defaults.rfmWeights),
      temperatureDays: toJson(temperatureDays || defaults.temperatureDays),
      webhookEndpoints: toJson(defaults.webhookEndpoints),
      customFieldKeys: toJson(customFieldKeys || defaults.customFieldKeys),
    },
  });

  res.json({ success: true, settings });
}

// ----------------------------------------------------------------------
// WEBHOOKS DE VENDA: URLs com segredo do cliente + tokens oficiais das plataformas
// ----------------------------------------------------------------------

/** Atendente (COLLABORATOR) não configura integrações. */
function isAttendant(req: Request): boolean {
  return (req.user as any)?.growthRole === "CLIENT_ATTENDANT";
}

/** Só os 4 últimos caracteres do token, para a tela mostrar que está cadastrado. */
function maskSecret(v: string | null | undefined): string | null {
  if (!v) return null;
  return v.length <= 4 ? "••••" : `••••${v.slice(-4)}`;
}

export function salesWebhookUrls(clientId: string, secret: string): { kiwify: string; hotmart: string; eduzz: string } {
  const base = env.API_BASE_URL.replace(/\/+$/, "");
  const q = `?client=${encodeURIComponent(clientId)}&key=${encodeURIComponent(secret)}`;
  return {
    kiwify: `${base}/api/webhooks/kiwify${q}`,
    hotmart: `${base}/api/webhooks/hotmart${q}`,
    eduzz: `${base}/api/webhooks/eduzz${q}`,
  };
}

async function webhookConfigFor(clientId: string, regenerate: boolean) {
  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { id: true, salesWebhookSecret: true, kiwifyWebhookToken: true, hotmartHottok: true, eduzzWebhookKey: true },
  });
  if (!client) return null;
  let secret = client.salesWebhookSecret;
  if (!secret || regenerate) {
    secret = generateWebhookSecret();
    await prisma.client.update({ where: { id: clientId }, data: { salesWebhookSecret: secret, updatedAt: nowIso() } });
  }
  return {
    urls: salesWebhookUrls(clientId, secret),
    platformTokens: {
      kiwify: maskSecret(client.kiwifyWebhookToken),
      hotmart: maskSecret(client.hotmartHottok),
      eduzz: maskSecret(client.eduzzWebhookKey),
    },
  };
}

/** GET /api/crm/webhooks?clientId= — URLs (gera o segredo na primeira vez) e quais tokens estão cadastrados. */
export async function getSalesWebhooks(req: Request, res: Response): Promise<void> {
  if (isAttendant(req)) {
    res.status(403).json({ error: "Atendentes não acessam a configuração de webhooks." });
    return;
  }
  const clientId = getEffectiveClientId(req);
  const cfg = clientId ? await webhookConfigFor(clientId, false) : null;
  if (!cfg) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  res.json(cfg);
}

/** POST /api/crm/webhooks/regenerate — troca o segredo; as URLs antigas param de funcionar na hora. */
export async function regenerateSalesWebhookSecret(req: Request, res: Response): Promise<void> {
  if (isAttendant(req)) {
    res.status(403).json({ error: "Atendentes não acessam a configuração de webhooks." });
    return;
  }
  const clientId = getEffectiveClientId(req, typeof req.body?.clientId === "string" ? req.body.clientId : "");
  const cfg = clientId ? await webhookConfigFor(clientId, true) : null;
  if (!cfg) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  res.json({ success: true, ...cfg });
}

/** PATCH /api/crm/webhooks — grava os tokens oficiais (texto vazio apaga). Nunca devolve o token. */
export async function updateSalesWebhookTokens(req: Request, res: Response): Promise<void> {
  if (isAttendant(req)) {
    res.status(403).json({ error: "Atendentes não acessam a configuração de webhooks." });
    return;
  }
  const clientId = getEffectiveClientId(req, typeof req.body?.clientId === "string" ? req.body.clientId : "");
  const exists = clientId ? await prisma.client.findUnique({ where: { id: clientId }, select: { id: true } }) : null;
  if (!exists) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  const data: Prisma.ClientUpdateInput = {};
  const fields = [
    ["kiwify", "kiwifyWebhookToken"],
    ["hotmart", "hotmartHottok"],
    ["eduzz", "eduzzWebhookKey"],
  ] as const;
  for (const [key, col] of fields) {
    const v = req.body?.[key];
    if (v === undefined) continue;
    if (v !== null && typeof v !== "string") {
      res.status(400).json({ error: `Token da plataforma ${key} inválido` });
      return;
    }
    const t = (v ?? "").trim();
    if (t.length > 300) {
      res.status(400).json({ error: `Token da plataforma ${key} muito longo` });
      return;
    }
    data[col] = t || null;
  }
  if (Object.keys(data).length > 0) await prisma.client.update({ where: { id: clientId }, data: { ...data, updatedAt: nowIso() } });
  const cfg = await webhookConfigFor(clientId, false);
  res.json({ success: true, ...cfg });
}
