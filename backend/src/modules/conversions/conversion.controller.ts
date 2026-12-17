import { scopedClient, scopedClientIds } from "../../middlewares/orgScope.js";
/**
 * GFB Growth OS — Controller de Conversões de WhatsApp & Negócios Locais
 * Gerencia regras, fila de revisão humana, log de auditoria, captura de cliques e webhook de chat.
 */

import { logger } from "../../utils/logger.js";
import { Request, Response } from "express";
import { prisma, nowIso } from "../../services/db.js";
import {
  ruleEngineService,
  listClientRules,
  ensureDefaultRulesForClient,
  toConversionRule,
  conversionRuleToData,
  registerDispatchedRule,
  persistLeadCycle,
} from "./ruleEngine.service.js";
import { leadOriginCaptureService, websiteClickTrackerService } from "./whatsappAdapter.service.js";
import { conversionRouterService } from "./conversionRouter.service.js";
import { ConversionRule, LOCAL_BUSINESS_DEFAULT_STAGES } from "./conversion.types.js";
import { isScopedUser } from "../../middlewares/access.js";
import { identityService } from "../../services/identityService.js";
import { gravarProvaLeadTx, provaDaConversaDoContato } from "../crm/permissaoWhatsapp.js";
import { normalizePhoneE164 } from "../../utils/phone.js";
import { registrarSaidaWhatsapp, suppressionRevokeEnabled } from "../whatsapp/optout.js";
import { tratarMensagemLegado } from "../whatsapp/optoutLegado.js";
import { centsToBigInt } from "../../utils/money.js";
import { recordSaleTx } from "../crm/sales.service.js";
import { resolveMetaTarget, describeMetaTargets } from "../capi/metaTarget.js";

/**
 * Cliente da operação. Usuário restrito (cliente ou GESTOR) fica sempre preso ao
 * cliente-alvo escolhido pelo middleware de acesso — nunca cai no cliente padrão.
 */
function effectiveClientId(req: Request, requested: unknown): string {
  if (isScopedUser(req.user)) return req.user?.clientId || "__none__";
  return (typeof requested === "string" && requested) || req.user?.clientId || "__none__";
}

/**
 * Rotas públicas (clique no site / webhook de mensagem): o cliente precisa vir no
 * pedido e existir. Não há mais cliente padrão — antes, sem clientId, tudo caía
 * em "cli_sorriso_local". Usuário logado restrito só usa clientes permitidos.
 */
async function resolvePublicClientId(req: Request, requested: unknown): Promise<string | null> {
  if (typeof requested !== "string" || !requested || requested.length > 100) return null;
  if (req.user && !(await scopedClient(req, requested))) return null;
  const client = await prisma.client.findUnique({ where: { id: requested }, select: { id: true, isActive: true } });
  return client && client.isActive !== false ? client.id : null;
}

/** Registro de outro cliente vira "não encontrado" para usuário restrito. */
async function outOfScope(req: Request, recordClientId: string | null | undefined): Promise<boolean> {
  return !recordClientId || !(await scopedClient(req, recordClientId)) || (isScopedUser(req.user) && recordClientId !== req.user?.clientId);
}

/** Funil padrão devolvido quando o cliente ainda não tem etapas próprias. */
const DEFAULT_STAGES = [...LOCAL_BUSINESS_DEFAULT_STAGES];

// ==========================================
// 1. REGRAS DE CONVERSÃO (CRUD)
// ==========================================

export async function listConversionRules(req: Request, res: Response): Promise<void> {
  const clientId = effectiveClientId(req, req.query.clientId);
  if (await outOfScope(req, clientId)) { res.status(404).json({ error: "Cliente não encontrado" }); return; }
  const client = await prisma.client.findUnique({ where: { id: clientId } });

  if (!client) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }

  // Cria lazily as regras padrão de NEGOCIO_LOCAL se o cliente ainda não tiver nenhuma
  const rules = await listClientRules(client);
  res.json({
    rules,
    client: {
      id: client.id,
      name: client.name,
      businessType: client.businessType,
      conversionTrackingEnabled: client.conversionTrackingEnabled,
      simulationMode: client.simulationMode,
      wabaAccountId: client.wabaAccountId,
      wabaDatasetId: client.wabaDatasetId,
      stages: client.stages && client.stages.length > 0 ? client.stages : DEFAULT_STAGES,
      // Alvo da Meta resolvido (sem token): mostra por que o modo real está ou não liberado (SA-6)
      metaTargets: await describeMetaTargets(client.id),
    },
  });
}

