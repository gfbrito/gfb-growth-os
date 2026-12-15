import { outboxPriorityData } from "../whatsapp/outboxPriority.js";
import { scopedClient, scopedClientIds, requireScopedClient } from "../../middlewares/orgScope.js";
import { Request, Response } from "express";
import { Prisma, Launch, LaunchGroup, LaunchInboxMessage } from "@prisma/client";
import { prisma, genId, toJson, compact } from "../../services/db.js";
import { loadGateway, GatewayUnsupportedError, EVOGO_NO_MEDIA } from "../whatsapp/gateway.js";
import { MAX_HOLD_MS, MAX_RECIPIENTS, MIN_INTERVAL_S, NOT_CONFIGURED, NOT_SENT_WHY, isWithinSendingHours, optedOutSet } from "../whatsapp/sendGate.js";
import { ACTION_TYPES, isRealGroup } from "./launch.executor.js";
import { participantsCsv } from "./launch.csv.js";
import { parseLaunchMessageBody } from "./launch.media.js";
import { nextParticipantsCursor, parseParticipantsPage, participantTransition } from "./launch.participants.js";
import { lastDaysBrt, publicLaunchLink, ratePct } from "./launch.metrics.js";
import { WEBHOOK_EVENTS, deliverWebhook, deliveryView, emitLaunchEvent, newWebhookSecret, webhookUrlProblem } from "./launch.webhooks.js";
import { denyAttendant, isScopedUser } from "../../middlewares/access.js";
import {
  launchRouterService,
  acquireTxLock,
  refreshLaunchCounters,
} from "../../services/launchRouterService.js";
import {
  isSafeHttpsUrl,
  isValidMetaPixelId,
  isWhatsAppInviteUrl,
  newNonce,
  optionalField,
  publicPageCsp,
  renderNotFoundPage,
  renderPausedPage,
  renderRedirectPage,
} from "./launch.publicPage.js";

// Helper: Gera slug amigável e único (consulta os slugs já usados com o mesmo prefixo)
async function generateUniqueSlug(name: string, excludeId?: string): Promise<string> {
  const baseSlug = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "lancamento";

  const taken = await prisma.launch.findMany({
    where: { slug: { startsWith: baseSlug }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { slug: true },
  });
  const used = new Set(taken.map((l) => l.slug));

  let slug = baseSlug;
  let counter = 1;

  while (used.has(slug)) {
    counter += 1;
    slug = `${baseSlug}-${counter}`;
  }

  return slug;
}

// ----------------------------------------------------------------------
// 1. REDIRECIONADOR PÚBLICO (/l/:slug)
// ----------------------------------------------------------------------
export async function handleLaunchRedirect(req: Request, res: Response): Promise<void> {
  const slug = String(req.params.slug);
  const visitorId = (req.cookies && req.cookies.growth_visitor_id) || (req.headers["x-visitor-id"] as string);
  // req.ip já é o IP do cliente (trust proxy); o 1º item do X-Forwarded-For vem de quem chama
  const ipAddress = req.ip;
  const userAgent = req.headers["user-agent"] || "";

  const utms: Record<string, string> = {
    utm_source: String(req.query.utm_source || ""),
    utm_medium: String(req.query.utm_medium || ""),
    utm_campaign: String(req.query.utm_campaign || ""),
    utm_content: String(req.query.utm_content || ""),
    utm_term: String(req.query.utm_term || ""),
  };

  const routeResult = await launchRouterService.routeVisitor({
    slug,
    visitorId,
    ipAddress,
    userAgent,
    utms,
  });

  if (routeResult.type === "NOT_FOUND") {
    res.setHeader("Content-Security-Policy", publicPageCsp(newNonce()));
    res.status(404).send(renderNotFoundPage());
    return;
  }

  if (routeResult.type === "PAUSED") {
    res.setHeader("Content-Security-Policy", publicPageCsp(newNonce()));
    res.send(renderPausedPage(routeResult.launch));
    return;
  }

  // REDIRECT ativo
  if (routeResult.visitorId) {
    res.cookie("growth_visitor_id", routeResult.visitorId, {
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 dias
      httpOnly: true,
      sameSite: "lax",
    });
  }

  if (req.headers.accept?.includes("application/json")) {
    res.json({
      success: true,
      inviteUrl: routeResult.targetUrl,
      groupName: routeResult.targetGroup?.name,
      visitorId: routeResult.visitorId,
    });
    return;
  }

  // Página intermediária rápida com rastreamento Pixel (tudo escapado; CSP com nonce)
  const nonce = newNonce();
  res.setHeader("Content-Security-Policy", publicPageCsp(nonce));
  res.send(
    renderRedirectPage({
      nonce,
      metaPixelId: routeResult.metaPixelId,
      groupName: routeResult.targetGroup?.name,
      targetUrl: routeResult.targetUrl,
    }),
  );
}

// ----------------------------------------------------------------------
// 2. CRUD DE LANÇAMENTOS
// ----------------------------------------------------------------------
// Agregados calculados na leitura (mesmos campos que o mock devolvia)
interface LaunchAggregates {
  currentMembers: number;
  maxMembers: number;
  groupCount: number;
  totalLeads: number;
  conversionRatePct: number | null;
}

async function computeAggregates(launchIds: string[]): Promise<Map<string, LaunchAggregates>> {
  const result = new Map<string, LaunchAggregates>();
  if (launchIds.length === 0) return result;

  const [groupAgg, clickAgg, partAgg] = await Promise.all([
    prisma.launchGroup.groupBy({
      by: ["launchId"],
      where: { launchId: { in: launchIds } },
      _sum: { memberCount: true, maxMembers: true },
      _count: { _all: true },
    }),
    // Visitantes únicos (não cliques brutos): recarregar a página não derruba a taxa
    prisma.$queryRaw<Array<{ launchId: string; n: number }>>`
      SELECT launch_id AS "launchId", count(DISTINCT visitor_id)::int AS n
        FROM launch_clicks WHERE launch_id = ANY(${launchIds}) GROUP BY 1`,
    prisma.launchParticipant.groupBy({
      by: ["launchId"],
      where: { launchId: { in: launchIds } },
      _count: { _all: true },
    }),
  ]);

  const groupsBy = new Map(groupAgg.map((g) => [g.launchId, g]));
  const clicksBy = new Map(clickAgg.map((c) => [c.launchId, c.n]));
  const partsBy = new Map(partAgg.map((p) => [p.launchId, p._count._all]));

  for (const id of launchIds) {
    const g = groupsBy.get(id);
    const clicks = clicksBy.get(id) ?? 0;
    const participants = partsBy.get(id) ?? 0;
    result.set(id, {
      currentMembers: g?._sum.memberCount ?? 0,
      maxMembers: g?._sum.maxMembers ?? 0,
      groupCount: g?._count._all ?? 0,
      totalLeads: participants,
      conversionRatePct: ratePct(participants, clicks),
    });
  }
  return result;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

/**
 * Usuário restrito só pode apontar o lançamento para um chip do próprio cliente-alvo
 * ou para um chip compartilhado da agência (sem cliente).
 */
async function instanceUsableBy(req: Request, clientId: string, instanceKey: unknown): Promise<boolean> {
  if (instanceKey === undefined || instanceKey === null || instanceKey === "") return true;
  const inst = await prisma.whatsAppInstance.findUnique({
    where: { instanceKey: String(instanceKey) },
    select: { clientId: true, organizationId: true },
  });
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { organizationId: true } });
  return Boolean(inst && client && client.organizationId === req.user?.organizationId &&
    (inst.clientId === clientId ? !inst.organizationId || inst.organizationId === client.organizationId : inst.clientId === null && inst.organizationId === client.organizationId));
}

