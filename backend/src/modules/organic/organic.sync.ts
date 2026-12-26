/**
 * Instagram sync (Graph API) of the "Orgânico" module.
 *
 * Full sync (syncInstagramAccount), per account, each stage persisted as it finishes:
 *   token check → profile (+ daily followers snapshot) → media + insights (accumulated)
 *   → stories → comments (table) → daily account metrics (table) → period unique totals
 *   → demographics → online followers → tags.
 * Light job (syncStoriesOnly), every 15 min: followers snapshot + account metrics of the last 3 days + stories.
 * Partial tasks: comments of posts up to 7 days (and posts whose count changed) every 30 min;
 *   post list + insights by post age (insightsDue) every hour.
 * Daily full run from 01:30 BRT (comments up to 90 days, gaps of the daily series, totals, audience, online, tags),
 *   retried every 30 min, at most 3 tries a day.
 * Scheduler (proximaTarefa): backfill first, then a tick every 5 min, one task per account per tick.
 *
 * Every stage has its own try/catch and reports a SyncCheck; a token error anywhere
 * aborts the sync and flags the token as invalid. Persisted messages are redacted.
 */
import type { Prisma } from "@prisma/client";
import { prisma, toJson } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { env } from "../../config/env.js";
import {
  GraphError,
  TOKEN_INVALID_MESSAGE,
  checkAndStoreTokenStatus,
  graphGet,
  graphGetAll,
  currentUsagePct,
  markTokenInvalid,
  redact,
} from "./organic.graph.js";
import { ensureOrganicStore, patchOrganicData, type OrganicStoreData } from "./organic.store.js";
import { brtDayStart, dateToDb, dateFromDb } from "./organic.repo.js";
import { runOrganicBackfill } from "./organic.backfill.js";
import { gravarComentariosDaConsulta, ponteAvisaMotor, postMonitorado } from "../instagram/commentPoll.js";
import { classificarComentario, resolvePreferences } from "./organic.service.js";
import { PERIOD_KEYS, addDays, resolvePeriod, todayBRT } from "./organic.metrics.js";
import type {
  CommentCategory,
  IgDemografiaItem,
  IgMidia,
  MediaProductType,
  MediaType,
  OrganicPreferences,
  PeriodUniqueTotals,
  SyncCheck,
} from "./organic.domain.js";
import { trackTimer } from "../../utils/shutdown.js";
import { pushSyncError } from "../push/push.events.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "../ops/heartbeat.js";

export type { SyncCheck } from "./organic.domain.js";

const MAX_MEDIA = 150;
const MAX_INSIGHT_CALLS = 120;
/** comments: the 30-min task reads posts up to 7 days old; the daily run up to 90 days */
const COMMENTS_TASK_DAYS = 7;
const COMMENTS_DAILY_DAYS = 90;
const COMMENTS_MAX_MEDIA = 60;
const COMMENTS_PER_MEDIA = 200;
const REPLIES_PER_COMMENT = 200;
const SYNC_DEADLINE_MS = 20 * 60_000;
const PROGRESS_MIN_INTERVAL_MS = 2_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * Post insights cadence by age (builds the growth curve without wasting calls):
 * up to 48 h → hourly · up to 30 days → daily · up to 90 days → weekly · up to 2 years → monthly · older → never
 * (a post never read is always due).
 */
export function insightsDue(timestamp: string, insightsAt: string | null | undefined, now: number): boolean {
  const last = insightsAt ? Date.parse(insightsAt) : NaN;
  if (!Number.isFinite(last)) return true;
  const age = now - Date.parse(timestamp);
  const since = now - last;
  if (!Number.isFinite(age)) return since >= 20 * HOUR_MS;
  if (age <= 48 * HOUR_MS) return since >= 50 * 60_000;
  if (age <= 30 * DAY_MS) return since >= 20 * HOUR_MS;
  if (age <= 90 * DAY_MS) return since >= 7 * DAY_MS - HOUR_MS;
  if (age <= 730 * DAY_MS) return since >= 30 * DAY_MS - HOUR_MS;
  return false;
}

type TriggerKind = "manual" | "scheduler" | "client_update";

class SyncAbort extends Error {}

interface Ctx {
  clientId: string;
  igUserId: string;
  token: string;
  username: string;
  deadline: number;
  checks: SyncCheck[];
  lastProgressAt: number;
  /** light background job: never writes progress to the store row */
  quiet?: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const errMsg = (err: unknown) => redact(err instanceof Error ? err.message : String(err));

function guard(ctx: Ctx) {
  if (Date.now() > ctx.deadline) throw new SyncAbort("Sincronização interrompida: passou de 20 minutos (etapas concluídas foram salvas)");
}

/** Token errors abort the whole sync; deadline aborts propagate. Everything else is handled by the caller. */
async function rethrowFatal(ctx: Ctx, err: unknown): Promise<void> {
  if (err instanceof SyncAbort) throw err;
  if (err instanceof GraphError && err.kind === "token") {
    await markTokenInvalid(ctx.clientId, err.message);
    throw new SyncAbort(TOKEN_INVALID_MESSAGE);
  }
}

function addCheck(ctx: Ctx, nome: string, status: SyncCheck["status"], detalhes: string) {
  ctx.checks.push({ nome, status, detalhes: redact(detalhes) });
}

function kindLabel(k: string): string {
  return k === "rate_limit" ? "limite de chamadas" : k === "permission" ? "sem permissão" : k === "not_found" ? "não encontrado" : k === "token" ? "token" : k === "transient" ? "erro temporário da Meta" : "outros";
}
function summarizeKinds(m: Map<string, number>): string {
  return [...m.entries()].map(([k, n]) => `${n} ${kindLabel(k)}`).join(", ");
}
function bump(m: Map<string, number>, err: unknown) {
  const k = err instanceof GraphError ? err.kind : "other";
  m.set(k, (m.get(k) ?? 0) + 1);
}

/** Unix seconds of 00:00 BRT of a BRT date. */
const brtStartUnix = (d: string) => Math.floor(brtDayStart(d).getTime() / 1000);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function setProgress(ctx: Ctx, stage: string, progress: number, total: number) {
  const now = Date.now();
  if (ctx.quiet || now - ctx.lastProgressAt < PROGRESS_MIN_INTERVAL_MS) return;
  ctx.lastProgressAt = now;
  await prisma.organicStore
    .update({
      where: { clientId_igUserId: { clientId: ctx.clientId, igUserId: ctx.igUserId } },
      data: { syncStage: stage, syncProgress: progress, syncTotal: total },
    })
    .catch(() => {});
}

/** Insights with decreasing metric sets (Meta refuses some metrics per media type/version). */
async function insightsWithFallback(
  id: string,
  token: string,
  metricSets: string[][],
  extra: Record<string, string | number> = {}
): Promise<Record<string, number>> {
  let lastErr: unknown;
  for (const metrics of metricSets) {
    try {
      const r = await graphGet(`${id}/insights`, token, { metric: metrics.join(","), ...extra });
      const out: Record<string, number> = {};
      for (const m of r.data || []) {
        const v = m.total_value?.value ?? m.values?.[0]?.value;
        if (typeof v === "number") out[m.name] = v;
      }
      return out;
    } catch (err) {
      lastErr = err;
      if (err instanceof GraphError && (err.kind === "token" || err.kind === "rate_limit")) throw err;
      if (err instanceof GraphError && /not available|before the business|does not support|not enough viewers/i.test(err.message)) break;
    }
  }
  throw lastErr;
}

/**
 * Paid slice (media_product_type = AD) of a total_value breakdown result.
 * null = Meta returned no breakdown rows (unknown, not zero); 0 = rows exist but none is AD.
 */
export function paidSlice(metric: any): number | null {
  const res = breakdownResults(metric);
  if (!Object.keys(res).length) return null;
  return res.AD ?? 0;
}

/** Results of a total_value breakdown: { DIMENSION: value }. */
function breakdownResults(metric: any): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of metric?.total_value?.breakdowns?.[0]?.results || []) {
    const k = String(r?.dimension_values?.[0] ?? "");
    if (k && typeof r.value === "number") out[k.toUpperCase()] = (out[k.toUpperCase()] ?? 0) + r.value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Locks (shared by the full sync and the stories job, per account)
// ---------------------------------------------------------------------------
const fullRunning = new Set<string>();
const storiesRunning = new Set<string>();
const chains = new Map<string, Promise<void>>();
const lockKey = (clientId: string, igUserId: string) => `${clientId}|${igUserId}`;

function runExclusive(key: string, fn: () => Promise<void>): Promise<void> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  chains.set(key, tail);
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return next;
}

export function isSyncRunning(clientId: string, igUserId: string): boolean {
  return fullRunning.has(lockKey(clientId, igUserId));
}

// ---------------------------------------------------------------------------
// Stage: profile
// ---------------------------------------------------------------------------
async function stageProfile(ctx: Ctx): Promise<void> {
  let perfil: any;
  try {
    perfil = await graphGet(ctx.igUserId, ctx.token, { fields: "id,username,followers_count,follows_count,media_count,profile_picture_url" });
  } catch (err) {
    await rethrowFatal(ctx, err);
    throw new SyncAbort(`A Meta recusou o acesso ao perfil: ${errMsg(err)}`);
  }
  const now = new Date();
  const followersCount = num(perfil.followers_count);
  if (typeof perfil.username === "string" && perfil.username) ctx.username = perfil.username;
  await patchOrganicData(ctx.clientId, ctx.igUserId, {
    username: ctx.username,
    followersCount,
    followsCount: num(perfil.follows_count),
    mediaCount: num(perfil.media_count),
    perfilColetadoEm: now.toISOString(),
    // Foto do perfil (logo da capa do relatório). A URL do CDN expira: é renovada a cada sync do perfil.
    profilePictureUrl: typeof perfil.profile_picture_url === "string" && perfil.profile_picture_url ? perfil.profile_picture_url : null,
  });
  if (followersCount !== null) {
    const today = todayBRT();
    // Only the followers snapshot columns; the account metrics of the day are untouched.
    await prisma.organicDailyMetric.upsert({
      where: { clientId_igUserId_date: { clientId: ctx.clientId, igUserId: ctx.igUserId, date: dateToDb(today) } },
      create: {
        clientId: ctx.clientId,
        igUserId: ctx.igUserId,
        date: dateToDb(today),
        followersCount,
        followersCountAt: now,
        isProvisional: true,
      },
      update: { followersCount, followersCountAt: now },
    });
  }
  // Rows created as provisional (e.g. a snapshot-only row whose daily fetch failed) stop being
  // provisional once the date is older than today−2 (BRT).
  await prisma.organicDailyMetric.updateMany({
    where: { clientId: ctx.clientId, igUserId: ctx.igUserId, isProvisional: true, date: { lt: dateToDb(addDays(todayBRT(), -2)) } },
    data: { isProvisional: false },
  });
  addCheck(ctx, "Perfil", "OK", `@${ctx.username} · ${followersCount ?? "—"} seguidores`);
}

