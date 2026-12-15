/**
 * Mensagens em massa do CRM.
 *
 *   POST /api/crm/:clientId/broadcasts/preview  prévia: contagem (sem opt-out, sem telefone inválido, sem repetido),
 *                                               bloqueios e avisos; não grava nada
 *   POST /api/crm/:clientId/broadcasts          cria a campanha (crm_broadcasts) e enfileira uma linha por
 *                                               destinatário em whatsapp_outbox (source_type CRM_BROADCAST)
 *   GET  /api/crm/:clientId/broadcasts          histórico com os números reais do outbox
 *   GET  /api/crm/:clientId/broadcasts/:id      estado de uma campanha (para o polling da tela)
 *
 * O envio é do executor existente (modules/whatsapp/outbox.executor.ts) e passa pelo SendGate: freio global e por
 * cliente, opt-out na hora do envio, janela 08h–21h, reserva no chip (intervalo ≥ 15 s, teto diário do chip e do
 * cliente) e expiração. Aqui só se recusa de cara o que com certeza não sairia (teto por ação, teto diário, fora
 * da janela). Sem gateway ou sem chip conectado, a campanha é gravada com os itens "não enviado" e o motivo.
 * Disparar: só OWNER/ADMIN/GESTOR (atendente e usuário do cliente não). Ver: quem tem o módulo CRM.
 */
import { Request, Response } from "express";
import { Prisma, UserRole } from "@prisma/client";
import { prisma, genId } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { canAccessClient, denyAttendant, hasModule, isScopedUser } from "../../middlewares/access.js";
import { loadGatewayConfig } from "../whatsapp/gateway.js";
import {
  CLIENT_DAILY_CAP, MAX_HOLD_MS, MAX_INTERVAL_S, MAX_RECIPIENTS, MIN_INTERVAL_S,
  brtDayStart, isWithinSendingHours, previewText, sendsGloballyDisabled,
} from "../whatsapp/sendGate.js";
import {
  BROADCAST_STATE_LABELS, MAX_MESSAGE_LENGTH, type AudienceFilters, broadcastStatus, buildAudience, countOutbox,
  estimateMinutes, normalizeTemplate, parseAudienceFilters, planBroadcast,
} from "./broadcast.audience.js";

export const BROADCAST_SOURCE = "CRM_BROADCAST";
const OPEN = ["PENDING", "SENDING", "RETRY"];
const SENDER_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR];
/** Mesma campanha (cliente, autor, texto) dentro desta janela = clique duplo: recusa. */
const DUPLICATE_WINDOW_MS = 60_000;

type ClientRow = { id: string; organizationId: string; whatsappSendsPausedAt: Date | null };

/** Cliente do caminho, conferido contra o acesso do usuário (o enforceAccess também confere). */
async function resolveClient(req: Request, res: Response): Promise<ClientRow | null> {
  const clientId = String(req.params.clientId || "");
  const user = req.user;
  if (!user || !clientId || !canAccessClient(user, clientId) || !hasModule(user, clientId, ["crm"])) {
    res.status(403).json({ error: "Acesso negado a este cliente.", code: "CLIENT_ACCESS_DENIED" });
    return null;
  }
  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { id: true, organizationId: true, whatsappSendsPausedAt: true },
  });
  // Irrestrito só enxerga clientes da própria organização
  if (!client || (!isScopedUser(user) && user.organizationId && client.organizationId !== user.organizationId)) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return null;
  }
  return client;
}

/** Só OWNER/ADMIN/GESTOR disparam. */
function denySender(req: Request, res: Response): boolean {
  if (denyAttendant(req, res, "disparar mensagens em massa")) return true;
  if (!req.user || !SENDER_ROLES.includes(req.user.role)) {
    res.status(403).json({ error: "Só a agência (dono, administrador ou gestor) dispara mensagens em massa.", code: "BROADCAST_DENIED" });
    return true;
  }
  return false;
}