export async function listLaunches(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const queryClientId = req.query.clientId as string;

  if (queryClientId && !(await requireScopedClient(req, res, queryClientId))) return;
  const allowedClientIds = await scopedClientIds(req);
  const where: Prisma.LaunchWhereInput = { clientId: { in: allowedClientIds } };
  if (isScopedUser(user)) {
    // RBAC: usuário restrito (cliente ou GESTOR) só vê lançamentos do cliente-alvo (B6.1)
    where.clientId = allowedClientIds.includes(user.clientId) ? user.clientId : "__none__";
  } else if (queryClientId) {
    where.clientId = queryClientId;
  }

  const launches = await prisma.launch.findMany({ where, orderBy: { createdAt: "asc" } });

  // Enriquecer dados dos grupos
  const aggregates = await computeAggregates(launches.map((l) => l.id));
  const enriched = launches.map((l) => ({ ...l, ...aggregates.get(l.id)! }));

  res.json({ launches: enriched });
}

export async function createLaunch(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "criar lançamentos")) return;
  const user = req.user as any;
  const {
    name,
    clientId,
    logoUrl,
    description,
    instanceKey,
    memberLimitPerGroup,
    autoCreateEnabled,
    autoCreateThresholdPercent,
    fillOrder,
    groupNamePattern,
    groupDescription,
    initialGroupCount = 1,
  } = req.body;

  if (!name || !name.trim()) {
    res.status(400).json({ error: "Nome do lançamento é obrigatório" });
    return;
  }
  const logo = optionalField(logoUrl, isSafeHttpsUrl);
  if (!logo.ok) {
    res.status(400).json({ error: "Logo inválido: informe uma URL https://", code: "INVALID_LOGO_URL" });
    return;
  }

  const isClientUser = isScopedUser(user);
  const effectiveClientId = isClientUser ? user?.clientId : clientId || user?.clientId;
  if (!effectiveClientId) {
    res.status(400).json({ error: "clientId é obrigatório" });
    return;
  }
  if (!(await requireScopedClient(req, res, effectiveClientId))) return;
  if (!(await instanceUsableBy(req, effectiveClientId, instanceKey))) {
    res.status(403).json({ error: "Chip de WhatsApp de outro cliente", code: "CLIENT_ACCESS_DENIED" });
    return;
  }

  const now = new Date();
  const launchId = genId("lnc");
  const memberLimit = Number(memberLimitPerGroup) || 1000;
  const countToCreate = Math.min(MAX_GROUPS_PER_REQUEST, Math.max(0, Number(initialGroupCount) || 0));

  // Tenta algumas vezes: outro request pode ter pego o mesmo slug entre a checagem e o INSERT
  for (let attempt = 0; attempt < 3; attempt++) {
    // Gera slug único (B6.3)
    const slug = await generateUniqueSlug(name.trim());

    const launchData = {
      id: launchId,
      clientId: effectiveClientId,
      name: name.trim(),
      slug,
      status: "DRAFT",
      logoUrl: logo.value ?? null,
      description: description || "",
      instanceKey: instanceKey || null,
      memberLimitPerGroup: memberLimit,
      autoCreateEnabled: Boolean(autoCreateEnabled),
      autoCreateThresholdPercent: Number(autoCreateThresholdPercent) || 90,
      fillOrder: fillOrder === "SEQUENTIAL" ? "SEQUENTIAL" : "PROPORTIONAL",
      groupNamePattern: groupNamePattern || "{nome} - Grupo {n}",
      groupDescription: groupDescription || "",
      metaPixelId: null,
      gtmContainerId: null,
      aiEnabled: false,
      aiSystemPrompt: "",
      aiAutoReply: false,
      currentMembers: 0,
      maxMembers: 0,
      groupCount: 0,
      totalLeads: 0,
      conversionRatePct: 0,
      createdAt: now,
      updatedAt: now,
    };

    // Grupos iniciais vão para a fila de criação: só o executor cria, pelo gateway real (nada de ID inventado)
    const queueData: Prisma.LaunchQueueItemCreateManyInput[] = [];
    for (let i = 1; i <= countToCreate; i++) {
      queueData.push({ id: genId("que"), launchId, groupNumber: i, status: "PENDING", createdAt: now, createdByUserId: user?.id ?? null });
    }

    try {
      const [newLaunch] = await prisma.$transaction([
        prisma.launch.create({ data: launchData }),
        prisma.launchQueueItem.createMany({ data: queueData }),
      ]);
      res.status(201).json({ success: true, launch: newLaunch, queuedGroups: queueData.length });
      return;
    } catch (err) {
      if (isUniqueViolation(err) && attempt < 2) continue;
      throw err;
    }
  }
}

/** Grupos por pedido (criação inicial ou "criar mais"). */
const MAX_GROUPS_PER_REQUEST = 20;

/** Gateway de WhatsApp da organização do cliente (null = não configurado). */
async function gatewayForClient(clientId: string) {
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { organizationId: true } });
  return c ? loadGateway(c.organizationId).catch(() => null) : null;
}

/** Data/hora de agendamento: vazio = agora (null); inválida = erro. Devolve o instante (Date). */
function parseSchedule(v: unknown): { ok: true; at: Date | null } | { ok: false } {
  if (v === undefined || v === null || v === "") return { ok: true, at: null };
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? { ok: true, at: new Date(t) } : { ok: false };
}

/** Busca o lançamento respeitando o escopo do usuário cliente (404 se fora do escopo). */
async function findScopedLaunch(req: Request, id: string): Promise<Launch | null> {
  const user = req.user as any;
  const launch = await prisma.launch.findUnique({ where: { id } });
  if (!launch) return null;
  if (!(await scopedClient(req, launch.clientId)) || (isScopedUser(user) && launch.clientId !== user.clientId)) return null;
  return launch;
}

export async function requireScopedLaunch(req: Request, res: Response, next: import("express").NextFunction): Promise<void> {
  if (!(await findScopedLaunch(req, String(req.params.id)))) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }
  next();
}

export async function getLaunchById(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);

  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  const [groups, aggregates] = await Promise.all([
    prisma.launchGroup.findMany({ where: { launchId: launch.id }, orderBy: { createdAt: "asc" } }),
    computeAggregates([launch.id]),
  ]);

  res.json({
    launch: {
      ...launch,
      ...aggregates.get(launch.id)!,
    },
    groups,
  });
}

export async function updateLaunch(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "alterar a configuração do lançamento")) return;
  const id = String(req.params.id);

  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  const {
    name,
    slug,
    status,
    logoUrl,
    description,
    instanceKey,
    memberLimitPerGroup,
    autoCreateEnabled,
    autoCreateThresholdPercent,
    fillOrder,
    groupNamePattern,
    groupDescription,
    metaPixelId,
    gtmContainerId,
    aiEnabled,
    aiSystemPrompt,
    aiAutoReply,
  } = req.body;

  const logo = optionalField(logoUrl, isSafeHttpsUrl);
  if (!logo.ok) {
    res.status(400).json({ error: "Logo inválido: informe uma URL https://", code: "INVALID_LOGO_URL" });
    return;
  }
  const pixel = optionalField(metaPixelId, isValidMetaPixelId);
  if (!pixel.ok) {
    res.status(400).json({ error: "ID do Pixel inválido: use só os números do Pixel do Meta", code: "INVALID_PIXEL_ID" });
    return;
  }

  if (!(await instanceUsableBy(req, launch.clientId, instanceKey))) {
    res.status(403).json({ error: "Chip de WhatsApp de outro cliente", code: "CLIENT_ACCESS_DENIED" });
    return;
  }

  const data: Prisma.LaunchUpdateInput = compact({
    name: name !== undefined ? name.trim() : undefined,
    status,
    logoUrl: logo.value,
    description,
    instanceKey,
    memberLimitPerGroup: memberLimitPerGroup !== undefined ? Number(memberLimitPerGroup) : undefined,
    autoCreateEnabled: autoCreateEnabled !== undefined ? Boolean(autoCreateEnabled) : undefined,
    autoCreateThresholdPercent:
      autoCreateThresholdPercent !== undefined ? Number(autoCreateThresholdPercent) : undefined,
    fillOrder,
    groupNamePattern,
    groupDescription,
    metaPixelId: pixel.value,
    gtmContainerId,
    aiEnabled: aiEnabled !== undefined ? Boolean(aiEnabled) : undefined,
    aiSystemPrompt,
    aiAutoReply: aiAutoReply !== undefined ? Boolean(aiAutoReply) : undefined,
    updatedAt: new Date(),
  });

  const wantsSlug = slug !== undefined && slug.trim();
  for (let attempt = 0; attempt < 3; attempt++) {
    if (wantsSlug) {
      data.slug = await generateUniqueSlug(slug.trim(), launch.id);
    }
    try {
      const updated = await prisma.launch.update({ where: { id: launch.id }, data });
      res.json({ success: true, launch: updated });
      return;
    } catch (err) {
      if (wantsSlug && isUniqueViolation(err) && attempt < 2) continue;
      throw err;
    }
  }
}