// ---------------------------------------------------------------------------
// Stage: media + insights (accumulated by id, never dropped)
// ---------------------------------------------------------------------------
function mediaInsightSets(productType: MediaProductType): string[][] {
  return productType === "REELS"
    ? [
        ["reach", "views", "saved", "shares", "total_interactions", "ig_reels_avg_watch_time", "ig_reels_video_view_total_time"],
        ["reach", "views", "saved", "shares", "total_interactions"],
        ["reach", "saved", "total_interactions"],
      ]
    : [
        ["reach", "views", "saved", "shares", "total_interactions", "profile_visits", "follows"],
        ["reach", "views", "saved", "shares", "total_interactions"],
        ["reach", "saved", "total_interactions"],
      ];
}

async function stageMedia(ctx: Ctx, data: OrganicStoreData): Promise<IgMidia[]> {
  const NOME = "Publicações e métricas";
  try {
    await setProgress(ctx, "Lendo publicações", 0, 0);
    const raw = await graphGetAll(
      `${ctx.igUserId}/media`,
      ctx.token,
      { fields: "id,caption,media_type,media_product_type,permalink,media_url,thumbnail_url,timestamp,like_count,comments_count", limit: 50 },
      MAX_MEDIA
    );
    const anteriores = new Map(data.midias.map((m) => [m.id, m]));
    const fetched = new Map<string, IgMidia>();
    for (const m of raw) {
      if (!m?.id) continue;
      const mediaType = m.media_type as MediaType;
      const productType: MediaProductType =
        mediaType === "CAROUSEL_ALBUM" ? "CAROUSEL" : ((m.media_product_type as MediaProductType) || "FEED");
      const prev = anteriores.get(m.id);
      fetched.set(m.id, {
        ...(prev || {}),
        id: m.id,
        mediaType,
        mediaProductType: productType,
        legenda: m.caption || "",
        permalink: m.permalink || prev?.permalink || "",
        timestamp: m.timestamp,
        likeCount: num(m.like_count) ?? 0,
        commentsCount: num(m.comments_count) ?? 0,
        mediaUrl: m.media_url || "",
        thumbnailUrl: m.thumbnail_url || (mediaType !== "VIDEO" ? m.media_url : undefined) || undefined,
      });
    }

    // Insights: by post age (insightsDue); newest first; capped per run.
    const now = Date.now();
    const candidates = [...fetched.values()]
      .filter((m) => insightsDue(m.timestamp, m.insightsAt, now))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, MAX_INSIGHT_CALLS);
    const failures = new Map<string, number>();
    const mergeAll = (): IgMidia[] => {
      // Merge: fetched items + every previously stored item (never dropped).
      const out: IgMidia[] = [...fetched.values()];
      for (const old of data.midias) {
        if (fetched.has(old.id)) continue;
        // Legacy rows stored media_url (a video) as thumbnail for VIDEO: drop that.
        if (old.mediaType === "VIDEO" && old.thumbnailUrl && old.thumbnailUrl === old.mediaUrl) out.push({ ...old, thumbnailUrl: undefined });
        else out.push(old);
      }
      return out.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    };
    try {
    for (let i = 0; i < candidates.length; i++) {
      guard(ctx);
      const item = candidates[i];
      await setProgress(ctx, `Métricas das publicações ${i + 1}/${candidates.length}`, i, candidates.length);
      try {
        const ins = await insightsWithFallback(item.id, ctx.token, mediaInsightSets(item.mediaProductType));
        // A smaller fallback set must not erase metrics stored by an earlier, fuller collection.
        item.reach = ins.reach ?? item.reach ?? null;
        item.views = ins.views ?? item.views ?? null;
        item.saved = ins.saved ?? item.saved ?? null;
        item.shares = ins.shares ?? item.shares ?? null;
        item.totalInteractions = ins.total_interactions ?? item.totalInteractions ?? null;
        item.profileVisits = ins.profile_visits ?? item.profileVisits ?? null;
        item.follows = ins.follows ?? item.follows ?? null;
        item.avgWatchTimeMs = ins.ig_reels_avg_watch_time ?? item.avgWatchTimeMs ?? null;
        item.totalWatchTimeMs = ins.ig_reels_video_view_total_time ?? item.totalWatchTimeMs ?? null;
        item.insightsErro = null;
      } catch (err) {
        await rethrowFatal(ctx, err);
        bump(failures, err);
        item.insightsErro = errMsg(err).slice(0, 300);
        // previous metrics (if any) are kept; never a likes+comments fallback
      }
      item.insightsAt = new Date().toISOString();
    }
    } catch (err) {
      // Deadline/token abort inside the loop: persist what was fetched so far, then rethrow.
      await patchOrganicData(ctx.clientId, ctx.igUserId, { midias: mergeAll() }).catch((e) =>
        logger.warn({ clientId: ctx.clientId, igUserId: ctx.igUserId, err: errMsg(e) }, "Falha ao salvar publicações antes de abortar")
      );
      throw err;
    }

    const merged = mergeAll();
    await patchOrganicData(ctx.clientId, ctx.igUserId, { midias: merged });

    const nFail = [...failures.values()].reduce((a, b) => a + b, 0);
    addCheck(
      ctx,
      NOME,
      nFail === 0 ? "OK" : nFail < candidates.length ? "PARCIAL" : "ERRO",
      `${raw.length} publicações lidas · ${merged.length} guardadas · métricas atualizadas em ${candidates.length - nFail} de ${candidates.length}` +
        (nFail ? ` (falhas: ${summarizeKinds(failures)})` : "")
    );
    return merged;
  } catch (err) {
    await rethrowFatal(ctx, err);
    addCheck(ctx, NOME, "ERRO", errMsg(err));
    return data.midias;
  }
}

// ---------------------------------------------------------------------------
// Stage: stories (also the light job)
// ---------------------------------------------------------------------------
const STORY_METRIC_SETS = [
  ["reach", "views", "replies", "shares", "total_interactions", "follows", "profile_visits"],
  ["reach", "views", "replies", "shares"],
  ["reach", "replies"],
];
const NAV_KEYS: Record<string, "tapForward" | "tapBack" | "swipeForward" | "tapExit"> = {
  TAP_FORWARD: "tapForward",
  TAP_BACK: "tapBack",
  SWIPE_FORWARD: "swipeForward",
  TAP_EXIT: "tapExit",
};

async function stageStories(ctx: Ctx): Promise<{ ativos: number; comMetricas: number } | null> {
  const NOME = "Stories";
  try {
    const raw = await graphGetAll(`${ctx.igUserId}/stories`, ctx.token, { fields: "id,media_type,permalink,media_url,thumbnail_url,timestamp" }, 100);
    const listed = raw.filter((s: any) => s?.id && s?.timestamp);
    let comMetricas = 0;
    let menosDe5 = 0;
    const failures = new Map<string, number>();
    for (const s of listed) {
      guard(ctx);
      const mediaType = (s.media_type as MediaType) || "IMAGE";
      const metrics: Record<string, number | null> = {};
      let lessThan5: boolean | null = null;
      try {
        const ins = await insightsWithFallback(s.id, ctx.token, STORY_METRIC_SETS);
        metrics.reach = ins.reach ?? null;
        metrics.views = ins.views ?? null;
        metrics.replies = ins.replies ?? null;
        metrics.shares = ins.shares ?? null;
        metrics.totalInteractions = ins.total_interactions ?? null;
        metrics.follows = ins.follows ?? null;
        metrics.profileVisits = ins.profile_visits ?? null;
        lessThan5 = false;
        comMetricas++;
      } catch (err) {
        await rethrowFatal(ctx, err);
        if (err instanceof GraphError && (/not enough viewers|fewer than|menos de 5/i.test(err.message) || err.subcode === 2108006)) {
          lessThan5 = true;
          menosDe5++;
        } else bump(failures, err);
      }
      if (lessThan5 === false) {
        try {
          const nav = await graphGet(`${s.id}/insights`, ctx.token, {
            metric: "navigation",
            breakdown: "story_navigation_action_type",
            metric_type: "total_value",
          });
          const m = (nav.data || [])[0];
          const res = breakdownResults(m);
          metrics.navigationTotal = num(m?.total_value?.value);
          for (const [dim, field] of Object.entries(NAV_KEYS)) {
            // Meta omits zero-valued dimensions when other dimensions are present
            metrics[field] = dim in res ? res[dim] : Object.keys(res).length ? 0 : null;
          }
        } catch (err) {
          await rethrowFatal(ctx, err);
          bump(failures, err);
        }
      }
      const now = new Date();
      const thumb = s.thumbnail_url || (mediaType !== "VIDEO" ? s.media_url : null) || null;
      const nonNull = Object.fromEntries(Object.entries(metrics).filter(([, v]) => v !== null && v !== undefined)) as Record<string, number>;
      await prisma.organicStory.upsert({
        where: { clientId_igUserId_id: { clientId: ctx.clientId, igUserId: ctx.igUserId, id: s.id } },
        create: {
          clientId: ctx.clientId,
          igUserId: ctx.igUserId,
          id: s.id,
          mediaType,
          postedAt: new Date(s.timestamp),
          permalink: s.permalink || null,
          mediaUrl: s.media_url || null,
          thumbnailUrl: thumb,
          ...nonNull,
          lessThan5: lessThan5 === true,
          metricsFinal: false,
          lastFetchedAt: now,
        },
        update: {
          ...(s.permalink ? { permalink: s.permalink } : {}),
          ...(s.media_url ? { mediaUrl: s.media_url } : {}),
          ...(thumb ? { thumbnailUrl: thumb } : {}),
          ...nonNull,
          ...(lessThan5 !== null ? { lessThan5 } : {}),
          lastFetchedAt: now,
        },
      });
    }
    // Stories no longer listed have expired (or were deleted): their last metrics are final.
    const ids = listed.map((s: any) => String(s.id));
    await prisma.organicStory.updateMany({
      where: { clientId: ctx.clientId, igUserId: ctx.igUserId, metricsFinal: false, ...(ids.length ? { id: { notIn: ids } } : {}) },
      data: { metricsFinal: true },
    });
    await prisma.organicStore.update({
      where: { clientId_igUserId: { clientId: ctx.clientId, igUserId: ctx.igUserId } },
      data: { lastStoriesSyncAt: new Date() },
    });
    const total = await prisma.organicStory.count({ where: { clientId: ctx.clientId, igUserId: ctx.igUserId } });
    const nFail = [...failures.values()].reduce((a, b) => a + b, 0);
    addCheck(
      ctx,
      NOME,
      nFail === 0 ? "OK" : "PARCIAL",
      `${listed.length} stories ativos · ${comMetricas} com métricas` +
        (menosDe5 ? ` · ${menosDe5} com menos de 5 visualizações` : "") +
        ` · ${total} no histórico` +
        (nFail ? ` (falhas: ${summarizeKinds(failures)})` : "")
    );
    return { ativos: listed.length, comMetricas };
  } catch (err) {
    await rethrowFatal(ctx, err);
    addCheck(ctx, NOME, "ERRO", errMsg(err));
    return null;
  }
}