export async function createConversionRule(req: Request, res: Response): Promise<void> {
  const userGrowthRole = (req.user as any)?.growthRole;

  // CLIENT_ATTENDANT não edita regras
  if (userGrowthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Atendentes não possuem permissão para criar regras de conversão." });
    return;
  }

  const clientId = effectiveClientId(req, req.body.clientId);
  if (await outOfScope(req, clientId)) { res.status(404).json({ error: "Cliente não encontrado" }); return; }
  const {
    name,
    stage,
    metaEvent,
    keywords = [],
    allowedSender = "BOTH",
    defaultValueCents = 0,
    extractValueFromMessage = false,
    dashboardMetric = "NONE",
    closesCycle = false,
    requiresConfirmation = false,
    isPrimaryForStage = false,
  } = req.body;

  if (!name || !stage || !metaEvent) {
    res.status(400).json({ error: "Campos obrigatórios: name, stage, metaEvent" });
    return;
  }

  const validation = await ruleEngineService.validateRule(clientId, { metaEvent });
  if (!validation.valid) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const newRule: ConversionRule = {
    id: `rule_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    clientId,
    name,
    isActive: true,
    stage,
    metaEvent,
    keywords: Array.isArray(keywords) ? keywords : [],
    allowedSender,
    defaultValueCents: BigInt(defaultValueCents),
    extractValueFromMessage: Boolean(extractValueFromMessage),
    dashboardMetric,
    closesCycle: Boolean(closesCycle),
    requiresConfirmation: Boolean(requiresConfirmation),
    isPrimaryForStage: Boolean(isPrimaryForStage),
  };

  await prisma.conversionRule.create({ data: conversionRuleToData(newRule) });
  res.status(201).json({ success: true, rule: newRule });
}

export async function updateConversionRule(req: Request, res: Response): Promise<void> {
  const userGrowthRole = (req.user as any)?.growthRole;
  if (userGrowthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Atendentes não possuem permissão para editar regras." });
    return;
  }

  const id = String(req.params.id);
  const row = await prisma.conversionRule.findUnique({ where: { id } });

  if (!row || await outOfScope(req, row.clientId)) {
    res.status(404).json({ error: "Regra não encontrada" });
    return;
  }
  const rule = toConversionRule(row);

  if (req.body.metaEvent) {
    const validation = await ruleEngineService.validateRule(rule.clientId, { id: rule.id, metaEvent: req.body.metaEvent });
    if (!validation.valid) {
      res.status(400).json({ error: validation.error });
      return;
    }
    rule.metaEvent = req.body.metaEvent;
  }

  if (req.body.name !== undefined) rule.name = req.body.name;
  if (req.body.isActive !== undefined) rule.isActive = req.body.isActive;
  if (req.body.stage !== undefined) rule.stage = req.body.stage;
  if (req.body.keywords !== undefined) rule.keywords = req.body.keywords;
  if (req.body.allowedSender !== undefined) rule.allowedSender = req.body.allowedSender;
  if (req.body.defaultValueCents !== undefined) rule.defaultValueCents = BigInt(req.body.defaultValueCents);
  if (req.body.extractValueFromMessage !== undefined) rule.extractValueFromMessage = req.body.extractValueFromMessage;
  if (req.body.dashboardMetric !== undefined) rule.dashboardMetric = req.body.dashboardMetric;
  if (req.body.closesCycle !== undefined) rule.closesCycle = req.body.closesCycle;
  if (req.body.requiresConfirmation !== undefined) rule.requiresConfirmation = req.body.requiresConfirmation;
  if (req.body.isPrimaryForStage !== undefined) rule.isPrimaryForStage = req.body.isPrimaryForStage;

  const { id: _id, clientId: _clientId, ...data } = conversionRuleToData(rule);
  const updated = await prisma.conversionRule.update({ where: { id }, data });

  res.json({ success: true, rule: toConversionRule(updated) });
}

export async function deleteConversionRule(req: Request, res: Response): Promise<void> {
  const userGrowthRole = (req.user as any)?.growthRole;
  if (userGrowthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Atendentes não possuem permissão para excluir regras." });
    return;
  }

  const id = String(req.params.id);
  const { count } = await prisma.conversionRule.deleteMany({
    where: { id, clientId: { in: (await scopedClientIds(req)).filter((id) => !isScopedUser(req.user) || id === req.user?.clientId) } },
  });
  if (count === 0) {
    res.status(404).json({ error: "Regra não encontrada" });
    return;
  }

  res.json({ success: true, message: "Regra excluída com sucesso" });
}

// ==========================================
// 2. FILA DE REVISÃO HUMANA
// ==========================================

export async function listReviewQueue(req: Request, res: Response): Promise<void> {
  const clientId = effectiveClientId(req, req.query.clientId);
  if (await outOfScope(req, clientId)) { res.status(404).json({ error: "Cliente não encontrado" }); return; }
  const items = await prisma.conversionReviewQueueItem.findMany({
    where: { clientId, status: "PENDING" },
    orderBy: { createdAt: "desc" },
  });
  res.json({ items });
}

export async function approveReviewQueueItem(req: Request, res: Response): Promise<void> {
  const userGrowthRole = (req.user as any)?.growthRole;
  if (userGrowthRole === "CLIENT_ATTENDANT") {
    res.status(403).json({ error: "Atendentes não podem aprovar vendas na fila de revisão." });
    return;
  }

  const id = String(req.params.id);
  const item = await prisma.conversionReviewQueueItem.findUnique({ where: { id } });

  if (!item || item.status !== "PENDING" || await outOfScope(req, item.clientId)) {
    res.status(404).json({ error: "Item não encontrado ou já processado" });
    return;
  }

  const [client, lead, ruleRow] = await Promise.all([
    prisma.client.findUnique({ where: { id: item.clientId } }),
    prisma.lead.findUnique({ where: { id: item.leadId } }),
    prisma.conversionRule.findUnique({ where: { id: item.ruleId } }),
  ]);
  const rule = ruleRow ? toConversionRule(ruleRow) : null;

  if (!client || !lead || !rule) {
    res.status(400).json({ error: "Cliente, Lead ou Regra associada não encontrados" });
    return;
  }

  const confirmedValueCents = req.body.valueCents ? BigInt(req.body.valueCents) : item.proposedValueCents;

  // Trava contra aprovação dupla concorrente: só segue quem conseguir tirar o item de PENDING
  const claimed = await prisma.conversionReviewQueueItem.updateMany({
    where: { id, status: "PENDING" },
    data: {
      status: "APPROVED",
      reviewedAt: new Date(),
      reviewedBy: req.user?.name || "Gestor",
    },
  });
  if (claimed.count === 0) {
    res.status(404).json({ error: "Item não encontrado ou já processado" });
    return;
  }

  // Dispara evento confirmado
  const cycle = lead.currentCycle || 1;
  let dispatchResult;
  try {
    dispatchResult = await conversionRouterService.routeAndDispatch({
      client,
      lead,
      rule,
      cycle,
      amountCents: confirmedValueCents,
    });
  } catch (err) {
    // Falha inesperada (ex: banco): devolve o item à fila, como o mock (que só marcava após o envio)
    await prisma.conversionReviewQueueItem.update({
      where: { id },
      data: { status: "PENDING", reviewedAt: null, reviewedBy: null },
    });
    throw err;
  }

  await registerDispatchedRule(lead.id, rule.id, cycle);
  if (rule.closesCycle) {
    await persistLeadCycle(lead, cycle + 1);
  }

  res.json({
    success: true,
    message: "Item aprovado e conversão despachada!",
    dispatchResult,
  });
}

export async function rejectReviewQueueItem(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  // Atualização condicional (só PENDING): atômica e já valida existência/estado
  const { count } = await prisma.conversionReviewQueueItem.updateMany({
    where: { id, status: "PENDING", clientId: { in: (await scopedClientIds(req)).filter((id) => !isScopedUser(req.user) || id === req.user?.clientId) } },
    data: {
      status: "REJECTED",
      reviewedAt: new Date(),
      reviewedBy: req.user?.name || "Operador",
    },
  });

  if (count === 0) {
    res.status(404).json({ error: "Item não encontrado ou já processado" });
    return;
  }

  res.json({ success: true, message: "Item rejeitado com sucesso" });
}

// ==========================================
// 3. LOG DE AUDITORIA & CONFIGURAÇÕES
// ==========================================

export async function listAuditLogs(req: Request, res: Response): Promise<void> {
  const clientId = effectiveClientId(req, req.query.clientId);
  if (await outOfScope(req, clientId)) { res.status(404).json({ error: "Cliente não encontrado" }); return; }
  const railFilter = req.query.rail as string;

  const logs = await prisma.conversionAuditLog.findMany({
    where: { clientId, ...(railFilter ? { rail: railFilter } : {}) },
    orderBy: { timestamp: "desc" },
  });

  res.json({ logs });
}

export async function updateConversionSettings(req: Request, res: Response): Promise<void> {
  const userGrowthRole = (req.user as any)?.growthRole;
  const { businessType, conversionTrackingEnabled, simulationMode, wabaAccountId, wabaDatasetId } = req.body;
  const clientId = effectiveClientId(req, req.body.clientId);
  if (await outOfScope(req, clientId)) { res.status(404).json({ error: "Cliente não encontrado" }); return; }

  const client = await prisma.client.findUnique({ where: { id: clientId } });
  if (!client) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }

  const data: {
    businessType?: string;
    stages?: string[];
    simulationMode?: boolean;
    conversionTrackingEnabled?: boolean;
    wabaAccountId?: string | null;
    wabaDatasetId?: string | null;
    updatedAt?: string;
  } = {};
  let seedLocalRules = false;

  // Regra de permissão: Mudança de businessType e desligar modo simulação SÓ pela agência (MASTER_AGENCY)
  if (businessType && businessType !== client.businessType) {
    if (userGrowthRole !== "MASTER_AGENCY") {
      res.status(403).json({ error: "Apenas a agência (MASTER_AGENCY) pode alterar o tipo de negócio do cliente." });
      return;
    }
    data.businessType = businessType;

    // Se mudou para NEGOCIO_LOCAL, popula regras e funil padrão se ainda não existirem
    if (businessType === "NEGOCIO_LOCAL") {
      data.stages = [...DEFAULT_STAGES];
      seedLocalRules = true;
    }
  }

  if (simulationMode !== undefined && simulationMode !== client.simulationMode) {
    if (userGrowthRole !== "MASTER_AGENCY") {
      res.status(403).json({ error: "Apenas a agência (MASTER_AGENCY) pode alternar o Modo Simulação." });
      return;
    }
    // Modo real só com alvo da Meta resolvido (pixel ou WABA com token do cliente): BUG-1, DRIFT-12
    if (simulationMode === false) {
      const [web, waba] = await Promise.all([resolveMetaTarget(client.id, "web"), resolveMetaTarget(client.id, "waba")]);
      if (!web.ok && !waba.ok) {
        res.status(409).json({ error: `Não dá para sair do modo simulação: ${web.reason} ${waba.reason}`.trim(), code: "META_TARGET_MISSING" });
        return;
      }
    }
    data.simulationMode = Boolean(simulationMode);
  }

  if (conversionTrackingEnabled !== undefined) data.conversionTrackingEnabled = conversionTrackingEnabled;
  if (wabaAccountId !== undefined) data.wabaAccountId = wabaAccountId;
  if (wabaDatasetId !== undefined) data.wabaDatasetId = wabaDatasetId;

  // Quem mudou o quê (AUTO-7)
  const audits = (["businessType", "simulationMode", "conversionTrackingEnabled", "wabaAccountId", "wabaDatasetId"] as const)
    .filter((f) => data[f] !== undefined && String(data[f]) !== String((client as any)[f]))
    .map((f) => ({ clientId: client.id, userId: req.user?.id ?? null, userName: req.user?.name ?? null, field: f, before: (client as any)[f] === null ? null : String((client as any)[f]), after: data[f] === null ? null : String(data[f]) }));
  if (audits.length) await prisma.conversionConfigAudit.createMany({ data: audits });

  // Todas as validações acontecem antes de qualquer escrita; grava tudo de uma vez
  const updated =
    Object.keys(data).length > 0
      ? await prisma.client.update({ where: { id: client.id }, data: { ...data, updatedAt: new Date() } })
      : client;

  if (seedLocalRules) {
    await ensureDefaultRulesForClient(updated);
  }

  res.json({
    success: true,
    client: {
      id: updated.id,
      name: updated.name,
      businessType: updated.businessType,
      conversionTrackingEnabled: updated.conversionTrackingEnabled,
      simulationMode: updated.simulationMode,
      wabaAccountId: updated.wabaAccountId,
      wabaDatasetId: updated.wabaDatasetId,
    },
  });
}

// ==========================================
// 4. CAPTURA DE CLIQUES NO SITE (REDIRECT)
// ==========================================

export async function createWebsiteTrackingClick(req: Request, res: Response): Promise<void> {
  const clientId = await resolvePublicClientId(req, req.body?.clientId);
  if (!clientId) {
    res.status(req.user ? 404 : 400).json({ error: "clientId inválido ou ausente" });
    return;
  }
  const {
    phoneDestination,
    baseMessage,
    fbp,
    fbc,
    fbclid,
    campaignId,
    adsetId,
    adId,
    utms,
  } = req.body;

  if (typeof phoneDestination !== "string" || !/\d{8,}/.test(phoneDestination.replace(/\D/g, ""))) {
    res.status(400).json({ error: "phoneDestination é obrigatório" });
    return;
  }

  const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0] || req.ip;
  const userAgent = req.headers["user-agent"] || "";

  const result = await websiteClickTrackerService.registerClick({
    clientId,
    phoneDestination,
    baseMessage,
    fbp,
    fbc,
    fbclid,
    campaignId,
    adsetId,
    adId,
    ip,
    userAgent,
    utms,
  });

  res.json({ success: true, ...result });
}

// ==========================================
// 5. INBOUND WHATSAPP MESSAGE WEBHOOK
// ==========================================

export async function handleInboundWhatsAppMessage(req: Request, res: Response): Promise<void> {
  try {
    const clientId = await resolvePublicClientId(req, req.body?.clientId);
    if (!clientId) {
      res.status(req.user ? 404 : 400).json({ error: "clientId inválido ou ausente" });
      return;
    }
    const {
      phone,
      contactName,
      messageText,
      sender = "LEAD",
      rawWebhook,
    } = req.body;

    if (!phone || typeof phone !== "string") {
      res.status(400).json({ error: "Telefone é obrigatório" });
      return;
    }

    if (!normalizePhoneE164(phone)) {
      res.status(400).json({ error: "Telefone inválido" });
      return;
    }

    // 1. Localiza ou cria o lead pelo ponto único (telefone normalizado, lock por contato; SA-3).
    // Sem e-mail inventado: contato do WhatsApp fica com e-mail vazio.
    const lead = await prisma.$transaction(async (tx) => {
      const { lead: l, created } = await identityService.resolveOrCreateLeadTx(tx, {
        clientId,
        name: typeof contactName === "string" && contactName.trim() ? contactName.trim().slice(0, 120) : undefined,
        phone,
        sourceTag: "WhatsApp",
      });
      // 1.21: contato que nasce desta mensagem iniciou a conversa: prova de utility (nunca de marketing).
      // Lead que já existia não ganha prova aqui: não dá para saber quem começou.
      if (created && sender === "LEAD") await gravarProvaLeadTx(tx, { clientId, leadId: l.id }, provaDaConversaDoContato(new Date()));
      return l.currentCycle ? l : tx.lead.update({ where: { id: l.id }, data: { currentCycle: 1 } });
    });

    // Descadastro (1.10a): só a palavra de saída grava; erro vai para o log e não muda a resposta.
    if (sender === "LEAD") {
      try {
        if (suppressionRevokeEnabled()) {
          // 1.10b-1b (D27): com a chave da 1.10b-1 o caminho antigo também pergunta e espera o SIM.
          const r = await tratarMensagemLegado(prisma, { clientId, phone, texto: messageText });
          if (r.acao !== "ignorado") logger.info({ clientId, leadId: lead.id, acao: r.acao, enfileirou: r.enfileirou }, "[inbound-webhook] descadastro do WhatsApp");
        } else {
          await registrarSaidaWhatsapp(prisma, { clientId, phone, texto: messageText });
        }
      } catch (err: any) {
        logger.error(
          { clientId, leadId: lead.id, code: err?.code, semChave: /APP_ENCRYPTION_KEY/.test(String(err?.message)) },
          "[inbound-webhook] descadastro do WhatsApp não gravado"
        );
      }
    }

    // 2. Captura e congela a origem na primeira mensagem (CTWA vs Clique no Site vs Sem Identificador)
    const origin = await leadOriginCaptureService.captureAndLockOrigin(lead, {
      messageText,
      rawWebhook,
    });

    // 3. Avalia o motor de regras
    const evaluationResults = await ruleEngineService.evaluateMessage({
      clientId,
      lead,
      messageText: messageText || "",
      sender: sender as any,
    });

    res.json({
      success: true,
      lead: {
        id: lead.id,
        name: lead.name,
        phone: lead.phone,
        originType: lead.originType,
        ctwaClid: lead.ctwaClid,
        fbc: lead.fbc,
        fbp: lead.fbp,
        currentCycle: lead.currentCycle,
      },
      origin,
      evaluationResults,
    });
  } catch (err: any) {
    res.status(500).json({ error: "Erro ao processar mensagem" });
    logger.error({ err: err?.message }, "[inbound-webhook]");
  }
}

// ==========================================
// 6. BOTÃO "MARCAR VENDA" NO ATENDIMENTO
// ==========================================

/**
 * "Marcar venda" no atendimento: o Order é a fonte única de venda (SA-5). Cria o pedido (soma no LTV
 * pelo mesmo helper das outras vendas) e dispara a regra Purchase do cliente.
 */
export async function markManualSale(req: Request, res: Response): Promise<void> {
  const { leadId } = req.body;
  const clientId = effectiveClientId(req, req.body.clientId);
  if (await outOfScope(req, clientId)) { res.status(404).json({ error: "Cliente não encontrado" }); return; }
  const amountCents = centsToBigInt(req.body.amountCents);

  if (!leadId || amountCents === null || amountCents <= 0n) {
    res.status(400).json({ error: "leadId e amountCents maior que zero são obrigatórios" });
    return;
  }

  const [client, lead] = await Promise.all([
    prisma.client.findUnique({ where: { id: clientId } }),
    prisma.lead.findUnique({ where: { id: String(leadId) } }),
  ]);

  // O lead precisa ser do mesmo cliente (senão a venda/CAPI de um cliente usaria lead de outro)
  if (!client || !lead || lead.clientId !== client.id) {
    res.status(404).json({ error: "Cliente ou Lead não encontrado" });
    return;
  }

  const [purchaseRule] = await listClientRules(client, { metaEvent: "Purchase", isActive: true });
  if (!purchaseRule) {
    res.status(400).json({ error: "Nenhuma regra mapeada para Purchase ativa neste cliente." });
    return;
  }

  const cycle = lead.currentCycle || 1;
  const { order } = await prisma.$transaction((tx) =>
    recordSaleTx(tx, {
      clientId: client.id,
      leadId: lead.id,
      productName: purchaseRule.name,
      amountCents,
      status: "CONFIRMED",
      platform: "WHATSAPP",
      capiStatus: "NOT_SENT",
    })
  );

  // Trava da regra antes do envio (mesma do motor); o envio vai pela fila da Meta
  const claimed = await registerDispatchedRule(lead.id, purchaseRule.id, cycle);
  const dispatchResult = claimed
    ? await conversionRouterService.routeAndDispatch({ client, lead, rule: purchaseRule, cycle, amountCents })
    : { reason: "ALREADY_DISPATCHED_IN_CYCLE" };

  const updatedLead = await prisma.lead.update({
    where: { id: lead.id },
    data: { ...(purchaseRule.closesCycle ? { currentCycle: cycle + 1 } : {}), updatedAt: new Date() },
  });

  res.json({
    success: true,
    message: "Venda marcada com sucesso!",
    orderId: order.id,
    dispatchResult,
    lead: {
      id: updatedLead.id,
      stage: updatedLead.stage,
      totalSpentCents: updatedLead.totalSpentCents,
      currentCycle: updatedLead.currentCycle,
    },
  });
}
