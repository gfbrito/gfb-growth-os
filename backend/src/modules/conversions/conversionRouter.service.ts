/**
 * GFB Growth OS — Roteador de conversões do WhatsApp (decisão por lead).
 * 1. Com ctwa_clid e WABA configurada → formato Business Messaging (action_source "business_messaging").
 * 2. Com fbc/fbp (ou ctwa_clid sem WABA mas com fbc/fbp) → formato web.
 * 3. Sem identificador → não envia; fica no log de auditoria.
 * 4. Modo simulação → nada vai para a Meta; o log grava SIMULATED (separado de DELIVERED, TRK-9).
 * 5. event_id estável: wa_<leadId>_<ruleId>_<ciclo>.
 *
 * Envio real: o evento vai para a fila única capi_outbox (modules/capi) na mesma transação do log,
 * com token resolvido no envio pelo resolvedor único (Client/ClientPixel; nada de token literal, BUG-1/TRK-4).
 * O log fica PENDING e o worker o atualiza para DELIVERED/ERROR/NOT_SENT; em ERROR/NOT_SENT a trava
 * lead+regra+ciclo é liberada para a conversão poder sair de novo (TRK-6).
 */

import { prisma, toJson } from "../../services/db.js";
import { enqueueCapiEventTx, kickCapiSender } from "../capi/capi.outbox.js";
import { buildUserData } from "../capi/capi.userData.js";
import { normalizePhoneDigits } from "../../utils/phone.js";
import { sha256Hex } from "../capi/capi.userData.js";
import { ConversionRule, ConversionRail, AuditLogStatus, ALLOWED_MESSAGING_EVENTS, ConversionClientRef, ConversionLeadRef } from "./conversion.types.js";

export interface RouteAndDispatchParams {
  client: ConversionClientRef;
  lead: ConversionLeadRef;
  rule: ConversionRule;
  cycle: number;
  amountCents: bigint;
  testEventCode?: string;
}

export interface RouteAndDispatchResult {
  eventId: string;
  rail: ConversionRail;
  /** true = entregue à Meta. Na fila ainda não é entregue: veja `queued`. */
  delivered: boolean;
  /** true = gravado na fila da Meta (envio real) */
  queued: boolean;
  simulated: boolean;
  reason?: string;
  metaPayload?: any;
}

/** Trilho do lead. Pura (testada em conversionRouter.test.ts). */
export function chooseRail(lead: Pick<ConversionLeadRef, "ctwaClid" | "fbc" | "fbp" | "clickTrackingCode">, client: Pick<ConversionClientRef, "wabaAccountId" | "wabaDatasetId">): ConversionRail {
  const hasWaba = Boolean(client.wabaAccountId && client.wabaDatasetId);
  if (lead.ctwaClid && hasWaba) return "BUSINESS_MESSAGING";
  if (lead.fbc || lead.fbp || lead.clickTrackingCode) return "WEB_REUSED";
  if (lead.ctwaClid) return "BUSINESS_MESSAGING"; // sem WABA: vira NOT_SENT com motivo
  return "UNTRACKED";
}

export class ConversionRouterService {
  public generateEventId(leadId: string, ruleId: string, cycle: number): string {
    return `wa_${leadId}_${ruleId}_${cycle}`;
  }

  /** Monta o evento (sem nome/id/hora, que a fila completa). */
  private buildEvent(rail: ConversionRail, client: ConversionClientRef, lead: ConversionLeadRef, rule: ConversionRule, amountCents: bigint): Record<string, unknown> {
    const custom_data = { currency: "BRL", value: Number(amountCents) / 100, content_name: rule.name };
    if (rail === "BUSINESS_MESSAGING") {
      const ph = normalizePhoneDigits(lead.phone);
      const em = (lead.email || "").trim().toLowerCase();
      return {
        action_source: "business_messaging",
        messaging_channel: "whatsapp",
        user_data: {
          ctwa_clid: lead.ctwaClid,
          whatsapp_business_account_id: client.wabaAccountId,
          ...(ph ? { ph: [sha256Hex(ph)] } : {}),
          ...(em ? { em: [sha256Hex(em)] } : {}),
        },
        custom_data,
      };
    }
    return {
      action_source: "website",
      user_data: buildUserData({ email: lead.email, phone: lead.phone, name: lead.name, fbp: lead.fbp, fbc: lead.fbc }),
      custom_data,
    };
  }