function leadWhere(clientId: string, f: AudienceFilters): Prisma.LeadWhereInput {
  return {
    clientId,
    ...(f.temperatures.length ? { temperature: { in: f.temperatures } } : {}),
    ...(f.stages.length ? { stage: { in: f.stages } } : {}),
    ...(f.origin ? { origin: f.origin } : {}),
    ...(f.tags.length ? { tags: { hasSome: f.tags } } : {}),
  };
}

async function loadAudience(clientId: string, f: AudienceFilters) {
  const [contacts, optedOut] = await Promise.all([
    prisma.lead.findMany({
      where: leadWhere(clientId, f),
      select: { id: true, name: true, phone: true, whatsappOptOut: true },
      orderBy: { id: "asc" },
    }),
    prisma.lead.findMany({ where: { clientId, whatsappOptOut: true }, select: { phone: true } }),
  ]);
  return buildAudience(contacts, optedOut.map((o) => o.phone));
}

const INSTANCE_KEY_RE = /^[A-Za-z0-9_-]{3,64}$/;

/** Chip: o pedido (do cliente ou compartilhado) ou o primeiro conectado, preferindo o do próprio cliente. */
async function pickChip(clientId: string, requested: unknown) {
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { organizationId: true } });
  const org = client?.organizationId ?? "__none__";
  const scope: Prisma.WhatsAppInstanceWhereInput = { OR: [{ clientId, OR: [{ organizationId: null }, { organizationId: org }] }, { clientId: null, organizationId: org }] };
  const select = { instanceKey: true, name: true, status: true, dailySendCap: true, sentTodayCount: true, sentCountDay: true } as const;
  if (typeof requested === "string" && requested) {
    if (!INSTANCE_KEY_RE.test(requested)) return { chip: null, requestedMissing: true };
    const chip = await prisma.whatsAppInstance.findFirst({ where: { instanceKey: requested, ...scope }, select });
    return { chip, requestedMissing: !chip };
  }
  const chip = await prisma.whatsAppInstance.findFirst({
    where: { status: "CONNECTED", ...scope },
    orderBy: [{ clientId: { sort: "asc", nulls: "last" } }, { id: "asc" }],
    select,
  });
  return { chip, requestedMissing: false };
}

/** Tudo o que a prévia e a criação precisam saber, lido do banco agora. */
async function assemble(req: Request, client: ClientRow) {
  const parsed = parseAudienceFilters(req.body?.filters ?? req.body);
  if (!parsed.ok) return { error: parsed.error } as const;
  const filters = parsed.filters;
  const now = new Date();
  const [audience, gateway, picked, sentToday, openToday] = await Promise.all([
    loadAudience(client.id, filters),
    loadGatewayConfig(client.organizationId).catch(() => null),
    pickChip(client.id, req.body?.instanceKey),
    prisma.whatsAppOutbox.count({ where: { clientId: client.id, status: "SENT", sentAt: { gte: brtDayStart(now) } } }),
    prisma.whatsAppOutbox.count({ where: { clientId: client.id, status: { in: OPEN } } }),
  ]);
  const { chip } = picked;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
  const chipRemaining = chip ? Math.max(0, chip.dailySendCap - (chip.sentCountDay === today ? chip.sentTodayCount : 0)) : null;
  const clientRemaining = Math.max(0, CLIENT_DAILY_CAP - sentToday - openToday);
  const plan = planBroadcast({
    recipients: audience.recipients.length,
    maxRecipients: MAX_RECIPIENTS,
    gatewayReady: !!gateway,
    chip: chip ? { name: chip.name || chip.instanceKey, status: chip.status } : null,
    requestedChipMissing: picked.requestedMissing,
    globalDisabled: sendsGloballyDisabled(),
    clientPaused: !!client.whatsappSendsPausedAt,
    withinWindow: isWithinSendingHours(now),
    clientRemaining,
    chipRemaining,
    holdHours: Math.round(MAX_HOLD_MS / 3600_000),
  });
  return { filters, audience, chip, plan, clientRemaining, chipRemaining, now } as const;
}