export async function deleteLaunch(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "excluir lançamentos")) return;
  const id = String(req.params.id);
  const confirmationName = String(req.body?.confirmationName || req.query?.confirmationName || "");

  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  // Critério B6.7: Excluir exige digitar o nome exato
  if (!confirmationName || confirmationName.trim() !== launch.name.trim()) {
    res.status(400).json({ error: "O nome de confirmação não confere com o nome do lançamento." });
    return;
  }

  // Remove lançamento e seus registros internos do Growth OS (não apaga grupos no WhatsApp)
  await prisma.$transaction([
    prisma.launchGroup.deleteMany({ where: { launchId: id } }),
    prisma.launchParticipant.deleteMany({ where: { launchId: id } }),
    prisma.launchClick.deleteMany({ where: { launchId: id } }),
    prisma.launchQueueItem.deleteMany({ where: { launchId: id } }),
    prisma.launchMessage.deleteMany({ where: { launchId: id } }),
    prisma.launchScheduledGroupAction.deleteMany({ where: { launchId: id } }),
    prisma.launchInboxMessage.deleteMany({ where: { launchId: id } }),
    prisma.launchWebhookDelivery.deleteMany({ where: { launchId: id } }),
    prisma.launchWebhook.deleteMany({ where: { launchId: id } }),
    prisma.launch.delete({ where: { id } }),
  ]);

  res.json({ success: true, message: "Lançamento excluído com sucesso." });
}

// ----------------------------------------------------------------------
// 3. DASHBOARD DO LANÇAMENTO (spec 12.5 & 15.1)
// ----------------------------------------------------------------------
interface DayRow { day: string; entries: number; exits: number; clicks: number; visitors: number; base: number }

/**
 * Séries diárias em BRT: entradas, saídas, cliques, visitantes únicos e a base ativa no início do dia
 * (entrou antes do dia e não tinha saído antes dele). Uma consulta, só a janela pedida.
 */
async function dailySeries(launchId: string, fromDay: string, toDay: string): Promise<DayRow[]> {
  return prisma.$queryRaw<DayRow[]>`
    WITH days AS (SELECT generate_series(${fromDay}::date, ${toDay}::date, interval '1 day')::date AS d),
    p AS (SELECT (joined_at AT TIME ZONE 'America/Sao_Paulo')::date AS jd,
                 (left_at AT TIME ZONE 'America/Sao_Paulo')::date AS ld
            FROM launch_participants WHERE launch_id = ${launchId}),
    c AS (SELECT (created_at AT TIME ZONE 'America/Sao_Paulo')::date AS cd, visitor_id
            FROM launch_clicks
           WHERE launch_id = ${launchId} AND created_at >= ${new Date(Date.parse(fromDay) - 86_400_000)})
    SELECT to_char(days.d, 'YYYY-MM-DD') AS day,
           (SELECT count(*) FROM p WHERE p.jd = days.d)::int AS entries,
           (SELECT count(*) FROM p WHERE p.ld = days.d)::int AS exits,
           (SELECT count(*) FROM c WHERE c.cd = days.d)::int AS clicks,
           (SELECT count(DISTINCT visitor_id) FROM c WHERE c.cd = days.d)::int AS visitors,
           (SELECT count(*) FROM p WHERE p.jd < days.d AND (p.ld IS NULL OR p.ld >= days.d))::int AS base
      FROM days ORDER BY days.d`;
}

