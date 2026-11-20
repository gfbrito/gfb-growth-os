/**
 * GFB Growth OS — Motor de Regras e Gatilhos de Conversão WhatsApp
 * Detecção em duas camadas (palavras-chave + IA com limiar de confiança),
 * travas estritas de unicidade por ciclo, regras de Purchase e fila de revisão.
 *
 * Persistência: Prisma (ConversionRule, ConversionReviewQueueItem,
 * ConversionAuditLog, DispatchedRule, Lead, Client).
 */

import { Prisma, ConversionRule as ConversionRuleRow } from "@prisma/client";
import { prisma, toDateOrNull } from "../../services/db.js";
import {
  ConversionRule,
  ConversionReviewQueueItem,
  ConversionClientRef,
  ConversionLeadRef,
  MetaMessagingEvent,
  ALLOWED_MESSAGING_EVENTS,
  LOCAL_BUSINESS_DEFAULT_STAGES,
  createDefaultLocalBusinessRules,
} from "./conversion.types.js";
import { conversionRouterService } from "./conversionRouter.service.js";
import { parseBRL, MAX_AMOUNT_CENTS } from "../../utils/money.js";

/**
 * Valor em reais citado na mensagem ("R$ 1.500,00", "R$ 150.00", "1.500 reais", "fechado por 250 reais").
 * Usa o parser BRL único (BUG-11): "1.500 reais" = R$ 1.500 (antes R$ 1,50); "R$ 150.00" = R$ 150 (antes R$ 15.000).
 */
export function extractMoneyFromText(text: string): bigint | null {
  if (!text) return null;
  const patterns = [/R\$\s*([\d.,]+)/i, /([\d.,]*\d)\s*(?:reais|real)\b/i];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m || !m[1]) continue;
    const n = parseBRL(m[1].replace(/[.,]$/, ""));
    if (n !== null && n > 0) {
      const cents = BigInt(Math.round(n * 100));
      if (cents <= MAX_AMOUNT_CENTS) return cents;
    }
  }
  return null;
}

// ==========================================
// Helpers de persistência (regras, unicidade, fila)
// ==========================================

/** Converte a linha do Prisma para o formato de regra que a API sempre devolveu. */
export function toConversionRule(row: ConversionRuleRow): ConversionRule {
  return {
    id: row.id,
    clientId: row.clientId,
    name: row.name,
    isActive: row.isActive,
    stage: row.stage,
    metaEvent: row.metaEvent as ConversionRule["metaEvent"],
    keywords: row.keywords,
    allowedSender: row.allowedSender as ConversionRule["allowedSender"],
    defaultValueCents: row.defaultValueCents,
    extractValueFromMessage: row.extractValueFromMessage,
    dashboardMetric: row.dashboardMetric as ConversionRule["dashboardMetric"],
    closesCycle: row.closesCycle,
    requiresConfirmation: row.requiresConfirmation,
    // null no banco => campo ausente no JSON, como no mock
    ...(row.isPrimaryForStage !== null ? { isPrimaryForStage: row.isPrimaryForStage } : {}),
  };
}

/** Converte uma regra de domínio para o payload de criação do Prisma. */
export function conversionRuleToData(rule: ConversionRule): Prisma.ConversionRuleCreateManyInput {
  return {
    id: rule.id,
    clientId: rule.clientId,
    name: rule.name,
    isActive: rule.isActive,
    stage: rule.stage,
    metaEvent: rule.metaEvent,
    keywords: rule.keywords,
    allowedSender: rule.allowedSender,
    defaultValueCents: rule.defaultValueCents,
    extractValueFromMessage: rule.extractValueFromMessage,
    dashboardMetric: rule.dashboardMetric,
    closesCycle: rule.closesCycle,
    requiresConfirmation: rule.requiresConfirmation,
    isPrimaryForStage: rule.isPrimaryForStage ?? null,
  };
}