function readMessage(req: Request): { ok: true; text: string } | { ok: false; error: string } {
  const text = normalizeTemplate(typeof req.body?.message === "string" ? req.body.message : "");
  if (!text) return { ok: false, error: "Escreva a mensagem." };
  if (text.length > MAX_MESSAGE_LENGTH) return { ok: false, error: `A mensagem passa de ${MAX_MESSAGE_LENGTH} caracteres.` };
  return { ok: true, text };
}

export async function previewBroadcast(req: Request, res: Response): Promise<void> {
  const client = await resolveClient(req, res);
  if (!client) return;
  const a = await assemble(req, client);
  if ("error" in a) { res.status(400).json({ error: a.error }); return; }
  const msg = readMessage(req);
  const first = a.audience.recipients[0];
  res.json({
    matched: a.audience.matched,
    eligible: a.audience.recipients.length,
    excludedOptOut: a.audience.excludedOptOut,
    excludedInvalid: a.audience.excludedInvalid,
    excludedDuplicate: a.audience.excludedDuplicate,
    maxRecipients: MAX_RECIPIENTS,
    clientDailyRemaining: a.clientRemaining,
    chipDailyRemaining: a.chipRemaining,
    chip: a.chip ? { instanceKey: a.chip.instanceKey, name: a.chip.name, status: a.chip.status } : null,
    willQueue: !a.plan.notSentReason && a.plan.blockers.length === 0,
    notSentReason: a.plan.notSentReason,
    blockers: a.plan.blockers,
    warnings: a.plan.warnings,
    estimatedMinutes: estimateMinutes(a.audience.recipients.length, MIN_INTERVAL_S, MAX_INTERVAL_S),
    sampleText: msg.ok ? previewText(msg.text, first?.name).text : null,
    canSend: !!req.user && SENDER_ROLES.includes(req.user.role) && req.user.growthRole !== "CLIENT_ATTENDANT",
  });
}

export async function createBroadcast(req: Request, res: Response): Promise<void> {
  if (denySender(req, res)) return;
  const client = await resolveClient(req, res);
  if (!client) return;
  const msg = readMessage(req);
  if (!msg.ok) { res.status(400).json({ error: msg.error }); return; }
  const a = await assemble(req, client);
  if ("error" in a) { res.status(400).json({ error: a.error }); return; }
  if (a.plan.blockers.length) { res.status(422).json({ error: a.plan.blockers.join(" "), blockers: a.plan.blockers }); return; }

  const expected = Number(req.body?.expectedCount);
  if (Number.isInteger(expected) && expected !== a.audience.recipients.length) {
    res.status(409).json({
      error: `A audiência mudou desde a prévia (eram ${expected}, agora são ${a.audience.recipients.length}). Revise e confirme de novo.`,
      code: "AUDIENCE_CHANGED",
    });
    return;
  }
  const userId = req.user!.id;
  const dup = await prisma.crmBroadcast.findFirst({
    where: { clientId: client.id, createdByUserId: userId, message: msg.text, createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) } },
    select: { id: true },
  });
  if (dup) { res.status(409).json({ error: "Esta campanha acabou de ser criada. Acompanhe no histórico.", code: "DUPLICATE", id: dup.id }); return; }

  const id = genId("bcast");
  const notSent = a.plan.notSentReason;
  const now = a.now;
  // Tempo para a fila sair no intervalo máximo + a folga de espera do SendGate; depois disso vira "não enviado"
  const expiresAt = new Date(now.getTime() + a.audience.recipients.length * MAX_INTERVAL_S * 1000 + MAX_HOLD_MS);
  await prisma.$transaction(async (tx) => {
    await tx.crmBroadcast.create({
      data: {
        id,
        clientId: client.id,
        message: msg.text,
        filters: a.filters as unknown as Prisma.InputJsonValue,
        instanceKey: a.chip?.instanceKey ?? null,
        totalRecipients: a.audience.recipients.length,
        matchedCount: a.audience.matched,
        excludedOptOut: a.audience.excludedOptOut,
        excludedInvalid: a.audience.excludedInvalid,
        excludedDuplicate: a.audience.excludedDuplicate,
        notSentReason: notSent,
        createdByUserId: userId,
        createdAt: now,
      },
    });
    await tx.whatsAppOutbox.createMany({
      data: a.audience.recipients.map((r) => ({
        id: genId("wob"),
        clientId: client.id,
        instanceKey: a.chip?.instanceKey ?? null,
        sourceType: BROADCAST_SOURCE,
        sourceId: id,
        recipient: r.phone,
        recipientKind: "CONTACT",
        recipientName: r.name,
        text: msg.text,
        status: notSent ? "NOT_SENT" : "PENDING",
        statusReason: notSent,
        nextAttemptAt: now,
        expiresAt,
        createdByUserId: userId,
      })),
      skipDuplicates: true,
    });
  });
  logger.info(
    { clientId: client.id, broadcastId: id, userId, destinatarios: a.audience.recipients.length, naoEnviado: notSent },
    "CRM: campanha de mensagens em massa criada",
  );
  const [view] = await viewBroadcasts([id]);
  res.status(201).json({ broadcast: view });
}

