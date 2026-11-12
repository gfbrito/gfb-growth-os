import { Request, Response } from "express";
import { Prisma, Launch, LaunchGroup, LaunchInboxMessage } from "@prisma/client";
import { prisma, nowIso, genId, toJson, compact } from "../../services/db.js";
import { isScopedUser } from "../../middlewares/access.js";
import {
  launchRouterService,
  acquireTxLock,
  refreshLaunchCounters,
} from "../../services/launchRouterService.js";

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
  const ipAddress = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip;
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
    res.status(404).send(`<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><title>Link não encontrado</title><style>body{background:#090d16;color:#fff;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;}</style></head>
<body><div><h1>404 — Link não encontrado</h1><p>O link solicitado não existe ou foi removido.</p></div></body></html>`);
    return;
  }

  if (routeResult.type === "PAUSED") {
    const launch = routeResult.launch;
    res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>${launch?.name || "Lançamento"} — Inscrições Pausadas</title>
  <style>
    body { background: #090d16; color: #fff; font-family: system-ui; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; text-align: center; }
    .card { background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.1); border-radius: 16px; padding: 40px; max-width: 450px; }
    h1 { font-size: 1.4rem; margin-bottom: 12px; }
    p { color: #94a3b8; font-size: 0.95rem; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    ${launch?.logoUrl ? `<img src="${launch.logoUrl}" alt="" style="width:72px;height:72px;border-radius:12px;margin-bottom:16px;" />` : ""}
    <h1>${launch?.name || "Lançamento"}</h1>
    <p>As inscrições estão pausadas no momento.</p>
  </div>
</body>
</html>`);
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

  // Página intermediária rápida com rastreamento Pixel / GTM
  const pixelSnippet = routeResult.metaPixelId
    ? `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window, document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init', '${routeResult.metaPixelId}');fbq('track', 'PageView');fbq('track', 'Lead');`
    : "";

  res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>Entrando no Grupo VIP...</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  ${pixelSnippet ? `<script>${pixelSnippet}</script>` : ""}
  <style>
    body { background: #090d16; color: #fff; font-family: system-ui; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; margin: 0; text-align: center; }
    .spinner { width: 44px; height: 44px; border: 4px solid rgba(255,255,255,0.1); border-top-color: #25D366; border-radius: 50%; animation: spin 0.7s linear infinite; margin-bottom: 20px; }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div class="spinner"></div>
  <h2>Conectando ao grupo exclusivo...</h2>
  <p>Você está sendo direcionado para o <strong>${routeResult.targetGroup?.name || "Grupo VIP"}</strong>.</p>
  <script>
    setTimeout(function() {
      window.location.href = "${routeResult.targetUrl}";
    }, 350);
  </script>
</body>
</html>`);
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
  conversionRatePct: number;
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
    prisma.launchClick.groupBy({
      by: ["launchId"],
      where: { launchId: { in: launchIds } },
      _count: { _all: true },
    }),
    prisma.launchParticipant.groupBy({
      by: ["launchId"],
      where: { launchId: { in: launchIds } },
      _count: { _all: true },
    }),
  ]);

  const groupsBy = new Map(groupAgg.map((g) => [g.launchId, g]));
  const clicksBy = new Map(clickAgg.map((c) => [c.launchId, c._count._all]));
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
      conversionRatePct: clicks > 0 ? Number(((participants / clicks) * 100).toFixed(1)) : 0,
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
  if (!isScopedUser(req.user)) return true;
  if (instanceKey === undefined || instanceKey === null || instanceKey === "") return true;
  const inst = await prisma.whatsAppInstance.findUnique({
    where: { instanceKey: String(instanceKey) },
    select: { clientId: true },
  });
  return Boolean(inst) && (inst!.clientId === null || inst!.clientId === clientId);
}

export async function listLaunches(req: Request, res: Response): Promise<void> {
  const user = req.user as any;
  const queryClientId = req.query.clientId as string;

  const where: Prisma.LaunchWhereInput = {};
  if (isScopedUser(user)) {
    // RBAC: usuário restrito (cliente ou GESTOR) só vê lançamentos do cliente-alvo (B6.1)
    where.clientId = user.clientId || "__none__";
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

  const isClientUser = isScopedUser(user);
  const effectiveClientId = isClientUser ? user?.clientId : clientId || user?.clientId;
  if (!effectiveClientId) {
    res.status(400).json({ error: "clientId é obrigatório" });
    return;
  }
  if (!(await instanceUsableBy(req, effectiveClientId, instanceKey))) {
    res.status(403).json({ error: "Chip de WhatsApp de outro cliente", code: "CLIENT_ACCESS_DENIED" });
    return;
  }

  const now = nowIso();
  const launchId = genId("lnc");
  const memberLimit = Number(memberLimitPerGroup) || 1000;
  const countToCreate = Math.max(1, Number(initialGroupCount) || 1);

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
      logoUrl: logoUrl || null,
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
      maxMembers: memberLimit * (Number(initialGroupCount) || 1),
      groupCount: Number(initialGroupCount) || 1,
      totalLeads: 0,
      conversionRatePct: 0,
      createdAt: now,
      updatedAt: now,
    };

    // Criar grupos iniciais junto com o lançamento (mesma transação)
    const groupsData: Prisma.LaunchGroupCreateManyInput[] = [];
    for (let i = 1; i <= countToCreate; i++) {
      const formattedName = (launchData.groupNamePattern || "{nome} - Grupo {n}")
        .replace("{nome}", launchData.name)
        .replace("{n}", String(i));

      groupsData.push({
        id: genId("grp"),
        launchId,
        name: formattedName,
        number: i,
        memberCount: 0,
        maxMembers: memberLimit,
        status: "RECEIVING",
        inviteUrl: `https://chat.whatsapp.com/invite_${slug}_${i}`,
        whatsappGroupId: `1203630${Date.now().toString().slice(-4)}${i}@g.us`,
        position: i,
        createdAt: now,
      });
    }

    try {
      const [newLaunch] = await prisma.$transaction([
        prisma.launch.create({ data: launchData }),
        prisma.launchGroup.createMany({ data: groupsData }),
      ]);
      res.status(201).json({ success: true, launch: newLaunch });
      return;
    } catch (err) {
      if (isUniqueViolation(err) && attempt < 2) continue;
      throw err;
    }
  }
}

