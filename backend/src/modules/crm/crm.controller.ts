import { clientWhere, orgScope, requireOrganization, requireScopedClient, scopedClientIds } from "../../middlewares/orgScope.js";
import { podeVerQualificacao, qualificacoesDosLeads, qualifyUiEnabled } from "../ai/qualify.leitura.js";
import { instanceScope } from "../whatsapp/instanceScope.js";
import { Request, Response } from "express";
import { validateAutomationPatch } from "./automationRule.validate.js";
import { Prisma } from "@prisma/client";
import { prisma, nowIso, genId, toJson } from "../../services/db.js";
import type { MockCrmSettings } from "../../services/domainTypes.js";
import { csvImporterService } from "../../services/csvImporterService.js";
import { resolveSystemTask } from "../tasks/systemTasks.service.js";
import { env } from "../../config/env.js";
import { hasModule, isScopedUser, isUnrestrictedRole } from "../../middlewares/access.js";
import { fecharPedidosAbertos, filtroDaSituacao, situacaoValida } from "./privacyRequests.js";
import { eraseClientData, eraseSubject, exportSubject, maskCpf } from "./privacy.service.js";
import { generateWebhookSecret } from "../webhooks/webhookAuth.js";
import { reaisToCents } from "../../utils/money.js";
import { normalizePhoneE164 } from "../../utils/phone.js";
import { identityService } from "../../services/identityService.js";
import { recordSaleTx } from "./sales.service.js";
import { brtMonthDay, salesPeriodStart } from "./salesPeriod.js";
import { audit } from "../../utils/audit.js";
import { ChaveDescadastroAusente, atualizarLead } from "./optoutLead.js";
import { COLUNAS_SEM_PROVA, colunasDaProva, gravarProvaLeadTx, provaDeclarada, type ProvaPermissao } from "./permissaoWhatsapp.js";

const CSV_MAX_ROWS_PER_REQUEST = 1000;

export const LEGAL_BASES = ["CONTRATO", "CONSENTIMENTO", "LEGITIMO_INTERESSE"] as const;
type LegalBasis = (typeof LEGAL_BASES)[number];
const isLegalBasis = (v: unknown): v is LegalBasis => typeof v === "string" && (LEGAL_BASES as readonly string[]).includes(v);

/** Agência irrestrita (OWNER/ADMIN). */
function isFullAccess(req: Request): boolean {
  return !!req.user && !isScopedUser(req.user) && isUnrestrictedRole((req.user as any).role);
}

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

/**
 * Papéis dentro do módulo (IAM-2): o atendente (COLLABORATOR → CLIENT_ATTENDANT) opera leads e vendas,
 * mas não exclui, não exporta, não importa e não configura.
 */
function isAttendant(req: Request): boolean {
  return (req.user as any)?.growthRole === "CLIENT_ATTENDANT";
}

function denyAttendant(req: Request, res: Response, what: string): boolean {
  if (!isAttendant(req)) return false;
  res.status(403).json({ error: `Atendentes não podem ${what}.`, code: "ATTENDANT_DENIED" });
  return true;
}

/**
 * Configuração dos webhooks de venda (URL com segredo e tokens das plataformas):
 * só OWNER/ADMIN. Com o segredo e um token cadastrado, quem tiver os dois forja vendas.
 */
function denyNotFullAccess(req: Request, res: Response, what: string): boolean {
  if (isFullAccess(req)) return false;
  res.status(403).json({ error: `Somente o dono ou um administrador da agência pode ${what}.`, code: "FULL_ACCESS_REQUIRED" });
  return true;
}

/** Registro de outro cliente vira "não encontrado" para usuário restrito. */
async function outOfScope(req: Request, recordClientId: string | null | undefined): Promise<boolean> {
  if (!recordClientId || (isClientUser(req) && recordClientId !== req.user?.clientId)) return true;
  return !(await prisma.client.findFirst({ where: { AND: [{ id: recordClientId }, clientWhere(req)] }, select: { id: true } }));
}


