import { Prisma, Launch, LaunchGroup, LaunchParticipant } from "@prisma/client";
import { prisma, nowIso, genId } from "./db.js";
import { logger } from "../utils/logger.js";

export type RouteResultType = "NOT_FOUND" | "PAUSED" | "REDIRECT";

export interface RouteLaunchResult {
  type: RouteResultType;
  launch?: Launch;
  targetGroup?: LaunchGroup;
  targetUrl?: string;
  visitorId?: string;
  metaPixelId?: string | null;
  gtmContainerId?: string | null;
}

type Tx = Prisma.TransactionClient;

/**
 * Lock consultivo do Postgres, liberado automaticamente no fim da transação.
 * Serializa operações concorrentes sobre a mesma chave (ex: fila de criação de
 * grupos de um lançamento, participante de um telefone) sem precisar de
 * constraint UNIQUE no schema.
 */
export async function acquireTxLock(tx: Tx, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/**
 * Enfileira a criação de um novo grupo para o lançamento, caso ainda não exista
 * item PENDING/CREATING na fila. Atômico: dois cliques/eventos simultâneos não
 * geram dois itens na fila.
 * Retorna true se um item foi enfileirado.
 */
export async function enqueueGroupCreationIfIdle(launchId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await acquireTxLock(tx, `launch-queue:${launchId}`);
    const pending = await tx.launchQueueItem.count({
      where: { launchId, status: { in: ["PENDING", "CREATING"] } },
    });
    if (pending > 0) return false;

    const groupsCount = await tx.launchGroup.count({ where: { launchId } });
    await tx.launchQueueItem.create({
      data: {
        id: genId("que"),
        launchId,
        groupNumber: groupsCount + 1,
        status: "PENDING",
        createdAt: nowIso(),
      },
    });
    return true;
  });
}

/**
 * Recalcula os contadores agregados gravados no Launch (currentMembers,
 * maxMembers, groupCount, totalLeads, conversionRatePct) a partir das tabelas
 * de grupos, participantes e cliques. As rotas de leitura (list/get) também
 * recalculam na hora; isto mantém a linha gravada coerente.
 */
export async function refreshLaunchCounters(launchId: string, client: Tx | typeof prisma = prisma): Promise<void> {
  const [groupAgg, participants, clicks] = await Promise.all([
    client.launchGroup.aggregate({
      where: { launchId },
      _sum: { memberCount: true, maxMembers: true },
      _count: { _all: true },
    }),
    client.launchParticipant.count({ where: { launchId } }),
    client.launchClick.count({ where: { launchId } }),
  ]);

  await client.launch.updateMany({
    where: { id: launchId },
    data: {
      currentMembers: groupAgg._sum.memberCount ?? 0,
      maxMembers: groupAgg._sum.maxMembers ?? 0,
      groupCount: groupAgg._count._all,
      totalLeads: participants,
      conversionRatePct: clicks > 0 ? Number(((participants / clicks) * 100).toFixed(1)) : 0,
    },
  });
}

/** Classificação por pontuação de engajamento (spec 13.3). */
function classify(score: number): string {
  if (score >= 60) return "HOT";
  if (score >= 30) return "WARM";
  return "COOL";
}