  public async routeAndDispatch(params: RouteAndDispatchParams): Promise<RouteAndDispatchResult> {
    const { client, lead, rule, cycle, amountCents } = params;
    const eventId = this.generateEventId(lead.id, rule.id, cycle);

    if (!ALLOWED_MESSAGING_EVENTS.includes(rule.metaEvent as any)) {
      const reason = `Evento '${rule.metaEvent}' não é suportado pelo formato Meta Business Messaging`;
      await this.recordAuditLog({ client, lead, rule, eventId, amountCents, rail: "UNTRACKED", status: "NOT_SENT", reason, simulated: client.simulationMode });
      return { eventId, rail: "UNTRACKED", delivered: false, queued: false, simulated: false, reason };
    }

    const rail = chooseRail(lead, client);
    if (rail === "UNTRACKED") {
      const reason = "Sem identificador (ausência de ctwa_clid e de cookies fbc/fbp)";
      await this.recordAuditLog({ client, lead, rule, eventId, amountCents, rail, status: "NOT_SENT", reason, simulated: client.simulationMode });
      return { eventId, rail, delivered: false, queued: false, simulated: false, reason };
    }
    if (rail === "BUSINESS_MESSAGING" && !(client.wabaAccountId && client.wabaDatasetId)) {
      const reason = "Trilho não configurado: WhatsApp Business Account ID ou Dataset não configurados no cliente";
      await this.recordAuditLog({ client, lead, rule, eventId, amountCents, rail, status: "NOT_SENT", reason, simulated: client.simulationMode });
      return { eventId, rail, delivered: false, queued: false, simulated: false, reason };
    }

    const event = this.buildEvent(rail, client, lead, rule, amountCents);

    if (client.simulationMode) {
      await this.recordAuditLog({
        client, lead, rule, eventId, amountCents, rail,
        status: "SIMULATED",
        reason: "Modo simulação: evento montado, nada foi enviado à Meta",
        metaResponse: { simulation: true, payload: event },
        simulated: true,
      });
      return { eventId, rail, delivered: false, queued: false, simulated: true, metaPayload: event, reason: "SIMULATED" };
    }

    // Envio real pela fila única (log PENDING + linha da fila na mesma transação)
    const auditId = newAuditId();
    await prisma.$transaction(async (tx) => {
      await tx.conversionAuditLog.create({ data: auditData({ id: auditId, client, lead, rule, eventId, amountCents, rail, status: "PENDING", reason: "Na fila de envio à Meta", simulated: false }) });
      await enqueueCapiEventTx(tx, {
        clientId: client.id,
        kind: rail === "BUSINESS_MESSAGING" ? "waba" : "web",
        source: "CONVERSION",
        sourceId: auditId,
        eventId,
        eventName: rule.metaEvent,
        eventTime: new Date(),
        event,
      });
    });
    kickCapiSender(client.id);
    return { eventId, rail, delivered: false, queued: true, simulated: false, metaPayload: event };
  }

  private async recordAuditLog(log: AuditInput): Promise<void> {
    await prisma.conversionAuditLog.create({ data: auditData({ id: newAuditId(), ...log }) });
  }
}

interface AuditInput {
  client: ConversionClientRef;
  lead: ConversionLeadRef;
  rule: ConversionRule;
  eventId: string;
  amountCents: bigint;
  rail: ConversionRail;
  status: AuditLogStatus;
  reason?: string;
  metaResponse?: any;
  simulated: boolean;
}

function newAuditId(): string {
  return `audit_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
}

function auditData(log: AuditInput & { id: string }) {
  return {
    id: log.id,
    clientId: log.client.id,
    leadId: log.lead.id,
    leadName: log.lead.name,
    ruleId: log.rule.id,
    ruleName: log.rule.name,
    timestamp: new Date().toISOString(),
    event: log.rule.metaEvent,
    amountCents: log.amountCents,
    rail: log.rail,
    status: log.status,
    reason: log.reason ?? null,
    metaResponse: log.metaResponse === undefined || log.metaResponse === null ? undefined : toJson(log.metaResponse),
    eventId: log.eventId,
    simulated: log.simulated,
  };
}

export const conversionRouterService = new ConversionRouterService();