export async function listLeads(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const { temperature, stage, origin, search, tag } = req.query;

  const where: Prisma.LeadWhereInput = { clientId: { in: await scopedClientIds(req) } };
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
      // Busca por CPF só para a agência (quem vê o CPF completo)
      ...(isScopedUser(req.user) ? [] : [{ cpf: { contains: q } }]),
    ];
  }

  // Tag no banco (antes era filtrada em memória)
  if (tag) where.tags = { has: String(tag).trim() };

  // Paginação (DB-2, PERF-3): no máximo 200 por página; total por count
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const [leads, total] = await Promise.all([
    prisma.lead.findMany({ where, orderBy: [{ createdAt: { sort: "desc", nulls: "last" } }, { id: "desc" }], take: limit, skip: offset }),
    prisma.lead.count({ where }),
  ]);

  // LGPD-5: CPF mascarado para quem não é agência irrestrita; nascimento, endereço e campos extras só
  // para quem opera o CRM (atendente e quem entra só pelo módulo WhatsApp não recebem).
  const full = !isScopedUser(req.user);
  const seesProfile = full || (!isAttendant(req) && hasModule(req.user as any, clientId, ["crm"]));
  const enriched = leads.map((l) => ({
    ...l,
    cpf: full ? l.cpf : maskCpf(l.cpf),
    ...(seesProfile ? {} : { birthDate: null, address: null, customFields: null }),
    totalSpent: Number(l.totalSpentCents) / 100,
  }));

  // 6.5/2: nota aprovada (ou "aguardando aprovação") só para quem aprova, com AI_LEAD_QUALIFY_UI_ENABLED ligada.
  if (qualifyUiEnabled() && podeVerQualificacao(req.user?.role)) {
    const quals = await qualificacoesDosLeads(prisma, [...new Set(leads.map((l) => l.clientId))], leads.map((l) => l.id));
    const comQual = enriched.map((l) => {
      const q = quals.get(l.id);
      return { ...l, qualificacao: q?.aprovada ?? null, qualificacaoPendente: q?.aguardandoAprovacao ?? false };
    });
    res.json({ leads: comQual, total, limit, offset });
    return;
  }
  res.json({ leads: enriched, total, limit, offset });
}

export async function createLead(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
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

    const clientId = getWriteClientId(req, bodyClientId);
    if (!(await requireScopedClient(req, res, clientId))) return;
    if (!name || !email || !phone) {
      res.status(400).json({ error: "Nome, e-mail e telefone são obrigatórios" });
      return;
    }

    const now = new Date();
    if (!normalizePhoneE164(String(phone))) {
      res.status(400).json({ error: "Telefone inválido" });
      return;
    }
    // 1.21: permissão para WhatsApp só com declaração do operador (origem, categoria e versão do texto)
    let prova: ProvaPermissao | null = null;
    if (req.body.permissaoWhatsapp !== undefined && req.body.permissaoWhatsapp !== null) {
      const d = provaDeclarada(req.body.permissaoWhatsapp, now);
      if (!d.ok) {
        res.status(400).json({ error: d.erro });
        return;
      }
      prova = d.prova;
    }

    // Contato só nasce pelo identityService (lock, telefone normalizado, SA-3). Já existe → 409 com o id,
    // sem mesclar em silêncio.
    const contactOr = identityService.contactFilter(String(email), String(phone), { email: "email", phone: "phone" });
    const dup = contactOr.length ? await prisma.lead.findFirst({ where: { clientId, OR: contactOr }, select: { id: true, name: true } }) : null;
    if (dup) {
      res.status(409).json({ error: `Já existe um lead com este e-mail ou telefone (${dup.name}).`, leadId: dup.id });
      return;
    }
    const outcome = await prisma.$transaction(async (tx) => {
      const { lead: base, created } = await identityService.resolveOrCreateLeadTx(tx, {
        clientId,
        name: String(name),
        email: String(email),
        phone: String(phone),
        cpf: cpf ? String(cpf) : undefined,
        sourceTag: "Cadastro Manual",
        legalBasis: isLegalBasis(req.body.legalBasis) ? req.body.legalBasis : undefined,
      });
      if (!created) return { conflict: base.id } as const;
      const lead = await tx.lead.update({
        where: { id: base.id },
        data: {
          secondaryEmails: Array.isArray(secondaryEmails) ? secondaryEmails : [],
          birthDate: birthDate ?? null,
          address: address !== undefined && address !== null ? toJson(address) : undefined,
          temperature,
          stage,
          tags: Array.isArray(tags) ? tags : [],
          origin,
          whatsappOptOut: false,
          customFields: toJson(customFields ?? {}),
          updatedAt: now,
        },
      });
      if (prova && (await gravarProvaLeadTx(tx, { clientId, leadId: lead.id }, prova))) {
        return { lead: { ...lead, ...colunasDaProva(prova) } } as const;
      }
      return { lead } as const;
    });
    if ("conflict" in outcome) {
      res.status(409).json({ error: "Já existe um lead com este e-mail ou telefone.", leadId: outcome.conflict });
      return;
    }
    const lead = outcome.lead;

    res.status(201).json({ lead: { ...lead, totalSpent: 0 } });
  } catch (err: any) {
    res.status(500).json({ error: "Erro ao criar lead", message: err.message });
  }
}