/** Visitantes únicos do link (um visitor_id conta uma vez; recarregar não infla a taxa). */
async function uniqueVisitors(launchId: string): Promise<number> {
  const r = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(DISTINCT visitor_id)::int AS n FROM launch_clicks WHERE launch_id = ${launchId}`;
  return r[0]?.n ?? 0;
}

export async function getLaunchDashboard(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  const days = lastDaysBrt(14);
  const [groupAgg, totalEntries, activeLeads, totalClicksCount, visitors, series, queueCount] = await Promise.all([
    prisma.launchGroup.aggregate({ where: { launchId: id }, _sum: { memberCount: true, maxMembers: true } }),
    prisma.launchParticipant.count({ where: { launchId: id } }),
    prisma.launchParticipant.count({ where: { launchId: id, status: "ACTIVE" } }),
    prisma.launchClick.count({ where: { launchId: id } }),
    uniqueVisitors(id),
    dailySeries(id, days[0].key, days[days.length - 1].key),
    prisma.launchQueueItem.count({ where: { launchId: id, status: { in: ["PENDING", "CREATING"] } } }),
  ]);

  const totalCapacity = groupAgg._sum.maxMembers ?? 0;
  const totalOccupied = groupAgg._sum.memberCount ?? 0;
  const byDay = new Map(series.map((r) => [r.day, r]));
  const row = (k: string): DayRow => byDay.get(k) ?? { day: k, entries: 0, exits: 0, clicks: 0, visitors: 0, base: 0 };
  const today = row(days[days.length - 1].key);
  const last7 = days.slice(-7).map((d) => row(d.key));

  res.json({
    totalLeads: totalEntries,
    activeLeads,
    totalClicks: totalClicksCount,
    uniqueVisitors: visitors,
    todayClicks: today.clicks,
    totalEntries,
    todayEntries: today.entries,
    todayExits: today.exits,
    // entradas ÷ visitantes únicos do link (entradas sem clique, como grupo vinculado, também contam)
    conversionRatePct: ratePct(totalEntries, visitors),
    entriesPerDay: days.map((d) => ({ date: d.label, count: row(d.key).entries })),
    entryRatePerDay: days.map((d) => ({ date: d.label, rate: ratePct(row(d.key).entries, row(d.key).visitors) })),
    exitRatePerDay: days.map((d) => ({ date: d.label, rate: ratePct(row(d.key).exits, row(d.key).base) })),
    totalCapacity,
    totalOccupied,
    totalOccupiedPct: totalCapacity > 0 ? Math.round((totalOccupied / totalCapacity) * 100) : null,
    creationQueueCount: queueCount,
    ...publicLaunchLink(launch.slug),
    recentActivity: {
      entries7d: last7.reduce((a, r) => a + r.entries, 0),
      clicks7d: last7.reduce((a, r) => a + r.clicks, 0),
    },
  });
}

// ----------------------------------------------------------------------
// 4. GRUPOS (spec 13.1 & 13.2)
// ----------------------------------------------------------------------
export async function listGroups(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const groups = await prisma.launchGroup.findMany({
    where: { launchId: id },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
  });
  res.json({ groups });
}

export async function enqueueGroups(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  const count = Math.min(MAX_GROUPS_PER_REQUEST, Math.max(1, Number(req.body.count) || 1));

  // Lock por lançamento: numeração não colide em requests simultâneos. Os grupos entram na fila de criação;
  // o executor cria pelo gateway real (sem gateway, ficam pendentes com o motivo).
  const queued = await prisma.$transaction(async (tx) => {
    await acquireTxLock(tx, `launch-groups:${id}`);
    const existing = await tx.launchGroup.count({ where: { launchId: id } });
    const inQueue = await tx.launchQueueItem.count({ where: { launchId: id, status: { in: ["PENDING", "CREATING"] } } });
    const rows: Prisma.LaunchQueueItemCreateManyInput[] = [];
    for (let i = 1; i <= count; i++) {
      rows.push({
        id: genId("que"),
        launchId: id,
        groupNumber: existing + inQueue + i,
        status: "PENDING",
        createdAt: new Date(),
        createdByUserId: req.user?.id ?? null,
      });
    }
    await tx.launchQueueItem.createMany({ data: rows });
    return rows.length;
  });

  const gateway = await gatewayForClient(launch.clientId);
  res.status(202).json({
    success: true,
    groups: [],
    queuedCount: queued,
    message: gateway
      ? `${queued} grupo(s) na fila de criação no WhatsApp.`
      : `${queued} grupo(s) pendente(s): ${NOT_SENT_WHY.NOT_CONFIGURED}. Serão criados quando o gateway for configurado.`,
  });
}

/** Fila de criação de grupos do lançamento (pendentes com o motivo, falhas e concluídos recentes). */
export async function listGroupQueue(req: Request, res: Response): Promise<void> {
  const launch = await findScopedLaunch(req, String(req.params.id));
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }
  const items = await prisma.launchQueueItem.findMany({
    where: { launchId: launch.id },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  res.json({ items });
}

export async function linkExistingGroup(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }
  const { name, inviteUrl } = req.body;
  const jid = String(req.body.whatsappGroupId ?? req.body.jid ?? "").trim();
  if (!/^\d{10,}(-\d+)?@g\.us$/.test(jid)) {
    res.status(400).json({ error: "Informe o ID real do grupo no WhatsApp (termina em @g.us)", code: "INVALID_GROUP_JID" });
    return;
  }
  const invite = optionalField(inviteUrl, isWhatsAppInviteUrl);
  if (!invite.ok) {
    res.status(400).json({ error: "Link de convite inválido: use um link https://chat.whatsapp.com/...", code: "INVALID_INVITE_URL" });
    return;
  }

  const newGroup = await prisma.$transaction(async (tx) => {
    await acquireTxLock(tx, `launch-groups:${id}`);
    const dup = await tx.launchGroup.findFirst({ where: { launchId: id, whatsappGroupId: jid }, select: { id: true } });
    if (dup) return null;
    const nextNumber = (await tx.launchGroup.count({ where: { launchId: id } })) + 1;

    const group = await tx.launchGroup.create({
      data: {
        id: genId("grp_link"),
        launchId: id,
        name: String(name || "").trim().slice(0, 100) || `Grupo Vinculado ${nextNumber}`,
        number: nextNumber,
        memberCount: 0,
        maxMembers: launch.memberLimitPerGroup,
        // Sem convite o roteador não tem para onde mandar o lead: fica pausado até alguém informar o link
        status: invite.value ? "RECEIVING" : "PAUSED",
        inviteUrl: invite.value || "",
        whatsappGroupId: jid,
        position: nextNumber,
        createdAt: new Date(),
      },
    });
    await refreshLaunchCounters(id, tx);
    return group;
  });
  if (!newGroup) {
    res.status(409).json({ error: "Este grupo já está vinculado ao lançamento", code: "GROUP_ALREADY_LINKED" });
    return;
  }

  res.json({ success: true, group: newGroup });
}

export async function getLinkableGroups(req: Request, res: Response): Promise<void> {
  const launch = await findScopedLaunch(req, String(req.params.id));
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }
  const gateway = await gatewayForClient(launch.clientId);
  if (!gateway) {
    res.json({ groups: [], reason: NOT_CONFIGURED });
    return;
  }
  if (!launch.instanceKey) {
    res.json({ groups: [], reason: "Escolha o chip de WhatsApp do lançamento para listar os grupos" });
    return;
  }
  try {
    const [all, linked] = await Promise.all([
      gateway.listGroups(launch.instanceKey),
      prisma.launchGroup.findMany({ where: { launchId: launch.id }, select: { whatsappGroupId: true } }),
    ]);
    const taken = new Set(linked.map((g) => g.whatsappGroupId));
    res.json({
      groups: all.filter((g) => !taken.has(g.jid)).map((g) => ({ whatsappGroupId: g.jid, jid: g.jid, name: g.name, memberCount: g.memberCount })),
    });
  } catch (err) {
    const reason = err instanceof GatewayUnsupportedError ? (err as Error).message : "Não foi possível listar os grupos no WhatsApp agora";
    res.json({ groups: [], reason });
  }
}

export async function syncGroups(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  // Atualiza status se lotado (UPDATE atômico com comparação entre colunas)
  await prisma.$executeRaw`
    UPDATE launch_groups
       SET status = 'FULL'
     WHERE launch_id = ${id} AND status = 'RECEIVING' AND member_count >= max_members`;
  const groups = await prisma.launchGroup.findMany({ where: { launchId: id }, orderBy: { createdAt: "asc" } });
  res.json({ success: true, syncedCount: groups.length, groups });
}

export async function updateGroup(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const groupId = String(req.params.groupId);
  const group = await prisma.launchGroup.findFirst({ where: { launchId: id, id: groupId } });
  if (!group) {
    res.status(404).json({ error: "Grupo não encontrado" });
    return;
  }

  const { name, status, position } = req.body;
  const updated = await prisma.launchGroup.update({
    where: { id: group.id },
    data: compact({
      name: name !== undefined ? name.trim() : undefined,
      status,
      position: position !== undefined ? Number(position) : undefined,
    }),
  });

  res.json({ success: true, group: updated });
}

export async function removeGroup(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "remover grupos do lançamento")) return;
  const id = String(req.params.id);
  const groupId = String(req.params.groupId);
  const deleted = await prisma.launchGroup.deleteMany({ where: { launchId: id, id: groupId } });
  if (deleted.count === 0) {
    res.status(404).json({ error: "Grupo não encontrado" });
    return;
  }

  await refreshLaunchCounters(id);
  res.json({ success: true, message: "Grupo desvinculado do lançamento (permanece no WhatsApp)." });
}

export async function getGroupParticipants(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const groupId = String(req.params.groupId);
  const where = { launchId: id, groupIds: { has: groupId } };
  const { skip, take } = parseParticipantsPage(req.query as Record<string, unknown>);
  const [rows, total] = await Promise.all([
    prisma.launchParticipant.findMany({ where, orderBy: [{ joinedAt: "asc" }, { id: "asc" }], skip, take: take + 1 }),
    prisma.launchParticipant.count({ where }),
  ]);
  res.json({ participants: rows.slice(0, take), total, proximo: nextParticipantsCursor(skip, take, rows.length) });
}

// ----------------------------------------------------------------------
// 5. LEADS DO LANÇAMENTO (spec 13.3 & 13.4)
// ----------------------------------------------------------------------
export async function listLaunchLeads(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const { status, classification, search, sort } = req.query as Record<string, string>;

  const where: Prisma.LaunchParticipantWhereInput = { launchId: id };

  if (status && status !== "ALL") {
    if (status === "INACTIVE") {
      where.status = { in: ["LEFT", "BLOCKED"] };
    } else {
      where.status = status;
    }
  }

  if (classification && classification !== "ALL") {
    where.classification = classification;
  }

  if (search) {
    const term = search.toLowerCase().trim();
    where.OR = [
      { phone: { contains: term } },
      { name: { contains: term, mode: "insensitive" } },
    ];
  }

  // Ordenação
  let orderBy: Prisma.LaunchParticipantOrderByWithRelationInput;
  if (sort === "score_desc") orderBy = { engagementScore: "desc" };
  else if (sort === "score_asc") orderBy = { engagementScore: "asc" };
  else if (sort === "oldest") orderBy = { joinedAt: "asc" };
  else orderBy = { joinedAt: "desc" };

  // DB-2: página de até 200 (default) com `proximo`; busca uma linha a mais para saber se há outra página
  const { skip, take } = parseParticipantsPage(req.query as Record<string, unknown>);
  const [rows, statusCounts] = await Promise.all([
    prisma.launchParticipant.findMany({ where, orderBy: [orderBy, { id: "asc" }], skip, take: take + 1 }),
    prisma.launchParticipant.groupBy({
      by: ["status"],
      where: { launchId: id },
      _count: { _all: true },
    }),
  ]);

  const byStatus = (s: string) => statusCounts.find((c) => c.status === s)?._count._all ?? 0;
  const left = byStatus("LEFT");
  const blocked = byStatus("BLOCKED");
  const counts = {
    total: statusCounts.reduce((acc, c) => acc + c._count._all, 0),
    active: byStatus("ACTIVE"),
    inactive: left + blocked,
    left,
    blocked,
  };

  res.json({ leads: rows.slice(0, take), counts, proximo: nextParticipantsCursor(skip, take, rows.length) });
}

export async function enrichLeads(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  // Um único UPDATE ... FROM: casa o telefone do participante com o lead do CRM do mesmo cliente
  // pelos dígitos do telefone (E.164 do CRM × só dígitos do webhook), primeiro lead por id — sem carregar nada na memória nem N updates numa transação.
  const [enrichedCount, totalCount] = await Promise.all([
    prisma.$executeRaw`
      UPDATE launch_participants p
         SET crm_lead_id = l.id, name = l.name
        FROM (SELECT DISTINCT ON (digits) id, name, digits
                FROM (SELECT id, name, regexp_replace(phone, '\\D', '', 'g') AS digits
                        FROM leads WHERE client_id = ${launch.clientId}) x
               WHERE length(digits) >= 10
               ORDER BY digits, id) l
       WHERE p.launch_id = ${id}
         AND l.digits = regexp_replace(p.phone, '\\D', '', 'g')`,
    prisma.launchParticipant.count({ where: { launchId: id } }),
  ]);

  res.json({
    success: true,
    enrichedCount,
    matchedCount: enrichedCount,
    totalCount,
    message: `${enrichedCount} de ${totalCount} leads vinculados ao CRM com sucesso!`,
  });
}

export async function exportLeadsCsv(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "exportar os participantes")) return;
  const id = String(req.params.id);
  // Escopo do cliente aqui também (não só no middleware): o CSV leva telefone e nome de todos os participantes
  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }
  const [participants, groups] = await Promise.all([
    prisma.launchParticipant.findMany({ where: { launchId: id }, orderBy: { joinedAt: "asc" } }),
    prisma.launchGroup.findMany({ where: { launchId: id }, select: { id: true, name: true } }),
  ]);
  const csv = participantsCsv(participants, new Map(groups.map((g) => [g.id, g.name])));

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="participantes_${launch.slug.replace(/[^a-z0-9-]/gi, "")}.csv"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(csv);
}

// ----------------------------------------------------------------------
// 6. MENSAGENS E MSG PRIVADAS (spec 14.2 & 14.3)
// ----------------------------------------------------------------------
export async function listLaunchMessages(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const messages = await prisma.launchMessage.findMany({
    where: { launchId: id, targetType: { not: "PRIVATE_ACTIVE_LEADS" } },
    orderBy: { createdAt: "asc" },
  });
  res.json({ messages });
}

/**
 * Valida e grava uma mensagem do lançamento como SCHEDULED (agora ou na data escolhida). Quem envia é o executor,
 * pelo SendGate; o status só vira SENT com resposta do gateway.
 */
async function scheduleLaunchMessage(req: Request, res: Response, kind: "GROUPS" | "PRIVATE"): Promise<void> {
  const id = String(req.params.id);
  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }
  const { title, content, mediaUrl, pollOptions, pollMaxAnswers, mentionAll, linkPreview } = req.body;
  const type = String(req.body.type || "TEXT");
  // A tela manda targetGroups ALL|SPECIFIC + targetGroupIds; a API antiga, targetType + selectedGroupIds
  const specific = req.body.targetType === "SELECTED_GROUPS" || req.body.targetGroups === "SPECIFIC";
  const targetType = kind === "PRIVATE" ? "PRIVATE_ACTIVE_LEADS" : specific ? "SELECTED_GROUPS" : "ALL_GROUPS";
  const rawIds = req.body.selectedGroupIds ?? req.body.targetGroupIds;
  const selectedGroupIds: string[] = Array.isArray(rawIds) ? rawIds.map(String) : [];
  if (targetType === "SELECTED_GROUPS" && selectedGroupIds.length === 0) {
    res.status(400).json({ error: "Escolha pelo menos um grupo.", code: "NO_GROUPS_SELECTED" });
    return;
  }

  // Texto ou mídia (imagem, vídeo, áudio, documento). Mídia só pela Evolution API; a EvoGo recusa aqui.
  const body = parseLaunchMessageBody(type, content, mediaUrl);
  if (!body.ok) {
    res.status(body.status).json({ error: body.error, code: body.code });
    return;
  }
  const text = body.kind === "TEXT" ? body.text : body.caption;
  const sched = parseSchedule(req.body.scheduledAt);
  if (!sched.ok) {
    res.status(400).json({ error: "Data de agendamento inválida.", code: "INVALID_SCHEDULE" });
    return;
  }
  const when = sched.at ?? new Date();
  if (sched.at && when.getTime() < Date.now() - 60_000) {
    res.status(400).json({ error: "A data de agendamento já passou.", code: "SCHEDULE_IN_PAST" });
    return;
  }
  if (!isWithinSendingHours(when)) {
    res.status(422).json({ error: "Envios automáticos só saem entre 08h e 21h (horário de Brasília). Escolha outro horário.", code: "OUTSIDE_SENDING_HOURS" });
    return;
  }

  // Teto de destinatários já na criação (o executor confere de novo na hora do envio)
  let recipients: number;
  if (targetType === "PRIVATE_ACTIVE_LEADS") {
    const parts = await prisma.launchParticipant.findMany({ where: { launchId: id, status: "ACTIVE" }, select: { phone: true } });
    const phones = [...new Set(parts.map((p) => p.phone.replace(/\D/g, "")).filter((d) => d.length >= 10))];
    const out = await optedOutSet(launch.clientId, phones);
    recipients = phones.length - out.size;
  } else {
    const groups = await prisma.launchGroup.findMany({
      where: { launchId: id, status: { not: "PAUSED" }, ...(targetType === "SELECTED_GROUPS" ? { id: { in: selectedGroupIds } } : {}) },
      select: { whatsappGroupId: true, inviteUrl: true },
    });
    recipients = groups.filter(isRealGroup).length;
  }
  if (recipients === 0) {
    res.status(422).json({ error: targetType === "PRIVATE_ACTIVE_LEADS" ? "Nenhum participante ativo (sem opt-out) para receber." : "Nenhum grupo real do lançamento para receber.", code: "NO_RECIPIENTS" });
    return;
  }
  if (recipients > MAX_RECIPIENTS) {
    res.status(422).json({ error: `São ${recipients} destinatários; o teto por envio é ${MAX_RECIPIENTS}.`, code: "TOO_MANY_RECIPIENTS" });
    return;
  }

  const now = new Date();
  const gateway = await gatewayForClient(launch.clientId);
  if (body.kind !== "TEXT" && gateway?.provider === "evogo") {
    res.status(422).json({ error: EVOGO_NO_MEDIA, code: "MEDIA_NOT_SUPPORTED" });
    return;
  }
  const newMsg = await prisma.launchMessage.create({
    data: {
      id: genId(kind === "PRIVATE" ? "pmsg" : "msg"),
      launchId: id,
      title: String(title || (kind === "PRIVATE" ? "Mensagem Privada" : "Mensagem")).slice(0, 200),
      type,
      content: text,
      mediaUrl: body.kind === "TEXT" ? null : body.url,
      pollOptions: Array.isArray(pollOptions) ? pollOptions.map(String) : [],
      pollMaxAnswers: Number(pollMaxAnswers) || 1,
      scheduledAt: sched.at,
      status: "SCHEDULED",
      statusReason: gateway ? null : `${NOT_CONFIGURED}: a mensagem não sairá enquanto o gateway não for configurado`,
      targetType,
      selectedGroupIds,
      mentionAll: Boolean(mentionAll),
      linkPreview: Boolean(linkPreview),
      // Ritmo real é do SendGate (mínimo de MIN_INTERVAL_S por chip); estes campos só registram o pedido
      delayMinSeconds: Math.max(MIN_INTERVAL_S, Number(req.body.delayMinSeconds) || MIN_INTERVAL_S),
      delayMaxSeconds: Math.max(MIN_INTERVAL_S, Number(req.body.delayMaxSeconds) || 45),
      deliveries: toJson([]),
      createdByUserId: req.user?.id ?? null,
      createdAt: now,
      updatedAt: now,
    },
  });

  res.status(201).json({ success: true, message: newMsg, targetCount: recipients });
}

export async function createLaunchMessage(req: Request, res: Response): Promise<void> {
  await scheduleLaunchMessage(req, res, "GROUPS");
}

export async function cancelLaunchMessage(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const messageId = String(req.params.messageId);
  const msg = await prisma.launchMessage.findFirst({ where: { launchId: id, id: messageId } });
  if (!msg) {
    res.status(404).json({ error: "Mensagem não encontrada" });
    return;
  }
  if (msg.status !== "SCHEDULED" && msg.status !== "SENDING") {
    res.status(409).json({ error: "Só dá para cancelar mensagem agendada ou em envio", code: "NOT_CANCELABLE" });
    return;
  }

  // Cancela o que ainda não saiu; o que já saiu fica registrado (a mensagem vira PARTIAL/SENT no fechamento)
  const canceled = await prisma.$transaction(async (tx) => {
    const r = await tx.whatsAppOutbox.updateMany({
      where: { sourceType: "LAUNCH_MESSAGE", sourceId: msg.id, status: { in: ["PENDING", "RETRY"] } },
      data: { status: "CANCELED", statusReason: `cancelado por ${req.user?.id ?? "usuário"}` },
    });
    if (msg.status === "SCHEDULED") {
      await tx.launchMessage.updateMany({ where: { id: msg.id, status: "SCHEDULED" }, data: { status: "CANCELED", statusReason: null, updatedAt: new Date() } });
    }
    return r.count;
  });
  const updated = await prisma.launchMessage.findUnique({ where: { id: msg.id } });
  res.json({ success: true, message: updated, canceledRecipients: canceled });
}

export async function listPrivateMessages(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const messages = await prisma.launchMessage.findMany({
    where: { launchId: id, targetType: "PRIVATE_ACTIVE_LEADS" },
    orderBy: { createdAt: "asc" },
  });
  res.json({ messages });
}

export async function createPrivateMessage(req: Request, res: Response): Promise<void> {
  await scheduleLaunchMessage(req, res, "PRIVATE");
}

// ----------------------------------------------------------------------
// 7. AÇÕES AGENDADAS (spec 14.4)
// ----------------------------------------------------------------------
export async function listLaunchActions(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const actions = await prisma.launchScheduledGroupAction.findMany({
    where: { launchId: id },
    orderBy: { createdAt: "asc" },
  });
  res.json({ actions });
}

export async function createLaunchAction(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }
  const { applyToFuture, applyToAllGroups } = req.body;
  const type = String(req.body.type || "");
  const payload = typeof req.body.payload === "string" ? req.body.payload.trim() : "";
  const selectedGroupIds: string[] = Array.isArray(req.body.selectedGroupIds) ? req.body.selectedGroupIds.map(String) : [];

  if (!(ACTION_TYPES as readonly string[]).includes(type)) {
    res.status(400).json({ error: "Tipo de ação inválido", code: "INVALID_ACTION_TYPE" });
    return;
  }
  if ((type === "CHANGE_NAME" || type === "CHANGE_DESCRIPTION") && !payload) {
    res.status(400).json({ error: "Informe o novo texto", code: "INVALID_PAYLOAD" });
    return;
  }
  if (type === "CHANGE_PHOTO" && !isSafeHttpsUrl(payload)) {
    res.status(400).json({ error: "Foto: informe uma URL https://", code: "INVALID_PAYLOAD" });
    return;
  }
  const sched = parseSchedule(req.body.scheduledAt);
  if (!sched.ok) {
    res.status(400).json({ error: "Data de agendamento inválida.", code: "INVALID_SCHEDULE" });
    return;
  }
  const all = applyToAllGroups === undefined ? selectedGroupIds.length === 0 : Boolean(applyToAllGroups);
  if (!all) {
    const owned = await prisma.launchGroup.count({ where: { launchId: id, id: { in: selectedGroupIds } } });
    if (!selectedGroupIds.length || owned !== selectedGroupIds.length) {
      res.status(400).json({ error: "Escolha grupos deste lançamento", code: "INVALID_GROUPS" });
      return;
    }
  }

  const now = new Date();
  const gateway = await gatewayForClient(launch.clientId);
  const newAction = await prisma.launchScheduledGroupAction.create({
    data: {
      id: genId("act"),
      launchId: id,
      type,
      payload,
      scheduledAt: sched.at ?? now,
      applyToFuture: Boolean(applyToFuture),
      applyToAllGroups: all,
      selectedGroupIds: all ? [] : selectedGroupIds,
      status: "SCHEDULED",
      statusReason: gateway ? null : `${NOT_CONFIGURED}: a ação não será aplicada enquanto o gateway não for configurado`,
      createdByUserId: req.user?.id ?? null,
      createdAt: now,
    },
  });

  res.status(201).json({ success: true, action: newAction });
}

export async function cancelLaunchAction(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const actionId = String(req.params.actionId);
  const act = await prisma.launchScheduledGroupAction.findFirst({ where: { launchId: id, id: actionId } });
  if (!act) {
    res.status(404).json({ error: "Ação não encontrada" });
    return;
  }
  const r = await prisma.launchScheduledGroupAction.updateMany({
    where: { id: act.id, status: "SCHEDULED" },
    data: { status: "CANCELED" },
  });
  if (!r.count) {
    res.status(409).json({ error: "Só dá para cancelar ação ainda agendada", code: "NOT_CANCELABLE" });
    return;
  }
  const updated = await prisma.launchScheduledGroupAction.findUnique({ where: { id: act.id } });
  res.json({ success: true, action: updated });
}

// ----------------------------------------------------------------------
// 8. ANALYTICS, INBOX IA E WEBHOOKS (spec 15.2, 15.3, 15.4)
// ----------------------------------------------------------------------
export async function getLaunchAnalytics(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const launch = await findScopedLaunch(req, id);
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  const periodDays = req.query.period === "30d" ? 30 : req.query.period === "14d" ? 14 : 7;
  const days = lastDaysBrt(periodDays);
  const since7d = new Date(Date.now() - periodDays * 86_400_000);
  const [groups, statusCounts, totalClicks, visitors, series, utmRows, hourly] = await Promise.all([
    prisma.launchGroup.findMany({ where: { launchId: id }, orderBy: { createdAt: "asc" } }),
    prisma.launchParticipant.groupBy({ by: ["status"], where: { launchId: id }, _count: { _all: true } }),
    prisma.launchClick.count({ where: { launchId: id } }),
    uniqueVisitors(id),
    dailySeries(id, days[0].key, days[days.length - 1].key),
    prisma.$queryRaw<Array<{ source: string | null; medium: string | null; campaign: string | null; clicks: number; visitors: number; first: Date }>>`
      SELECT NULLIF(utm_source, '') AS source, NULLIF(utm_medium, '') AS medium, NULLIF(utm_campaign, '') AS campaign,
             count(*)::int AS clicks, count(DISTINCT visitor_id)::int AS visitors, min(created_at) AS first
        FROM launch_clicks WHERE launch_id = ${id}
       GROUP BY 1, 2, 3 ORDER BY first`,
    prisma.$queryRaw<Array<{ h: number; n: number }>>`
      SELECT extract(hour FROM joined_at AT TIME ZONE 'America/Sao_Paulo')::int AS h, count(*)::int AS n
        FROM launch_participants WHERE launch_id = ${id} AND joined_at >= ${since7d}
       GROUP BY 1`,
  ]);

  const totalEntries = statusCounts.reduce((acc, c) => acc + c._count._all, 0);
  const activeLeads = statusCounts.find((c) => c.status === "ACTIVE")?._count._all ?? 0;
  const totalExits = statusCounts.find((c) => c.status === "LEFT")?._count._all ?? 0;
  const today = series.find((r) => r.day === days[days.length - 1].key);
  const byHour = new Map(hourly.map((r) => [r.h, r.n]));

  // UTM: só cliques e visitantes únicos. Entrada não carrega o visitante até o grupo, então não há
  // "conversão por UTM" medida (o código antigo somava cliques como entradas: sempre 100%).
  const utmTable = utmRows.map((u) => ({
    source: u.source || "(direto)",
    medium: u.medium || "(nenhum)",
    campaign: u.campaign || "(nenhuma)",
    clicks: u.clicks,
    visitors: u.visitors,
  }));

  res.json({
    totalLeads: totalEntries,
    totalClicks,
    uniqueVisitors: visitors,
    totalEntries,
    conversionRatePct: ratePct(totalEntries, visitors),
    activeLeads,
    totalExits,
    retentionRatePct: ratePct(activeLeads, totalEntries),
    leads7d: series.reduce((a, r) => a + r.entries, 0),
    entriesToday: today?.entries ?? 0,
    exitsToday: today?.exits ?? 0,
    periodDays,
    // Entradas do período por hora do dia (BRT)
    hourlyFlow: Array.from({ length: 24 }, (_, h) => ({ hour: `${String(h).padStart(2, "0")}h`, count: byHour.get(h) ?? 0 })),
    groupPerformance: groups.map((g) => ({
      id: g.id,
      name: g.name,
      memberCount: g.memberCount,
      maxMembers: g.maxMembers,
      occupancyPct: g.maxMembers > 0 ? Math.round((g.memberCount / g.maxMembers) * 100) : null,
    })),
    utmTable,
    utmSources: utmTable.map((u) => ({
      source: u.source,
      count: u.visitors,
      pct: ratePct(u.visitors, visitors), // participação nos visitantes únicos
    })),
  });
}

export async function listLaunchInbox(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const status = req.query.status as string;
  const messages = await prisma.launchInboxMessage.findMany({
    where: { launchId: id, ...(status && status !== "ALL" ? { status } : {}) },
    orderBy: { receivedAt: "asc" },
  });
  res.json({ messages });
}

/** Atualiza um item da inbox do lançamento; null se não existir. */
async function updateInboxItem(
  launchId: string,
  itemId: string,
  build: (item: LaunchInboxMessage) => Prisma.LaunchInboxMessageUpdateInput
): Promise<LaunchInboxMessage | null> {
  const item = await prisma.launchInboxMessage.findFirst({ where: { launchId, id: itemId } });
  if (!item) return null;
  return prisma.launchInboxMessage.update({ where: { id: item.id }, data: build(item) });
}

export async function sendInboxReply(req: Request, res: Response): Promise<void> {
  const launch = await findScopedLaunch(req, String(req.params.id));
  const item = launch
    ? await prisma.launchInboxMessage.findFirst({ where: { launchId: launch.id, id: String(req.params.inboxId) } })
    : null;
  if (!launch || !item) {
    res.status(404).json({ error: "Mensagem não encontrada" });
    return;
  }
  if (!["PENDING", "FAILED", "NOT_SENT"].includes(item.status)) {
    res.status(409).json({ error: "Esta mensagem já foi respondida ou está na fila", code: "ALREADY_HANDLED" });
    return;
  }
  const text = String(req.body?.text || req.body?.replyText || item.suggestedReply || "").trim();
  const phone = item.participantPhone.replace(/\D/g, "");
  if (!text || phone.length < 10) {
    res.status(400).json({ error: "Resposta vazia ou telefone inválido", code: "INVALID_REPLY" });
    return;
  }

  // Resposta vai pela fila de envio; o status só vira SENT com resposta do gateway
  const gateway = await gatewayForClient(launch.clientId);
  const updated = await prisma.$transaction(async (tx) => {
    if (gateway) {
      await tx.whatsAppOutbox.deleteMany({ where: { sourceType: "LAUNCH_INBOX", sourceId: item.id, status: { in: ["FAILED", "NOT_SENT", "SKIPPED", "CANCELED"] } } });
      await tx.whatsAppOutbox.create({
        data: {
          id: genId("wob"),
          clientId: launch.clientId,
          instanceKey: launch.instanceKey,
          sourceType: "LAUNCH_INBOX",
          ...outboxPriorityData("LAUNCH_INBOX"),
          sourceId: item.id,
          launchId: launch.id,
          recipient: phone,
          recipientKind: "CONTACT",
          recipientName: item.participantName,
          text,
          expiresAt: new Date(Date.now() + MAX_HOLD_MS),
          createdByUserId: req.user?.id ?? null,
        },
      });
    }
    return tx.launchInboxMessage.update({
      where: { id: item.id },
      data: {
        status: gateway ? "QUEUED" : "NOT_SENT",
        statusReason: gateway ? null : NOT_CONFIGURED,
        replyText: text,
        repliedByUserId: req.user?.id ?? null,
      },
    });
  });

  res.status(gateway ? 202 : 200).json({ success: Boolean(gateway), item: updated });
}

export async function rejectInboxReply(req: Request, res: Response): Promise<void> {
  const item = await updateInboxItem(String(req.params.id), String(req.params.inboxId), () => ({
    status: "REJECTED",
  }));
  if (!item) {
    res.status(404).json({ error: "Mensagem não encontrada" });
    return;
  }

  res.json({ success: true, item });
}

export async function ignoreInboxReply(req: Request, res: Response): Promise<void> {
  const item = await updateInboxItem(String(req.params.id), String(req.params.inboxId), () => ({
    status: "IGNORED",
  }));
  if (!item) {
    res.status(404).json({ error: "Mensagem não encontrada" });
    return;
  }

  res.json({ success: true, item });
}

/** Webhook na tela: o segredo nunca volta inteiro (só os 4 últimos caracteres). */
function webhookView(w: { id: string; launchId: string; name: string; targetUrl: string; events: string[]; secret: string; enabled: boolean; createdAt: Date }) {
  return {
    id: w.id,
    launchId: w.launchId,
    name: w.name,
    url: w.targetUrl,
    events: w.events,
    isActive: w.enabled,
    secretLast4: w.secret.slice(-4),
    createdAt: w.createdAt.toISOString(),
  };
}

export async function listWebhooks(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const webhooks = await prisma.launchWebhook.findMany({
    where: { launchId: id },
    orderBy: { createdAt: "asc" },
  });
  res.json({ webhooks: webhooks.map(webhookView) });
}

export async function createWebhook(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "criar webhooks de saída")) return;
  const launch = await findScopedLaunch(req, String(req.params.id));
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }
  const targetUrl = String(req.body.targetUrl ?? req.body.url ?? "").trim();
  const problem = await webhookUrlProblem(targetUrl);
  if (problem) {
    res.status(400).json({ error: `URL do webhook: ${problem}`, code: "INVALID_WEBHOOK_URL" });
    return;
  }
  const events = (Array.isArray(req.body.events) ? req.body.events.map(String) : []).filter((e: string) =>
    (WEBHOOK_EVENTS as readonly string[]).includes(e),
  );
  if (!events.length) {
    res.status(400).json({ error: `Escolha pelo menos um evento (${WEBHOOK_EVENTS.join(", ")})`, code: "INVALID_EVENTS" });
    return;
  }
  // Segredo informado precisa ser forte; vazio = gerado com crypto
  const given = typeof req.body.secretToken === "string" ? req.body.secretToken.trim() : "";
  if (given && given.length < 24) {
    res.status(400).json({ error: "Segredo com pelo menos 24 caracteres (ou deixe em branco para gerar)", code: "WEAK_SECRET" });
    return;
  }
  const secret = given || newWebhookSecret();

  const newWebhook = await prisma.launchWebhook.create({
    data: {
      id: genId("whk"),
      launchId: launch.id,
      name: String(req.body.name || "Webhook").slice(0, 100),
      targetUrl,
      events,
      secret,
      enabled: true,
      createdAt: new Date(),
    },
  });

  // O segredo volta inteiro só aqui, para o usuário copiar
  res.status(201).json({ success: true, webhook: webhookView(newWebhook), secret });
}

export async function testWebhook(req: Request, res: Response): Promise<void> {
  if (denyAttendant(req, res, "testar webhooks de saída")) return;
  const id = String(req.params.id);
  const webhookId = String(req.params.webhookId);
  const webhook = await prisma.launchWebhook.findFirst({ where: { launchId: id, id: webhookId } });
  if (!webhook) {
    res.status(404).json({ error: "Webhook não encontrado" });
    return;
  }
  // Envio real e assinado. Ao usuário só volta entregue/falhou: status HTTP e erro de
  // rede do destino ficam no log (não viram oráculo de portas/serviços internos).
  const delivery = deliveryView(await deliverWebhook(webhook, "test", { message: "Teste de envio de webhook do Growth OS" }));
  res.json({ success: delivery.ok, delivery });
}

export async function listWebhookDeliveries(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const webhookId = String(req.params.webhookId);
  // Mais recentes primeiro (o mock fazia unshift), limitado a 20
  const deliveries = await prisma.launchWebhookDelivery.findMany({
    where: { launchId: id, webhookId },
    orderBy: { occurredAt: "desc" },
    take: 20,
  });
  res.json({ deliveries: deliveries.map(deliveryView) });
}

// ----------------------------------------------------------------------
// 10. COMPATIBILIDADE & WEBHOOK PARTICIPANTES DO WHATSAPP (spec 13.1)
// ----------------------------------------------------------------------
export async function listLaunchGroups(req: Request, res: Response): Promise<void> {
  const { launchId } = req.query;
  // Escopo obrigatório: por lançamento, ou pelos lançamentos de um cliente
  // (usuário de cliente fica sempre preso ao próprio cliente)
  const user = req.user;
  // Usuário restrito (cliente ou GESTOR) fica preso ao cliente-alvo
  const isClientUser = isScopedUser(user);
  const clientId = isClientUser ? user?.clientId || "__none__" : (req.query.clientId as string) || undefined;
  if (!launchId && !clientId) {
    res.status(400).json({ error: "launchId ou clientId é obrigatório" });
    return;
  }
  if (clientId && !(await requireScopedClient(req, res, clientId))) return;
  if (launchId && !(await findScopedLaunch(req, String(launchId)))) { res.status(404).json({ error: "Lançamento não encontrado" }); return; }
  let launchIds: string[] | undefined;
  if (clientId) {
    const launches = await prisma.launch.findMany({ where: { clientId }, select: { id: true } });
    launchIds = launches.map((l) => l.id);
  }
  const groups = await prisma.launchGroup.findMany({
    where: {
      ...(launchId ? { launchId: String(launchId) } : {}),
      ...(launchIds ? { launchId: launchId ? { in: launchIds.filter((id) => id === String(launchId)) } : { in: launchIds } } : {}),
    },
    orderBy: { createdAt: "asc" },
  });
  res.json({ groups });
}

export async function toggleGroupStatus(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const group = await prisma.launchGroup.findUnique({ where: { id } });
  if (!group || !(await findScopedLaunch(req, group.launchId))) {
    res.status(404).json({ error: "Grupo não encontrado" });
    return;
  }
  const updated = req.body.status
    ? await prisma.launchGroup.update({ where: { id }, data: { status: req.body.status } })
    : group;
  res.json({ success: true, group: updated });
}

/**
 * Webhook público de entrada/saída em grupo (aberto só com launch_webhooks em PUBLIC_INGEST_ENABLED).
 * Idempotente (participantTransition) e sem devolver dados: a resposta é sempre { ok: true }.
 */
export async function handleGroupParticipantWebhook(req: Request, res: Response): Promise<void> {
  const { groupId, name } = req.body ?? {};
  const action: "join" | "leave" = req.body?.action === "leave" ? "leave" : "join";
  const phone = String(req.body?.phone ?? "").replace(/\D/g, "");
  if (!groupId || typeof groupId !== "string" || phone.length < 10 || phone.length > 15) {
    res.status(400).json({ ok: false, error: "groupId e phone são obrigatórios" });
    return;
  }

  const group = await prisma.launchGroup.findUnique({ where: { id: groupId }, select: { launchId: true } });
  if (!group) {
    res.json({ ok: true }); // não revela se o grupo existe
    return;
  }
  const launchId = group.launchId;

  // Lock por (lançamento, telefone): eventos simultâneos do mesmo número não duplicam o participante
  const changed = await prisma.$transaction(async (tx) => {
    await acquireTxLock(tx, `launch-participant:${launchId}:${phone}`);
    const current = await tx.launchParticipant.findFirst({ where: { launchId, phone } });
    const t = participantTransition(current, groupId, action);
    if (!t.next) return null;
    const now = new Date();

    if (t.create) {
      await tx.launchParticipant.create({
        data: {
          id: genId("part"),
          launchId,
          phone,
          name: typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : null,
          groupIds: t.next.groupIds,
          status: "ACTIVE",
          engagementScore: 50,
          classification: "WARM",
          joinedAt: now,
        },
      });
    } else {
      // leftAt fica como histórico da última saída (reentrada não apaga)
      await tx.launchParticipant.update({
        where: { id: current!.id },
        data: {
          groupIds: t.next.groupIds,
          status: t.next.status,
          ...(t.next.status === "LEFT" ? { leftAt: now } : {}),
        },
      });
    }
    if (t.counterDelta === 1) {
      await tx.$executeRaw`
        UPDATE launch_groups SET member_count = LEAST(max_members, member_count + 1) WHERE id = ${groupId}`;
    } else if (t.counterDelta === -1) {
      await tx.$executeRaw`
        UPDATE launch_groups SET member_count = GREATEST(0, member_count - 1) WHERE id = ${groupId}`;
    }
    await refreshLaunchCounters(launchId, tx);
    return t.counterDelta;
  });

  // Webhooks de saída só quando algo mudou de verdade (evento repetido não dispara de novo)
  if (changed === 1) emitLaunchEvent(launchId, "lead.joined", { groupId, phone });
  else if (changed === -1) emitLaunchEvent(launchId, "lead.left", { groupId, phone });

  res.json({ ok: true });
}