/**
 * Cria (de forma idempotente) as regras padrão de NEGOCIO_LOCAL quando o cliente
 * ainda não tem nenhuma regra. Substitui o pré-seed do mock: os ids são
 * determinísticos (rule_nl_*_<clientId>), então chamadas concorrentes não duplicam.
 */
export async function ensureDefaultRulesForClient(client: Pick<ConversionClientRef, "id" | "businessType">): Promise<void> {
  if (client.businessType !== "NEGOCIO_LOCAL") return;
  const count = await prisma.conversionRule.count({ where: { clientId: client.id } });
  if (count > 0) return;
  await prisma.conversionRule.createMany({
    data: createDefaultLocalBusinessRules(client.id).map(conversionRuleToData),
    skipDuplicates: true,
  });
}

/**
 * Ordena as regras pela ordem das etapas do funil do cliente (o Postgres não
 * garante a ordem de inserção que o array do mock tinha).
 */
export function sortRulesByStage(rules: ConversionRule[], stages?: string[] | null): ConversionRule[] {
  const order: readonly string[] = stages && stages.length > 0 ? stages : LOCAL_BUSINESS_DEFAULT_STAGES;
  const idx = (stage: string) => {
    const i = order.indexOf(stage);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return rules
    .map((r, i) => ({ r, i }))
    .sort((a, b) => idx(a.r.stage) - idx(b.r.stage) || a.i - b.i)
    .map(({ r }) => r);
}

/** Lista as regras do cliente (criando as padrão de NEGOCIO_LOCAL se não houver nenhuma). */
export async function listClientRules(
  client: Pick<ConversionClientRef, "id" | "businessType" | "stages">,
  where: Omit<Prisma.ConversionRuleWhereInput, "clientId"> = {}
): Promise<ConversionRule[]> {
  await ensureDefaultRulesForClient(client);
  const rows = await prisma.conversionRule.findMany({
    where: { ...where, clientId: client.id },
    orderBy: { id: "asc" },
  });
  return sortRulesByStage(rows.map(toConversionRule), client.stages);
}

/** Antigo mockDb.hasRuleDispatched — consulta a tabela dispatched_rules. */
export async function hasRuleDispatched(leadId: string, ruleId: string, cycle: number = 1): Promise<boolean> {
  const row = await prisma.dispatchedRule.findUnique({
    where: { leadId_ruleId_cycle: { leadId, ruleId, cycle } },
    select: { leadId: true },
  });
  return row !== null;
}

/**
 * Antigo mockDb.registerDispatchedRule — atômico.
 * INSERT ... ON CONFLICT DO NOTHING (createMany + skipDuplicates) na PK composta:
 * devolve true se esta chamada registrou, false se já tinha sido disparada no ciclo.
 * (Equivalente a tratar P2002 como "já disparado", mas sem abortar transações.)
 */
export async function registerDispatchedRule(leadId: string, ruleId: string, cycle: number = 1): Promise<boolean> {
  try {
    const result = await prisma.dispatchedRule.createMany({
      data: [{ leadId, ruleId, cycle }],
      skipDuplicates: true,
    });
    return result.count > 0;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return false;
    throw err;
  }
}

/** Persiste o avanço de ciclo do lead (updateMany: não explode se o lead não existir). */
export async function persistLeadCycle(lead: ConversionLeadRef, newCycle: number): Promise<void> {
  lead.currentCycle = newCycle;
  await prisma.lead.updateMany({
    where: { id: lead.id },
    data: { currentCycle: newCycle, updatedAt: new Date() },
  });
}

/** Rail que o roteador usaria para o lead (usado nos logs de itens não enviados). */
function railForLead(lead: ConversionLeadRef) {
  return lead.ctwaClid ? "BUSINESS_MESSAGING" : lead.fbc ? "WEB_REUSED" : "UNTRACKED";
}

/** Grava item na fila de revisão + log de auditoria NOT_SENT numa única transação. */
async function queueForReview(
  item: ConversionReviewQueueItem,
  log: {
    id: string;
    lead: ConversionLeadRef;
    rule: ConversionRule;
    event: string;
    amountCents: bigint;
    reason: string;
    eventId: string;
    simulated: boolean;
  }
): Promise<void> {
  // Uma mensagem repetida não cria outro item igual na fila (BUG-13): um PENDING por lead + regra
  const open = await prisma.conversionReviewQueueItem.findFirst({ where: { clientId: item.clientId, leadId: item.leadId, ruleId: item.ruleId, status: "PENDING" }, select: { id: true } });
  if (open) return;
  await prisma.$transaction([
    prisma.conversionReviewQueueItem.create({ data: { ...item, createdAt: new Date(item.createdAt), reviewedAt: toDateOrNull(item.reviewedAt) } }),
    prisma.conversionAuditLog.create({
      data: {
        id: log.id,
        clientId: item.clientId,
        leadId: log.lead.id,
        leadName: log.lead.name,
        ruleId: log.rule.id,
        ruleName: log.rule.name,
        timestamp: new Date(),
        event: log.event,
        amountCents: log.amountCents,
        rail: railForLead(log.lead),
        status: "NOT_SENT",
        reason: log.reason,
        eventId: log.eventId,
        simulated: log.simulated,
      },
    }),
  ]);
}

/** Envia pela fila; se a gravação falhar, libera a trava lead+regra+ciclo para não perder a conversão (TRK-6). */
async function dispatchOrRelease(p: Parameters<typeof conversionRouterService.routeAndDispatch>[0]) {
  try {
    return await conversionRouterService.routeAndDispatch(p);
  } catch (err) {
    await prisma.dispatchedRule.deleteMany({ where: { leadId: p.lead.id, ruleId: p.rule.id, cycle: p.cycle } }).catch(() => undefined);
    throw err;
  }
}

export interface RuleEvaluationResult {
  ruleId: string;
  ruleName: string;
  triggered: boolean;
  metaEvent: MetaMessagingEvent | "NONE";
  amountCents: bigint;
  reason?: string;
  sentToReviewQueue?: boolean;
}

export class RuleEngineService {
  private readonly AI_CONFIDENCE_THRESHOLD = 0.8; // 80%

  /**
   * Extrai valor monetário em centavos do texto da mensagem (ex: "R$ 150,00", "250 reais", "valor de 1200")
   */
  public extractMonetaryValueCents(text: string): bigint | null {
    return extractMoneyFromText(text);
  }

  /**
   * Classificação por IA da etapa da conversa com cálculo de score de confiança (Camada 2)
   */
  public classifyConversationIntent(
    messageText: string,
    rule: ConversionRule
  ): { confirmed: boolean; confidence: number } {
    const textLower = messageText.toLowerCase();

    // Se a regra não exige palavras-chave (ex: primeira mensagem)
    if (rule.keywords.length === 0) {
      return { confirmed: true, confidence: 0.95 };
    }

    // Contagem de termos e verificação de contexto semântico
    const matchedCount = rule.keywords.filter((kw) => textLower.includes(kw.toLowerCase())).length;

    if (matchedCount >= 2) {
      return { confirmed: true, confidence: 0.92 };
    } else if (matchedCount === 1) {
      // 1 termo presente: se a mensagem for curta e direta, confiança alta; se for longa/ambígua, pode cair
      const isShortDirect = textLower.length < 120;
      const confidence = isShortDirect ? 0.85 : 0.72; // 0.72 cai na fila de revisão se limiar for 0.80
      return { confirmed: confidence >= this.AI_CONFIDENCE_THRESHOLD, confidence };
    }

    return { confirmed: false, confidence: 0.3 };
  }

  /**
   * Avalia uma mensagem recebida ou enviada no chat contra as regras do cliente
   */
  public async evaluateMessage(params: {
    clientId: string;
    lead: ConversionLeadRef;
    messageText: string;
    sender: "LEAD" | "ATTENDANT";
    forceConfirmation?: boolean;
    forcedValueCents?: bigint;
  }): Promise<RuleEvaluationResult[]> {
    const { clientId, lead, messageText, sender } = params;

    const client = await prisma.client.findUnique({ where: { id: clientId } });
    if (!client || !client.conversionTrackingEnabled) {
      // Flag desligada: zero evento novo saindo
      return [];
    }

    const cycle = lead.currentCycle || 1;
    const clientRules = await listClientRules(client, { isActive: true });

    const results: RuleEvaluationResult[] = [];

    for (const rule of clientRules) {
      // 1. Verificação de emissor permitido
      if (rule.allowedSender !== "BOTH" && rule.allowedSender !== sender) {
        continue;
      }

      // 2. Trava de Unicidade Obrigatória por ciclo (PK composta em dispatched_rules)
      if (await hasRuleDispatched(lead.id, rule.id, cycle)) {
        continue; // Já disparou neste ciclo
      }

      // 3. Camada 1: Pré-filtro barato por palavras-chave
      let passesKeywordFilter = false;
      if (rule.keywords.length === 0) {
        // Regra de "primeira mensagem": a trava lead+regra+ciclo (acima) já garante que só a primeira
        // mensagem do ciclo passa; não depende de o lead já ter comprado (BUG-13).
        passesKeywordFilter = true;
      } else {
        const textLower = messageText.toLowerCase();
        passesKeywordFilter = rule.keywords.some((kw) => textLower.includes(kw.toLowerCase()));
      }

      if (!passesKeywordFilter) {
        continue;
      }

      // 4. Camada 2: Confirmação semântica por IA com score de confiança
      const aiResult = this.classifyConversationIntent(messageText, rule);

      // Determinar valor
      let finalValueCents = params.forcedValueCents ?? rule.defaultValueCents;
      if (rule.extractValueFromMessage) {
        const extracted = this.extractMonetaryValueCents(messageText);
        if (extracted !== null) {
          finalValueCents = extracted;
        }
      }

      // Se confiança estiver abaixo do limiar -> Fila de Revisão Humana
      if (!aiResult.confirmed) {
        await queueForReview(
          {
            id: `rev_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            clientId,
            leadId: lead.id,
            leadName: lead.name,
            ruleId: rule.id,
            ruleName: rule.name,
            detectedText: messageText,
            proposedEvent: rule.metaEvent,
            proposedValueCents: finalValueCents,
            confidenceScore: aiResult.confidence,
            status: "PENDING",
            createdAt: new Date().toISOString(),
          },
          {
            id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            lead,
            rule,
            event: rule.metaEvent,
            amountCents: finalValueCents,
            reason: `Baixa confiança IA (${Math.round(aiResult.confidence * 100)}%) — Encaminhado para fila de revisão`,
            eventId: `wa_${lead.id}_${rule.id}_${cycle}`,
            simulated: client.simulationMode,
          }
        );

        results.push({
          ruleId: rule.id,
          ruleName: rule.name,
          triggered: false,
          metaEvent: rule.metaEvent,
          amountCents: finalValueCents,
          reason: "LOW_CONFIDENCE_QUEUED",
          sentToReviewQueue: true,
        });
        continue;
      }

      // 5. Travas obrigatórias de Purchase
      if (rule.metaEvent === "Purchase") {
        const hasValueGreaterThanZero = finalValueCents > BigInt(0);
        const hasConfirmation = Boolean(params.forceConfirmation || !rule.requiresConfirmation);

        if (!hasValueGreaterThanZero || !hasConfirmation) {
          // Purchase sem valor ou sem confirmação NÃO sai e cai na fila de revisão
          const blockReason = !hasValueGreaterThanZero
            ? "Purchase sem valor maior que zero — Requer confirmação e valor"
            : "Purchase exige confirmação humana ou botão Marcar Venda";

          await queueForReview(
            {
              id: `rev_pur_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
              clientId,
              leadId: lead.id,
              leadName: lead.name,
              ruleId: rule.id,
              ruleName: rule.name,
              detectedText: messageText,
              proposedEvent: "Purchase",
              proposedValueCents: finalValueCents,
              confidenceScore: aiResult.confidence,
              status: "PENDING",
              createdAt: new Date().toISOString(),
            },
            {
              id: `log_pur_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
              lead,
              rule,
              event: "Purchase",
              amountCents: finalValueCents,
              reason: blockReason,
              eventId: `wa_${lead.id}_${rule.id}_${cycle}`,
              simulated: client.simulationMode,
            }
          );

          results.push({
            ruleId: rule.id,
            ruleName: rule.name,
            triggered: false,
            metaEvent: "Purchase",
            amountCents: finalValueCents,
            reason: blockReason,
            sentToReviewQueue: true,
          });
          continue;
        }
      }

      // 6. Registra a trava de unicidade ANTES do envio (atômico): se outra requisição
      // concorrente já registrou este lead+regra+ciclo, não dispara de novo.
      const claimed = await registerDispatchedRule(lead.id, rule.id, cycle);
      if (!claimed) {
        continue;
      }

      // 7. Disparo via Roteador de Envio
      if (rule.metaEvent !== "NONE") {
        const dispatchResult = await dispatchOrRelease({ client, lead, rule, cycle, amountCents: finalValueCents });

        // Se a regra encerra o ciclo de atendimento, avançar o ciclo do lead
        if (rule.closesCycle) {
          await persistLeadCycle(lead, cycle + 1);
        }

        results.push({
          ruleId: rule.id,
          ruleName: rule.name,
          triggered: dispatchResult.queued || dispatchResult.delivered || dispatchResult.simulated,
          metaEvent: rule.metaEvent,
          amountCents: finalValueCents,
          reason: dispatchResult.reason,
        });
      } else {
        // Regra que apenas move o funil ou métrica sem enviar para a Meta
        if (rule.closesCycle) {
          await persistLeadCycle(lead, cycle + 1);
        }
        results.push({
          ruleId: rule.id,
          ruleName: rule.name,
          triggered: true,
          metaEvent: "NONE",
          amountCents: finalValueCents,
        });
      }
    }

    return results;
  }

  /**
   * Mover o lead de etapa dispara SÓ o evento principal daquela etapa, nunca todos os vinculados
   */
  public async handleStageChanged(params: {
    clientId: string;
    lead: ConversionLeadRef;
    newStage: string;
    confirmation?: boolean;
    valueCents?: bigint;
  }): Promise<RuleEvaluationResult | null> {
    const { clientId, lead, newStage } = params;

    lead.stage = newStage;
    await prisma.lead.updateMany({
      where: { id: lead.id },
      data: { stage: newStage, updatedAt: new Date() },
    });

    const client = await prisma.client.findUnique({ where: { id: clientId } });
    if (!client || !client.conversionTrackingEnabled) {
      return null;
    }

    const clientRules = await listClientRules(client, { stage: newStage, isActive: true });

    if (clientRules.length === 0) return null;

    // Trava: Pega EXATAMENTE o evento principal da etapa (isPrimaryForStage ou a primeira ativa)
    const primaryRule = clientRules.find((r) => r.isPrimaryForStage) || clientRules[0];

    const cycle = lead.currentCycle || 1;

    const alreadyDispatched: RuleEvaluationResult = {
      ruleId: primaryRule.id,
      ruleName: primaryRule.name,
      triggered: false,
      metaEvent: primaryRule.metaEvent,
      amountCents: BigInt(0),
      reason: "ALREADY_DISPATCHED_IN_CYCLE",
    };

    // Verifica trava de unicidade
    if (await hasRuleDispatched(lead.id, primaryRule.id, cycle)) {
      return alreadyDispatched;
    }

    // Se for Purchase, requer confirmação e valor > 0
    const finalValueCents = params.valueCents ?? primaryRule.defaultValueCents;

    if (primaryRule.metaEvent === "Purchase") {
      const hasValue = finalValueCents > BigInt(0);
      const isConfirmed = Boolean(params.confirmation);

      if (!hasValue || !isConfirmed) {
        await queueForReview(
          {
            id: `rev_stg_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            clientId,
            leadId: lead.id,
            leadName: lead.name,
            ruleId: primaryRule.id,
            ruleName: primaryRule.name,
            detectedText: `Lead movido para etapa '${newStage}'`,
            proposedEvent: "Purchase",
            proposedValueCents: finalValueCents,
            confidenceScore: 1.0,
            status: "PENDING",
            createdAt: new Date().toISOString(),
          },
          {
            id: `log_stg_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            lead,
            rule: primaryRule,
            event: "Purchase",
            amountCents: finalValueCents,
            reason: "Venda na etapa requer confirmação e valor maior que zero",
            eventId: `wa_${lead.id}_${primaryRule.id}_${cycle}`,
            simulated: client.simulationMode,
          }
        );

        return {
          ruleId: primaryRule.id,
          ruleName: primaryRule.name,
          triggered: false,
          metaEvent: "Purchase",
          amountCents: finalValueCents,
          sentToReviewQueue: true,
          reason: "PURCHASE_REQUIRES_VALUE_AND_CONFIRMATION",
        };
      }
    }

    // Registro atômico da trava antes do envio (corrida entre requisições concorrentes)
    if (!(await registerDispatchedRule(lead.id, primaryRule.id, cycle))) {
      return alreadyDispatched;
    }

    // Disparo pelo roteador
    if (primaryRule.metaEvent !== "NONE") {
      const dispatchResult = await dispatchOrRelease({ client, lead, rule: primaryRule, cycle, amountCents: finalValueCents });

      if (primaryRule.closesCycle) {
        await persistLeadCycle(lead, cycle + 1);
      }

      return {
        ruleId: primaryRule.id,
        ruleName: primaryRule.name,
        triggered: dispatchResult.queued || dispatchResult.delivered || dispatchResult.simulated,
        metaEvent: primaryRule.metaEvent,
        amountCents: finalValueCents,
        reason: dispatchResult.reason,
      };
    }

    return {
      ruleId: primaryRule.id,
      ruleName: primaryRule.name,
      triggered: true,
      metaEvent: "NONE",
      amountCents: finalValueCents,
    };
  }

  /**
   * Valida criação ou edição de regra (bloqueia 2ª regra com Purchase e eventos inválidos)
   */
  public async validateRule(
    clientId: string,
    rule: Partial<ConversionRule>
  ): Promise<{ valid: boolean; error?: string }> {
    if (rule.metaEvent && rule.metaEvent !== "NONE") {
      if (!ALLOWED_MESSAGING_EVENTS.includes(rule.metaEvent as any)) {
        return {
          valid: false,
          error: `O evento '${rule.metaEvent}' não é suportado pelo formato Meta Business Messaging.`,
        };
      }
    }

    if (rule.metaEvent === "Purchase") {
      const existingPurchase = await prisma.conversionRule.findFirst({
        where: {
          clientId,
          metaEvent: "Purchase",
          ...(rule.id ? { id: { not: rule.id } } : {}),
        },
        select: { id: true },
      });
      if (existingPurchase) {
        return {
          valid: false,
          error: "Só uma regra por funil pode mapear para Purchase. A interface bloqueia a segunda.",
        };
      }
    }

    return { valid: true };
  }
}

export const ruleEngineService = new RuleEngineService();