export async function listBroadcasts(req: Request, res: Response): Promise<void> {
  const client = await resolveClient(req, res);
  if (!client) return;
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
  const rows = await prisma.crmBroadcast.findMany({
    where: { clientId: client.id },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true },
  });
  res.json({ broadcasts: await viewBroadcasts(rows.map((r) => r.id)) });
}

export async function getBroadcast(req: Request, res: Response): Promise<void> {
  const client = await resolveClient(req, res);
  if (!client) return;
  const id = String(req.params.id || "");
  const exists = await prisma.crmBroadcast.findFirst({ where: { id, clientId: client.id }, select: { id: true } });
  if (!exists) { res.status(404).json({ error: "Campanha não encontrada" }); return; }
  const [view] = await viewBroadcasts([id]);
  res.json({ broadcast: view });
}

/** Campanhas com os números reais do outbox, o motivo mais comum por situação e o autor. */
async function viewBroadcasts(ids: string[]) {
  if (!ids.length) return [];
  const [rows, groups] = await Promise.all([
    prisma.crmBroadcast.findMany({ where: { id: { in: ids } } }),
    prisma.whatsAppOutbox.groupBy({
      by: ["sourceId", "status", "statusReason"],
      where: { sourceType: BROADCAST_SOURCE, sourceId: { in: ids } },
      _count: { _all: true },
    }),
  ]);
  const authorIds = [...new Set(rows.map((r) => r.createdByUserId).filter((x): x is string => !!x))];
  const authors = authorIds.length
    ? await prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, name: true } })
    : [];
  const authorName = new Map(authors.map((u) => [u.id, u.name]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids
    .map((id) => byId.get(id))
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((r) => {
      const mine = groups.filter((g) => g.sourceId === r.id).map((g) => ({ status: g.status, reason: g.statusReason, count: g._count._all }));
      const counts = countOutbox(mine);
      const status = broadcastStatus(counts);
      const reasons = mine
        .filter((g) => g.status !== "SENT" && g.reason)
        .sort((x, y) => y.count - x.count)
        .slice(0, 5);
      return {
        id: r.id,
        createdAt: r.createdAt.toISOString(),
        message: r.message,
        filters: r.filters,
        instanceKey: r.instanceKey,
        matchedCount: r.matchedCount,
        excludedOptOut: r.excludedOptOut,
        excludedInvalid: r.excludedInvalid,
        excludedDuplicate: r.excludedDuplicate,
        notSentReason: r.notSentReason,
        author: r.createdByUserId ? { id: r.createdByUserId, name: authorName.get(r.createdByUserId) ?? null } : null,
        counts,
        status,
        statusLabel: BROADCAST_STATE_LABELS[status],
        reasons,
      };
    });
}