export async function updateLead(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const id = String(req.params.id);
  const existing = await prisma.lead.findUnique({ where: { id } });

  if (!existing || await outOfScope(req, existing.clientId)) {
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
  if (phone !== undefined) {
    const norm = normalizePhoneE164(String(phone ?? ""));
    if (phone && !norm) {
      res.status(400).json({ error: "Telefone inválido" });
      return;
    }
    data.phone = norm;
  }
  if (cpf !== undefined) data.cpf = cpf;
  if (birthDate !== undefined) data.birthDate = birthDate;
  if (address !== undefined) data.address = address === null ? Prisma.DbNull : toJson(address);
  if (temperature !== undefined) data.temperature = temperature;
  if (stage !== undefined) data.stage = stage;
  if (tags !== undefined) data.tags = tags;
  if (origin !== undefined) data.origin = origin;
  if (whatsappOptOut !== undefined) {
    data.whatsappOptOut = Boolean(whatsappOptOut);
    data.whatsappOptOutAt = whatsappOptOut ? new Date() : null;
  }
  if (req.body.legalBasis !== undefined) {
    if (req.body.legalBasis !== null && !isLegalBasis(req.body.legalBasis)) {
      res.status(400).json({ error: "Base legal inválida" });
      return;
    }
    data.legalBasis = req.body.legalBasis;
    // 1.21: consentAt só vale para a base CONSENTIMENTO
    data.consentAt = req.body.legalBasis === "CONSENTIMENTO" ? new Date() : null;
  }
  // 1.21: o operador declara (substitui) ou anula (null) a permissão para WhatsApp; os 4 campos juntos
  if (req.body.permissaoWhatsapp !== undefined) {
    if (req.body.permissaoWhatsapp === null) Object.assign(data, COLUNAS_SEM_PROVA);
    else {
      const d = provaDeclarada(req.body.permissaoWhatsapp, new Date());
      if (!d.ok) {
        res.status(400).json({ error: d.erro });
        return;
      }
      Object.assign(data, colunasDaProva(d.prova));
    }
  }
  if (customFields !== undefined) data.customFields = customFields === null ? Prisma.DbNull : toJson(customFields);
  data.updatedAt = new Date();

  // FIX-travas-descadastro: opt-out ou telefone mudam o descadastro: mesma trava do contato do SAIR (optoutLead.ts).
  let lead;
  try {
    lead = await atualizarLead(prisma, { id, clientId: existing.clientId }, data);
  } catch (err) {
    if (err instanceof ChaveDescadastroAusente) {
      res.status(503).json({ error: err.message, code: "ENCRYPTION_KEY_MISSING" });
      return;
    }
    throw err;
  }

  res.json({ lead: { ...lead, totalSpent: Number(lead.totalSpentCents) / 100 } });
}

/**
 * Exclusão do titular (LGPD-1): apaga ou anonimiza o contato em todas as tabelas com cópia dos
 * dados (pedidos ficam anonimizados por obrigação fiscal). Irreversível.
 */
export async function deleteLead(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "excluir leads")) return;
  if (!requireOrganization(req, res)) return;
  const id = String(req.params.id);
  const lead = await prisma.lead.findUnique({ where: { id }, select: { clientId: true } });
  if (!lead || await outOfScope(req, lead.clientId)) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }
  const counts = await eraseSubject(lead.clientId, id, prisma, { requestedByUserId: req.user?.id });
  if (!counts) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }
  res.json({ success: true, message: "Lead e dados ligados a ele excluídos (pedidos anonimizados).", counts });
}