// ---------------------------------------------------------------------------
// Stage: comments (organic_comments)
// ---------------------------------------------------------------------------
export interface FetchedComment {
  id: string;
  mediaId: string;
  parentId: string | null;
  text: string;
  username: string;
  userId: string | null;
  postedAt: Date;
  likeCount: number;
  hidden: boolean;
  fromProfile: boolean;
}

export interface ExistingComment {
  id: string;
  text: string;
  likeCount: number;
  hidden: boolean;
  category: string;
  fromProfile: boolean;
  replyStatus: string;
  answeredSource: string | null;
}

export type NewComment = FetchedComment & {
  category: CommentCategory;
  replyStatus: "ANSWERED" | "PENDING";
  answeredAt: Date | null;
  answeredSource: "meta" | null;
};

/** Compara o que a Meta devolveu com o que já está gravado. Pura: quem chama escreve no banco. */
export function diffComments(
  rows: FetchedComment[],
  existing: ExistingComment[],
  classify: (t: string) => CommentCategory,
  profileReplyAt: Map<string, Date>,
): {
  toCreate: NewComment[];
  updated: Array<{ id: string; data: { text: string; likeCount: number; hidden: boolean; category: CommentCategory; fromProfile: boolean } }>;
  answered: Array<{ id: string; answeredAt: Date }>;
} {
  const byId = new Map(existing.map((e) => [e.id, e]));
  const toCreate: NewComment[] = [];
  const updated: Array<{ id: string; data: { text: string; likeCount: number; hidden: boolean; category: CommentCategory; fromProfile: boolean } }> = [];
  const answered: Array<{ id: string; answeredAt: Date }> = [];
  for (const r of rows) {
    const category = classify(r.text);
    const answeredAt = r.parentId === null ? profileReplyAt.get(r.id) : undefined;
    const ex = byId.get(r.id);
    if (!ex) {
      toCreate.push({
        ...r,
        category,
        replyStatus: answeredAt ? "ANSWERED" : "PENDING",
        answeredAt: answeredAt ?? null,
        answeredSource: answeredAt ? "meta" : null,
      });
      continue;
    }
    if (ex.text !== r.text || ex.likeCount !== r.likeCount || ex.hidden !== r.hidden || ex.category !== category || ex.fromProfile !== r.fromProfile) {
      updated.push({ id: r.id, data: { text: r.text, likeCount: r.likeCount, hidden: r.hidden, category, fromProfile: r.fromProfile } });
    }
    if (answeredAt && ex.replyStatus !== "IGNORED" && (ex.replyStatus === "PENDING" || ex.answeredSource === "manual" || ex.answeredSource === "legacy")) {
      answered.push({ id: r.id, answeredAt });
    }
  }
  return { toCreate, updated, answered };
}

/**
 * Passa os comentários lidos ao motor. Erro vira aviso no log e nunca conta como falha do Orgânico.
 * IG.poll: com IG_COMMENTS_POLL_ENABLED=1 a consulta periódica é a fonte dos posts marcados em automação dos últimos
 * 7 dias; a ponte avisa os mais velhos (ponteAvisaMotor) e os não marcados (postMonitorado; na dúvida, avisa: a
 * dedupe por id evita repetir). O corte de 2 h e do cadastro da conta fica em gravarComentariosDaConsulta, e só vale
 * com uma chave nova ligada.
 */
export async function avisarMotor(
  args: { clientId: string; igUserId: string; mediaId: string; rows: FetchedComment[]; mediaAt?: string },
  gravar: typeof gravarComentariosDaConsulta = gravarComentariosDaConsulta,
  agora: Date = new Date(),
  monitorado: (clientId: string, mediaId: string) => Promise<boolean> = postMonitorado,
): Promise<void> {
  if (!ponteAvisaMotor(args.mediaAt, agora) && (await monitorado(args.clientId, args.mediaId).catch(() => false))) return;
  const { mediaAt: _m, ...dados } = args;
  try {
    const r = await gravar(dados);
    if (r.gravados) logger.info({ clientId: args.clientId, mediaId: args.mediaId, gravados: r.gravados, jaExistiam: r.jaExistiam }, "Comentários enviados ao motor");
  } catch (err) {
    logger.warn({ clientId: args.clientId, mediaId: args.mediaId, lidos: args.rows.length, erro: err instanceof Error ? err.name : "erro" }, "Ponte de comentários para o motor falhou");
  }
}