class LaunchRouterService {
  /**
   * Roteamento Dinâmico para /l/:slug (spec 12.7)
   *
   * A escolha do grupo é feita no banco (where + orderBy), de forma que cada
   * clique enxerga um snapshot consistente dos grupos. O incremento de
   * memberCount NÃO acontece aqui (só quando o WhatsApp confirma a entrada, via
   * webhook de participantes), exatamente como no comportamento original.
   */
  public async routeVisitor(params: {
    slug: string;
    visitorId?: string;
    ipAddress?: string;
    userAgent?: string;
    utms?: Record<string, string>;
  }): Promise<RouteLaunchResult> {
    const launch = await prisma.launch.findUnique({ where: { slug: params.slug } });
    if (!launch) {
      return { type: "NOT_FOUND" };
    }

    // Regra 2: DRAFT, PAUSED ou CLOSED mostra aviso de inscrições pausadas sem registrar clique
    if (launch.status !== "ACTIVE") {
      return {
        type: "PAUSED",
        launch,
      };
    }

    // Regra 3 e 4: Escolha do grupo ativo
    const memberLimit = launch.memberLimitPerGroup || 1000;

    // Grupos com status = RECEIVING e abaixo do limite de membros
    // SEQUENTIAL: o de menor position | PROPORTIONAL: o de menor memberCount; empate, menor position
    let targetGroup: LaunchGroup | null = await prisma.launchGroup.findFirst({
      where: { launchId: launch.id, status: "RECEIVING", memberCount: { lt: memberLimit } },
      orderBy:
        launch.fillOrder === "SEQUENTIAL"
          ? [{ position: "asc" }]
          : [{ memberCount: "asc" }, { position: "asc" }],
    });

    if (!targetGroup) {
      // Regra 5: Nenhum grupo com vaga
      if (launch.autoCreateEnabled) {
        // Põe um grupo na fila de criação se não houver um na fila
        try {
          const queued = await enqueueGroupCreationIfIdle(launch.id);
          if (queued) {
            logger.info({ launchId: launch.id }, "Novo grupo adicionado à fila de criação automática.");
          }
        } catch (err) {
          // Falha na fila não pode derrubar o redirecionamento do lead
          logger.error({ err, launchId: launch.id }, "Falha ao enfileirar criação automática de grupo.");
        }
      }

      // Redireciona para o grupo não pausado de menor memberCount
      targetGroup = await prisma.launchGroup.findFirst({
        where: { launchId: launch.id, status: { not: "PAUSED" } },
        orderBy: [{ memberCount: "asc" }, { position: "asc" }],
      });
      if (!targetGroup) {
        // Se não houver nenhum grupo não pausado, mostra página de aviso
        return {
          type: "PAUSED",
          launch,
        };
      }
    }

    // Regra 3: Registra o clique para ACTIVE
    const visitorId = params.visitorId || `vis_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    try {
      await prisma.launchClick.create({
        data: {
          id: genId("clk"),
          launchId: launch.id,
          visitorId,
          utmSource: params.utms?.utm_source || null,
          utmMedium: params.utms?.utm_medium || null,
          utmCampaign: params.utms?.utm_campaign || null,
          assignedGroupId: targetGroup.id,
          createdAt: nowIso(),
        },
      });
    } catch (err) {
      // Rota pública: perder o registro de um clique é melhor que não redirecionar o lead
      logger.error({ err, launchId: launch.id }, "Falha ao registrar clique do lançamento.");
    }

    return {
      type: "REDIRECT",
      launch,
      targetGroup,
      targetUrl: targetGroup.inviteUrl,
      visitorId,
      metaPixelId: launch.metaPixelId,
      gtmContainerId: launch.gtmContainerId,
    };
  }

  /**
   * Monitor de Entradas e Saídas de Grupos
   *
   * memberCount/status do grupo são atualizados com um único UPDATE atômico
   * (sem read-modify-write), e o participante é criado/atualizado sob lock por
   * (lançamento, telefone) para evitar duplicidade em eventos simultâneos.
   */
  public async handleParticipantEvent(params: {
    launchId: string;
    groupId: string;
    participantPhone: string;
    action: "JOIN" | "LEAVE";
  }): Promise<void> {
    const { launchId, groupId, participantPhone, action } = params;
    const now = nowIso();

    const launch = await prisma.launch.findUnique({ where: { id: launchId } });

    await prisma.$transaction(async (tx) => {
      await acquireTxLock(tx, `launch-participant:${launchId}:${participantPhone}`);

      const participant: LaunchParticipant | null = await tx.launchParticipant.findFirst({
        where: { launchId, phone: participantPhone },
      });

      if (action === "JOIN") {
        // No SET do Postgres, as colunas à direita referem-se aos valores antigos
        await tx.$executeRaw`
          UPDATE launch_groups
             SET member_count = member_count + 1,
                 status = CASE WHEN member_count + 1 >= max_members AND status = 'RECEIVING'
                               THEN 'FULL' ELSE status END
           WHERE id = ${groupId}`;

        if (participant) {
          const groupIds = participant.groupIds.includes(groupId)
            ? participant.groupIds
            : [...participant.groupIds, groupId];
          const engagementScore = participant.engagementScore + 15; // spec 13.3: Entrou no grupo +15
          await tx.launchParticipant.update({
            where: { id: participant.id },
            data: {
              groupIds,
              status: "ACTIVE",
              engagementScore,
              classification: classify(engagementScore),
            },
          });
        } else {
          // Enriquecimento com CRM se o lead já existir (restrito ao cliente do lançamento)
          const crmLead = await tx.lead.findFirst({
            where: { phone: participantPhone, ...(launch ? { clientId: launch.clientId } : {}) },
            select: { id: true, name: true },
          });
          await tx.launchParticipant.create({
            data: {
              id: genId("prt"),
              launchId,
              phone: participantPhone,
              name: crmLead?.name || null,
              crmLeadId: crmLead?.id || null,
              groupIds: [groupId],
              status: "ACTIVE",
              engagementScore: 15,
              classification: "COOL",
              joinedAt: now,
              leftAt: null,
            },
          });
        }
      } else if (action === "LEAVE") {
        await tx.$executeRaw`
          UPDATE launch_groups
             SET member_count = member_count - 1,
                 status = CASE WHEN status = 'FULL' AND member_count - 1 < max_members
                               THEN 'RECEIVING' ELSE status END
           WHERE id = ${groupId} AND member_count > 0`;

        if (participant) {
          const groupIds = participant.groupIds.filter((gid) => gid !== groupId);
          await tx.launchParticipant.update({
            where: { id: participant.id },
            data:
              groupIds.length === 0
                ? {
                    groupIds,
                    status: "LEFT",
                    leftAt: now,
                    engagementScore: 0, // spec 13.3: Saiu do grupo zera
                    classification: "COLD",
                  }
                : { groupIds },
          });
        }
      }
    });

    await refreshLaunchCounters(launchId);

    // Auto-criação automática pós-entrada (spec 13.2)
    if (launch && launch.autoCreateEnabled && action === "JOIN") {
      const agg = await prisma.launchGroup.aggregate({
        where: { launchId, status: { not: "PAUSED" } },
        _sum: { memberCount: true, maxMembers: true },
      });
      const totalMembers = agg._sum.memberCount ?? 0;
      const totalCapacity = agg._sum.maxMembers ?? 0;

      if (totalCapacity > 0) {
        const occupancyPct = (totalMembers / totalCapacity) * 100;
        if (occupancyPct >= launch.autoCreateThresholdPercent) {
          await enqueueGroupCreationIfIdle(launchId);
        }
      }
    }
  }
}

export const launchRouterService = new LaunchRouterService();