/** GET /api/crm/leads/:id/export — tudo do titular em JSON (LGPD-10). Só OWNER/ADMIN. */
export async function exportLeadData(req: Request, res: Response): Promise<void> {
  if (!isFullAccess(req)) {
    res.status(403).json({ error: "Só a agência (dono ou administrador) exporta os dados de um titular." });
    return;
  }
  if (!requireOrganization(req, res)) return;
  const id = String(req.params.id);
  const lead = await prisma.lead.findFirst({ where: { id, client: clientWhere(req) }, select: { clientId: true } });
  const data = lead ? await exportSubject(lead.clientId, id, prisma, { requestedByUserId: req.user?.id }) : null;
  if (!data) {
    res.status(404).json({ error: "Lead não encontrado" });
    return;
  }
  res.setHeader("Content-Disposition", `attachment; filename="titular_${id}.json"`);
  res.json(data);
}

/**
 * POST /api/crm/offboard { clientId, confirm } — apaga os dados pessoais do CRM de um cliente
 * encerrado (LGPD-12). Só OWNER/ADMIN, cliente CANCELADO e o nome do cliente digitado em `confirm`.
 */
export async function offboardClientData(req: Request, res: Response): Promise<void> {
  if (!isFullAccess(req)) {
    res.status(403).json({ error: "Só a agência (dono ou administrador) pode apagar os dados de um cliente." });
    return;
  }
  if (!requireOrganization(req, res)) return;
  const clientId = typeof req.body?.clientId === "string" ? req.body.clientId : "";
  const client = clientId ? await prisma.client.findFirst({ where: { AND: [{ id: clientId }, clientWhere(req)] }, select: { id: true, name: true, status: true } }) : null;
  if (!client) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  if (client.status !== "CANCELADO") {
    res.status(409).json({ error: "Marque o cliente como CANCELADO antes de apagar os dados." });
    return;
  }
  if (req.body?.confirm !== client.name) {
    res.status(400).json({ error: "Digite o nome do cliente exatamente para confirmar." });
    return;
  }
  const counts = await eraseClientData(client.id, prisma, { requestedByUserId: req.user?.id });
  const pedidosFechados = await fecharPedidosAbertos(prisma, client.id, "apagar_cliente", new Date());
  res.json({ success: true, counts, pedidosFechados });
}