async function stageComments(ctx: Ctx, midias: IgMidia[], prefs: OrganicPreferences, recentDays: number): Promise<void> {
  const NOME = "Comentários";
  try {
    const stored = await prisma.organicComment.groupBy({
      by: ["mediaId"],
      where: { clientId: ctx.clientId, igUserId: ctx.igUserId, deletedAt: null },
      _count: { _all: true },
      orderBy: { mediaId: "asc" },
    });
    const storedCount = new Map<string, number>();
    for (const g of stored) {
      const n = typeof g._count === "object" && g._count ? (g._count as { _all?: number })._all ?? 0 : 0;
      storedCount.set(g.mediaId, n);
    }
    const since = Date.now() - recentDays * DAY_MS;
    const alvo = midias
      .filter((m) => m.commentsCount > 0 && (Date.parse(m.timestamp) >= since || m.commentsCount > (storedCount.get(m.id) ?? 0)))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, COMMENTS_MAX_MEDIA);

    const isProfile = (from: any, username: string) =>
      (from?.id && String(from.id) === ctx.igUserId) || (!!ctx.username && username.toLowerCase() === ctx.username.toLowerCase());
    const classify = (t: string): CommentCategory => classificarComentario(t, prefs);

    let lidos = 0;
    let novos = 0;
    let respondidosMeta = 0;
    let removidos = 0;
    const failures = new Map<string, number>();
    for (let i = 0; i < alvo.length; i++) {
      guard(ctx);
      const m = alvo[i];
      await setProgress(ctx, `Comentários ${i + 1}/${alvo.length}`, i, alvo.length);
      try {
        const lista = await graphGetAll(
          `${m.id}/comments`,
          ctx.token,
          {
            fields: "id,text,username,timestamp,like_count,hidden,from{id,username},replies.limit(50){id,text,username,timestamp,like_count,from{id,username}}",
            limit: 50,
          },
          COMMENTS_PER_MEDIA
        );
        const rows: FetchedComment[] = [];
        const profileReplyAt = new Map<string, Date>();
        for (const c of lista) {
          if (!c?.id || !c.timestamp) continue;
          const username = String(c.username || c.from?.username || "");
          rows.push({
            id: String(c.id),
            mediaId: m.id,
            parentId: null,
            text: String(c.text || ""),
            username,
            userId: c.from?.id ? String(c.from.id) : null,
            postedAt: new Date(c.timestamp),
            likeCount: num(c.like_count) ?? 0,
            hidden: c.hidden === true,
            fromProfile: !!isProfile(c.from, username),
          });
          const replies: any[] = [...(c.replies?.data || [])];
          let next: string | undefined = c.replies?.paging?.next;
          while (next && replies.length < REPLIES_PER_COMMENT) {
            guard(ctx);
            const page: any = await graphGet(next, ctx.token);
            replies.push(...(page?.data || []));
            next = page?.paging?.next;
          }
          for (const r of replies.slice(0, REPLIES_PER_COMMENT)) {
            if (!r?.id || !r.timestamp) continue;
            const ru = String(r.username || r.from?.username || "");
            const fromProfile = !!isProfile(r.from, ru);
            const at = new Date(r.timestamp);
            rows.push({
              id: String(r.id),
              mediaId: m.id,
              parentId: String(c.id),
              text: String(r.text || ""),
              username: ru,
              userId: r.from?.id ? String(r.from.id) : null,
              postedAt: at,
              likeCount: num(r.like_count) ?? 0,
              hidden: false,
              fromProfile,
            });
            if (fromProfile) {
              const prev = profileReplyAt.get(String(c.id));
              if (!prev || at < prev) profileReplyAt.set(String(c.id), at);
            }
          }
        }
        lidos += rows.length;
        // Fully fetched media (no truncation): stored top-level comments that Meta no longer
        // returns were deleted on Instagram → deleted_at; ones that came back are restored.
        if (lista.length < COMMENTS_PER_MEDIA) {
          const topIds = rows.filter((r) => r.parentId === null).map((r) => r.id);
          const del = await prisma.organicComment.updateMany({
            where: {
              clientId: ctx.clientId,
              igUserId: ctx.igUserId,
              mediaId: m.id,
              parentId: null,
              deletedAt: null,
              ...(topIds.length ? { id: { notIn: topIds } } : {}),
            },
            data: { deletedAt: new Date() },
          });
          removidos += del.count;
          if (topIds.length) {
            await prisma.organicComment.updateMany({
              where: { clientId: ctx.clientId, igUserId: ctx.igUserId, id: { in: topIds }, deletedAt: { not: null } },
              data: { deletedAt: null },
            });
          }
        }
        if (!rows.length) continue;

        await avisarMotor({ clientId: ctx.clientId, igUserId: ctx.igUserId, mediaId: m.id, rows, mediaAt: m.timestamp });

        const existing = await prisma.organicComment.findMany({
          where: { clientId: ctx.clientId, igUserId: ctx.igUserId, id: { in: rows.map((r) => r.id) } },
          select: { id: true, text: true, likeCount: true, hidden: true, category: true, fromProfile: true, replyStatus: true, answeredSource: true },
        });
        const byId = new Map(existing.map((e) => [e.id, e]));
        const diff = diffComments(rows, existing, classify, profileReplyAt);
        respondidosMeta += diff.toCreate.filter((c) => c.answeredAt).length;
        for (const u of diff.updated) {
          await prisma.organicComment.update({
            where: { clientId_igUserId_id: { clientId: ctx.clientId, igUserId: ctx.igUserId, id: u.id } },
            data: u.data,
          });
        }
        for (const a of diff.answered) {
          // Conditional so a concurrent "ignore" from the panel always wins; sync never sets PENDING.
          const res = await prisma.organicComment.updateMany({
            where: {
              clientId: ctx.clientId,
              igUserId: ctx.igUserId,
              id: a.id,
              OR: [{ replyStatus: "PENDING" }, { replyStatus: "ANSWERED", answeredSource: { in: ["manual", "legacy"] } }],
            },
            data: { replyStatus: "ANSWERED", answeredSource: "meta", answeredAt: a.answeredAt, answeredBy: null, updatedAt: new Date() },
          });
          respondidosMeta += res.count;
        }
        const toCreate: Prisma.OrganicCommentCreateManyInput[] = diff.toCreate.map((c) => ({
          clientId: ctx.clientId,
          igUserId: ctx.igUserId,
          ...c,
        }));
        if (toCreate.length) {
          const res = await prisma.organicComment.createMany({ data: toCreate, skipDuplicates: true });
          novos += res.count;
        }
      } catch (err) {
        await rethrowFatal(ctx, err);
        bump(failures, err);
      }
    }
    const nFail = [...failures.values()].reduce((a, b) => a + b, 0);
    addCheck(
      ctx,
      NOME,
      nFail === 0 ? "OK" : nFail < alvo.length ? "PARCIAL" : "ERRO",
      `${lidos} comentários e respostas lidos de ${alvo.length} publicações · ${novos} novos · ${respondidosMeta} respondidos pelo perfil` +
        (removidos ? ` · ${removidos} apagados no Instagram` : "") +
        (nFail ? ` (falhas em ${nFail} publicações: ${summarizeKinds(failures)})` : "")
    );
  } catch (err) {
    await rethrowFatal(ctx, err);
    addCheck(ctx, NOME, "ERRO", errMsg(err));
  }
}

// ---------------------------------------------------------------------------
// Stage: daily account metrics (organic_daily_metrics)
// ---------------------------------------------------------------------------
/** Days to fetch: missing in the last 30, the last 4 (Meta may adjust), up to 15 older missing within 90. */
export function pickDailyDays(today: string, haveData: Set<string>): string[] {
  const days = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const d = addDays(today, -i);
    if (i <= 3 || !haveData.has(d)) days.add(d);
  }
  let older = 0;
  for (let i = 30; i < 90 && older < 15; i++) {
    const d = addDays(today, -i);
    if (!haveData.has(d)) {
      days.add(d);
      older++;
    }
  }
  return [...days].sort();
}

/** recentOnly: just today and the 2 previous days (the light 15-min job); otherwise the 90-day catch-up. */
async function stageDaily(ctx: Ctx, recentOnly = false): Promise<void> {
  const NOME = "Métricas diárias da conta";
  try {
    const today = todayBRT();
    const existing = await prisma.organicDailyMetric.findMany({
      where: {
        clientId: ctx.clientId,
        igUserId: ctx.igUserId,
        date: { gte: dateToDb(addDays(today, -89)) },
        // Rows imported from the legacy JSON (metrics_source = 'legacy') count as missing, so the
        // sync refetches them (the legacy series has synthesized zeros).
        AND: [
          { OR: [{ reach: { not: null } }, { views: { not: null } }, { interactions: { not: null } }] },
          { OR: [{ metricsSource: null }, { metricsSource: { not: "legacy" } }] },
        ],
      },
      select: { date: true },
    });
    const have = new Set(existing.map((r) => dateFromDb(r.date)));
    const dias = recentOnly ? [addDays(today, -2), addDays(today, -1), today] : pickDailyDays(today, have);
    const provisionalFrom = addDays(today, -2);
    let okDays = 0;
    const failures = new Map<string, number>();
    for (let i = 0; i < dias.length; i++) {
      guard(ctx);
      const dia = dias[i];
      await setProgress(ctx, `Métricas diárias ${i + 1}/${dias.length}`, i, dias.length);
      const janela = { period: "day", metric_type: "total_value", since: brtStartUnix(dia), until: brtStartUnix(addDays(dia, 1)) };
      const v: {
        views?: number | null;
        interactions?: number | null;
        engagedAccounts?: number | null;
        profileLinksTaps?: number | null;
        reach?: number | null;
        reachNonFollower?: number | null;
        newFollowers?: number | null;
        lostFollowers?: number | null;
        reachPaid?: number | null;
        viewsPaid?: number | null;
      } = {};
      let anyOk = false;

      try {
        const tot = await insightsWithFallback(ctx.igUserId, ctx.token, [["views", "total_interactions", "accounts_engaged"], ["views", "total_interactions"], ["total_interactions"]], janela);
        v.views = tot.views ?? null;
        v.interactions = tot.total_interactions ?? null;
        v.engagedAccounts = tot.accounts_engaged ?? null;
        anyOk = true;
      } catch (err) {
        await rethrowFatal(ctx, err);
        bump(failures, err);
      }
      try {
        const r = await graphGet(`${ctx.igUserId}/insights`, ctx.token, { metric: "profile_links_taps", breakdown: "contact_button_type", ...janela });
        const m = (r.data || [])[0];
        const res = breakdownResults(m);
        const vals = Object.values(res);
        v.profileLinksTaps = vals.length ? vals.reduce((a, b) => a + b, 0) : num(m?.total_value?.value);
      } catch (err) {
        await rethrowFatal(ctx, err);
        bump(failures, err);
      }
      try {
        const r = await graphGet(`${ctx.igUserId}/insights`, ctx.token, { metric: "reach", breakdown: "follow_type", ...janela });
        const m = (r.data || [])[0];
        const res = breakdownResults(m);
        const hasRes = Object.keys(res).length > 0;
        v.reach = num(m?.total_value?.value) ?? (hasRes ? Object.values(res).reduce((a, b) => a + b, 0) : null);
        v.reachNonFollower = "NON_FOLLOWER" in res ? res.NON_FOLLOWER : hasRes ? 0 : v.reach === 0 ? 0 : null;
        anyOk = true;
      } catch (err) {
        await rethrowFatal(ctx, err);
        bump(failures, err);
      }
      if (env.ORGANIC_SPLIT_PAID) {
        // Optional: a refusal or error leaves reach_paid/views_paid null (current behaviour, nothing is counted as failure).
        try {
          const r = await graphGet(`${ctx.igUserId}/insights`, ctx.token, { metric: "reach,views", breakdown: "media_product_type", ...janela });
          const byName = new Map<string, any>((r.data || []).map((m: any) => [String(m?.name), m]));
          v.reachPaid = paidSlice(byName.get("reach"));
          v.viewsPaid = paidSlice(byName.get("views"));
        } catch (err) {
          await rethrowFatal(ctx, err);
          logger.warn({ clientId: ctx.clientId, dia, err: errMsg(err) }, "Orgânico: breakdown media_product_type indisponível, mantendo só o total");
        }
      }
      let followsOk = false;
      try {
        const r = await graphGet(`${ctx.igUserId}/insights`, ctx.token, { metric: "follows_and_unfollows", breakdown: "follow_type", ...janela });
        const m = (r.data || [])[0];
        const res = breakdownResults(m);
        const hasRes = Object.keys(res).length > 0;
        const total = num(m?.total_value?.value);
        void total;
        // No breakdown results = Meta has no data for the day (not "0"): null, written explicitly below.
        v.newFollowers = hasRes ? res.FOLLOWER ?? 0 : null;
        v.lostFollowers = hasRes ? res.NON_FOLLOWER ?? 0 : null;
        followsOk = true;
      } catch (err) {
        await rethrowFatal(ctx, err);
        bump(failures, err);
      }

      if (!anyOk) continue;
      okDays++;
      const isProvisional = dia >= provisionalFrom;
      // Create: nulls for what failed. Update: only overwrite with values fetched now
      // (a failed call never erases a value fetched earlier).
      const fetched = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined));
      const create = {
        views: null,
        interactions: null,
        engagedAccounts: null,
        profileLinksTaps: null,
        reach: null,
        reachNonFollower: null,
        newFollowers: null,
        lostFollowers: null,
        reachPaid: null,
        viewsPaid: null,
        ...v,
      };
      if (!followsOk) {
        create.newFollowers = null;
        create.lostFollowers = null;
      }
      await prisma.organicDailyMetric.upsert({
        where: { clientId_igUserId_date: { clientId: ctx.clientId, igUserId: ctx.igUserId, date: dateToDb(dia) } },
        create: { clientId: ctx.clientId, igUserId: ctx.igUserId, date: dateToDb(dia), ...create, isProvisional, metricsSource: "sync" },
        // When follows_and_unfollows answered, its result (even null) replaces older values,
        // e.g. a legacy 0/0 for a day Meta has no data for.
        update: {
          ...fetched,
          ...(followsOk ? { newFollowers: v.newFollowers ?? null, lostFollowers: v.lostFollowers ?? null } : {}),
          isProvisional,
          metricsSource: "sync",
        },
      });
    }
    const total = await prisma.organicDailyMetric.count({ where: { clientId: ctx.clientId, igUserId: ctx.igUserId } });
    const nFail = [...failures.values()].reduce((a, b) => a + b, 0);
    addCheck(
      ctx,
      NOME,
      okDays === 0 && dias.length ? "ERRO" : nFail ? "PARCIAL" : "OK",
      `${okDays} de ${dias.length} dias atualizados · ${total} dias no histórico` +
        (nFail ? ` (${nFail === 1 ? "1 chamada falhou" : `${nFail} chamadas falharam`}: ${summarizeKinds(failures)}${failures.has("permission") ? "; verifique a permissão instagram_manage_insights" : ""})` : "")
    );
  } catch (err) {
    await rethrowFatal(ctx, err);
    addCheck(ctx, NOME, "ERRO", errMsg(err));
  }
}

