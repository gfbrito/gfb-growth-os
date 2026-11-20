/**
 * Configuração do envio de WhatsApp e freio de emergência.
 *
 * - GET  /api/whatsapp/status?clientId=          — gateway configurado?, freio global e do cliente (todos com o módulo)
 * - GET  /api/admin/whatsapp/gateway             — config do gateway (OWNER; token nunca volta inteiro)
 * - PUT  /api/admin/whatsapp/gateway             — grava { provider, url, token, instanceKey? } (token vazio = mantém o salvo; instanceKey = chip que o token EvoGo representa)
 * - PUT  /api/whatsapp/clients/:clientId/pause   — { paused: boolean } liga/desliga o freio do cliente (OWNER/ADMIN)
 */
import { Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { isScopedUser } from "../../middlewares/access.js";
import { logger } from "../../utils/logger.js";
import { GATEWAY_KEY, gatewayConfigReady, parseGatewayConfig, resolveGatewayConfig } from "./gateway.js";
import { sendsGloballyDisabled } from "./sendGate.js";

const last4 = (s: string) => (s.length >= 8 ? s.slice(-4) : null);

export async function getWhatsAppStatus(req: Request, res: Response): Promise<void> {
  const org = req.user?.organizationId;
  const clientId = isScopedUser(req.user) ? req.user?.clientId : (req.query.clientId as string | undefined);
  const [row, client] = await Promise.all([
    org ? prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId: org, key: GATEWAY_KEY } } }) : null,
    clientId
      ? prisma.client.findFirst({ where: { id: clientId, organizationId: org }, select: { whatsappSendsPausedAt: true } })
      : null,
  ]);
  const cfg = resolveGatewayConfig(row?.value);
  res.json({
    gatewayConfigured: !!cfg,
    provider: cfg?.provider ?? null,
    globalDisabled: sendsGloballyDisabled(),
    clientPaused: !!client?.whatsappSendsPausedAt,
    clientPausedAt: client?.whatsappSendsPausedAt ?? null,
    canManage: !isScopedUser(req.user),
  });
}

export async function getGatewaySettings(req: Request, res: Response): Promise<void> {
  const org = req.user!.organizationId!;
  const row = await prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId: org, key: GATEWAY_KEY } } });
  const stored = row ? parseGatewayConfig(row.value) : null;
  const effective = resolveGatewayConfig(row?.value);
  res.json({
    provider: stored?.provider ?? effective?.provider ?? "evogo",
    url: stored?.url ?? "",
    instanceKey: stored?.instanceKey ?? "",
    hasToken: !!stored?.token,
    tokenLast4: stored ? last4(stored.token) : null,
    ready: !!effective,
    source: stored ? "painel" : effective ? "ambiente (EVOLUTION_API_URL)" : null,
  });
}

export async function putGatewaySettings(req: Request, res: Response): Promise<void> {
  const org = req.user!.organizationId!;
  const b = req.body || {};
  const row = await prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId: org, key: GATEWAY_KEY } } });
  const cur = row ? parseGatewayConfig(row.value) : null;
  const next = parseGatewayConfig({
    provider: b.provider,
    url: b.url,
    token: typeof b.token === "string" && b.token.trim() ? b.token : cur?.token ?? "",
    // EvoGo: chip que o token representa (liga o status do chip ao gateway). Ausente = mantém; "" = remove.
    instanceKey: typeof b.instanceKey === "string" ? b.instanceKey : cur?.instanceKey,
  });
  if (next.url && !/^https?:\/\/\S+$/i.test(next.url)) {
    res.status(400).json({ error: "URL inválida (ex.: http://grupos_evogo:8080)" });
    return;
  }
  await prisma.appSetting.upsert({
    where: { organizationId_key: { organizationId: org, key: GATEWAY_KEY } },
    create: { organizationId: org, key: GATEWAY_KEY, value: next as never, updatedBy: req.user?.id ?? null },
    update: { value: next as never, updatedBy: req.user?.id ?? null },
  });
  logger.info({ audit: "whatsapp.gateway.updated", userId: req.user?.id, provider: next.provider, ready: gatewayConfigReady(next) }, "audit whatsapp.gateway.updated");
  res.json({ success: true, ready: gatewayConfigReady(next), tokenLast4: last4(next.token) });
}

export async function setClientSendsPaused(req: Request, res: Response): Promise<void> {
  if (isScopedUser(req.user) || (req.user?.role !== UserRole.OWNER && req.user?.role !== UserRole.ADMIN && req.user?.role !== UserRole.SUPER_ADMIN)) {
    res.status(403).json({ error: "Só a agência (OWNER/ADMIN) aciona o freio de envios", code: "FORBIDDEN" });
    return;
  }
  const clientId = String(req.params.clientId);
  const paused = req.body?.paused === true;
  const r = await prisma.client.updateMany({
    where: { id: clientId, organizationId: req.user!.organizationId },
    data: paused ? { whatsappSendsPausedAt: new Date(), whatsappSendsPausedBy: req.user!.id } : { whatsappSendsPausedAt: null, whatsappSendsPausedBy: req.user!.id },
  });
  if (!r.count) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  logger.warn({ audit: "whatsapp.sends.paused", userId: req.user!.id, clientId, paused }, "audit whatsapp.sends.paused");
  res.json({ success: true, paused });
}