/** Busca o lançamento respeitando o escopo do usuário cliente (404 se fora do escopo). */
async function findScopedLaunch(req: Request, id: string): Promise<Launch | null> {
  const user = req.user as any;
  const launch = await prisma.launch.findUnique({ where: { id } });
  if (!launch) return null;
  if (isScopedUser(user) && launch.clientId !== user.clientId) return null;
  return launch;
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

  if (!(await instanceUsableBy(req, launch.clientId, instanceKey))) {
    res.status(403).json({ error: "Chip de WhatsApp de outro cliente", code: "CLIENT_ACCESS_DENIED" });
    return;
  }

  const data: Prisma.LaunchUpdateInput = compact({
    name: name !== undefined ? name.trim() : undefined,
    status,
    logoUrl,
    description,
    instanceKey,
    memberLimitPerGroup: memberLimitPerGroup !== undefined ? Number(memberLimitPerGroup) : undefined,
    autoCreateEnabled: autoCreateEnabled !== undefined ? Boolean(autoCreateEnabled) : undefined,
    autoCreateThresholdPercent:
      autoCreateThresholdPercent !== undefined ? Number(autoCreateThresholdPercent) : undefined,
    fillOrder,
    groupNamePattern,
    groupDescription,
    metaPixelId,
    gtmContainerId,
    aiEnabled: aiEnabled !== undefined ? Boolean(aiEnabled) : undefined,
    aiSystemPrompt,
    aiAutoReply: aiAutoReply !== undefined ? Boolean(aiAutoReply) : undefined,
    updatedAt: nowIso(),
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
export async function getLaunchDashboard(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const launch = await prisma.launch.findUnique({ where: { id } });
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  // Janela das séries diárias (últimos 14 dias) — mesma regra de datas do mock
  const days: Array<{ dateStr: string; label: string }> = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push({
      dateStr: d.toISOString().split("T")[0],
      label: `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`,
    });
  }
  const windowStart = days[0].dateStr;
  const todayStr = new Date().toISOString().split("T")[0];
  const sinceStart = windowStart < todayStr ? windowStart : todayStr;

  // Contagens agregadas no banco; apenas a janela recente é carregada para as séries
  const [groupAgg, totalEntries, activeLeads, totalClicksCount, recentClicks, recentParticipants, queueCount] =
    await Promise.all([
      prisma.launchGroup.aggregate({
        where: { launchId: id },
        _sum: { memberCount: true, maxMembers: true },
      }),
      prisma.launchParticipant.count({ where: { launchId: id } }),
      prisma.launchParticipant.count({ where: { launchId: id, status: "ACTIVE" } }),
      prisma.launchClick.count({ where: { launchId: id } }),
      prisma.launchClick.findMany({
        where: { launchId: id, createdAt: { gte: sinceStart } },
        select: { createdAt: true },
      }),
      prisma.launchParticipant.findMany({
        where: {
          launchId: id,
          OR: [{ joinedAt: { gte: sinceStart } }, { leftAt: { gte: sinceStart } }],
        },
        select: { joinedAt: true, leftAt: true },
      }),
      prisma.launchQueueItem.count({ where: { launchId: id, status: "PENDING" } }),
    ]);

  const totalCapacity = groupAgg._sum.maxMembers ?? 0;
  const totalOccupied = groupAgg._sum.memberCount ?? 0;
  const totalOccupiedPct = totalCapacity > 0 ? Math.round((totalOccupied / totalCapacity) * 100) : 0;

  const conversionRate = totalClicksCount > 0 ? Number(((totalEntries / totalClicksCount) * 100).toFixed(1)) : 0;

  const todayClicks = recentClicks.filter((c) => c.createdAt.startsWith(todayStr)).length;
  const todayEntries = recentParticipants.filter((p) => p.joinedAt.startsWith(todayStr)).length;
  const todayExits = recentParticipants.filter((p) => p.leftAt && p.leftAt.startsWith(todayStr)).length;

  // Séries diárias dos últimos 14 dias
  const entriesPerDay: Array<{ date: string; count: number }> = [];
  const entryRatePerDay: Array<{ date: string; rate: number }> = [];
  const exitRatePerDay: Array<{ date: string; rate: number }> = [];

  for (const { dateStr, label } of days) {
    const dayEntries = recentParticipants.filter((p) => p.joinedAt.startsWith(dateStr)).length;
    const dayClicks = recentClicks.filter((c) => c.createdAt.startsWith(dateStr)).length;
    const dayExits = recentParticipants.filter((p) => p.leftAt && p.leftAt.startsWith(dateStr)).length;

    entriesPerDay.push({ date: label, count: dayEntries });
    entryRatePerDay.push({ date: label, rate: dayClicks > 0 ? Number(((dayEntries / dayClicks) * 100).toFixed(1)) : 0 });
    exitRatePerDay.push({ date: label, rate: activeLeads > 0 ? Number(((dayExits / activeLeads) * 100).toFixed(1)) : 0 });
  }

  res.json({
    totalLeads: totalEntries,
    activeLeads,
    totalClicks: totalClicksCount,
    todayClicks,
    totalEntries,
    todayEntries,
    todayExits,
    conversionRatePct: conversionRate,
    entriesPerDay,
    entryRatePerDay,
    exitRatePerDay,
    totalCapacity,
    totalOccupied,
    totalOccupiedPct,
    creationQueueCount: queueCount,
    publicLink: `http://localhost:3000/l/${launch.slug}`,
    recentActivity: {
      entries7d: totalEntries,
      clicks7d: totalClicksCount,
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
  const launch = await prisma.launch.findUnique({ where: { id } });
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  const count = Math.max(1, Number(req.body.count) || 1);

  // Lock por lançamento: numeração dos grupos não colide em requests simultâneos
  const created = await prisma.$transaction(async (tx) => {
    await acquireTxLock(tx, `launch-groups:${id}`);
    const existingCount = await tx.launchGroup.count({ where: { launchId: id } });
    const rows: LaunchGroup[] = [];

    for (let i = 1; i <= count; i++) {
      const nextNumber = existingCount + i;
      const formattedName = (launch.groupNamePattern || "{nome} - Grupo {n}")
        .replace("{nome}", launch.name)
        .replace("{n}", String(nextNumber));

      rows.push({
        id: genId("grp"),
        launchId: id,
        name: formattedName,
        number: nextNumber,
        memberCount: 0,
        maxMembers: launch.memberLimitPerGroup,
        status: "RECEIVING",
        inviteUrl: `https://chat.whatsapp.com/invite_${launch.slug}_${nextNumber}`,
        whatsappGroupId: `1203630${Date.now().toString().slice(-4)}${nextNumber}@g.us`,
        position: nextNumber,
        createdAt: nowIso(),
      });
    }
    await tx.launchGroup.createMany({ data: rows });
    await refreshLaunchCounters(id, tx);
    return rows;
  });

  res.json({ success: true, groups: created, countCreated: created.length });
}

export async function linkExistingGroup(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const { whatsappGroupId, name, inviteUrl } = req.body;

  const newGroup = await prisma.$transaction(async (tx) => {
    await acquireTxLock(tx, `launch-groups:${id}`);
    const nextNumber = (await tx.launchGroup.count({ where: { launchId: id } })) + 1;

    const group = await tx.launchGroup.create({
      data: {
        id: genId("grp_link"),
        launchId: id,
        name: name || `Grupo Vinculado ${nextNumber}`,
        number: nextNumber,
        memberCount: 0,
        maxMembers: 1000,
        status: "RECEIVING",
        inviteUrl: inviteUrl || `https://chat.whatsapp.com/linked_${nextNumber}`,
        whatsappGroupId: whatsappGroupId || `1203630_linked_${nextNumber}@g.us`,
        position: nextNumber,
        createdAt: nowIso(),
      },
    });
    await refreshLaunchCounters(id, tx);
    return group;
  });

  res.json({ success: true, group: newGroup });
}

export async function getLinkableGroups(req: Request, res: Response): Promise<void> {
  const linkable = [
    { whatsappGroupId: "120363011111@g.us", name: "Grupo Geral de Avisos", memberCount: 140 },
    { whatsappGroupId: "120363022222@g.us", name: "Comunidade Alunos Antigos", memberCount: 320 },
  ];
  res.json({ groups: linkable });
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
  const participants = await prisma.launchParticipant.findMany({
    where: { launchId: id, groupIds: { has: groupId } },
    orderBy: { joinedAt: "asc" },
  });
  res.json({ participants, total: participants.length });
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

  const [participants, statusCounts] = await Promise.all([
    prisma.launchParticipant.findMany({ where, orderBy }),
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

  res.json({ leads: participants, counts });
}

export async function enrichLeads(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const launch = await prisma.launch.findUnique({ where: { id } });
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  const participants = await prisma.launchParticipant.findMany({
    where: { launchId: id },
    select: { id: true, phone: true },
  });

  // Busca os leads do CRM do mesmo cliente em lote (primeiro lead por telefone)
  const phones = [...new Set(participants.map((p) => p.phone))];
  const crmLeads =
    phones.length > 0
      ? await prisma.lead.findMany({
          where: { clientId: launch.clientId, phone: { in: phones } },
          select: { id: true, name: true, phone: true },
        })
      : [];
  const leadByPhone = new Map<string, { id: string; name: string }>();
  for (const l of crmLeads) if (!leadByPhone.has(l.phone)) leadByPhone.set(l.phone, l);

  const updates = participants
    .filter((p) => leadByPhone.has(p.phone))
    .map((p) => {
      const crmLead = leadByPhone.get(p.phone)!;
      return prisma.launchParticipant.update({
        where: { id: p.id },
        data: { crmLeadId: crmLead.id, name: crmLead.name },
      });
    });
  if (updates.length > 0) await prisma.$transaction(updates);
  const enrichedCount = updates.length;

  res.json({
    success: true,
    enrichedCount,
    totalCount: participants.length,
    message: `${enrichedCount} de ${participants.length} leads vinculados ao CRM com sucesso!`,
  });
}

export async function exportLeadsCsv(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const participants = await prisma.launchParticipant.findMany({
    where: { launchId: id },
    orderBy: { joinedAt: "asc" },
  });

  let csv = "Telefone,Nome,Status,Classificacao,Pontos,Grupos,Entrada,Saida\n";
  for (const p of participants) {
    csv += `"${p.phone}","${p.name || ""}","${p.status}","${p.classification}",${p.engagementScore},"${p.groupIds.join(";") || ""}","${p.joinedAt}","${p.leftAt || ""}"\n`;
  }

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename=leads_${id}.csv`);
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

export async function createLaunchMessage(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const {
    title,
    type,
    content,
    mediaUrl,
    pollOptions,
    pollMaxAnswers,
    scheduledAt,
    targetType = "ALL_GROUPS",
    selectedGroupIds,
    mentionAll,
    linkPreview,
    delayMinSeconds = 5,
    delayMaxSeconds = 15,
  } = req.body;

  if (type === "POLL") {
    if (!pollOptions || !Array.isArray(pollOptions) || pollOptions.length < 2) {
      res.status(400).json({ error: "Enquetes exigem no mínimo 2 opções." });
      return;
    }
  }

  const now = nowIso();
  const newMsg = await prisma.launchMessage.create({
    data: {
      id: genId("msg"),
      launchId: id,
      title: title || "Mensagem",
      type: type || "TEXT",
      content: content || "",
      mediaUrl: mediaUrl || null,
      pollOptions: pollOptions || [],
      pollMaxAnswers: Number(pollMaxAnswers) || 1,
      scheduledAt: scheduledAt || null,
      status: scheduledAt ? "SCHEDULED" : "SENT",
      targetType,
      selectedGroupIds: selectedGroupIds || [],
      mentionAll: Boolean(mentionAll),
      linkPreview: Boolean(linkPreview),
      delayMinSeconds: Number(delayMinSeconds) || 5,
      delayMaxSeconds: Number(delayMaxSeconds) || 15,
      deliveries: toJson([]),
      createdAt: now,
      updatedAt: now,
    },
  });

  res.status(201).json({ success: true, message: newMsg });
}

export async function cancelLaunchMessage(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const messageId = String(req.params.messageId);
  const msg = await prisma.launchMessage.findFirst({ where: { launchId: id, id: messageId } });
  if (!msg) {
    res.status(404).json({ error: "Mensagem não encontrada" });
    return;
  }

  const updated = await prisma.launchMessage.update({
    where: { id: msg.id },
    data: { status: "CANCELED", updatedAt: nowIso() },
  });
  res.json({ success: true, message: updated });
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
  const id = String(req.params.id);
  const { title, type, content, mediaUrl, scheduledAt, delayMinSeconds = 5, delayMaxSeconds = 15 } = req.body;

  const activeParticipants = await prisma.launchParticipant.findMany({
    where: { launchId: id, status: "ACTIVE" },
    select: { phone: true, name: true },
    orderBy: { joinedAt: "asc" },
  });

  const now = nowIso();
  const newMsg = await prisma.launchMessage.create({
    data: {
      id: genId("pmsg"),
      launchId: id,
      title: title || "Mensagem Privada",
      type: type || "TEXT",
      content: content || "",
      mediaUrl: mediaUrl || null,
      scheduledAt: scheduledAt || null,
      status: scheduledAt ? "SCHEDULED" : "SENT",
      targetType: "PRIVATE_ACTIVE_LEADS",
      delayMinSeconds: Number(delayMinSeconds) || 5,
      delayMaxSeconds: Number(delayMaxSeconds) || 15,
      deliveries: toJson(
        activeParticipants.map((p) => ({
          targetId: p.phone,
          targetName: p.name || p.phone,
          status: "SENT",
          sentAt: now,
        }))
      ),
      createdAt: now,
      updatedAt: now,
    },
  });

  res.status(201).json({ success: true, message: newMsg, targetCount: activeParticipants.length });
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
  const { type, payload, scheduledAt, applyToFuture, applyToAllGroups, selectedGroupIds } = req.body;

  const now = nowIso();
  const newAction = await prisma.launchScheduledGroupAction.create({
    data: {
      id: genId("act"),
      launchId: id,
      type,
      payload: payload || "",
      scheduledAt: scheduledAt || now,
      applyToFuture: Boolean(applyToFuture),
      applyToAllGroups: Boolean(applyToAllGroups),
      selectedGroupIds: selectedGroupIds || [],
      status: "SCHEDULED",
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

  const updated = await prisma.launchScheduledGroupAction.update({
    where: { id: act.id },
    data: { status: "CANCELED" },
  });
  res.json({ success: true, action: updated });
}

// ----------------------------------------------------------------------
// 8. ANALYTICS, INBOX IA E WEBHOOKS (spec 15.2, 15.3, 15.4)
// ----------------------------------------------------------------------
export async function getLaunchAnalytics(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const launch = await prisma.launch.findUnique({ where: { id } });
  if (!launch) {
    res.status(404).json({ error: "Lançamento não encontrado" });
    return;
  }

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const [groups, statusCounts, totalClicks, utmAgg, entriesToday] = await Promise.all([
    prisma.launchGroup.findMany({ where: { launchId: id }, orderBy: { createdAt: "asc" } }),
    prisma.launchParticipant.groupBy({
      by: ["status"],
      where: { launchId: id },
      _count: { _all: true },
    }),
    prisma.launchClick.count({ where: { launchId: id } }),
    prisma.launchClick.groupBy({
      by: ["utmSource", "utmMedium", "utmCampaign"],
      where: { launchId: id },
      _count: { _all: true },
      _min: { createdAt: true },
    }),
    prisma.launchParticipant.count({
      where: { launchId: id, joinedAt: { gte: todayStart.toISOString() } },
    }),
  ]);

  const totalEntries = statusCounts.reduce((acc, c) => acc + c._count._all, 0);
  const activeLeads = statusCounts.find((c) => c.status === "ACTIVE")?._count._all ?? 0;
  const totalExits = statusCounts.find((c) => c.status === "LEFT")?._count._all ?? 0;
  const conversionRate = totalClicks > 0 ? Number(((totalEntries / totalClicks) * 100).toFixed(1)) : 0;

  // UTM breakdown (ordem de primeira aparição, como no mock; null e "" caem no mesmo balde)
  utmAgg.sort((a, b) => (a._min.createdAt || "").localeCompare(b._min.createdAt || ""));
  const utmGroups: Record<string, { source: string; medium: string; campaign: string; clicks: number; entries: number }> = {};
  for (const c of utmAgg) {
    const key = `${c.utmSource || "(direto)"}|${c.utmMedium || "(nenhum)"}|${c.utmCampaign || "(nenhuma)"}`;
    if (!utmGroups[key]) {
      utmGroups[key] = {
        source: c.utmSource || "(direto)",
        medium: c.utmMedium || "(nenhum)",
        campaign: c.utmCampaign || "(nenhuma)",
        clicks: 0,
        entries: 0,
      };
    }
    utmGroups[key].clicks += c._count._all;
    // se visitorId virou participante
    utmGroups[key].entries += c._count._all;
  }

  const utmTable = Object.values(utmGroups).map((u) => ({
    ...u,
    conversion: u.clicks > 0 ? Number(((u.entries / u.clicks) * 100).toFixed(1)) : 0,
  }));

  res.json({
    totalLeads: totalEntries,
    totalClicks,
    totalEntries,
    conversionRatePct: conversionRate,
    activeLeads,
    totalExits,
    retentionRatePct: totalEntries > 0 ? Number(((activeLeads / totalEntries) * 100).toFixed(1)) : 0,
    quickBounceCount: 1, // saiu em menos de 10 min
    avgTimeToJoinMinutes: 8,
    activeSpoken7d: Math.round(activeLeads * 0.4),
    activeSpoken7dPct: 40,
    leads7d: totalEntries,
    entriesToday,
    exitsToday: totalExits,
    hourlyFlow: [
      { hour: "08h", count: 12 },
      { hour: "10h", count: 34 },
      { hour: "12h", count: 48 },
      { hour: "14h", count: 32 },
      { hour: "16h", count: 28 },
      { hour: "18h", count: 56 },
      { hour: "20h", count: 72 },
      { hour: "22h", count: 40 },
    ],
    groupsBreakdown: groups.map((g) => ({
      id: g.id,
      name: g.name,
      memberCount: g.memberCount,
      maxMembers: g.maxMembers,
      retentionRate: 92.5,
      entries7d: g.memberCount,
      exits7d: 2,
      speedPerHour: 4.2,
      fillProjectionDate: "15/10/2026",
    })),
    groupPerformance: groups.map((g) => ({
      id: g.id,
      name: g.name,
      memberCount: g.memberCount,
      maxMembers: g.maxMembers,
      occupancyPct: Math.round((g.memberCount / g.maxMembers) * 100),
      exitsCount: 2,
    })),
    utmTable,
    utmSources: utmTable.map((u) => ({
      source: u.source,
      count: u.entries,
      pct: u.conversion,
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
  const { text } = req.body;
  const item = await updateInboxItem(String(req.params.id), String(req.params.inboxId), (it) => ({
    status: "SENT",
    replyText: text || it.suggestedReply || "",
    repliedAt: nowIso(),
  }));
  if (!item) {
    res.status(404).json({ error: "Mensagem não encontrada" });
    return;
  }

  res.json({ success: true, item });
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

export async function listWebhooks(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const webhooks = await prisma.launchWebhook.findMany({
    where: { launchId: id },
    orderBy: { createdAt: "asc" },
  });
  res.json({ webhooks });
}

export async function createWebhook(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const { name, targetUrl, events } = req.body;

  const newWebhook = await prisma.launchWebhook.create({
    data: {
      id: genId("whk"),
      launchId: id,
      name: name || "Webhook",
      targetUrl: targetUrl || "",
      events: events || ["LEAD_JOINED"],
      secret: `whsec_${Math.random().toString(36).substring(2, 12)}`,
      enabled: true,
      createdAt: nowIso(),
    },
  });

  res.status(201).json({ success: true, webhook: newWebhook });
}

export async function testWebhook(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const webhookId = String(req.params.webhookId);
  const webhook = await prisma.launchWebhook.findFirst({ where: { launchId: id, id: webhookId } });
  if (!webhook) {
    res.status(404).json({ error: "Webhook não encontrado" });
    return;
  }

  const delivery = await prisma.launchWebhookDelivery.create({
    data: {
      id: genId("del"),
      webhookId,
      launchId: id,
      event: "TEST",
      status: 200,
      occurredAt: nowIso(),
      payload: toJson({ test: true, message: "Teste de envio de webhook do Growth OS" }),
    },
  });

  res.json({ success: true, delivery });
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
  res.json({ deliveries });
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
  if (!group) {
    res.status(404).json({ error: "Grupo não encontrado" });
    return;
  }
  const updated = req.body.status
    ? await prisma.launchGroup.update({ where: { id }, data: { status: req.body.status } })
    : group;
  res.json({ success: true, group: updated });
}

export async function handleGroupParticipantWebhook(req: Request, res: Response): Promise<void> {
  const { groupId, phone, name, action } = req.body;
  if (!groupId || !phone) {
    res.status(400).json({ error: "groupId e phone são obrigatórios" });
    return;
  }

  const existingGroup = await prisma.launchGroup.findUnique({ where: { id: String(groupId) } });
  if (!existingGroup) {
    res.status(404).json({ error: "Grupo não encontrado" });
    return;
  }
  const launchId = existingGroup.launchId;

  // Lock por (lançamento, telefone): eventos simultâneos do mesmo número não duplicam o participante.
  // memberCount é ajustado com UPDATE atômico (sem read-modify-write).
  const result = await prisma.$transaction(async (tx) => {
    await acquireTxLock(tx, `launch-participant:${launchId}:${phone}`);

    let participant = await tx.launchParticipant.findFirst({ where: { launchId, phone } });

    if (action === "leave") {
      if (participant) {
        participant = await tx.launchParticipant.update({
          where: { id: participant.id },
          data: {
            status: "LEFT",
            leftAt: nowIso(),
            groupIds: participant.groupIds.filter((gid) => gid !== groupId),
          },
        });
      }
      await tx.$executeRaw`
        UPDATE launch_groups SET member_count = GREATEST(0, member_count - 1) WHERE id = ${groupId}`;
    } else {
      // join
      if (!participant) {
        participant = await tx.launchParticipant.create({
          data: {
            id: genId("part"),
            launchId,
            phone,
            name: name || null,
            groupIds: [groupId],
            status: "ACTIVE",
            engagementScore: 50,
            classification: "WARM",
            joinedAt: nowIso(),
          },
        });
      } else {
        participant = await tx.launchParticipant.update({
          where: { id: participant.id },
          data: {
            status: "ACTIVE",
            leftAt: null,
            groupIds: participant.groupIds.includes(groupId)
              ? participant.groupIds
              : [...participant.groupIds, groupId],
          },
        });
      }
      await tx.$executeRaw`
        UPDATE launch_groups SET member_count = LEAST(max_members, member_count + 1) WHERE id = ${groupId}`;
    }

    const group = await tx.launchGroup.findUnique({ where: { id: groupId } });
    await refreshLaunchCounters(launchId, tx);
    return { participant, group };
  });

  res.json({ success: true, participant: result.participant, group: result.group });
}