// ---------------------------------------------------------------------------
// Stage: unique-account totals per period window (data.totaisPeriodo)
// ---------------------------------------------------------------------------
/** Meta refuses unique-reach windows above 30 days ("There cannot be more than 30 days"); ORGANIC_MAX_WINDOW_DAYS lets ops raise it after testing. */
const MAX_WINDOW_DAYS = env.ORGANIC_MAX_WINDOW_DAYS;
const TOTAIS_KEEP_DAYS = 120;

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS) + 1;
function isFullMonth(from: string, to: string): boolean {
  if (!from.endsWith("-01") || from.slice(0, 7) !== to.slice(0, 7)) return false;
  return addDays(to, 1).endsWith("-01");
}

/** Windows of every PeriodKey ≠ todo (current and comparison), ≤30 days, deduplicated. */
export function periodWindows(today: string, maxDays: number = MAX_WINDOW_DAYS): Array<{ from: string; to: string }> {
  const out = new Map<string, { from: string; to: string }>();
  for (const key of PERIOD_KEYS) {
    if (key === "todo") continue;
    const r = resolvePeriod(key, null, today);
    for (const w of [{ from: r.from, to: r.to }, r.prev]) {
      if (!w || daysBetween(w.from, w.to) > maxDays) continue;
      out.set(`${w.from}|${w.to}`, w);
    }
  }
  return [...out.values()];
}

async function stagePeriodTotals(ctx: Ctx, data: OrganicStoreData): Promise<void> {
  const NOME = "Totais únicos por período";
  try {
    const today = todayBRT();
    const stored: Record<string, PeriodUniqueTotals> = { ...(data.totaisPeriodo || {}) };
    const windows = periodWindows(today);
    let atualizadas = 0;
    let finais = 0;
    const failures = new Map<string, number>();
    for (const w of windows) {
      guard(ctx);
      const k = `${w.from}|${w.to}`;
      const prev = stored[k];
      if (prev && (!env.ORGANIC_SPLIT_PAID || prev.reachPaid != null) && w.to < addDays(today, -2) && prev.collectedAt > brtDayStart(addDays(w.to, 3)).toISOString()) {
        finais++;
        continue;
      }
      const janela = { period: "day", metric_type: "total_value", since: brtStartUnix(w.from), until: brtStartUnix(addDays(w.to, 1)) };
      const t: PeriodUniqueTotals = {
        from: w.from,
        to: w.to,
        reach: null,
        reachFollower: null,
        reachNonFollower: null,
        reachUnknown: null,
        ...(env.ORGANIC_SPLIT_PAID ? { reachPaid: null } : {}),
        accountsEngaged: null,
        collectedAt: new Date().toISOString(),
      };
      let anyOk = false;
      try {
        const r = await graphGet(`${ctx.igUserId}/insights`, ctx.token, { metric: "reach", breakdown: "follow_type", ...janela });
        const m = (r.data || [])[0];
        const res = breakdownResults(m);
        const hasRes = Object.keys(res).length > 0;
        t.reach = num(m?.total_value?.value) ?? (hasRes ? Object.values(res).reduce((a, b) => a + b, 0) : null);
        t.reachFollower = "FOLLOWER" in res ? res.FOLLOWER : hasRes ? 0 : null;
        t.reachNonFollower = "NON_FOLLOWER" in res ? res.NON_FOLLOWER : hasRes ? 0 : null;
        t.reachUnknown = "UNKNOWN" in res ? res.UNKNOWN : null;
        anyOk = true;
      } catch (err) {
        await rethrowFatal(ctx, err);
        bump(failures, err);
      }
      if (env.ORGANIC_SPLIT_PAID) {
        try {
          const r = await graphGet(`${ctx.igUserId}/insights`, ctx.token, { metric: "reach", breakdown: "media_product_type", ...janela });
          t.reachPaid = paidSlice((r.data || [])[0]);
        } catch (err) {
          await rethrowFatal(ctx, err);
          logger.warn({ clientId: ctx.clientId, janela: k, err: errMsg(err) }, "Orgânico: alcance pago da janela indisponível");
        }
      }
      try {
        const r = await graphGet(`${ctx.igUserId}/insights`, ctx.token, { metric: "accounts_engaged", ...janela });
        t.accountsEngaged = num((r.data || [])[0]?.total_value?.value);
        anyOk = true;
      } catch (err) {
        await rethrowFatal(ctx, err);
        bump(failures, err);
      }
      if (!anyOk) continue;
      // Keep the values of a previous successful collection when one of the calls failed now
      if (prev) {
        for (const f of ["reach", "reachFollower", "reachNonFollower", "reachUnknown", "reachPaid", "accountsEngaged"] as const) {
          if (t[f] == null && prev[f] != null) t[f] = prev[f];
        }
      }
      stored[k] = t;
      atualizadas++;
    }
    // Prune old rolling windows (full calendar months are kept for the monthly report).
    const keepFrom = addDays(today, -TOTAIS_KEEP_DAYS);
    for (const [k, t] of Object.entries(stored)) {
      if (t.to < keepFrom && !isFullMonth(t.from, t.to)) delete stored[k];
    }
    await patchOrganicData(ctx.clientId, ctx.igUserId, { totaisPeriodo: stored });
    const nFail = [...failures.values()].reduce((a, b) => a + b, 0);
    addCheck(
      ctx,
      NOME,
      atualizadas === 0 && windows.length - finais > 0 ? "ERRO" : nFail ? "PARCIAL" : "OK",
      `${atualizadas} janelas atualizadas · ${finais} já fechadas` + (nFail ? ` (${nFail === 1 ? "1 chamada falhou" : `${nFail} chamadas falharam`}: ${summarizeKinds(failures)})` : "")
    );
  } catch (err) {
    await rethrowFatal(ctx, err);
    addCheck(ctx, NOME, "ERRO", errMsg(err));
  }
}

// ---------------------------------------------------------------------------
// Stage: demographics (per-breakdown, never erased by an empty answer)
// ---------------------------------------------------------------------------
async function stageDemographics(ctx: Ctx, data: OrganicStoreData): Promise<void> {
  const NOME = "Demografia do público";
  const breakdowns = ["age", "gender", "city", "country"] as const;
  const result = new Map<string, IgDemografiaItem[]>();
  const vazias: string[] = [];
  const erros: string[] = [];
  for (const breakdown of breakdowns) {
    try {
      guard(ctx);
      const r = await graphGet(`${ctx.igUserId}/insights`, ctx.token, {
        metric: "follower_demographics",
        period: "lifetime",
        metric_type: "total_value",
        breakdown,
      });
      const rows: IgDemografiaItem[] = [];
      for (const it of r.data?.[0]?.total_value?.breakdowns?.[0]?.results || []) {
        const chave = it?.dimension_values?.[0];
        if (typeof chave === "string" && typeof it.value === "number") rows.push({ metrica: "follower_demographics", breakdown, chave, valor: it.value });
      }
      if (rows.length) result.set(breakdown, rows);
      else vazias.push(breakdown);
    } catch (err) {
      await rethrowFatal(ctx, err);
      erros.push(`${breakdown}: ${errMsg(err)}`);
    }
  }
  try {
    if (result.size) {
      const demografia: IgDemografiaItem[] = [];
      for (const b of breakdowns) demografia.push(...(result.get(b) ?? data.demografia.filter((d) => d.breakdown === b)));
      await patchOrganicData(ctx.clientId, ctx.igUserId, { demografia, demografiaColetadaEm: new Date().toISOString() });
    }
  } catch (err) {
    await rethrowFatal(ctx, err);
    erros.push(errMsg(err));
  }
  const n = [...result.values()].reduce((a, r) => a + r.length, 0);
  const status: SyncCheck["status"] = result.size === breakdowns.length && !erros.length ? "OK" : result.size ? "PARCIAL" : erros.length === breakdowns.length ? "ERRO" : "PARCIAL";
  addCheck(
    ctx,
    NOME,
    status,
    `${n} faixas atualizadas (${[...result.keys()].join(", ") || "nenhuma"})` +
      (vazias.length ? ` · sem dados: ${vazias.join(", ")} (dados anteriores mantidos)` : "") +
      (erros.length ? ` · erros: ${erros.join("; ")}` : "")
  );
}

