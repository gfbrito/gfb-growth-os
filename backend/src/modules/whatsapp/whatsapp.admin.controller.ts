import { clientWhere, requireOrganization, scopedClient } from "../../middlewares/orgScope.js";
/**
 * Configuração do envio de WhatsApp e freio de emergência.
 *
 * - GET  /api/whatsapp/status?clientId=          — gateway configurado?, freio global e do cliente (todos com o módulo)
 * - GET  /api/admin/whatsapp/gateway             — config do gateway (OWNER; token nunca volta inteiro)
 * - PUT  /api/admin/whatsapp/gateway             — grava { provider, url, token, instanceKey? } (token vazio = mantém o salvo; instanceKey = chip que o token EvoGo representa)
 * - GET  /api/admin/whatsapp/gateway/chips                    — chips com token próprio (OWNER; só os 4 últimos)
 * - PUT  /api/admin/whatsapp/gateway/chips/:instanceKey/token — { token } grava o token do chip; vazio apaga (OWNER)
 * - PUT  /api/whatsapp/clients/:clientId/pause   — { paused: boolean } liga/desliga o freio do cliente (OWNER/ADMIN)
 */
import { Request, Response } from "express";
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { isScopedUser } from "../../middlewares/access.js";
import { logger } from "../../utils/logger.js";
import { GATEWAY_KEY, gatewayConfigReady, parseGatewayConfig, resolveGatewayConfig } from "./gateway.js";
import { sendsGloballyDisabled } from "./sendGate.js";
import { chipDaOrganizacao, chipTokenKey, loadChipTokens } from "./chipToken.js";
import { encryptionKeyRing, isEncrypted } from "../../utils/crypto.js";

const last4 = (s: string) => (s.length >= 8 ? s.slice(-4) : null);

export async function getWhatsAppStatus(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  const org = req.user?.organizationId;
  const clientId = isScopedUser(req.user) ? req.user?.clientId : (req.query.clientId as string | undefined);
  const [row, client] = await Promise.all([
    org ? prisma.appSetting.findUnique({ where: { organizationId_key: { organizationId: org, key: GATEWAY_KEY } } }) : null,
    clientId
      ? scopedClient(req, clientId)
      : null,
  ]);
  if (clientId && !client) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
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
  if (!requireOrganization(req, res)) return;
  const org = req.user?.organizationId;
  if (!org) { res.status(403).json({ error: "Organização necessária" }); return; }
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
  if (!requireOrganization(req, res)) return;
  const org = req.user?.organizationId;
  if (!org) { res.status(403).json({ error: "Organização necessária" }); return; }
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

export async function getGatewayChipTokens(req: Request, res: Response): Promise<void> {
  const org = req.user?.organizationId;
  if (!org || isScopedUser(req.user)) {
    res.status(403).json({ error: "Acesso negado", code: "FORBIDDEN" });
    return;
  }
  const tokens = await loadChipTokens(prisma, org);
  const chips = Object.keys(tokens)
    .sort()
    .map((instanceKey) => ({ instanceKey, tokenLast4: last4(tokens[instanceKey]) }));
  res.json({ chips });
}

export async function putGatewayChipToken(req: Request, res: Response): Promise<void> {
  const org = req.user?.organizationId;
  if (!org || isScopedUser(req.user)) {
    res.status(403).json({ error: "Acesso negado", code: "FORBIDDEN" });
    return;
  }
  let key: string;
  try {
    key = chipTokenKey(req.params.instanceKey);
  } catch {
    res.status(400).json({ error: "Chave do chip inválida" });
    return;
  }
  const instanceKey = key.slice(key.indexOf(":") + 1);
  if (!(await chipDaOrganizacao(prisma, org, instanceKey))) {
    res.status(404).json({ error: "Chip não encontrado" });
    return;
  }
  const raw = req.body?.token;
  if (typeof raw !== "string" || raw.length > 512 || isEncrypted(raw.trim())) {
    res.status(400).json({ error: "Token inválido" });
    return;
  }
  const token = raw.trim();
  const where = { organizationId_key: { organizationId: org, key } };
  if (!token) {
    await prisma.appSetting.deleteMany({ where: { organizationId: org, key } });
  } else {
    // Sem chave de cifra a extensão gravaria texto puro: recusa antes de gravar.
    if (!encryptionKeyRing().current) {
      logger.error({ audit: "whatsapp.chip_token.sem_cifra", userId: req.user?.id, instanceKey }, "token do chip não gravado: falta APP_ENCRYPTION_KEY");
      res.status(500).json({ error: "Cifra não configurada; token não gravado" });
      return;
    }
    await prisma.appSetting.upsert({
      where,
      create: { organizationId: org, key, value: { token } as never, updatedBy: req.user?.id ?? null },
      update: { value: { token } as never, updatedBy: req.user?.id ?? null },
    });
  }
  logger.info({ audit: "whatsapp.chip_token.updated", userId: req.user?.id, instanceKey, removido: !token }, "audit whatsapp.chip_token.updated");
  res.json({ success: true, instanceKey, tokenLast4: token ? last4(token) : null });
}

export async function setClientSendsPaused(req: Request, res: Response): Promise<void> {
  if (!requireOrganization(req, res)) return;
  if (isScopedUser(req.user) || (req.user?.role !== UserRole.OWNER && req.user?.role !== UserRole.ADMIN && req.user?.role !== UserRole.SUPER_ADMIN)) {
    res.status(403).json({ error: "Só a agência (OWNER/ADMIN) aciona o freio de envios", code: "FORBIDDEN" });
    return;
  }
  const clientId = String(req.params.clientId);
  const paused = req.body?.paused === true;
  const r = await prisma.client.updateMany({
    where: { AND: [{ id: clientId }, clientWhere(req)] },
    data: paused ? { whatsappSendsPausedAt: new Date(), whatsappSendsPausedBy: req.user!.id } : { whatsappSendsPausedAt: null, whatsappSendsPausedBy: req.user!.id },
  });
  if (!r.count) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  logger.warn({ audit: "whatsapp.sends.paused", userId: req.user!.id, clientId, paused }, "audit whatsapp.sends.paused");
  res.json({ success: true, paused });
}