export async function listSales(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const { status, period } = req.query;

  // Período em dias de calendário de Brasília (DB-1, KPI-8); simulações (TEST) fora de tudo
  const base: Prisma.OrderWhereInput = { status: { not: "TEST" }, clientId: { in: await scopedClientIds(req) } };
  if (clientId) base.clientId = clientId;
  const since = salesPeriodStart(period);
  if (since) base.createdAt = { gte: new Date(since) };

  const listWhere: Prisma.OrderWhereInput = { ...base };
  if (status && status !== "ALL") listWhere.status = String(status);
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  const [orders, totalListed, confirmed, allInPeriod] = await Promise.all([
    prisma.order.findMany({ where: listWhere, orderBy: { createdAt: "desc" }, take: limit, skip: offset }),
    prisma.order.count({ where: listWhere }),
    prisma.order.aggregate({ where: { ...base, status: "CONFIRMED" }, _sum: { grossAmountCents: true }, _count: { _all: true } }),
    // Taxa de aprovação sobre todos os pedidos do período, independente do filtro de status (KPI-9)
    prisma.order.count({ where: base }),
  ]);

  const enriched = orders.map((o) => ({ ...o, grossAmount: Number(o.grossAmountCents) / 100 }));
  const totalRevenue = Number(confirmed._sum.grossAmountCents ?? 0n) / 100;
  const totalCount = confirmed._count._all;
  res.json({
    sales: enriched,
    total: totalListed,
    limit,
    offset,
    metrics: {
      totalRevenue,
      totalCount,
      averageTicket: totalCount > 0 ? totalRevenue / totalCount : 0,
      /** pedidos aprovados / pedidos criados no período (aprovados + pendentes + reembolsados + cancelados) */
      approvalRatePct: allInPeriod > 0 ? Math.round((totalCount / allInPeriod) * 100) : null,
      ordersInPeriod: allInPeriod,
    },
  });
}

export async function createSale(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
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

    const clientId = getWriteClientId(req, bodyClientId);
    if (!(await requireScopedClient(req, res, clientId))) return;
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

    const { order } = await prisma.$transaction((tx) =>
      recordSaleTx(tx, {
        clientId,
        contact: { name: String(leadName), email: String(leadEmail), phone: leadPhone ? String(leadPhone) : null, sourceTag: "Venda Manual" },
        productName: String(productName).slice(0, 200),
        amountCents,
        status,
        platform,
        isAttributedToAds: Boolean(isAttributedToAds),
        adCampaignName: adCampaignName ? String(adCampaignName) : null,
      })
    );

    // leadPhone não é coluna de Order, mas o mock o devolvia na resposta
    res.status(201).json({ sale: { ...order, leadPhone, grossAmount: Number(amountCents) / 100 } });
  } catch (err: any) {
    res.status(500).json({ error: "Erro ao registrar venda", message: err.message });
  }
}

export async function listProducts(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const products = await prisma.product.findMany({
    where: { clientId: clientId || { in: await scopedClientIds(req) } },
  });
  const enriched = products.map((p) => ({
    ...p,
    price: Number(p.priceCents) / 100,
  }));
  res.json({ products: enriched });
}

export async function listRecovery(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const { type, status } = req.query;

  const where: Prisma.RecoveryItemWhereInput = { clientId: { in: await scopedClientIds(req) } };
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
  if (!requireOrganization(req, res)) return;
  const id = String(req.params.id);
  const { status } = req.body;

  let item = await prisma.recoveryItem.findUnique({ where: { id } });
  if (!item || await outOfScope(req, item.clientId)) {
    res.status(404).json({ error: "Item de recuperação não encontrado" });
    return;
  }

  if (status) {
    item = await prisma.recoveryItem.update({ where: { id }, data: { status } });
  }

  res.json({ success: true, item: { ...item, amount: Number(item.amountCents) / 100 } });
}

export async function importCsv(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "importar leads")) return;
  if (!requireOrganization(req, res)) return;
  try {
    const { rows, clientId: bodyClientId, legalBasis } = req.body;
    const clientId = getWriteClientId(req, bodyClientId);
    if (!(await requireScopedClient(req, res, clientId))) return;
    if (!isLegalBasis(legalBasis)) {
      res.status(400).json({ error: "Informe a base legal dos contatos da planilha (contrato, consentimento ou legítimo interesse)." });
      return;
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ error: "Nenhuma linha enviada para importação" });
      return;
    }
    // Lotes pequenos por requisição (PERF-2): a tela manda a planilha em partes de até 500 linhas
    if (rows.length > CSV_MAX_ROWS_PER_REQUEST) {
      res.status(413).json({ error: `Envie no máximo ${CSV_MAX_ROWS_PER_REQUEST} linhas por vez.` });
      return;
    }

    const summary = await csvImporterService.processStreamBatch(rows, clientId, legalBasis);
    res.json({ success: true, ...summary });
  } catch (err: any) {
    res.status(500).json({ error: "Falha na importação do CSV", message: err.message });
  }
}