// ---------------------------------------------------------------------------
// Stage: online followers (Pacific hours → BRT, DST-safe)
// ---------------------------------------------------------------------------
function tzOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second"));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Instant of `date` `hour`:00 local time in `timeZone`. */
export function zonedTimeToUtc(date: string, hour: number, timeZone: string): Date {
  const naive = Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00.000Z`);
  let t = naive - tzOffsetMs(new Date(naive), timeZone);
  t = naive - tzOffsetMs(new Date(t), timeZone);
  return new Date(t);
}

/** Hour 0..23 in America/Sao_Paulo of `hour`:00 America/Los_Angeles on `laDate`. */
export function pacificHourToBrt(laDate: string, hour: number): number {
  const at = zonedTimeToUtc(laDate, hour, "America/Los_Angeles");
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }).format(at)) % 24;
}

/** YYYY-MM-DD of an instant in America/Los_Angeles. */
function laDateOf(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** Converts one Meta `values[]` entry (24 Pacific hours) into BRT hours. */
export function convertOnlineFollowers(endTime: string, value: Record<string, number>): { dia: string; horas: Array<{ hora: number; valor: number }> } {
  // end_time is the END of the reported day (00:00 PT of the next day): step back 1 s.
  const dia = laDateOf(new Date(Date.parse(endTime) - 1000));
  const byHour = new Map<number, number>();
  for (const [h, v] of Object.entries(value)) {
    const hn = Number(h);
    if (!Number.isInteger(hn) || hn < 0 || hn > 23 || typeof v !== "number") continue;
    const brt = pacificHourToBrt(dia, hn);
    byHour.set(brt, Math.max(byHour.get(brt) ?? 0, v)); // DST fall-back collision: keep the larger
  }
  return { dia, horas: [...byHour.entries()].map(([hora, valor]) => ({ hora, valor })).sort((a, b) => a.hora - b.hora) };
}

let onlineShapeLogged = false;

async function stageOnline(ctx: Ctx): Promise<void> {
  const NOME = "Horários online";
  try {
    const r = await graphGet(`${ctx.igUserId}/insights`, ctx.token, { metric: "online_followers", period: "lifetime" });
    const values: any[] = r.data?.[0]?.values || [];
    if (!onlineShapeLogged) {
      onlineShapeLogged = true;
      logger.debug(
        { entries: values.map((v) => ({ endTime: v?.end_time ?? null, keys: v?.value && typeof v.value === "object" ? Object.keys(v.value).length : 0 })) },
        "online_followers: formato do payload"
      );
    }
    const full = values
      .filter((v) => v?.end_time && v?.value && typeof v.value === "object" && Object.keys(v.value).length === 24)
      .sort((a, b) => String(b.end_time).localeCompare(String(a.end_time)))[0];
    if (!full) {
      addCheck(ctx, NOME, "PARCIAL", "Meta não retornou horários (dados anteriores mantidos)");
      return;
    }
    const { dia, horas } = convertOnlineFollowers(String(full.end_time), full.value);
    await patchOrganicData(ctx.clientId, ctx.igUserId, {
      onlineFollowers: horas,
      onlineFollowersDia: dia,
      onlineFollowersColetadoEm: new Date().toISOString(),
    });
    addCheck(ctx, NOME, "OK", `${horas.length} horas (dia de referência ${dia}, horário de Brasília)`);
  } catch (err) {
    await rethrowFatal(ctx, err);
    addCheck(ctx, NOME, "ERRO", errMsg(err));
  }
}

// ---------------------------------------------------------------------------
// Stage: tags (stored, not consumed yet)
// ---------------------------------------------------------------------------
async function stageTags(ctx: Ctx): Promise<void> {
  const NOME = "Marcações";
  try {
    const tags = await graphGetAll(
      `${ctx.igUserId}/tags`,
      ctx.token,
      { fields: "id,username,caption,media_type,permalink,timestamp,like_count,comments_count", limit: 50 },
      100
    );
    const marcacoes = tags
      .filter((t: any) => t?.id)
      .map((t: any) => ({
        id: String(t.id),
        username: t.username || "",
        caption: t.caption || "",
        mediaType: t.media_type,
        permalink: t.permalink,
        timestamp: t.timestamp,
        likeCount: num(t.like_count) ?? 0,
        commentsCount: num(t.comments_count) ?? 0,
      }));
    await patchOrganicData(ctx.clientId, ctx.igUserId, { marcacoes });
    addCheck(ctx, NOME, "OK", `${marcacoes.length} publicações que marcam o perfil`);
  } catch (err) {
    await rethrowFatal(ctx, err);
    addCheck(ctx, NOME, "ERRO", errMsg(err));
  }
}

// ---------------------------------------------------------------------------
// Full sync
// ---------------------------------------------------------------------------
async function loadAccount(clientId: string, igUserId: string) {
  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { metaToken: true, selectedInstagramAccounts: true },
  });
  const token = client?.metaToken?.trim() || null;
  const acc = (Array.isArray(client?.selectedInstagramAccounts) ? (client!.selectedInstagramAccounts as any[]) : []).find(
    (a) => a && String(a.id) === igUserId
  );
  return { client, token, acc: acc as { id: string; username?: string } | undefined };
}

async function runFullSync(clientId: string, igUserId: string, trigger: TriggerKind): Promise<void> {
  const key = { clientId, igUserId };
  const ctx: Ctx = { clientId, igUserId, token: "", username: "", deadline: Date.now() + SYNC_DEADLINE_MS, checks: [], lastProgressAt: 0 };
  try {
    const { client, token, acc } = await loadAccount(clientId, igUserId);
    // Validate before creating the row / marking RUNNING. If a row already exists the error is
    // recorded on it (catch below); otherwise nothing is created.
    if (!client || !token) throw new SyncAbort("Cliente sem token da Meta. Cadastre o token no cadastro do cliente.");
    if (!acc) throw new SyncAbort("Esta conta do Instagram não está mais vinculada ao cliente.");
    const data = await ensureOrganicStore(clientId, igUserId, acc.username || "");
    const startedAt = new Date();
    await prisma.organicStore.update({
      where: { clientId_igUserId: key },
      data: { syncStatus: "RUNNING", syncStage: "Conectando à Meta", syncProgress: 0, syncTotal: 0, syncStartedAt: startedAt, lastError: null },
    });
    ctx.lastProgressAt = Date.now();
    ctx.token = token;
    ctx.username = data.username || acc.username || "";

    // 0. Token. Abort only on an invalid verdict obtained now (a failed check keeps the previous state).
    const tk = await checkAndStoreTokenStatus(clientId, igUserId, token);
    if (tk.isValid === false && tk.checkedAt && Date.parse(tk.checkedAt) >= startedAt.getTime()) throw new SyncAbort(TOKEN_INVALID_MESSAGE);
    addCheck(
      ctx,
      "Token da Meta",
      tk.checkedAt && !tk.error ? "OK" : "PARCIAL",
      tk.checkedAt && !tk.error
        ? `${tk.type ?? "token"} válido${tk.neverExpires ? " · não expira" : tk.expiresAt ? ` · expira em ${tk.expiresAt.slice(0, 10)}` : ""}`
        : `Não foi possível verificar o token: ${tk.error ?? "sem resposta"}`
    );

    await setProgress(ctx, "Lendo perfil", 0, 0);
    await stageProfile(ctx);
    guard(ctx);
    const midias = await stageMedia(ctx, data);
    guard(ctx);
    await setProgress(ctx, "Lendo stories", 0, 0);
    await stageStories(ctx);
    guard(ctx);
    await stageComments(ctx, midias, resolvePreferences(data.preferencias), COMMENTS_DAILY_DAYS);
    guard(ctx);
    await stageDaily(ctx);
    guard(ctx);
    await setProgress(ctx, "Totais do período", 0, 0);
    await stagePeriodTotals(ctx, data);
    guard(ctx);
    await setProgress(ctx, "Lendo público", 0, 0);
    await stageDemographics(ctx, data);
    guard(ctx);
    await stageOnline(ctx);
    guard(ctx);
    await stageTags(ctx);

    const erros = ctx.checks.filter((c) => c.status === "ERRO").length;
    await prisma.organicStore.update({
      where: { clientId_igUserId: key },
      data: {
        syncStatus: "DONE",
        syncStage: null,
        syncProgress: 0,
        syncTotal: 0,
        lastSyncedAt: new Date(),
        lastError: erros ? `${erros} etapa(s) com erro: veja o Diagnóstico` : null,
        syncChecks: toJson(ctx.checks),
      },
    });
    await markDaily(clientId, igUserId, true, erros === 0);
    logger.info({ clientId, igUserId, trigger, erros }, "Instagram sincronizado");
  } catch (err) {
    const message = errMsg(err);
    logger.warn({ clientId, igUserId, trigger, err: message }, "Falha na sincronização do Instagram");
    ctx.checks.push({ nome: "Sincronização", status: "ERRO", detalhes: message });
    // Push alerta_conta só do sync automático (no manual o erro já aparece na tela); 1x/24 h por cliente
    if (trigger === "scheduler") pushSyncError(clientId, "orgânico", message.slice(0, 150));
    await prisma.organicStore
      .update({
        where: { clientId_igUserId: key },
        data: { syncStatus: "ERROR", syncStage: null, syncProgress: 0, syncTotal: 0, lastError: message, syncChecks: toJson(ctx.checks) },
      })
      .catch(() => {});
    await markDaily(clientId, igUserId, false, false);
  }
}

export async function syncInstagramAccount(clientId: string, igUserId: string, opts: { trigger?: TriggerKind } = {}): Promise<void> {
  const k = lockKey(clientId, igUserId);
  if (fullRunning.has(k)) return;
  fullRunning.add(k);
  try {
    await runExclusive(k, () => runFullSync(clientId, igUserId, opts.trigger ?? "manual"));
  } finally {
    fullRunning.delete(k);
  }
}

// ---------------------------------------------------------------------------
// Light job: stories only
// ---------------------------------------------------------------------------
const TOKEN_RECHECK_MS = 24 * 3600_000;

export async function syncStoriesOnly(clientId: string, igUserId: string): Promise<void> {
  const k = lockKey(clientId, igUserId);
  if (fullRunning.has(k) || storiesRunning.has(k)) return;
  storiesRunning.add(k);
  try {
    await runExclusive(k, async () => {
      const ctx: Ctx = { clientId, igUserId, token: "", username: "", deadline: Date.now() + SYNC_DEADLINE_MS, checks: [], lastProgressAt: Date.now(), quiet: true };
      try {
        const { token, acc } = await loadAccount(clientId, igUserId);
        if (!token || !acc) return;
        const row = await prisma.organicStore.findUnique({
          where: { clientId_igUserId: { clientId, igUserId } },
          select: { tokenCheckedAt: true, tokenIsValid: true },
        });
        if (!row) return; // never synced: the full sync creates the row
        ctx.token = token;
        if (!row.tokenCheckedAt || Date.now() - row.tokenCheckedAt.getTime() > TOKEN_RECHECK_MS) {
          const tk = await checkAndStoreTokenStatus(clientId, igUserId, token);
          if (tk.isValid === false) return;
        }
        const t0 = Date.now();
        // followers total (snapshot of today) + account metrics of the last 3 days, then stories
        try {
          await stageProfile(ctx);
          await stageDaily(ctx, true);
        } catch (err) {
          logger.warn({ clientId, igUserId, err: errMsg(err) }, "Orgânico: falha na atualização rápida de perfil/métricas");
        }
        ctx.checks = [];
        const r = await stageStories(ctx);
        const c = ctx.checks[0];
        if (r && c?.status !== "ERRO")
          logger.info({ clientId, igUserId, ativos: r.ativos, comMetricas: r.comMetricas, duracaoMs: Date.now() - t0, status: c?.status }, "Stories: coleta concluída");
        if (c && c.status !== "OK") logger.warn({ clientId, igUserId, status: c.status, detalhes: c.detalhes }, "Stories: coleta parcial");
      } catch (err) {
        logger.warn({ clientId, igUserId, err: errMsg(err) }, "Falha na coleta de stories");
      }
    });
  } finally {
    storiesRunning.delete(k);
  }
}

/** Syncs every IG account of a client, sequentially. */
export async function syncClientInstagram(clientId: string): Promise<void> {
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { selectedInstagramAccounts: true } });
  const contas = (Array.isArray(client?.selectedInstagramAccounts) ? (client!.selectedInstagramAccounts as any[]) : []).filter((a) => a?.id);
  for (const conta of contas) await syncInstagramAccount(clientId, String(conta.id), { trigger: "client_update" });
}

/** Fire-and-forget (HTTP routes). */
export function triggerClientSync(clientId: string): void {
  syncClientInstagram(clientId).catch((err) => logger.error({ clientId, err: errMsg(err) }, "Erro ao sincronizar cliente"));
}

// ---------------------------------------------------------------------------
// Periodic tasks: posts (hourly) and comments (every 30 min)
// ---------------------------------------------------------------------------
type TarefaParcial = "midias" | "comentarios";
const taskRunning = new Set<string>();

function parseChecks(v: unknown): SyncCheck[] {
  return (Array.isArray(v) ? (v as unknown[]) : []).filter(
    (c): c is SyncCheck => !!c && typeof c === "object" && typeof (c as SyncCheck).nome === "string"
  );
}
/** Replaces the checks with the same name, keeps the others (Diagnóstico shows the latest result of each stage). */
function mergeChecks(prev: SyncCheck[], novos: SyncCheck[]): SyncCheck[] {
  const nomes = new Set(novos.map((c) => c.nome));
  return [...prev.filter((c) => !nomes.has(c.nome)), ...novos];
}

async function readRotinas(clientId: string, igUserId: string): Promise<NonNullable<OrganicStoreData["rotinas"]> | null> {
  const rows = await prisma.$queryRaw<Array<{ r: unknown }>>`
    SELECT "data"->'rotinas' AS r FROM "organic_stores" WHERE "client_id" = ${clientId} AND "ig_user_id" = ${igUserId}`;
  if (!rows.length) return null;
  const r = rows[0].r;
  return r && typeof r === "object" ? (r as NonNullable<OrganicStoreData["rotinas"]>) : {};
}

/** One cheap call: comments/likes count of the latest posts. Returns the merged list and whether a new post appeared. */
async function refreshCounts(ctx: Ctx, data: OrganicStoreData): Promise<{ midias: IgMidia[]; postNovo: boolean }> {
  const raw = await graphGetAll(`${ctx.igUserId}/media`, ctx.token, { fields: "id,comments_count,like_count", limit: 50 }, 50);
  const byId = new Map<string, any>(raw.filter((m: any) => m?.id).map((m: any) => [String(m.id), m]));
  const conhecidos = new Set(data.midias.map((m) => m.id));
  const postNovo = [...byId.keys()].some((id) => !conhecidos.has(id));
  const midias = data.midias.map((m) => {
    const r = byId.get(m.id);
    return r ? { ...m, commentsCount: num(r.comments_count) ?? m.commentsCount, likeCount: num(r.like_count) ?? m.likeCount } : m;
  });
  if (!postNovo) await patchOrganicData(ctx.clientId, ctx.igUserId, { midias });
  return { midias, postNovo };
}

/** Runs one partial task. Returns false when it failed (the scheduler waits 30 min before retrying). */
async function runPartialTask(clientId: string, igUserId: string, tarefa: TarefaParcial): Promise<boolean> {
  const k = lockKey(clientId, igUserId);
  if (fullRunning.has(k) || taskRunning.has(k)) return true;
  taskRunning.add(k);
  let ok = false;
  try {
    await runExclusive(k, async () => {
      const ctx: Ctx = { clientId, igUserId, token: "", username: "", deadline: Date.now() + SYNC_DEADLINE_MS, checks: [], lastProgressAt: Date.now(), quiet: true };
      const t0 = Date.now();
      try {
        const { token, acc } = await loadAccount(clientId, igUserId);
        if (!token || !acc) return;
        const row = await prisma.organicStore.findUnique({
          where: { clientId_igUserId: { clientId, igUserId } },
          select: { tokenIsValid: true },
        });
        if (!row || row.tokenIsValid === false) return; // the full sync / light job re-check the token
        ctx.token = token;
        let data = await ensureOrganicStore(clientId, igUserId, acc.username || "");
        ctx.username = data.username || acc.username || "";
        if (tarefa === "midias") {
          await stageMedia(ctx, data);
        } else {
          let midias: IgMidia[];
          try {
            const r = await refreshCounts(ctx, data);
            midias = r.midias;
            if (r.postNovo) midias = await stageMedia(ctx, data); // new post: list + insights now, not in up to 1 h
          } catch (err) {
            await rethrowFatal(ctx, err);
            addCheck(ctx, "Comentários", "ERRO", `Não foi possível ler a contagem de comentários: ${errMsg(err)}`);
            midias = [];
          }
          if (midias.length) {
            data = await ensureOrganicStore(clientId, igUserId);
            await stageComments(ctx, midias, resolvePreferences(data.preferencias), COMMENTS_TASK_DAYS);
          }
        }
        ok = !ctx.checks.some((c) => c.status === "ERRO");
        const fresh = await prisma.organicStore.findUnique({ where: { clientId_igUserId: { clientId, igUserId } }, select: { syncChecks: true } });
        await prisma.organicStore.update({
          where: { clientId_igUserId: { clientId, igUserId } },
          data: { syncChecks: toJson(mergeChecks(parseChecks(fresh?.syncChecks), ctx.checks)), ...(ok ? { lastSyncedAt: new Date() } : {}) },
        });
        if (ok) {
          const rot = (await readRotinas(clientId, igUserId)) ?? {};
          const agora = new Date().toISOString();
          await patchOrganicData(clientId, igUserId, {
            rotinas: { ...rot, [tarefa === "midias" ? "midiasEm" : "comentariosEm"]: agora, ...(tarefa === "comentarios" && ctx.checks.some((c) => c.nome === "Publicações e métricas") ? { midiasEm: agora } : {}) },
          });
        }
        logger.info({ clientId, igUserId, tarefa, ok, duracaoMs: Date.now() - t0 }, "Orgânico: tarefa concluída");
      } catch (err) {
        ok = false;
        logger.warn({ clientId, igUserId, tarefa, err: errMsg(err) }, "Orgânico: falha na tarefa");
      }
    });
  } finally {
    taskRunning.delete(k);
  }
  return ok;
}

/** Daily run bookkeeping: done for the day when OK, or after 3 failed tries (retry every 30 min). */
const DAILY_FROM_MIN = 90; // 01:30 BRT
const DAILY_MAX_TRIES = 3;
const brtMinutesNow = (now = Date.now()) => {
  const d = new Date(now - 3 * HOUR_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};

async function markDaily(clientId: string, igUserId: string, concluida: boolean, semErros: boolean): Promise<void> {
  try {
    const rot = await readRotinas(clientId, igUserId);
    if (rot == null) return; // no row (e.g. aborted before the store existed)
    const r = { ...rot };
    const agora = new Date().toISOString();
    const hoje = todayBRT();
    const vale = brtMinutesNow() >= DAILY_FROM_MIN; // a run before 01:30 does not replace the day's run
    r.diarioEm = agora;
    if (concluida) {
      r.midiasEm = agora;
      r.comentariosEm = agora;
    }
    if (concluida && semErros) {
      if (vale) r.diarioOkDia = hoje;
      r.diarioFalhas = null;
    } else {
      const n = (r.diarioFalhas?.dia === hoje ? r.diarioFalhas.n : 0) + 1;
      r.diarioFalhas = { dia: hoje, n };
      if (vale && n >= DAILY_MAX_TRIES) r.diarioOkDia = hoje;
    }
    await patchOrganicData(clientId, igUserId, { rotinas: r });
  } catch (err) {
    logger.warn({ clientId, igUserId, err: errMsg(err) }, "Orgânico: falha ao registrar a coleta diária");
  }
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------
const TICK_MS = 5 * 60_000;
const FIRST_TICK_MS = 60_000;
const FULL_STARTED_GRACE_MS = 30 * 60_000;
/** light job (profile/followers, last 3 days of account metrics, stories) every 15 min */
const LIGHT_EVERY_MS = 15 * 60_000 - 60_000;
const COMMENTS_EVERY_MS = 30 * 60_000 - 60_000;
const MEDIA_EVERY_MS = 60 * 60_000 - 60_000;
const RETRY_AFTER_FAIL_MS = 30 * 60_000;
const BETWEEN_ACCOUNTS_MS = 2_000;
let tickRunning = false;
let schedulerStarted = false;
const lightTriedAt = new Map<string, number>();
const failedAt = new Map<string, number>();

export type TarefaOrganico = "completa" | "leve" | "comentarios" | "midias";
export interface EstadoContaOrganico {
  sincronizada: boolean;
  completaIniciadaRecente: boolean;
  leveEm: number | null;
  comentariosEm: number | null;
  midiasEm: number | null;
  diarioEm: number | null;
  diarioOkDia: string | null;
  falhaComentariosEm?: number | null;
  falhaMidiasEm?: number | null;
}

/**
 * One task per account per tick, by priority:
 *   never synced → full · light (stories expire in 24 h) · comments (30 min) · posts (60 min) · daily full from 01:30.
 * API usage ≥ 90%: light only · ≥ 75%: no full run. A failed task waits 30 min.
 */
export function proximaTarefa(e: EstadoContaOrganico, now: number, hojeBRT: string, minutosBRT: number, usoPct: number): TarefaOrganico | null {
  const venceu = (t: number | null | undefined, every: number) => t == null || now - t >= every;
  const semFalha = (f: number | null | undefined) => f == null || now - f >= RETRY_AFTER_FAIL_MS;
  if (!e.sincronizada) return !e.completaIniciadaRecente && usoPct < 75 ? "completa" : null;
  if (venceu(e.leveEm, LIGHT_EVERY_MS)) return "leve";
  if (usoPct >= 90) return null;
  if (venceu(e.comentariosEm, COMMENTS_EVERY_MS) && semFalha(e.falhaComentariosEm)) return "comentarios";
  if (venceu(e.midiasEm, MEDIA_EVERY_MS) && semFalha(e.falhaMidiasEm)) return "midias";
  if (usoPct < 75 && minutosBRT >= DAILY_FROM_MIN && e.diarioOkDia !== hojeBRT && venceu(e.diarioEm, RETRY_AFTER_FAIL_MS) && !e.completaIniciadaRecente)
    return "completa";
  return null;
}

const msOf = (v: string | Date | null | undefined): number | null => {
  if (!v) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

async function tick(): Promise<void> {
  if (tickRunning) return;
  tickRunning = true;
  beatStart("instagram");
  try {
    const clientes = await prisma.client.findMany({
      where: { isActive: true, AND: [{ metaToken: { not: null } }, { NOT: { metaToken: "" } }] },
      select: { id: true, selectedInstagramAccounts: true },
    });
    for (const c of clientes) {
      const contas = (Array.isArray(c.selectedInstagramAccounts) ? (c.selectedInstagramAccounts as any[]) : []).filter((a) => a?.id);
      for (const conta of contas) {
        const igUserId = String(conta.id);
        const k = lockKey(c.id, igUserId);
        try {
          const row = await prisma.organicStore.findUnique({
            where: { clientId_igUserId: { clientId: c.id, igUserId } },
            select: { lastSyncedAt: true, syncStartedAt: true, lastStoriesSyncAt: true },
          });
          const rot = row ? (await readRotinas(c.id, igUserId)) ?? {} : {};
          const now = Date.now();
          const leve = Math.max(msOf(row?.lastStoriesSyncAt) ?? 0, lightTriedAt.get(k) ?? 0);
          const tarefa = proximaTarefa(
            {
              sincronizada: !!row?.lastSyncedAt,
              completaIniciadaRecente: !!row?.syncStartedAt && now - row.syncStartedAt.getTime() < FULL_STARTED_GRACE_MS,
              leveEm: leve || null,
              comentariosEm: msOf(rot.comentariosEm),
              midiasEm: msOf(rot.midiasEm),
              diarioEm: msOf(rot.diarioEm),
              diarioOkDia: rot.diarioOkDia ?? null,
              falhaComentariosEm: failedAt.get(`${k}|comentarios`) ?? null,
              falhaMidiasEm: failedAt.get(`${k}|midias`) ?? null,
            },
            now,
            todayBRT(),
            brtMinutesNow(now),
            currentUsagePct()
          );
          if (!tarefa) continue;
          if (tarefa === "completa") await syncInstagramAccount(c.id, igUserId, { trigger: "scheduler" });
          else if (tarefa === "leve") {
            lightTriedAt.set(k, now);
            await syncStoriesOnly(c.id, igUserId);
          } else {
            const ok = await runPartialTask(c.id, igUserId, tarefa);
            if (ok) failedAt.delete(`${k}|${tarefa}`);
            else failedAt.set(`${k}|${tarefa}`, Date.now());
          }
        } catch (err) {
          logger.error({ clientId: c.id, igUserId, err: errMsg(err) }, "Erro no agendador do Instagram");
        }
        await new Promise((r) => setTimeout(r, BETWEEN_ACCOUNTS_MS));
      }
    }
    beatOk("instagram");
  } catch (err) {
    beatFail("instagram", errMsg(err));
    logger.error({ err: errMsg(err) }, "Erro no agendador do Instagram");
  } finally {
    tickRunning = false;
  }
}

/** Boot: unlock RUNNING rows, run the idempotent backfill, then tick every 5 min (first tick after 60 s). */
export function startOrganicSyncScheduler(): void {
  if (schedulerStarted) return;
  // Mesmo padrão de TRAFFIC_SYNC_DISABLED: permite subir o backend (teste local, cópia do banco) sem chamar a Meta.
  if (process.env.NODE_ENV === "test" || process.env.ORGANIC_SYNC_DISABLED === "1") return;
  schedulerStarted = true;
  // Backfill no boot + carga completa de contas grandes: só é "preso" depois de 3 h
  registerScheduler("instagram", { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS + 10 * 60_000, maxRunMs: 3 * 3600_000 });
  void (async () => {
    await prisma.organicStore
      .updateMany({ where: { syncStatus: "RUNNING" }, data: { syncStatus: "ERROR", syncStage: null, lastError: "Interrompida (servidor reiniciado)" } })
      .catch((err) => logger.warn({ err: errMsg(err) }, "Falha ao destravar sincronizações"));
    try {
      const r = await runOrganicBackfill();
      logger.info(r, "Orgânico: backfill concluído");
    } catch (err) {
      logger.error({ err: errMsg(err) }, "Orgânico: falha no backfill (o JSON original continua intacto)");
    }
    trackTimer(setTimeout(() => {
      void tick();
      trackTimer(setInterval(() => void tick(), TICK_MS));
    }, FIRST_TICK_MS));
  })();
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------
export async function getSyncStatus(
  clientId: string,
  igUserId: string
): Promise<{
  status: "IDLE" | "RUNNING" | "DONE" | "ERROR";
  stage: string | null;
  progress: number;
  total: number;
  startedAt: Date | null;
  lastSyncedAt: Date | null;
  lastStoriesSyncAt: Date | null;
  lastError: string | null;
  checks: SyncCheck[];
}> {
  const row = await prisma.organicStore.findUnique({
    where: { clientId_igUserId: { clientId, igUserId } },
    select: {
      syncStatus: true,
      syncStage: true,
      syncProgress: true,
      syncTotal: true,
      syncStartedAt: true,
      lastSyncedAt: true,
      lastStoriesSyncAt: true,
      lastError: true,
      syncChecks: true,
    },
  });
  const running = isSyncRunning(clientId, igUserId);
  if (!row) {
    return { status: running ? "RUNNING" : "IDLE", stage: null, progress: 0, total: 0, startedAt: null, lastSyncedAt: null, lastStoriesSyncAt: null, lastError: null, checks: [] };
  }
  const s = row.syncStatus;
  const persisted: "IDLE" | "RUNNING" | "DONE" | "ERROR" = s === "RUNNING" || s === "DONE" || s === "ERROR" ? s : "IDLE";
  const checks = (Array.isArray(row.syncChecks) ? (row.syncChecks as unknown[]) : [])
    .filter((c): c is SyncCheck => !!c && typeof c === "object" && typeof (c as SyncCheck).nome === "string")
    .map((c) => ({ nome: c.nome, status: c.status, detalhes: redact(String(c.detalhes ?? "")) }));
  return {
    status: running ? "RUNNING" : persisted,
    stage: row.syncStage,
    progress: row.syncProgress,
    total: row.syncTotal,
    startedAt: row.syncStartedAt,
    lastSyncedAt: row.lastSyncedAt,
    lastStoriesSyncAt: row.lastStoriesSyncAt,
    lastError: row.lastError ? redact(row.lastError) : null,
    checks,
  };
}
