/**
 * One-shot (per store) backfill: legacy JSON keys of organic_stores.data → tables.
 *   historicoDiario → organic_daily_metrics (metrics_source='legacy'; synthesized zeros → null;
 *                                            refetched by the sync within the last 90 days;
 *                                            existing rows with account metrics are never touched)
 *   stories         → organic_stories       (insert if missing)
 *   comentarios     → organic_comments      (insert if missing; legacy "answered" applied
 *                                            only to rows still PENDING with no source)
 * A store is processed until it succeeds once, then marked with data.backfillV1At and skipped
 * on later boots. Each pass is also idempotent. The legacy keys stay in the blob (backup).
 * Malformed items are skipped and counted; this function never throws for bad data.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { redact } from "./organic.graph.js";
import { patchOrganicData } from "./organic.store.js";
import { classificarComentario, resolvePreferences } from "./organic.service.js";
import type { CommentCategory, MediaType, OrganicPreferences } from "./organic.domain.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CHUNK = 500;
const DAY_MS = 86_400_000;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
const isoDate = (v: unknown): Date | null => {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t) : null;
};
const MEDIA_TYPES: MediaType[] = ["IMAGE", "VIDEO", "CAROUSEL_ALBUM"];

interface LegacyRow {
  client_id: string;
  ig_user_id: string;
  h: unknown;
  s: unknown;
  c: unknown;
  p: unknown;
  n_h: number | null;
  n_s: number | null;
  n_c: number | null;
}

type DailyInsert = {
  date: string;
  reach: number | null;
  reachNonFollower: number | null;
  interactions: number | null;
  views: number | null;
  engagedAccounts: number | null;
  profileLinksTaps: number | null;
  newFollowers: number | null;
  lostFollowers: number | null;
  isProvisional: boolean;
};

export function mapLegacyDaily(it: any): DailyInsert | null {
  if (!it || typeof it !== "object" || typeof it.data !== "string" || !DATE_RE.test(it.data) || !Number.isFinite(Date.parse(`${it.data}T00:00:00Z`))) return null;
  const alcance = num(it.alcance);
  const pct = typeof it.foraDaBolhaPct === "number" && Number.isFinite(it.foraDaBolhaPct) ? it.foraDaBolhaPct : null;
  // The old sync synthesized zeros: views/interações/contas engajadas = 0 when the totals call
  // failed, cliquesBio = 0 almost always, novosSeguidores from an off-by-one fallback.
  let views = num(it.views);
  let interactions = num(it.interacoes);
  let engagedAccounts = num(it.contasEngajadas);
  if ((views ?? 0) === 0 && (interactions ?? 0) === 0 && (engagedAccounts ?? 0) === 0) {
    views = null;
    interactions = null;
    engagedAccounts = null;
  }
  const taps = num(it.cliquesBio);
  // `perdidos` was only written when follows_and_unfollows succeeded.
  const followsOk = it.perdidos !== undefined && it.perdidos !== null;
  // 0/0 on a still-provisional day was the old sync's default when Meta had no data yet.
  const fakeZeroFollows = it.podeMudar === true && num(it.novosSeguidores) === 0 && num(it.perdidos) === 0;
  return {
    date: it.data,
    reach: alcance,
    reachNonFollower: alcance !== null && pct !== null ? Math.round((alcance * pct) / 100) : null,
    interactions,
    views,
    engagedAccounts,
    profileLinksTaps: taps !== null && taps > 0 ? taps : null,
    newFollowers: followsOk && !fakeZeroFollows ? num(it.novosSeguidores) : null,
    lostFollowers: followsOk && !fakeZeroFollows ? num(it.perdidos) : null,
    isProvisional: it.podeMudar === true,
  };
}

export function mapLegacyStory(it: any, clientId: string, igUserId: string, now: number): Prisma.OrganicStoryCreateManyInput | null {
  if (!it || typeof it !== "object" || typeof it.id !== "string" || !it.id) return null;
  const postedAt = isoDate(it.timestamp);
  if (!postedAt) return null;
  const mediaType = MEDIA_TYPES.includes(it.mediaType) ? (it.mediaType as MediaType) : "IMAGE";
  const thumb = typeof it.thumbnailUrl === "string" && it.thumbnailUrl ? it.thumbnailUrl : mediaType !== "VIDEO" && it.mediaUrl ? String(it.mediaUrl) : null;
  return {
    clientId,
    igUserId,
    id: it.id,
    mediaType,
    postedAt,
    permalink: typeof it.permalink === "string" && it.permalink ? it.permalink : null,
    mediaUrl: typeof it.mediaUrl === "string" && it.mediaUrl ? it.mediaUrl : null,
    thumbnailUrl: thumb,
    views: num(it.views),
    reach: num(it.reach),
    replies: num(it.replies),
    shares: num(it.shares),
    tapForward: num(it.tapsForward),
    tapBack: num(it.tapsBack),
    tapExit: num(it.exits),
    lessThan5: it.menosDe5 === true,
    metricsFinal: now - postedAt.getTime() > DAY_MS,
    lastFetchedAt: null,
  };
}

export function mapLegacyComment(
  it: any,
  clientId: string,
  igUserId: string,
  prefs: OrganicPreferences
): (Prisma.OrganicCommentCreateManyInput & { _answeredAt: Date | null }) | null {
  if (!it || typeof it !== "object" || typeof it.id !== "string" || !it.id || typeof it.midiaId !== "string" || !it.midiaId) return null;
  const postedAt = isoDate(it.timestamp);
  if (!postedAt) return null;
  const text = typeof it.texto === "string" ? it.texto : "";
  const answeredAt = isoDate(it.respondidoEm);
  let category: CommentCategory;
  try {
    category = classificarComentario(text, prefs);
  } catch {
    category = "outros";
  }
  return {
    clientId,
    igUserId,
    id: it.id,
    mediaId: it.midiaId,
    parentId: typeof it.paiId === "string" && it.paiId ? it.paiId : null,
    text,
    username: typeof it.usuario === "string" ? it.usuario : "",
    userId: typeof it.usuarioId === "string" && it.usuarioId ? it.usuarioId : null,
    postedAt,
    likeCount: num(it.likeCount) ?? 0,
    fromProfile: it.doPerfil === true,
    hidden: false,
    category,
    replyStatus: answeredAt ? "ANSWERED" : "PENDING",
    answeredAt,
    answeredSource: answeredAt ? "legacy" : null,
    answeredBy: null,
    _answeredAt: answeredAt,
  };
}

function chunks<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function backfillDaily(clientId: string, igUserId: string, rows: DailyInsert[]): Promise<number> {
  let touched = 0;
  for (const r of rows) {
    // Insert; if the day already has a row, fill it only when it carries no account metrics
    // (a followers-snapshot-only row). Rows with metrics written by the new sync always win.
    touched += await prisma.$executeRaw`
      INSERT INTO "organic_daily_metrics"
        ("client_id","ig_user_id","date","reach","reach_non_follower","views","interactions","engaged_accounts",
         "profile_links_taps","new_followers","lost_followers","is_provisional","metrics_source","updated_at")
      VALUES (${clientId}, ${igUserId}, ${r.date}::date, ${r.reach}, ${r.reachNonFollower}, ${r.views}, ${r.interactions},
              ${r.engagedAccounts}, ${r.profileLinksTaps}, ${r.newFollowers}, ${r.lostFollowers}, ${r.isProvisional}, 'legacy', NOW())
      ON CONFLICT ("client_id","ig_user_id","date") DO UPDATE SET
        "reach"              = EXCLUDED."reach",
        "reach_non_follower" = EXCLUDED."reach_non_follower",
        "views"              = EXCLUDED."views",
        "interactions"       = EXCLUDED."interactions",
        "engaged_accounts"   = EXCLUDED."engaged_accounts",
        "profile_links_taps" = EXCLUDED."profile_links_taps",
        "new_followers"      = EXCLUDED."new_followers",
        "lost_followers"     = EXCLUDED."lost_followers",
        "metrics_source"     = 'legacy'
      WHERE "organic_daily_metrics"."reach" IS NULL
        AND "organic_daily_metrics"."views" IS NULL
        AND "organic_daily_metrics"."interactions" IS NULL`;
  }
  return touched;
}

/** Backfills every organic_stores row. Returns rows inserted/filled per table. */
export async function runOrganicBackfill(): Promise<{ stores: number; daily: number; stories: number; comments: number }> {
  const totals = { stores: 0, daily: 0, stories: 0, comments: 0 };
  const legacy = await prisma.$queryRaw<LegacyRow[]>`
    SELECT "client_id", "ig_user_id",
           "data"->'historicoDiario' AS h, "data"->'stories' AS s, "data"->'comentarios' AS c, "data"->'preferencias' AS p,
           CASE WHEN jsonb_typeof("data"->'historicoDiario') = 'array' THEN jsonb_array_length("data"->'historicoDiario') END::int AS n_h,
           CASE WHEN jsonb_typeof("data"->'stories') = 'array' THEN jsonb_array_length("data"->'stories') END::int AS n_s,
           CASE WHEN jsonb_typeof("data"->'comentarios') = 'array' THEN jsonb_array_length("data"->'comentarios') END::int AS n_c
    FROM "organic_stores"
    WHERE jsonb_typeof("data") = 'object'
      AND ("data" ? 'historicoDiario' OR "data" ? 'stories' OR "data" ? 'comentarios')
      AND NOT ("data" ? 'backfillV1At')`;

  for (const row of legacy) {
    const clientId = row.client_id;
    const igUserId = row.ig_user_id;
    const stat = { daily: 0, stories: 0, comments: 0, legacyAnswered: 0, malformed: { daily: 0, stories: 0, comments: 0 } };
    try {
      // historicoDiario
      const hist = Array.isArray(row.h) ? row.h : [];
      const dailyRows: DailyInsert[] = [];
      const seenDates = new Set<string>();
      for (const it of hist) {
        const m = mapLegacyDaily(it);
        if (!m || seenDates.has(m.date)) {
          stat.malformed.daily++;
          continue;
        }
        seenDates.add(m.date);
        dailyRows.push(m);
      }
      stat.daily = await backfillDaily(clientId, igUserId, dailyRows);

      // stories
      const now = Date.now();
      const storyRows: Prisma.OrganicStoryCreateManyInput[] = [];
      const seenStories = new Set<string>();
      for (const it of Array.isArray(row.s) ? row.s : []) {
        const m = mapLegacyStory(it, clientId, igUserId, now);
        if (!m || seenStories.has(m.id)) {
          stat.malformed.stories++;
          continue;
        }
        seenStories.add(m.id);
        storyRows.push(m);
      }
      for (const part of chunks(storyRows, CHUNK)) {
        stat.stories += (await prisma.organicStory.createMany({ data: part, skipDuplicates: true })).count;
      }

      // comentarios
      let prefs: OrganicPreferences;
      try {
        prefs = resolvePreferences(row.p && typeof row.p === "object" ? (row.p as Partial<OrganicPreferences>) : null);
      } catch {
        prefs = resolvePreferences(null);
      }
      const commentRows: Prisma.OrganicCommentCreateManyInput[] = [];
      const answered: Array<{ id: string; at: Date }> = [];
      const seenComments = new Set<string>();
      for (const it of Array.isArray(row.c) ? row.c : []) {
        const m = mapLegacyComment(it, clientId, igUserId, prefs);
        if (!m || seenComments.has(m.id)) {
          stat.malformed.comments++;
          continue;
        }
        seenComments.add(m.id);
        const { _answeredAt, ...data } = m;
        commentRows.push(data);
        if (_answeredAt) answered.push({ id: m.id, at: _answeredAt });
      }
      for (const part of chunks(commentRows, CHUNK)) {
        stat.comments += (await prisma.organicComment.createMany({ data: part, skipDuplicates: true })).count;
      }
      // Rows created by the new sync before this backfill ran: keep the legacy "answered" mark,
      // but only where nothing has decided the status yet.
      for (const a of answered) {
        stat.legacyAnswered += (
          await prisma.organicComment.updateMany({
            where: { clientId, igUserId, id: a.id, replyStatus: "PENDING", answeredSource: null },
            data: { replyStatus: "ANSWERED", answeredSource: "legacy", answeredAt: a.at },
          })
        ).count;
      }

      // One-shot marker: later boots skip this store, so user actions (e.g. reopening a
      // legacy-answered comment) and the sync's NULLs are never overwritten again.
      await patchOrganicData(clientId, igUserId, { backfillV1At: new Date().toISOString() });
      totals.stores++;
      totals.daily += stat.daily;
      totals.stories += stat.stories;
      totals.comments += stat.comments;
      logger.info(
        {
          clientId,
          igUserId,
          legado: { historicoDiario: row.n_h, stories: row.n_s, comentarios: row.n_c },
          gravados: { daily: stat.daily, stories: stat.stories, comments: stat.comments, legacyAnswered: stat.legacyAnswered },
          validos: { daily: dailyRows.length, stories: storyRows.length, comments: commentRows.length },
          ignoradosMalformados: stat.malformed,
        },
        "Orgânico: backfill JSON → tabelas"
      );
    } catch (err) {
      logger.error({ clientId, igUserId, err: redact((err as Error)?.message || String(err)) }, "Orgânico: backfill falhou para esta conta (JSON intacto)");
    }
  }
  return totals;
}
