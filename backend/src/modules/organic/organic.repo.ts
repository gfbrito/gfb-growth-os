import type { OrganicComment, OrganicDailyMetric, OrganicStory, Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import type {
  AnsweredSource,
  CommentCategory,
  CommentRow,
  DailyMetricRow,
  MediaType,
  PeriodUniqueTotals,
  ReplyStatus,
  StoryRow,
  TokenStatusRow,
} from "./organic.domain.js";
import type { OrganicStoreData } from "./organic.store.js";

/**
 * Accessors for the organic tables (organic_daily_metrics, organic_stories,
 * organic_comments) and the token/stories columns of organic_stores.
 * Dates are YYYY-MM-DD in BRT (inclusive); timestamps in outputs are ISO strings.
 */

const BRT_OFFSET_MS = 3 * 3600_000; // America/Sao_Paulo = UTC−3 (no DST since 2019)

/** `@db.Date` write: "YYYY-MM-DD" → Date at 00:00 UTC. */
export function dateToDb(d: string): Date {
  return new Date(`${d}T00:00:00.000Z`);
}
/** `@db.Date` read: Date → "YYYY-MM-DD". */
export function dateFromDb(d: Date): string {
  return d.toISOString().slice(0, 10);
}
/** Instant of 00:00 BRT of a BRT date. */
export function brtDayStart(d: string): Date {
  return new Date(new Date(`${d}T00:00:00.000Z`).getTime() + BRT_OFFSET_MS);
}
/** BRT date (YYYY-MM-DD) of an instant. */
export function brtDateOf(at: Date): string {
  return new Date(at.getTime() - BRT_OFFSET_MS).toISOString().slice(0, 10);
}
function nextDay(d: string): string {
  const x = new Date(`${d}T12:00:00.000Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

const keyWhere = (clientId: string, igUserId: string) => ({ clientId, igUserId });

// ---------------------------------------------------------------------------
// Daily metrics
// ---------------------------------------------------------------------------
export function mapDailyRow(r: OrganicDailyMetric): DailyMetricRow {
  return {
    date: dateFromDb(r.date),
    reach: r.reach,
    reachNonFollower: r.reachNonFollower,
    views: r.views,
    interactions: r.interactions,
    engagedAccounts: r.engagedAccounts,
    profileLinksTaps: r.profileLinksTaps,
    newFollowers: r.newFollowers,
    lostFollowers: r.lostFollowers,
    reachPaid: r.reachPaid,
    viewsPaid: r.viewsPaid,
    followersCount: r.followersCount,
    followersCountAt: iso(r.followersCountAt),
    isProvisional: r.isProvisional,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Sorted asc. Includes rows that only carry a followers snapshot (all account metrics null). */
export async function listDailyMetrics(clientId: string, igUserId: string, from: string, to: string): Promise<DailyMetricRow[]> {
  const rows = await prisma.organicDailyMetric.findMany({
    where: { ...keyWhere(clientId, igUserId), date: { gte: dateToDb(from), lte: dateToDb(to) } },
    orderBy: { date: "asc" },
  });
  return rows.map(mapDailyRow);
}

/** Rows with account metrics (a followers-only snapshot row does not count as a day with data). */
const HAS_ACCOUNT_METRICS: Prisma.OrganicDailyMetricWhereInput = {
  OR: [{ reach: { not: null } }, { views: { not: null } }, { interactions: { not: null } }],
};

/** Coverage of days that have account metrics (reach, views or interactions). */
export async function getDailyCoverage(clientId: string, igUserId: string): Promise<{ first: string | null; last: string | null; count: number }> {
  const agg = await prisma.organicDailyMetric.aggregate({
    where: { ...keyWhere(clientId, igUserId), ...HAS_ACCOUNT_METRICS },
    _min: { date: true },
    _max: { date: true },
    _count: { _all: true },
  });
  return {
    first: agg._min.date ? dateFromDb(agg._min.date) : null,
    last: agg._max.date ? dateFromDb(agg._max.date) : null,
    count: agg._count._all,
  };
}

/** Days (asc) whose row has a followers_count snapshot. */
export async function listFollowerSnapshots(
  clientId: string,
  igUserId: string,
  from: string,
  to: string
): Promise<Array<{ date: string; followersCount: number; at: string }>> {
  const rows = await prisma.organicDailyMetric.findMany({
    where: { ...keyWhere(clientId, igUserId), date: { gte: dateToDb(from), lte: dateToDb(to) }, followersCount: { not: null } },
    orderBy: { date: "asc" },
    select: { date: true, followersCount: true, followersCountAt: true, updatedAt: true },
  });
  return rows.map((r) => ({
    date: dateFromDb(r.date),
    followersCount: r.followersCount as number,
    at: (r.followersCountAt ?? r.updatedAt).toISOString(),
  }));
}

/** Pure. Unique-account totals stored by the sync for exactly [from,to], or null. */
export function getPeriodTotals(data: OrganicStoreData, from: string, to: string): PeriodUniqueTotals | null {
  return data.totaisPeriodo?.[`${from}|${to}`] ?? null;
}

// ---------------------------------------------------------------------------
// Stories
// ---------------------------------------------------------------------------
export function mapStoryRow(r: OrganicStory): StoryRow {
  return {
    id: r.id,
    mediaType: r.mediaType as MediaType,
    postedAt: r.postedAt.toISOString(),
    permalink: r.permalink,
    mediaUrl: r.mediaUrl,
    thumbnailUrl: r.thumbnailUrl,
    views: r.views,
    reach: r.reach,
    replies: r.replies,
    shares: r.shares,
    follows: r.follows,
    profileVisits: r.profileVisits,
    totalInteractions: r.totalInteractions,
    navigationTotal: r.navigationTotal,
    tapForward: r.tapForward,
    tapBack: r.tapBack,
    swipeForward: r.swipeForward,
    tapExit: r.tapExit,
    lessThan5: r.lessThan5,
    metricsFinal: r.metricsFinal,
    lastFetchedAt: iso(r.lastFetchedAt),
  };
}

/** Filtered by the BRT date of postedAt (inclusive); sorted postedAt asc. */
export async function listStories(
  clientId: string,
  igUserId: string,
  opts: { from?: string; to?: string; limit?: number } = {}
): Promise<StoryRow[]> {
  const postedAt: Prisma.DateTimeFilter = {};
  if (opts.from) postedAt.gte = brtDayStart(opts.from);
  if (opts.to) postedAt.lt = brtDayStart(nextDay(opts.to));
  const rows = await prisma.organicStory.findMany({
    where: { ...keyWhere(clientId, igUserId), ...(opts.from || opts.to ? { postedAt } : {}) },
    orderBy: { postedAt: "asc" },
    ...(opts.limit && opts.limit > 0 ? { take: opts.limit } : {}),
  });
  return rows.map(mapStoryRow);
}

/** first/last = BRT dates of the earliest/latest stored story. */
export async function getStoriesCoverage(clientId: string, igUserId: string): Promise<{ first: string | null; last: string | null; count: number }> {
  const agg = await prisma.organicStory.aggregate({
    where: keyWhere(clientId, igUserId),
    _min: { postedAt: true },
    _max: { postedAt: true },
    _count: { _all: true },
  });
  return {
    first: agg._min.postedAt ? brtDateOf(agg._min.postedAt) : null,
    last: agg._max.postedAt ? brtDateOf(agg._max.postedAt) : null,
    count: agg._count._all,
  };
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------
export function mapCommentRow(r: OrganicComment): CommentRow {
  return {
    id: r.id,
    mediaId: r.mediaId,
    parentId: r.parentId,
    text: r.text,
    username: r.username,
    userId: r.userId,
    postedAt: r.postedAt.toISOString(),
    likeCount: r.likeCount,
    fromProfile: r.fromProfile,
    hidden: r.hidden,
    category: r.category as CommentCategory,
    replyStatus: r.replyStatus as ReplyStatus,
    answeredAt: iso(r.answeredAt),
    answeredSource: (r.answeredSource as AnsweredSource | null) ?? null,
    answeredBy: r.answeredBy,
    deletedAt: iso(r.deletedAt),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export interface ListCommentsOpts {
  status?: ReplyStatus | "ALL"; // default "ALL"
  categories?: CommentCategory[];
  search?: string; // ILIKE on text or username
  mediaId?: string;
  topLevelOnly?: boolean; // default true
  excludeFromProfile?: boolean; // default true
  excludeHidden?: boolean; // default true
  includeDeleted?: boolean; // default false (comments deleted on Instagram are excluded)
  order?: "asc" | "desc"; // by postedAt, default "desc"
  limit?: number;
  offset?: number; // default 50 / 0, limit max 500
}

export async function listComments(
  clientId: string,
  igUserId: string,
  opts: ListCommentsOpts = {}
): Promise<{ rows: CommentRow[]; total: number }> {
  const where: Prisma.OrganicCommentWhereInput = { ...keyWhere(clientId, igUserId) };
  if (opts.status && opts.status !== "ALL") where.replyStatus = opts.status;
  if (opts.categories && opts.categories.length) where.category = { in: opts.categories };
  if (opts.mediaId) where.mediaId = opts.mediaId;
  if (opts.topLevelOnly ?? true) where.parentId = null;
  if (opts.excludeFromProfile ?? true) where.fromProfile = false;
  if (opts.excludeHidden ?? true) where.hidden = false;
  if (!opts.includeDeleted) where.deletedAt = null;
  const search = opts.search?.trim();
  if (search) {
    where.OR = [
      { text: { contains: search, mode: "insensitive" } },
      { username: { contains: search, mode: "insensitive" } },
    ];
  }
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), 500);
  const offset = Math.max(Math.floor(opts.offset ?? 0), 0);
  const order = opts.order ?? "desc";
  const [total, rows] = await prisma.$transaction([
    prisma.organicComment.count({ where }),
    prisma.organicComment.findMany({
      where,
      orderBy: [{ postedAt: order }, { id: order }],
      skip: offset,
      take: limit,
    }),
  ]);
  return { rows: rows.map(mapCommentRow), total };
}

export async function getComment(clientId: string, igUserId: string, id: string): Promise<CommentRow | null> {
  const r = await prisma.organicComment.findUnique({ where: { clientId_igUserId_id: { clientId, igUserId, id } } });
  return r ? mapCommentRow(r) : null;
}

const ALL_CATEGORIES: CommentCategory[] = ["possivel_lead", "pergunta", "critica", "elogio", "marcou_alguem", "outros"];
const TWO_HOURS_MIN = 120;

/**
 * Base = top-level, !fromProfile, !hidden, not deleted on Instagram.
 * firstReplyMinutes and answeredWithin2h use only answeredSource in ("meta","painel"):
 * a manual mark records when someone clicked, not when the reply happened.
 */
export async function getCommentStats(
  clientId: string,
  igUserId: string
): Promise<{
  base: number;
  answered: number;
  ignored: number;
  pending: number;
  pendingByCategory: Record<CommentCategory, number>;
  firstReplyMinutes: number[];
  answeredWithin2h: number;
}> {
  const base: Prisma.OrganicCommentWhereInput = { ...keyWhere(clientId, igUserId), parentId: null, fromProfile: false, hidden: false, deletedAt: null };
  const [byStatus, byCategory, timed] = await prisma.$transaction([
    prisma.organicComment.groupBy({ by: ["replyStatus"], where: base, _count: { _all: true }, orderBy: { replyStatus: "asc" } }),
    prisma.organicComment.groupBy({
      by: ["category"],
      where: { ...base, replyStatus: "PENDING" },
      _count: { _all: true },
      orderBy: { category: "asc" },
    }),
    prisma.organicComment.findMany({
      where: { ...base, replyStatus: "ANSWERED", answeredSource: { in: ["meta", "painel"] }, answeredAt: { not: null } },
      select: { postedAt: true, answeredAt: true },
    }),
  ]);
  const count = (s: string) => {
    const g = byStatus.find((x) => x.replyStatus === s);
    return g && typeof g._count === "object" && g._count ? (g._count as { _all?: number })._all ?? 0 : 0;
  };
  const pendingByCategory = Object.fromEntries(ALL_CATEGORIES.map((c) => [c, 0])) as Record<CommentCategory, number>;
  for (const g of byCategory) {
    const n = typeof g._count === "object" && g._count ? (g._count as { _all?: number })._all ?? 0 : 0;
    if (g.category in pendingByCategory) pendingByCategory[g.category as CommentCategory] = n;
  }
  const firstReplyMinutes = timed
    .map((r) => ((r.answeredAt as Date).getTime() - r.postedAt.getTime()) / 60_000)
    .filter((m) => Number.isFinite(m) && m >= 0);
  const answered = count("ANSWERED");
  const ignored = count("IGNORED");
  const pending = count("PENDING");
  return {
    base: answered + ignored + pending,
    answered,
    ignored,
    pending,
    pendingByCategory,
    firstReplyMinutes,
    answeredWithin2h: firstReplyMinutes.filter((m) => m <= TWO_HOURS_MIN).length,
  };
}

/**
 * Atomic (updateMany + read back).
 * ANSWERED → answeredAt = opts.answeredAt ?? now, answeredSource = opts.source ?? "manual", answeredBy = opts.userId ?? null.
 *   A comment already answered by the profile on Instagram (source "meta") keeps its real reply data.
 * PENDING → clears answered*; refuses ("LOCKED") when current answeredSource === "meta".
 * IGNORED → clears answered*. Returns null if not found.
 */
export async function setCommentStatus(
  clientId: string,
  igUserId: string,
  id: string,
  status: ReplyStatus,
  opts: { source?: AnsweredSource; answeredAt?: Date; userId?: string } = {}
): Promise<CommentRow | null | "LOCKED"> {
  const pk = { clientId, igUserId, id };
  const now = new Date();
  if (status === "ANSWERED") {
    await prisma.organicComment.updateMany({
      // NULL-safe "not (ANSWERED by meta)"
      where: { ...pk, OR: [{ replyStatus: { not: "ANSWERED" } }, { answeredSource: null }, { answeredSource: { not: "meta" } }] },
      data: {
        replyStatus: "ANSWERED",
        answeredAt: opts.answeredAt ?? now,
        answeredSource: opts.source ?? "manual",
        answeredBy: opts.userId ?? null,
        updatedAt: now,
      },
    });
  } else if (status === "PENDING") {
    const res = await prisma.organicComment.updateMany({
      where: { ...pk, OR: [{ answeredSource: null }, { answeredSource: { not: "meta" } }] },
      data: { replyStatus: "PENDING", answeredAt: null, answeredSource: null, answeredBy: null, updatedAt: now },
    });
    if (res.count === 0) {
      const cur = await getComment(clientId, igUserId, id);
      if (!cur) return null;
      if (cur.answeredSource === "meta") return "LOCKED";
      return cur;
    }
  } else {
    await prisma.organicComment.updateMany({
      where: pk,
      data: { replyStatus: "IGNORED", answeredAt: null, answeredSource: null, answeredBy: null, updatedAt: now },
    });
  }
  return getComment(clientId, igUserId, id);
}

// ---------------------------------------------------------------------------
// Token / stories job status (columns of organic_stores)
// ---------------------------------------------------------------------------
export const EMPTY_TOKEN_STATUS: TokenStatusRow = {
  checkedAt: null,
  isValid: null,
  type: null,
  neverExpires: false,
  expiresAt: null,
  dataAccessExpiresAt: null,
  scopes: [],
  error: null,
};

export async function getTokenStatus(clientId: string, igUserId: string): Promise<TokenStatusRow> {
  const r = await prisma.organicStore.findUnique({
    where: { clientId_igUserId: { clientId, igUserId } },
    select: {
      tokenCheckedAt: true,
      tokenIsValid: true,
      tokenType: true,
      tokenNeverExpires: true,
      tokenExpiresAt: true,
      tokenDataAccessExpiresAt: true,
      tokenScopes: true,
      tokenError: true,
    },
  });
  if (!r) return { ...EMPTY_TOKEN_STATUS };
  return {
    checkedAt: iso(r.tokenCheckedAt),
    isValid: r.tokenIsValid,
    type: r.tokenType,
    neverExpires: r.tokenNeverExpires,
    expiresAt: iso(r.tokenExpiresAt),
    dataAccessExpiresAt: iso(r.tokenDataAccessExpiresAt),
    scopes: Array.isArray(r.tokenScopes) ? (r.tokenScopes as unknown[]).filter((s): s is string => typeof s === "string") : [],
    error: r.tokenError,
  };
}

export async function getLastStoriesSyncAt(clientId: string, igUserId: string): Promise<string | null> {
  const r = await prisma.organicStore.findUnique({
    where: { clientId_igUserId: { clientId, igUserId } },
    select: { lastStoriesSyncAt: true },
  });
  return iso(r?.lastStoriesSyncAt);
}