// ----------------------------------------------------------------------
// SUBTAB 6: AUTOMATIONS
// ----------------------------------------------------------------------
export async function listAutomations(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const [rules, connectedInstance] = await Promise.all([
    prisma.automationRule.findMany({
      where: { clientId: clientId || { in: await scopedClientIds(req) } },
      orderBy: { createdAt: { sort: "asc", nulls: "first" } },
    }),
    // Chip conectado do próprio cliente ou chip compartilhado da agência (sem clientId)
    prisma.whatsAppInstance.findFirst({
      where: { status: "CONNECTED", AND: [await instanceScope(req), { OR: [{ clientId }, { clientId: null }] }] },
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
  if (denyAttendant(req, res, "configurar automações")) return;
  if (!requireOrganization(req, res)) return;
  const id = String(req.params.id);
  const { isActive, templateMessage } = req.body;
  const rule = await prisma.automationRule.findUnique({ where: { id } });
  if (!rule || await outOfScope(req, rule.clientId)) {
    res.status(404).json({ error: "Regra de automação não encontrada" });
    return;
  }
  const patch = validateAutomationPatch(req.body);
  if ("erro" in patch) {
    res.status(400).json({ error: `${patch.campo} inválido`, code: "INVALID_FIELD" });
    return;
  }

  const data: Prisma.AutomationRuleUpdateInput = {};
  if (isActive !== undefined) data.isActive = Boolean(isActive);
  if (patch.delayMinutes !== undefined) data.delayMinutes = patch.delayMinutes;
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
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;

  // Dia de hoje em Brasília (o container roda em UTC; DB-1)
  const { year: currentYear, month: currentMonth, day: currentDay } = brtMonthDay();

  const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const currentIsLeap = isLeapYear(currentYear);

  // Pré-filtro no banco pelo sufixo "-MM-DD" (e "-02-29" no dia 28/02 de ano não bissexto)
  const suffixes = [`-${currentMonth}-${currentDay}`];
  if (!currentIsLeap && currentMonth === "02" && currentDay === "28") suffixes.push("-02-29");

  const leads = await prisma.lead.findMany({
    // Opt-out nunca entra em lista de envio (LGPD-4, AUTO-5)
    where: { clientId: clientId || { in: await scopedClientIds(req) }, NOT: { whatsappOptOut: true }, OR: suffixes.map((s) => ({ birthDate: { endsWith: s } })) },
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
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const items = await prisma.subscriptionItem.findMany({ where: { clientId: clientId || { in: await scopedClientIds(req) } } });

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
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const notifs = await prisma.operationalNotification.findMany({
    where: { clientId: clientId || { in: await scopedClientIds(req) } },
    orderBy: { createdAt: "desc" },
  });
  const unreadCount = notifs.filter((n) => !n.isRead).length;

  res.json({
    notifications: notifs,
    unreadCount,
  });
}

export async function markNotificationRead(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const id = String(req.params.id);
  const existing = await prisma.operationalNotification.findUnique({ where: { id } });

  if (!existing || await outOfScope(req, existing.clientId)) {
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
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  if (!clientId) {
    res.status(400).json({ error: "Informe o cliente (?clientId=...)" });
    return;
  }
  const row = await prisma.crmSettings.findUnique({ where: { clientId } });
  // URLs antigas (?clientId=, sem segredo) não são mais devolvidas: a tela usa /api/crm/webhooks.
  res.json({ settings: { ...(row ?? defaultCrmSettings(clientId)), webhookEndpoints: { kiwify: "", hotmart: "", eduzz: "" } } });
}

export async function updateCrmSettings(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "alterar as configurações do CRM")) return;
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req, typeof req.body?.clientId === "string" ? req.body.clientId : "");
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  if (!clientId) {
    res.status(400).json({ error: "Informe o cliente" });
    return;
  }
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

async function webhookConfigFor(req: Request, clientId: string, regenerate: boolean) {
  const client = await prisma.client.findFirst({
    where: { AND: [{ id: clientId }, clientWhere(req)] },
    select: { id: true, salesWebhookSecret: true, kiwifyWebhookToken: true, hotmartHottok: true, eduzzWebhookKey: true },
  });
  if (!client) return null;
  let secret = client.salesWebhookSecret;
  if (!secret || regenerate) {
    secret = generateWebhookSecret();
    await prisma.client.update({ where: { id: clientId }, data: { salesWebhookSecret: secret, updatedAt: new Date() } });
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
  if (denyNotFullAccess(req, res, "ver a configuração dos webhooks de venda")) return;
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req);
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const cfg = clientId ? await webhookConfigFor(req, clientId, false) : null;
  if (!cfg) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  audit("webhook.secret.read", { userId: (req.user as any)?.id ?? null, clientId });
  res.json(cfg);
}

/** POST /api/crm/webhooks/regenerate — troca o segredo; as URLs antigas param de funcionar na hora. */
export async function regenerateSalesWebhookSecret(req: Request, res: Response): Promise<void> {
  if (denyNotFullAccess(req, res, "gerar um novo segredo de webhook")) return;
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req, typeof req.body?.clientId === "string" ? req.body.clientId : "");
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const cfg = clientId ? await webhookConfigFor(req, clientId, true) : null;
  if (!cfg) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  audit("webhook.secret.regenerated", { userId: (req.user as any)?.id ?? null, clientId });
  res.json({ success: true, ...cfg });
}

/** PATCH /api/crm/webhooks — grava os tokens oficiais (texto vazio apaga). Nunca devolve o token. */
export async function updateSalesWebhookTokens(req: Request, res: Response): Promise<void> {
  if (denyNotFullAccess(req, res, "cadastrar os tokens dos webhooks de venda")) return;
  if (!requireOrganization(req, res)) return;
  const clientId = getEffectiveClientId(req, typeof req.body?.clientId === "string" ? req.body.clientId : "");
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const exists = clientId ? await prisma.client.findFirst({ where: { AND: [{ id: clientId }, clientWhere(req)] }, select: { id: true } }) : null;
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
  if (Object.keys(data).length > 0) {
    await prisma.client.update({ where: { id: clientId }, data: { ...data, updatedAt: new Date() } });
    audit("webhook.tokens.updated", { userId: (req.user as any)?.id ?? null, clientId, platforms: Object.keys(data) });
  }
  const cfg = await webhookConfigFor(req, clientId, false);
  res.json({ success: true, ...cfg });
}

/** GET /api/crm/privacy-requests?situacao=todos|abertos|vencidos&clientId= — pedidos do titular. Só a agência. */
export async function listPrivacyRequests(req: Request, res: Response): Promise<void> {
  if (!isFullAccess(req)) {
    res.status(403).json({ error: "Só a agência (dono ou administrador) vê os pedidos." });
    return;
  }
  if (!requireOrganization(req, res)) return;
  const situacao = req.query.situacao === undefined ? "todos" : req.query.situacao;
  if (!situacaoValida(situacao)) {
    res.status(400).json({ error: "Situação inválida. Use todos, abertos ou vencidos." });
    return;
  }
  const clientId = typeof req.query.clientId === "string" && req.query.clientId ? req.query.clientId : undefined;
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  const agora = new Date();
  const { organizationId } = orgScope(req);
  const rows = await prisma.privacyRequest.findMany({
    where: { AND: [filtroDaSituacao(situacao, agora), organizationId ? { organizationId } : {}, clientId ? { clientId } : {}] },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
    take: 200,
    include: { client: { select: { name: true } } },
  });
  res.json({
    requests: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      clientId: r.clientId,
      clientName: r.client?.name ?? null,
      requestedAt: r.requestedAt,
      dueAt: r.dueAt,
      status: r.status,
      completedAt: r.completedAt,
      result: r.result,
      subjectRef: r.subjectRef,
      requestedByUserId: r.requestedByUserId,
      vencido: r.status === "aberto" && r.dueAt < agora,
    })),
  });
}
