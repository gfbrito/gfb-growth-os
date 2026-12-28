/**
 * Sync jobs of the "Tráfego pago" module (Meta Ads → Postgres).
 * Jobs: conta, estrutura, insights, backfill, criativos, leads (+ on-demand caches:
 * live today, breakdowns, period reach). Every job writes ads_sync_log (start + finish).
 * Insight days are the ad account's own day (date_start), today is never stored.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { adsGet, adsGetAll, adsInsightsAsync, pageGetAll, listManagedPages, lastUsage, AdsGraphError, redactToken } from "./traffic.graph.js";
import { downloadThumb, thumbExists } from "./traffic.media.js";
import { pushSyncError } from "../push/push.events.js";
import { kickLeadNotify } from "../notifications/leadNotify.js";
import { ERASED_NAME } from "../crm/privacy.service.js";
import { timeSync } from "../hub/collector/callStat.js";
import { LeadRouter, leadOwnerGuardOn, logLeadRouting, stateOf, type LeadRefs, type LeadRoute } from "./leadRouting.js";
import { NOT_OWNER_TEXT, QUARANTINE_TEXT, formsWithOpenPendency, isLockFailure, readEpoch, recordPendency, routingLock, STRUCTURE_BATCH, upsertFormRouted, withStructureInvalidation, type PendencyOrigin, type StructureItem, type StructureTable } from "./leadRouting.estado.js";

export type AdsJob = "estrutura" | "insights" | "criativos" | "conta" | "leads" | "backfill";

export interface AdsSyncStatus {
  running: boolean;
  lastOkAt: string | null;
  lastError: { at: string; job: string; message: string } | null;
  jobs: Array<{ job: AdsJob; lastRunAt: string | null; status: "ok" | "erro" | "rodando" | "parcial" | null; durationMs: number | null; rows: number | null; message: string | null }>;
  backfilledFrom: string | null;
  coverage: { firstDay: string | null; lastDay: string | null; days: number; missingDays: string[] };
}

/** Per-ad metrics (same fields as ads_insights_daily, as numbers). */
export interface LiveRow {
  adId: string;
  adsetId: string;
  campaignId: string;
  spend: number;
  impressions: number;
  /** 0 in yesterdaySameHour: Meta does not report reach with the hourly breakdown */
  reach: number;
  frequency: number;
  clicks: number;
  inlineLinkClicks: number;
  leads: number;
  leadsForm: number;
  leadsSite: number;
  messages: number;
  purchases: number;
  purchaseValue: number;
  registrations: number;
  landingPageViews: number;
  video3s: number;
  thruplays: number;
  videoP25: number;
  videoP50: number;
  videoP75: number;
  videoP100: number;
  videoPlays: number;
}
export interface LiveToday {
  fetchedAt: string;
  hourBRT: number;
  today: LiveRow[];
  yesterdaySameHour: LiveRow[];
}
export interface BreakdownRow {
  keys: Record<string, string>;
  spend: number;
  impressions: number;
  reach: number | null;
  inlineLinkClicks: number;
  leads: number;
  messages: number;
  purchases: number;
  purchaseValue: number;
  registrations: number;
}

// ===========================================================================
// Pure helpers (unit-tested in traffic.sync.test.ts)
// ===========================================================================

/** Currencies whose Meta "minor unit" is the unit itself (offset 1). Everything else: 2 decimals. */
const OFFSET_1 = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);

/** Meta budgets/spend_cap/amount_spent come as strings in minor units. "0"/empty → null when zeroIsNull. */
export function minorToMoney(v: unknown, currency: string | null | undefined, zeroIsNull = false): string | null {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).trim();
  if (!/^-?\d+$/.test(s)) return null;
  if (zeroIsNull && /^-?0+$/.test(s)) return null;
  if (OFFSET_1.has(String(currency || "").toUpperCase())) return new Prisma.Decimal(s).toFixed(2);
  return new Prisma.Decimal(s).div(100).toFixed(2);
}

/** Insights money ("12.34") → normalized decimal string with 2 places (0 when missing). */
export function insightMoney(v: unknown): string {
  if (v === null || v === undefined || v === "") return "0.00";
  try {
    return new Prisma.Decimal(String(v)).toDecimalPlaces(2).toFixed(2);
  } catch {
    return "0.00";
  }
}

type ActionList = Array<{ action_type?: string; value?: string | number }> | undefined | null;

const actionValue = (list: ActionList, type: string): number | null => {
  if (!Array.isArray(list)) return null;
  let found = false;
  let sum = 0;
  for (const a of list) {
    if (a?.action_type === type) {
      const n = Number(a.value);
      if (Number.isFinite(n)) {
        sum += n;
        found = true;
      }
    }
  }
  return found ? sum : null;
};

/** First action_type present in the list wins (fallback chain). */
export function pickAction(list: ActionList, types: string[]): number {
  for (const t of types) {
    const v = actionValue(list, t);
    if (v !== null) return v;
  }
  return 0;
}

/** Sum of every entry (video_*_watched_actions arrays). */
export function sumActions(list: ActionList): number {
  if (!Array.isArray(list)) return 0;
  let s = 0;
  for (const a of list) {
    const n = Number(a?.value);
    if (Number.isFinite(n)) s += n;
  }
  return s;
}

export const ACTION_MAP = {
  leads: ["lead"],
  leadsForm: ["onsite_conversion.lead_grouped", "leadgen_grouped"],
  leadsSite: ["offsite_conversion.fb_pixel_lead"],
  messages: ["onsite_conversion.messaging_conversation_started_7d"],
  purchases: ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"],
  registrations: ["omni_complete_registration", "complete_registration", "offsite_conversion.fb_pixel_complete_registration"],
  landingPageViews: ["landing_page_view", "omni_landing_page_view"],
  video3s: ["video_view"],
} as const;

export interface ExtractedMetrics {
  leads: number;
  leadsForm: number;
  leadsSite: number;
  messages: number;
  purchases: number;
  purchaseValue: string;
  registrations: number;
  landingPageViews: number;
  video3s: number;
  thruplays: number;
  videoP25: number;
  videoP50: number;
  videoP75: number;
  videoP100: number;
  videoPlays: number;
}

/** Maps a Meta insights row (actions/action_values/video arrays) to our columns. */
export function extractActions(r: any): ExtractedMetrics {
  const a: ActionList = r?.actions;
  const v: ActionList = r?.action_values;
  const leadsForm = pickAction(a, [...ACTION_MAP.leadsForm]);
  const leadsSite = pickAction(a, [...ACTION_MAP.leadsSite]);
  // "lead" already unifies form + pixel; when Meta omits it, fall back to the parts
  const leadAll = actionValue(a, "lead");
  let pv = 0;
  for (const t of ACTION_MAP.purchases) {
    const x = actionValue(v, t);
    if (x !== null) {
      pv = x;
      break;
    }
  }
  return {
    leads: leadAll ?? leadsForm + leadsSite,
    leadsForm,
    leadsSite,
    messages: pickAction(a, [...ACTION_MAP.messages]),
    purchases: pickAction(a, [...ACTION_MAP.purchases]),
    purchaseValue: insightMoney(pv),
    registrations: pickAction(a, [...ACTION_MAP.registrations]),
    landingPageViews: pickAction(a, [...ACTION_MAP.landingPageViews]),
    video3s: pickAction(a, [...ACTION_MAP.video3s]),
    thruplays: sumActions(r?.video_thruplay_watched_actions),
    videoP25: sumActions(r?.video_p25_watched_actions),
    videoP50: sumActions(r?.video_p50_watched_actions),
    videoP75: sumActions(r?.video_p75_watched_actions),
    videoP100: sumActions(r?.video_p100_watched_actions),
    videoPlays: sumActions(r?.video_play_actions),
  };
}

const toInt = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

export interface CreativeResolution {
  key: string;
  kind: "video" | "imagem" | "carrossel" | "outro";
  mediaId: string | null;
  isDynamic: boolean;
  assetCount: number;
  videoIds: string[];
  imageHashes: string[];
}

/**
 * Unique creative key: one video → video:<id>, one image → image:<hash>,
 * carousel / dynamic with > 1 asset / post without media → creative:<creativeId>.
 * Video wins over image_hash (Meta also sets image_hash = the video's cover).
 */
export function resolveCreativeKey(c: any): CreativeResolution {
  const id = String(c?.id ?? "");
  const oss = c?.object_story_spec || {};
  const afs = c?.asset_feed_spec;
  const uniq = (xs: Array<string | null | undefined>) => [...new Set(xs.filter((x): x is string => typeof x === "string" && x.length > 0))];
  if (afs && typeof afs === "object") {
    const vids = uniq((Array.isArray(afs.videos) ? afs.videos : []).map((x: any) => (x?.video_id != null ? String(x.video_id) : null)));
    const imgs = uniq((Array.isArray(afs.images) ? afs.images : []).map((x: any) => x?.hash));
    const count = vids.length + imgs.length;
    if (count === 1 && vids.length === 1) return { key: `video:${vids[0]}`, kind: "video", mediaId: vids[0], isDynamic: true, assetCount: 1, videoIds: vids, imageHashes: imgs };
    if (count === 1 && imgs.length === 1) return { key: `image:${imgs[0]}`, kind: "imagem", mediaId: imgs[0], isDynamic: true, assetCount: 1, videoIds: vids, imageHashes: imgs };
    if (count > 1) {
      const kind = imgs.length === 0 ? "video" : vids.length === 0 ? "imagem" : "outro";
      return { key: `creative:${id}`, kind, mediaId: null, isDynamic: true, assetCount: count, videoIds: vids, imageHashes: imgs };
    }
    // asset feed without media: fall through to the regular resolution
  }
  const children: any[] = Array.isArray(oss?.link_data?.child_attachments) ? oss.link_data.child_attachments : [];
  if (children.length > 1) {
    const vids = uniq(children.map((x) => (x?.video_id != null ? String(x.video_id) : null)));
    const imgs = uniq(children.map((x) => x?.image_hash));
    return { key: `creative:${id}`, kind: "carrossel", mediaId: null, isDynamic: !!afs, assetCount: children.length, videoIds: vids, imageHashes: imgs };
  }
  const videoId = c?.video_id ?? oss?.video_data?.video_id ?? children[0]?.video_id ?? null;
  if (videoId != null && String(videoId)) {
    const v = String(videoId);
    return { key: `video:${v}`, kind: "video", mediaId: v, isDynamic: !!afs, assetCount: 1, videoIds: [v], imageHashes: [] };
  }
  const hash = c?.image_hash ?? oss?.link_data?.image_hash ?? oss?.photo_data?.image_hash ?? children[0]?.image_hash ?? null;
  if (typeof hash === "string" && hash) {
    return { key: `image:${hash}`, kind: "imagem", mediaId: hash, isDynamic: !!afs, assetCount: 1, videoIds: [], imageHashes: [hash] };
  }
  const ot = String(c?.object_type || "").toUpperCase();
  return { key: `creative:${id}`, kind: ot === "VIDEO" ? "video" : ot === "PHOTO" ? "imagem" : "outro", mediaId: null, isDynamic: !!afs, assetCount: 1, videoIds: [], imageHashes: [] };
}

/** Texts of a creative (direct fields first, then story spec / asset feed). */
export function creativeTexts(c: any): { title: string | null; body: string | null; cta: string | null; link: string | null; pageId: string | null } {
  const oss = c?.object_story_spec || {};
  const ld = oss.link_data || {};
  const vd = oss.video_data || {};
  const afs = c?.asset_feed_spec || {};
  const s = (x: unknown) => (typeof x === "string" && x.trim() ? x : null);
  const first = (arr: any, k = "text") => (Array.isArray(arr) && arr.length ? s(arr[0]?.[k]) : null);
  const storyPage = typeof c?.effective_object_story_id === "string" && c.effective_object_story_id.includes("_") ? c.effective_object_story_id.split("_")[0] : null;
  return {
    title: s(c?.title) ?? s(ld.name) ?? s(vd.title) ?? first(afs.titles),
    body: s(c?.body) ?? s(ld.message) ?? s(vd.message) ?? first(afs.bodies),
    cta: s(c?.call_to_action_type) ?? s(ld.call_to_action?.type) ?? s(vd.call_to_action?.type) ?? (Array.isArray(afs.call_to_action_types) ? s(afs.call_to_action_types[0]) : null),
    link: s(ld.link) ?? s(vd.call_to_action?.value?.link) ?? first(afs.link_urls, "website_url"),
    pageId: s(oss.page_id) ?? storyPage,
  };
}

/** Best-effort name/email/phone from lead field_data. */
export function extractLeadContact(fieldData: Array<{ name?: string; values?: string[] }>): { name: string | null; email: string | null; phone: string | null } {
  const map = new Map<string, string>();
  for (const f of Array.isArray(fieldData) ? fieldData : []) {
    const k = String(f?.name || "").toLowerCase();
    const v = Array.isArray(f?.values) ? f.values.filter((x) => typeof x === "string" && x.trim()).join(", ") : "";
    if (k && v) map.set(k, v.trim());
  }
  const get = (...ks: string[]) => {
    for (const k of ks) if (map.get(k)) return map.get(k)!;
    return null;
  };
  let name = get("full_name", "nome_completo", "nome", "name");
  if (!name) {
    const fn = get("first_name", "primeiro_nome");
    const ln = get("last_name", "sobrenome");
    name = [fn, ln].filter(Boolean).join(" ") || null;
  }
  let email = get("email", "e-mail", "work_email");
  if (!email) for (const v of map.values()) if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { email = v; break; }
  const phone = get("phone_number", "phone", "telefone", "whatsapp", "celular", "work_phone_number");
  return { name, email, phone };
}

// ---- dates ----------------------------------------------------------------
const BRT_OFFSET_MS = -3 * 3600_000;
/** YYYY-MM-DD of `d` in a timezone (account tz; BRT fallback). */
export function dayIn(tz: string | null | undefined, d = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return new Date(d.getTime() + BRT_OFFSET_MS).toISOString().slice(0, 10);
  }
}
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
export const hourBRT = (d = new Date()) => new Date(d.getTime() + BRT_OFFSET_MS).getUTCHours();
const dateOnly = (day: string) => new Date(`${day}T00:00:00Z`);
const isoDay = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (v: unknown): Date | null => {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(t) ? new Date(t) : null;
};

/** Merges [since, until] day ranges (inclusive). */
export function mergeRanges(ranges: Array<[string, string]>): Array<[string, string]> {
  const s = ranges.filter((r) => r[0] <= r[1]).sort((a, b) => a[0].localeCompare(b[0]));
  const out: Array<[string, string]> = [];
  for (const r of s) {
    const last = out[out.length - 1];
    if (last && r[0] <= addDays(last[1], 1)) {
      if (r[1] > last[1]) last[1] = r[1];
    } else out.push([r[0], r[1]]);
  }
  return out;
}

// ===========================================================================
// Infra: running set, sync log, account state
// ===========================================================================
/** running syncs of this process: key → whether the run is a leads-only run */
const running = new Map<string, { leadsOnly: boolean }>();
const runKey = (c: string, a: string) => `${c}|${a}`;
export function isAdsSyncRunning(clientId: string, adAccountId: string): boolean {
  return running.has(runKey(clientId, adAccountId));
}
/** true for a run made only of the (light) leads job. */
export function isLeadsOnlyRun(jobs: AdsJob[] | undefined): boolean {
  return !!jobs && jobs.length > 0 && jobs.every((j) => j === "leads");
}
/**
 * true when any account runs a heavy sync (insights, backfill, criativos...): the scheduler runs
 * those one at a time. Leads-only runs do not count: the leads cadence is independent (P1-05).
 */
export function isAnyAdsSyncRunning(): boolean {
  for (const r of running.values()) if (!r.leadsOnly) return true;
  return false;
}

const errMsg = (e: unknown) => redactToken(String((e as Error)?.message || e)).slice(0, 500);

class JobLog {
  private id = "";
  private t0 = Date.now();
  constructor(private clientId: string, private adAccountId: string, private job: string) {}
  async start() {
    const r = await prisma.adsSyncLog.create({ data: { clientId: this.clientId, adAccountId: this.adAccountId, job: this.job, status: "rodando" } });
    this.id = r.id;
    this.t0 = Date.now();
    return this;
  }
  async finish(status: "ok" | "erro" | "parcial", rows: number, message?: string | null) {
    const u = lastUsage(this.clientId);
    await prisma.adsSyncLog
      .update({
        where: { id: this.id },
        data: {
          finishedAt: new Date(),
          status,
          rows,
          message: message ? redactToken(message).slice(0, 500) : null,
          apiUsage: u ? (u as Prisma.InputJsonValue) : Prisma.JsonNull,
        },
      })
      .catch((err) => logger.warn({ err: errMsg(err) }, "Falha ao gravar ads_sync_log"));
    return Date.now() - this.t0;
  }
}

interface SyncState {
  /** day ranges [since, until] fully fetched at ad level */
  covered?: Array<[string, string]>;
  monthlyAt?: string;
  failedVideos?: string[];
  /** consecutive failed runs (any job "erro"); reset on a clean run */
  failCount?: number;
  /** ISO: the scheduler does not retry before this (10 min × 2^(n−1), cap 30 min) */
  nextAttemptAt?: string;
  /** ISO: last attempt to fill missing days outside the daily run (retried every 30 min) */
  gapTryAt?: string;
}

async function getState(clientId: string, adAccountId: string): Promise<{ tz: string | null; currency: string | null; state: SyncState; backfilledFrom: string | null }> {
  const a = await prisma.adsAccount.findUnique({ where: { clientId_adAccountId: { clientId, adAccountId } } });
  return { tz: a?.timezoneName ?? null, currency: a?.currency ?? null, state: ((a?.syncState as SyncState) || {}) as SyncState, backfilledFrom: isoDay(a?.backfilledFrom) };
}

async function ensureAccount(clientId: string, adAccountId: string) {
  await prisma.adsAccount.upsert({ where: { clientId_adAccountId: { clientId, adAccountId } }, create: { clientId, adAccountId }, update: {} });
}

async function patchState(clientId: string, adAccountId: string, fn: (s: SyncState) => SyncState, extra: Prisma.AdsAccountUpdateInput = {}) {
  const { state } = await getState(clientId, adAccountId);
  await prisma.adsAccount.update({ where: { clientId_adAccountId: { clientId, adAccountId } }, data: { ...extra, syncState: fn(state) as Prisma.InputJsonValue } });
}

// ---- bulk upsert helper (INSERT ... ON CONFLICT DO UPDATE) ----------------
export interface Col {
  name: string;
  cast?: string;
}
// Colunas que o conflito não reescreve, por tabela. ads_leads.synced_at guarda a primeira chegada do lead.
const NO_UPDATE_BY_TABLE: Record<string, string[]> = { ads_leads: ["synced_at"] };
// Condição do UPDATE no conflito, por tabela. ads_leads: o lead anonimizado pela exclusão LGPD não volta.
const sqlText = (v: string) => `'${v.replace(/'/g, "''")}'`;
const UPDATE_WHERE_BY_TABLE: Record<string, string> = { ads_leads: `"ads_leads"."name" IS DISTINCT FROM ${sqlText(ERASED_NAME)}` };
type ExecDb = Pick<typeof prisma, "$executeRaw">;
export async function bulkUpsert(table: string, cols: Col[], rows: unknown[][], conflict: string[], noUpdate: string[] = [], db: ExecDb = prisma, extraSet: string[] = []) {
  if (!rows.length) return 0;
  noUpdate = [...noUpdate, ...(NO_UPDATE_BY_TABLE[table] ?? [])];
  const perRow = cols.length;
  const chunk = Math.max(1, Math.floor(20_000 / perRow));
  const colList = Prisma.raw(cols.map((c) => `"${c.name}"`).join(", "));
  const where = UPDATE_WHERE_BY_TABLE[table];
  const upd = cols.filter((c) => !conflict.includes(c.name) && !noUpdate.includes(c.name)).map((c) => `"${c.name}" = EXCLUDED."${c.name}"`).concat(extraSet);
  const onConflict = Prisma.raw(`ON CONFLICT (${conflict.map((c) => `"${c}"`).join(", ")}) DO ${upd.length ? `UPDATE SET ${upd.join(", ")}${where ? ` WHERE ${where}` : ""}` : "NOTHING"}`);
  let n = 0;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const values = Prisma.join(
      part.map((r) => Prisma.sql`(${Prisma.join(r.map((v, j) => (cols[j].cast ? Prisma.sql`${v}::${Prisma.raw(cols[j].cast!)}` : Prisma.sql`${v}`)))})`)
    );
    n += await db.$executeRaw`INSERT INTO ${Prisma.raw(`"${table}"`)} (${colList}) VALUES ${values} ${onConflict}`;
  }
  return n;
}
const J = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));

// ===========================================================================
// Job: conta
// ===========================================================================
async function jobConta(clientId: string, adAccountId: string): Promise<number> {
  const r = await adsGet<any>(clientId, adAccountId, { fields: "name,account_status,disable_reason,currency,timezone_name,spend_cap,amount_spent,business" });
  const currency = typeof r?.currency === "string" ? r.currency : null;
  await prisma.adsAccount.update({
    where: { clientId_adAccountId: { clientId, adAccountId } },
    data: {
      name: r?.name ?? null,
      currency,
      timezoneName: r?.timezone_name ?? null,
      accountStatus: Number.isFinite(Number(r?.account_status)) ? Number(r.account_status) : null,
      disableReason: r?.disable_reason != null && Number.isFinite(Number(r.disable_reason)) ? Number(r.disable_reason) : null,
      spendCap: minorToMoney(r?.spend_cap, currency, true),
      amountSpent: minorToMoney(r?.amount_spent, currency),
      businessId: r?.business?.id ? String(r.business.id) : null,
    },
  });
  return 1;
}

// ===========================================================================
// Job: estrutura
// ===========================================================================
const NON_DELETED_ARCHIVED = ["ACTIVE", "PAUSED", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES"];
const CAMPAIGN_FIELDS = "id,name,status,effective_status,configured_status,objective,daily_budget,lifetime_budget,budget_remaining,bid_strategy,buying_type,special_ad_categories,issues_info,start_time,stop_time,created_time,updated_time";
const ADSET_FIELDS = "id,name,campaign_id,status,effective_status,configured_status,optimization_goal,billing_event,promoted_object,daily_budget,lifetime_budget,budget_remaining,bid_strategy,bid_amount,destination_type,learning_stage_info,issues_info,start_time,end_time,created_time,updated_time";
const AD_FIELDS = "id,name,campaign_id,adset_id,status,effective_status,configured_status,creative{id},ad_review_feedback,issues_info,created_time,updated_time";
const MODELED = new Set(["id", "name", "status", "effective_status", "configured_status", "objective", "daily_budget", "lifetime_budget", "bid_strategy", "issues_info", "start_time", "stop_time", "end_time", "created_time", "updated_time", "campaign_id", "adset_id", "optimization_goal", "billing_event", "promoted_object", "learning_stage_info", "creative", "ad_review_feedback"]);
const rawOf = (o: any) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !MODELED.has(k)));
const learning = (x: any): string | null => {
  const s = String(x?.status || "").toUpperCase();
  return s === "LEARNING" || s === "SUCCESS" || s === "FAIL" ? s : null;
};
const S = (v: unknown) => (v === undefined || v === null || v === "" ? null : String(v));

async function upsertCampaigns(clientId: string, adAccountId: string, rows: any[], currency: string | null, now: Date, db: ExecDb = prisma) {
  const cols: Col[] = [
    { name: "client_id" }, { name: "id" }, { name: "ad_account_id" }, { name: "name" }, { name: "status" }, { name: "effective_status" }, { name: "configured_status" },
    { name: "objective" }, { name: "daily_budget", cast: "numeric" }, { name: "lifetime_budget", cast: "numeric" }, { name: "bid_strategy" }, { name: "issues_info", cast: "jsonb" },
    { name: "start_time", cast: "timestamptz" }, { name: "stop_time", cast: "timestamptz" }, { name: "created_time", cast: "timestamptz" }, { name: "updated_time", cast: "timestamptz" },
    { name: "raw", cast: "jsonb" }, { name: "seen_at", cast: "timestamptz" },
  ];
  return bulkUpsert("ads_campaigns", cols, rows.filter((r) => r?.id).map((r) => [
    clientId, String(r.id), adAccountId, String(r.name ?? ""), S(r.status), S(r.effective_status), S(r.configured_status), S(r.objective),
    minorToMoney(r.daily_budget, currency, true), minorToMoney(r.lifetime_budget, currency, true), S(r.bid_strategy), J(r.issues_info),
    toDate(r.start_time), toDate(r.stop_time), toDate(r.created_time), toDate(r.updated_time), J(rawOf(r)), now,
  ]), ["client_id", "id"], [], db);
}

async function upsertAdsets(clientId: string, adAccountId: string, rows: any[], currency: string | null, now: Date, db: ExecDb = prisma) {
  const cols: Col[] = [
    { name: "client_id" }, { name: "id" }, { name: "ad_account_id" }, { name: "campaign_id" }, { name: "name" }, { name: "status" }, { name: "effective_status" }, { name: "configured_status" },
    { name: "optimization_goal" }, { name: "billing_event" }, { name: "promoted_object", cast: "jsonb" }, { name: "daily_budget", cast: "numeric" }, { name: "lifetime_budget", cast: "numeric" },
    { name: "bid_strategy" }, { name: "learning_stage" }, { name: "issues_info", cast: "jsonb" },
    { name: "start_time", cast: "timestamptz" }, { name: "end_time", cast: "timestamptz" }, { name: "created_time", cast: "timestamptz" }, { name: "updated_time", cast: "timestamptz" },
    { name: "raw", cast: "jsonb" }, { name: "seen_at", cast: "timestamptz" },
  ];
  return bulkUpsert("ads_adsets", cols, rows.filter((r) => r?.id).map((r) => [
    clientId, String(r.id), adAccountId, String(r.campaign_id ?? ""), String(r.name ?? ""), S(r.status), S(r.effective_status), S(r.configured_status),
    S(r.optimization_goal), S(r.billing_event), J(r.promoted_object), minorToMoney(r.daily_budget, currency, true), minorToMoney(r.lifetime_budget, currency, true),
    S(r.bid_strategy), learning(r.learning_stage_info), J(r.issues_info),
    toDate(r.start_time), toDate(r.end_time), toDate(r.created_time), toDate(r.updated_time), J(rawOf(r)), now,
  ]), ["client_id", "id"], [], db);
}

async function upsertAds(clientId: string, adAccountId: string, rows: any[], now: Date, db: ExecDb = prisma) {
  const cols: Col[] = [
    { name: "client_id" }, { name: "id" }, { name: "ad_account_id" }, { name: "campaign_id" }, { name: "adset_id" }, { name: "name" }, { name: "status" }, { name: "effective_status" },
    { name: "configured_status" }, { name: "creative_id" }, { name: "review_feedback", cast: "jsonb" }, { name: "issues_info", cast: "jsonb" },
    { name: "created_time", cast: "timestamptz" }, { name: "updated_time", cast: "timestamptz" }, { name: "raw", cast: "jsonb" }, { name: "seen_at", cast: "timestamptz" },
  ];
  return bulkUpsert("ads_ads", cols, rows.filter((r) => r?.id).map((r) => [
    clientId, String(r.id), adAccountId, String(r.campaign_id ?? ""), String(r.adset_id ?? ""), String(r.name ?? ""), S(r.status), S(r.effective_status),
    S(r.configured_status), S(r.creative?.id), J(r.ad_review_feedback), J(r.issues_info), toDate(r.created_time), toDate(r.updated_time), J(rawOf(r)), now,
  ]), ["client_id", "id"], [], db);
}

/** Grava a estrutura em lotes curtos, cada um com a retirada da prova na mesma transação (sob a trava do roteamento). */
async function structureBatches<T>(
  clientId: string, table: StructureTable, item: (x: T) => StructureItem | null, list: T[], write: (part: T[], tx: Prisma.TransactionClient) => Promise<number>,
): Promise<number> {
  let n = 0;
  for (let i = 0; i < list.length; i += STRUCTURE_BATCH) {
    const part = list.slice(i, i + STRUCTURE_BATCH);
    const items = part.map(item).filter((x): x is StructureItem => !!x);
    n += await withStructureInvalidation(clientId, table, items, (tx) => write(part, tx));
  }
  return n;
}
/** V7-1: o que cada objeto da Graph grava, no que importa ao roteador (id, conta, página). */
const graphItem = (acc: string, page?: (r: any) => unknown) => (r: any): StructureItem | null => {
  if (!r?.id) return null;
  const p = page ? page(r) : null;
  return { id: String(r.id), acc, page: p === null || p === undefined || p === "" ? null : String(p) };
};
const adsetPage = (r: any) => r?.promoted_object?.page_id;

async function jobEstrutura(clientId: string, adAccountId: string): Promise<number> {
  const { currency } = await getState(clientId, adAccountId);
  const filtering = JSON.stringify([{ field: "effective_status", operator: "IN", value: NON_DELETED_ARCHIVED }]);
  const now = new Date();
  const camps = await adsGetAll(clientId, `${adAccountId}/campaigns`, { fields: CAMPAIGN_FIELDS, filtering, limit: 200 });
  const adsets = await adsGetAll(clientId, `${adAccountId}/adsets`, { fields: ADSET_FIELDS, filtering, limit: 200 });
  const ads = await adsGetAll(clientId, `${adAccountId}/ads`, { fields: AD_FIELDS, filtering, limit: 200 });
  // FIX-lead-cliente: cada lote gravado com a retirada da prova das linhas afetadas, numa transação curta sob a trava
  // do roteamento (a busca acima fica fora)
  await structureBatches(clientId, "ads_campaigns", graphItem(adAccountId), camps, (part, tx) => upsertCampaigns(clientId, adAccountId, part, currency, now, tx));
  await structureBatches(clientId, "ads_adsets", graphItem(adAccountId, adsetPage), adsets, (part, tx) => upsertAdsets(clientId, adAccountId, part, currency, now, tx));
  await structureBatches(clientId, "ads_ads", graphItem(adAccountId), ads, (part, tx) => upsertAds(clientId, adAccountId, part, now, tx));
  // archived/deleted entities that still have insights in our window
  const extra = await fillMissingStructure(clientId, adAccountId);
  await prisma.adsAccount.update({ where: { clientId_adAccountId: { clientId, adAccountId } }, data: { lastStructureSyncAt: new Date() } });
  return camps.length + adsets.length + ads.length + extra;
}

/** Fetches (by ids) campaigns/adsets/ads that appear in ads_insights_daily but not in the structure tables. */
async function fillMissingStructure(clientId: string, adAccountId: string): Promise<number> {
  const { currency } = await getState(clientId, adAccountId);
  const missing = async (col: "ad_id" | "adset_id" | "campaign_id", table: string) =>
    (await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT DISTINCT i.${Prisma.raw(col)} AS id FROM ads_insights_daily i
      WHERE i.client_id = ${clientId} AND i.ad_account_id = ${adAccountId}
        AND NOT EXISTS (SELECT 1 FROM ${Prisma.raw(table)} t WHERE t.client_id = i.client_id AND t.id = i.${Prisma.raw(col)})`).map((r) => r.id);
  const now = new Date();
  let n = 0;
  const byIds = async (ids: string[], fields: string) => {
    const out: any[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      try {
        const r = await adsGet<Record<string, any>>(clientId, "", { ids: part.join(","), fields });
        out.push(...Object.values(r || {}));
      } catch (err) {
        if (err instanceof AdsGraphError && (err.isTokenError || err.isRateLimit)) throw err;
        // one bad id fails the whole batch: retry one by one
        for (const id of part) {
          try {
            out.push(await adsGet(clientId, id, { fields }));
          } catch (e2) {
            if (e2 instanceof AdsGraphError && (e2.isTokenError || e2.isRateLimit)) throw e2;
          }
        }
      }
    }
    return out;
  };
  // FIX-lead-cliente: cada gravação com a retirada da prova das linhas afetadas na mesma transação
  const c = await missing("campaign_id", "ads_campaigns");
  if (c.length) {
    const got = await byIds(c, CAMPAIGN_FIELDS);
    n += await structureBatches(clientId, "ads_campaigns", graphItem(adAccountId), got, (part, tx) => upsertCampaigns(clientId, adAccountId, part, currency, now, tx));
  }
  const s = await missing("adset_id", "ads_adsets");
  if (s.length) {
    const got = await byIds(s, ADSET_FIELDS);
    n += await structureBatches(clientId, "ads_adsets", graphItem(adAccountId, adsetPage), got, (part, tx) => upsertAdsets(clientId, adAccountId, part, currency, now, tx));
  }
  const a = await missing("ad_id", "ads_ads");
  if (a.length) {
    const got = await byIds(a, AD_FIELDS);
    n += await structureBatches(clientId, "ads_ads", graphItem(adAccountId), got, (part, tx) => upsertAds(clientId, adAccountId, part, now, tx));
  }
  return n;
}

// ===========================================================================
// Jobs: insights + backfill
// ===========================================================================
export const INSIGHT_FIELDS =
  "ad_id,adset_id,campaign_id,date_start,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions,action_values,video_play_actions,video_thruplay_watched_actions,video_p25_watched_actions,video_p50_watched_actions,video_p75_watched_actions,video_p100_watched_actions";
const CHUNK_DAYS = 15;
const BACKFILL_DAYS = 90;
/**
 * Days re-read by the daily run. Meta keeps updating a day's conversions while they are still being
 * attributed: up to 28 days for a 28-day click window, and its docs say insights can change for up to
 * 28 days. With 7 days, "last month" read after day 8 was lower than the Ads Manager (P1-15).
 */
export const RESTATE_DAYS = 28;

/** Ad-level daily insights for [since, until] via async report; replaces those days in the DB. */
async function loadAdDays(clientId: string, adAccountId: string, since: string, until: string): Promise<number> {
  const rows = await adsInsightsAsync(clientId, adAccountId, {
    level: "ad",
    time_increment: "1",
    time_range: JSON.stringify({ since, until }),
    fields: INSIGHT_FIELDS,
    use_unified_attribution_setting: "true",
    limit: "500",
  });
  const now = new Date();
  const data = rows
    .filter((r) => r?.ad_id && r?.date_start && r.date_start >= since && r.date_start <= until)
    .map((r) => {
      const x = extractActions(r);
      const freq = Number(r.frequency);
      return {
        clientId,
        adAccountId,
        campaignId: String(r.campaign_id ?? ""),
        adsetId: String(r.adset_id ?? ""),
        adId: String(r.ad_id),
        date: dateOnly(String(r.date_start)),
        spend: insightMoney(r.spend),
        impressions: toInt(r.impressions),
        reach: toInt(r.reach),
        frequency: Number.isFinite(freq) ? freq : null,
        clicks: toInt(r.clicks),
        inlineLinkClicks: toInt(r.inline_link_clicks),
        ...x,
        actions: (r.actions ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        actionValues: (r.action_values ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        syncedAt: now,
      };
    });
  await prisma.$transaction(
    async (tx) => {
      await tx.adsInsightDaily.deleteMany({ where: { clientId, adAccountId, date: { gte: dateOnly(since), lte: dateOnly(until) } } });
      for (const part of chunks(data, 2000)) await tx.adsInsightDaily.createMany({ data: part });
    },
    { timeout: 120_000, maxWait: 30_000 }
  );
  await patchState(clientId, adAccountId, (s) => ({ ...s, covered: mergeRanges([...(s.covered ?? []), [since, until]]) }));
  return data.length;
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Splits [since, until] into ranges of at most `size` days, newest first. */
export function splitRange(since: string, until: string, size: number): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let end = until;
  while (end >= since) {
    const start = addDays(end, -(size - 1)) < since ? since : addDays(end, -(size - 1));
    out.push([start, end]);
    end = addDays(start, -1);
  }
  return out;
}

async function loadRange(clientId: string, adAccountId: string, since: string, until: string): Promise<number> {
  let n = 0;
  for (const [s, u] of splitRange(since, until, CHUNK_DAYS)) n += await loadAdDays(clientId, adAccountId, s, u);
  return n;
}

/** Day ranges inside [from, to] not yet in `covered` (oldest first). */
export function gapsIn(covered: Array<[string, string]>, from: string, to: string): Array<[string, string]> {
  const gaps: Array<[string, string]> = [];
  if (from > to) return gaps;
  let cur = from;
  for (const [s, u] of mergeRanges(covered)) {
    if (u < cur) continue;
    if (s > to) break;
    if (s > cur) gaps.push([cur, addDays(s, -1)]);
    cur = addDays(u, 1);
    if (cur > to) return gaps;
  }
  if (cur <= to) gaps.push([cur, to]);
  return gaps;
}

/** Missing days (not fetched yet) between the start of the stored history and yesterday. */
export async function pendingGaps(clientId: string, adAccountId: string): Promise<Array<[string, string]>> {
  const { tz, state, backfilledFrom } = await getState(clientId, adAccountId);
  if (!backfilledFrom) return [];
  const yesterday = addDays(dayIn(tz), -1);
  const floor = addDays(yesterday, -(BACKFILL_DAYS - 1));
  return gapsIn(state.covered ?? [], backfilledFrom > floor ? backfilledFrom : floor, yesterday);
}

/**
 * Insights at ad/day level.
 * - "diario": every missing day of the 90-day window + the last RESTATE_DAYS again (Meta restates late conversions);
 *   marks the day as done (lastInsightsSyncAt) only after the data is stored.
 * - "lacunas": only the missing days (between daily runs: server was down, Meta failed, account just linked…).
 */
async function jobInsights(clientId: string, adAccountId: string, mode: "diario" | "lacunas" = "diario"): Promise<number> {
  const { tz, state, backfilledFrom } = await getState(clientId, adAccountId);
  const yesterday = addDays(dayIn(tz), -1);
  const floor = addDays(yesterday, -(BACKFILL_DAYS - 1));
  const start = backfilledFrom && backfilledFrom > floor ? backfilledFrom : floor;
  const gaps = gapsIn(state.covered ?? [], start, yesterday);
  const todo = mode === "diario" ? mergeRanges([...gaps, [addDays(yesterday, -(RESTATE_DAYS - 1)), yesterday]]) : gaps;
  let n = 0;
  for (const [s, u] of todo) n += await loadRange(clientId, adAccountId, s, u);
  if (todo.length) await fillMissingStructure(clientId, adAccountId);
  if (mode === "diario") {
    await refreshMonthly(clientId, adAccountId, false);
    await prisma.adsAccount.update({ where: { clientId_adAccountId: { clientId, adAccountId } }, data: { lastInsightsSyncAt: new Date() } });
  }
  return n;
}

async function jobBackfill(clientId: string, adAccountId: string): Promise<number> {
  const { tz, state, backfilledFrom } = await getState(clientId, adAccountId);
  const yesterday = addDays(dayIn(tz), -1);
  const from = addDays(yesterday, -(BACKFILL_DAYS - 1));
  // only the days not fetched yet + the last RESTATE_DAYS (Meta restates)
  const restateFrom = addDays(yesterday, -(RESTATE_DAYS - 1));
  const todo = mergeRanges([...gapsIn(state.covered ?? [], from, yesterday), [restateFrom, yesterday]]);
  let n = 0;
  for (const [s, u] of todo) n += await loadRange(clientId, adAccountId, s, u);
  await fillMissingStructure(clientId, adAccountId);
  await refreshMonthly(clientId, adAccountId, true);
  const bf = backfilledFrom && backfilledFrom < from ? backfilledFrom : from;
  await prisma.adsAccount.update({ where: { clientId_adAccountId: { clientId, adAccountId } }, data: { backfilledFrom: dateOnly(bf), lastInsightsSyncAt: new Date() } });
  return n;
}

/** Account-level monthly history (24 months) → ads_insight_cache key `mensal`. Refreshed at most daily. */
async function refreshMonthly(clientId: string, adAccountId: string, force: boolean): Promise<void> {
  const { tz, state } = await getState(clientId, adAccountId);
  if (!force && state.monthlyAt && Date.now() - Date.parse(state.monthlyAt) < 20 * 3600_000) return;
  const today = dayIn(tz);
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  const d = new Date(`${firstOfMonth}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 24);
  const since = d.toISOString().slice(0, 10);
  const until = addDays(firstOfMonth, -1); // complete months only; the current month comes from daily data
  const rows = await adsGetAll(clientId, `${adAccountId}/insights`, {
    level: "account",
    time_increment: "monthly",
    time_range: JSON.stringify({ since, until }),
    fields: "spend,impressions,reach,inline_link_clicks,actions,action_values",
    use_unified_attribution_setting: "true",
    limit: 100,
  });
  const payload = rows
    .filter((r) => r?.date_start)
    .map((r) => {
      const x = extractActions(r);
      const reach = Number(r.reach);
      return {
        month: String(r.date_start).slice(0, 7),
        spend: Number(insightMoney(r.spend)),
        impressions: toInt(r.impressions),
        reach: r.reach !== undefined && Number.isFinite(reach) ? reach : null,
        inlineLinkClicks: toInt(r.inline_link_clicks),
        leads: x.leads,
        messages: x.messages,
        purchases: x.purchases,
        purchaseValue: Number(x.purchaseValue),
        registrations: x.registrations,
      };
    })
    .sort((a, b) => a.month.localeCompare(b.month));
  await putCache(clientId, adAccountId, "mensal", payload, 40 * 86400_000);
  await patchState(clientId, adAccountId, (s) => ({ ...s, monthlyAt: new Date().toISOString() }));
}

// ===========================================================================
// Job: criativos
// ===========================================================================
const CREATIVE_FIELDS = "id,title,body,call_to_action_type,object_type,thumbnail_url,image_hash,image_url,video_id,object_story_spec,asset_feed_spec,effective_object_story_id";

async function jobCriativos(clientId: string, adAccountId: string): Promise<{ rows: number; partial: string | null }> {
  // ads that matter: active or with any stored insight
  const ads = await prisma.$queryRaw<Array<{ id: string; creative_id: string | null; created_time: Date | null }>>`
    SELECT a.id, a.creative_id, a.created_time FROM ads_ads a
    WHERE a.client_id = ${clientId} AND a.ad_account_id = ${adAccountId}
      AND (a.effective_status = 'ACTIVE' OR EXISTS (SELECT 1 FROM ads_insights_daily i WHERE i.client_id = a.client_id AND i.ad_id = a.id))
    ORDER BY a.created_time ASC NULLS FIRST`;
  const creativeIds = [...new Set(ads.map((a) => a.creative_id).filter((x): x is string => !!x))];
  const have = new Set(
    (await prisma.adsCreative.findMany({ where: { clientId, id: { in: creativeIds } }, select: { id: true } })).map((r) => r.id)
  );
  const toFetch = creativeIds.filter((id) => !have.has(id)); // creatives are immutable in Meta
  const fetched: any[] = [];
  let failed = 0;
  for (let i = 0; i < toFetch.length; i += 50) {
    const part = toFetch.slice(i, i + 50);
    try {
      const r = await adsGet<Record<string, any>>(clientId, "", { ids: part.join(","), fields: CREATIVE_FIELDS, thumbnail_width: 480, thumbnail_height: 480 });
      fetched.push(...Object.values(r || {}));
    } catch (err) {
      if (err instanceof AdsGraphError && (err.isTokenError || err.isRateLimit)) throw err;
      for (const id of part) {
        try {
          fetched.push(await adsGet(clientId, id, { fields: CREATIVE_FIELDS, thumbnail_width: 480, thumbnail_height: 480 }));
        } catch (e2) {
          if (e2 instanceof AdsGraphError && (e2.isTokenError || e2.isRateLimit)) throw e2;
          failed++;
        }
      }
    }
  }
  const now = new Date();
  const cCols: Col[] = [
    { name: "client_id" }, { name: "id" }, { name: "ad_account_id" }, { name: "title" }, { name: "body" }, { name: "cta_type" }, { name: "link_url" }, { name: "object_type" },
    { name: "video_ids", cast: "text[]" }, { name: "image_hashes", cast: "text[]" }, { name: "is_dynamic", cast: "boolean" }, { name: "asset_count", cast: "int" },
    { name: "thumbnail_url" }, { name: "page_id" }, { name: "unique_key" }, { name: "raw", cast: "jsonb" }, { name: "seen_at", cast: "timestamptz" },
  ];
  // FIX-lead-cliente: página do criativo é uso da página pela conta: retirada da prova na mesma transação
  const cRows = fetched.filter((c) => c?.id).map((c) => {
    const k = resolveCreativeKey(c);
    const t = creativeTexts(c);
    return [clientId, String(c.id), adAccountId, t.title, t.body, t.cta, t.link, S(c.object_type), k.videoIds, k.imageHashes, k.isDynamic, k.assetCount, S(c.thumbnail_url), t.pageId, k.key, J(c), now];
  });
  await structureBatches(clientId, "ads_creatives", (r: unknown[]) => ({ id: String(r[1]), acc: String(r[2]), page: r[13] ? String(r[13]) : null }), cRows,
    (part, tx) => bulkUpsert("ads_creatives", cCols, part, ["client_id", "id"], [], tx));

  // ad -> unique key, and the unique rows (texts of the most recent ad win: ads are ordered by created_time)
  const creatives = await prisma.adsCreative.findMany({ where: { clientId, id: { in: creativeIds } } });
  const byId = new Map(creatives.map((c) => [c.id, c]));
  const uniques = new Map<string, { res: CreativeResolution; title: string | null; body: string | null; cta: string | null; thumbUrl: string | null }>();
  const adKey: Array<[string, string]> = [];
  for (const a of ads) {
    const c = a.creative_id ? byId.get(a.creative_id) : undefined;
    if (!c) continue;
    const res = resolveCreativeKey(c.raw);
    adKey.push([a.id, res.key]);
    const prev = uniques.get(res.key);
    uniques.set(res.key, { res, title: c.title ?? prev?.title ?? null, body: c.body ?? prev?.body ?? null, cta: c.ctaType ?? prev?.cta ?? null, thumbUrl: c.thumbnailUrl ?? prev?.thumbUrl ?? null });
  }
  if (adKey.length) {
    for (const part of chunks(adKey, 2000)) {
      await prisma.$executeRaw`UPDATE ads_ads a SET creative_key = v.k FROM (VALUES ${Prisma.join(part.map(([id, k]) => Prisma.sql`(${id}, ${k})`))}) AS v(id, k)
        WHERE a.client_id = ${clientId} AND a.id = v.id`;
    }
  }
  const uCols: Col[] = [
    { name: "client_id" }, { name: "ad_account_id" }, { name: "key" }, { name: "kind" }, { name: "media_id" }, { name: "thumb_source_url" }, { name: "title" }, { name: "body" }, { name: "cta" },
    { name: "is_dynamic", cast: "boolean" }, { name: "asset_count", cast: "int" }, { name: "updated_at", cast: "timestamptz" },
  ];
  await bulkUpsert("ads_creative_unique", uCols, [...uniques.entries()].map(([key, u]) => [clientId, adAccountId, key, u.res.kind, u.res.mediaId, u.thumbUrl, u.title, u.body, u.cta, u.res.isDynamic, u.res.assetCount, now]), ["client_id", "ad_account_id", "key"]);

  // first/last day with delivery, from daily insights (fallback: ad creation)
  await prisma.$executeRaw`
    UPDATE ads_creative_unique u SET first_seen = s.first_seen, last_seen = s.last_seen
    FROM (
      SELECT a.creative_key AS key,
             COALESCE(MIN(i.date)::timestamptz, MIN(a.created_time)) AS first_seen,
             COALESCE(MAX(i.date)::timestamptz, MAX(a.created_time)) AS last_seen
      FROM ads_ads a LEFT JOIN ads_insights_daily i ON i.client_id = a.client_id AND i.ad_id = a.id AND (i.impressions > 0 OR i.spend > 0)
      WHERE a.client_id = ${clientId} AND a.ad_account_id = ${adAccountId} AND a.creative_key IS NOT NULL
      GROUP BY a.creative_key
    ) s
    WHERE u.client_id = ${clientId} AND u.ad_account_id = ${adAccountId} AND u.key = s.key`;

  // video durations (+ picture as thumb fallback)
  const { state } = await getState(clientId, adAccountId);
  const failedVideos = new Set(state.failedVideos ?? []);
  const vids = await prisma.adsCreativeUnique.findMany({ where: { clientId, adAccountId, kind: "video", durationS: null, mediaId: { not: null } }, select: { key: true, mediaId: true } });
  const vTodo = vids.filter((v) => !failedVideos.has(v.mediaId!));
  const videoInfo = new Map<string, { length: number | null; picture: string | null }>();
  for (let i = 0; i < vTodo.length; i += 50) {
    const part = vTodo.slice(i, i + 50).map((v) => v.mediaId!);
    let res: Record<string, any> = {};
    try {
      res = await adsGet<Record<string, any>>(clientId, "", { ids: part.join(","), fields: "length,picture" });
    } catch (err) {
      if (err instanceof AdsGraphError && (err.isTokenError || err.isRateLimit)) throw err;
      for (const id of part) {
        try {
          res[id] = await adsGet(clientId, id, { fields: "length,picture" });
        } catch (e2) {
          if (e2 instanceof AdsGraphError && (e2.isTokenError || e2.isRateLimit)) throw e2;
          failedVideos.add(id);
        }
      }
    }
    for (const [id, v] of Object.entries(res)) {
      const len = Number(v?.length);
      videoInfo.set(id, { length: Number.isFinite(len) ? len : null, picture: typeof v?.picture === "string" ? v.picture : null });
    }
  }
  for (const v of vTodo) {
    const info = videoInfo.get(v.mediaId!);
    if (info?.length != null) await prisma.adsCreativeUnique.update({ where: { clientId_adAccountId_key: { clientId, adAccountId, key: v.key } }, data: { durationS: info.length } });
  }
  if (failedVideos.size) await patchState(clientId, adAccountId, (s) => ({ ...s, failedVideos: [...failedVideos].slice(-2000) }));

  // thumbnails
  const all = await prisma.adsCreativeUnique.findMany({ where: { clientId, adAccountId }, select: { key: true, kind: true, mediaId: true, thumbPath: true, thumbSourceUrl: true } });
  const needImages: string[] = [];
  let thumbs = 0;
  let thumbFail = 0;
  const missingThumb: typeof all = [];
  for (const u of all) if (!(await thumbExists(u.thumbPath))) missingThumb.push(u);
  const tryDownload = async (key: string, urls: Array<string | null | undefined>) => {
    for (const url of urls) {
      if (!url) continue;
      const rel = await downloadThumb(clientId, key, url).catch(() => null);
      if (rel) {
        await prisma.adsCreativeUnique.update({ where: { clientId_adAccountId_key: { clientId, adAccountId, key } }, data: { thumbPath: rel } });
        thumbs++;
        return true;
      }
    }
    return false;
  };
  for (const u of missingThumb) {
    const ok = await tryDownload(u.key, [u.thumbSourceUrl, u.kind === "video" && u.mediaId ? videoInfo.get(u.mediaId)?.picture : null]);
    if (!ok && u.kind === "imagem" && u.mediaId) needImages.push(u.key);
    else if (!ok) thumbFail++;
  }
  if (needImages.length) {
    const hashes = needImages.map((k) => k.replace(/^image:/, ""));
    const imgs = new Map<string, string>();
    for (const part of chunks(hashes, 50)) {
      try {
        const r = await adsGetAll<{ hash?: string; url?: string }>(clientId, `${adAccountId}/adimages`, { hashes: JSON.stringify(part), fields: "hash,url,width,height" }, 5);
        for (const x of r) if (x?.hash && x.url) imgs.set(x.hash, x.url);
      } catch (err) {
        if (err instanceof AdsGraphError && (err.isTokenError || err.isRateLimit)) throw err;
      }
    }
    for (const k of needImages) if (!(await tryDownload(k, [imgs.get(k.replace(/^image:/, ""))]))) thumbFail++;
  }
  const partial = failed || thumbFail ? `${failed} criativo(s) não lidos; ${thumbFail} miniatura(s) indisponível(is)` : null;
  return { rows: fetched.length + thumbs, partial };
}

// ===========================================================================
// Job: leads
// ===========================================================================
export const LEAD_FIELDS = "id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform,field_data";
const LEADS_FIRST_DAYS = 90;

/** Pages used by the account's ads (adset promoted_object + creative story spec). */
export async function accountPageIds(clientId: string, adAccountId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ page_id: string }>>`
    SELECT DISTINCT promoted_object->>'page_id' AS page_id FROM ads_adsets
      WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId} AND promoted_object->>'page_id' IS NOT NULL
    UNION
    SELECT DISTINCT page_id FROM ads_creatives WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId} AND page_id IS NOT NULL`;
  return rows.map((r) => r.page_id).filter((x) => /^\d+$/.test(x));
}

/**
 * Shortcut of the leads job: the form's lifetime counter did not change since the last
 * SUCCESSFUL download (the stored counter is only written after it) → nothing new.
 * The daily full pass never takes the shortcut: it is the safety net for a stale counter.
 */
export function canSkipLeadForm(
  prev: { leadsCount: number | null; lastFetchedAt: Date | null } | undefined,
  leadsCount: number | null,
  full: boolean
): boolean {
  if (full) return false;
  return !!prev?.lastFetchedAt && leadsCount !== null && prev.leadsCount === leadsCount;
}

/** Colunas gravadas em ads_leads pela busca e pelo webhook. Sem colunas do funil nem do aviso. */
export const LEAD_COLS: Col[] = [
  { name: "client_id" }, { name: "id" }, { name: "ad_account_id" }, { name: "form_id" }, { name: "page_id" }, { name: "created_time", cast: "timestamptz" },
  { name: "ad_id" }, { name: "adset_id" }, { name: "campaign_id" }, { name: "ad_name" }, { name: "adset_name" }, { name: "campaign_name" },
  { name: "is_organic", cast: "boolean" }, { name: "platform" }, { name: "field_data", cast: "jsonb" }, { name: "name" }, { name: "email" }, { name: "phone" }, { name: "synced_at", cast: "timestamptz" },
  // FIX-lead-cliente: estado do roteamento calculado na gravação (OWNED com a prova); guarda desligada grava nulo
  { name: "routing_state" }, { name: "routing_owner_client_id" }, { name: "routing_reason" }, { name: "routing_checked_at", cast: "timestamptz" },
  // FIX-lead-cliente r4: época com que a decisão foi calculada; a gravação confere sob trava (writeLeadRows)
  { name: "routing_epoch", cast: "bigint" },
];

export interface LeadRowCtx {
  clientId: string;
  adAccountId: string | null;
  pageId: string;
  formId: string;
  now: Date;
  /** Conta do anúncio já conhecida na base; sem ela vale adAccountId. */
  adAccountOf?: (adId: string) => string | null | undefined;
  /** FIX-lead-cliente: estado provado na gravação (só com a guarda ligada e o dono = clientId). Sem ele, nulo. */
  routing?: { state: "OWNED"; owner: string; reason: string; epoch?: bigint | null };
}

/** Linha de ads_leads (ordem de LEAD_COLS) a partir do lead da Graph. Sem id ou data: null. */
export function leadRowFromGraph(l: any, ctx: LeadRowCtx): unknown[] | null {
  if (!l?.id || !toDate(l.created_time)) return null;
  const fd = (Array.isArray(l.field_data) ? l.field_data : []).map((x: any) => ({ name: String(x?.name ?? ""), values: Array.isArray(x?.values) ? x.values.map(String) : [] }));
  const c = extractLeadContact(fd);
  const adId = S(l.ad_id);
  const acc = (adId && ctx.adAccountOf?.(adId)) || ctx.adAccountId;
  return [ctx.clientId, String(l.id), acc, String(l.form_id ?? ctx.formId), ctx.pageId, toDate(l.created_time), adId, S(l.adset_id), S(l.campaign_id), S(l.ad_name), S(l.adset_name), S(l.campaign_name),
    l.is_organic === true || l.is_organic === "true", S(l.platform), J(fd), c.name, c.email, c.phone, ctx.now,
    ctx.routing?.state ?? null, ctx.routing?.owner ?? null, ctx.routing?.reason ?? null, ctx.routing ? ctx.now : null,
    ctx.routing?.epoch == null ? null : String(ctx.routing.epoch)];
}

/** Único caminho de gravação em ads_leads (a busca de 5 min e, depois, a rota leadgen da V2a/b). */
export async function upsertLeadRows(clientId: string, cols: Col[], rows: unknown[][]): Promise<number> {
  const r = await writeLeadRows(clientId, cols, rows);
  return r === "vinculo_mudou" ? 0 : r;
}

/**
 * Grava linhas de ads_leads com a decisão do roteamento (FIX-lead-cliente, rodada 6).
 *
 * Caminho normal, numa transação curta: 1) routingLock (espera no máximo 3 s); 2) lê a época; 3) grava as linhas;
 * 4) linha cuja decisão foi calculada noutra época fica sem estado e suja (a reavaliação decide); toda linha gravada
 * sobe routing_version. Com `strictEpoch` (replay): época diferente não grava nada ("vinculo_mudou").
 *
 * Sem trava a tempo (lock_timeout, deadlock, conflito; isLockFailure): o lead nunca se perde. Grava num ÚNICO comando
 * as referências novas + estado nulo + suja + versão +1 (nenhuma reavaliação antiga casa o compare-and-set), numa
 * transação própria com lock_timeout de 3 s. Se nem isso der, lança: o chamador registra pendência (webhook) ou tenta
 * na próxima busca. O replay estrito devolve "vinculo_mudou" (a pendência tenta de novo).
 */
export async function writeLeadRows(clientId: string, cols: Col[], rows: unknown[][], o: { strictEpoch?: bigint } = {}): Promise<number | "vinculo_mudou"> {
  if (!rows.length) return 0;
  const idIdx = cols.findIndex((c) => c.name === "id");
  const hasRouting = cols.some((c) => c.name === "routing_epoch");
  // sem colunas do roteamento: a gravação de sempre (sem transação)
  if (!hasRouting && o.strictEpoch === undefined) return bulkUpsert("ads_leads", cols, rows, ["client_id", "id"]);
  const ids = rows.map((r) => String(r[idIdx]));
  const retain = (db: ExecDb, cur: bigint) => db.$executeRaw(Prisma.sql`
    UPDATE ads_leads SET
      routing_version = routing_version + 1,
      routing_state = CASE WHEN routing_epoch IS DISTINCT FROM ${cur} THEN NULL ELSE routing_state END,
      routing_owner_client_id = CASE WHEN routing_epoch IS DISTINCT FROM ${cur} THEN NULL ELSE routing_owner_client_id END,
      routing_reason = CASE WHEN routing_epoch IS DISTINCT FROM ${cur} THEN NULL ELSE routing_reason END,
      routing_dirty_at = CASE WHEN routing_epoch IS DISTINCT FROM ${cur} THEN ${new Date()}::timestamptz ELSE NULL END
    WHERE client_id = ${clientId} AND id = ANY(${ids}::text[]) AND name IS DISTINCT FROM ${ERASED_NAME}`);
  try {
    return await prisma.$transaction(async (tx) => {
      await routingLock(tx, LEAD_WRITE_WAIT_MS);
      const cur = await readEpoch(tx);
      // replay: confere antes de gravar (nada de linha no cliente que perdeu o vínculo, nem retida)
      if (o.strictEpoch !== undefined && cur !== o.strictEpoch) return "vinculo_mudou" as const;
      // Volume: o vetor inteiro numa transação (limitação aceita, rodada 9); o teto da transação garante que a trava
      // sai, e o estouro cai no fallback retido abaixo (sem perda)
      const n = await bulkUpsert("ads_leads", cols, rows, ["client_id", "id"], [], tx);
      if (hasRouting) await retain(tx, cur);
      return n;
    }, { timeout: 20_000, maxWait: 10_000 });
  } catch (err) {
    if (!isLockFailure(err)) throw err;
    if (o.strictEpoch !== undefined) return "vinculo_mudou";
    logger.warn({ tipo: "lead_roteamento", clientId, linhas: rows.length, acao: "gravado_retido_sem_trava" }, "Roteamento do lead: trava ocupada, lead gravado retido");
    return writeRetained(clientId, cols, rows);
  }
}

/** Fallback da ingestão: um único comando grava referências, estado nulo, suja e versão +1 (com lock_timeout próprio). */
async function writeRetained(clientId: string, cols: Col[], rows: unknown[][]): Promise<number> {
  const ri = (n: string) => cols.findIndex((c) => c.name === n);
  const nullIdx = ["routing_state", "routing_owner_client_id", "routing_reason", "routing_checked_at", "routing_epoch"].map(ri).filter((x) => x >= 0);
  const now = new Date();
  const hasDirty = ri("routing_dirty_at") >= 0;
  const fcols = hasDirty ? cols : [...cols, { name: "routing_dirty_at", cast: "timestamptz" }];
  const dIdx = hasDirty ? ri("routing_dirty_at") : cols.length;
  const plain = rows.map((r) => {
    const v = r.map((x, i) => (nullIdx.includes(i) ? null : x));
    if (hasDirty) v[dIdx] = now; else v.push(now);
    return v;
  });
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.raw(`SET LOCAL lock_timeout = '${LEAD_WRITE_WAIT_MS}ms'`));
    return bulkUpsert("ads_leads", fcols, plain, ["client_id", "id"], [], tx, [`"routing_version" = "ads_leads"."routing_version" + 1`]);
  }, { timeout: 20_000, maxWait: 10_000 });
}

/** Espera máxima pela trava do roteamento (e por linha travada) na gravação da ingestão. */
const LEAD_WRITE_WAIT_MS = 3000;

export interface LeadsJobDeps {
  db: Pick<typeof prisma, "adsAd" | "adsLeadForm" | "adsLead" | "adsAccount">;
  pageIds: typeof accountPageIds;
  managedPages: (clientId: string) => Promise<Array<{ id: string; name: string | null }>>;
  pageGetAll: (clientId: string, pageId: string, path: string, params?: Record<string, string | number | boolean>, maxPages?: number) => Promise<any[]>;
  upsertRows: (clientId: string, cols: Col[], rows: unknown[][]) => Promise<number>;
  kick: typeof kickLeadNotify;
  /** Roteador do lead pelo dono do anúncio (FIX-lead-cliente), um por execução. */
  router: () => LeadRouter;
  /** R5: reabre o aviso de linhas deste cliente que estavam retidas/puladas pelo roteamento e agora são dele. */
  reopen?: (clientId: string, ids: string[], heldOpen: string[]) => Promise<number>;
  /** Pendência durável (ads_lead_quarantine) do lead de outro dono ou sem dono. */
  /** FIX-lead-cliente r4: época atual do roteamento (lida antes de montar o roteador). */
  epoch?: () => Promise<bigint | null>;
  /**
   * FIX-lead-cliente (V4-1): formulário mudou de página: grava a troca (o mesmo upsert) e retira a prova das linhas sem
   * referência dele na mesma transação.
   */
  formUpsert?: (upsert: Prisma.AdsLeadFormUpsertArgs) => Promise<unknown>;
  pendency?: (p: { leadgenId: string; refs: LeadRefs; formId: string | null; route: LeadRoute; origin: PendencyOrigin; seenBy: string; now: Date }) => Promise<void>;
  /** Formulários com pendência aberta: não são pulados pelo contador igual (R5). */
  openPendencyForms?: (formIds: string[]) => Promise<Set<string>>;
}
const leadsJobDeps = (): LeadsJobDeps => ({
  db: prisma,
  pageIds: accountPageIds,
  managedPages: (clientId) => listManagedPages(clientId),
  pageGetAll: (clientId, pageId, path, params, maxPages) => pageGetAll(clientId, pageId, path, params, maxPages),
  upsertRows: (clientId, cols, rows) => upsertLeadRows(clientId, cols, rows),
  kick: kickLeadNotify,
  router: () => new LeadRouter(),
  reopen: reopenRoutedLeads,
  pendency: (p) => recordPendency(prisma as never, p),
  epoch: () => readEpoch(),
  formUpsert: (upsert) => upsertFormRouted(upsert),
  openPendencyForms: formsWithOpenPendency,
});

/**
 * R5: linha deste cliente retida pelo roteamento (estado não OWNED com aviso aberto, lida antes da gravação) que a
 * busca agora prova ser dele: a espera do aviso conta a partir de agora (routing_released_at). Linha pulada pelas
 * rodadas anteriores (SKIPPED com o texto do roteamento) volta para a fila do aviso.
 */
export async function reopenRoutedLeads(clientId: string, ids: string[], heldOpen: string[] = []): Promise<number> {
  if (!ids.length) return 0;
  const now = new Date();
  const a = heldOpen.length
    ? await prisma.adsLead.updateMany({ where: { clientId, id: { in: heldOpen }, notifiedAt: null }, data: { routingReleasedAt: now } })
    : { count: 0 };
  const r = await prisma.adsLead.updateMany({
    where: { clientId, id: { in: ids }, notifyStatus: "SKIPPED", notifyError: { in: [NOT_OWNER_TEXT, QUARANTINE_TEXT] } },
    data: { notifiedAt: null, notifyStatus: "PENDING", notifyError: null, notifyNextAt: null, notifyAttempts: 0, routingReleasedAt: now },
  });
  return a.count + r.count;
}

/** full = re-reads the last LEADS_FIRST_DAYS of every form (daily safety pass); otherwise only new leads. */
export async function jobLeads(clientId: string, adAccountId: string, full = false, deps: LeadsJobDeps = leadsJobDeps()): Promise<{ rows: number; partial: string | null }> {
  const pageIds = await deps.pageIds(clientId, adAccountId);
  if (!pageIds.length) return { rows: 0, partial: null };
  const managed = new Map((await deps.managedPages(clientId)).map((p) => [p.id, p.name]));
  const adAcc = new Map(
    (await deps.db.adsAd.findMany({ where: { clientId }, select: { id: true, adAccountId: true } })).map((a) => [a.id, a.adAccountId])
  );
  let rows = 0;
  const problems: string[] = [];
  // FIX-lead-cliente: o formulário é da página, e a página pode estar em anúncios de outro cliente.
  // Só fica o lead cujo dono (anúncio → conta → cliente) é este cliente; o de outro cliente é gravado
  // pela busca do dono; o sem dono único fica em quarentena (não gravado, sem aviso, evento no log).
  const guard = leadOwnerGuardOn();
  let quarantined = 0;
  for (const pageId of pageIds) {
    if (!managed.has(pageId)) {
      problems.push(`página ${pageId} sem acesso`);
      continue;
    }
    let forms: any[];
    try {
      forms = await deps.pageGetAll(clientId, pageId, `${pageId}/leadgen_forms`, { fields: "id,name,status,leads_count", limit: 100 }, 20);
    } catch (err) {
      if (err instanceof AdsGraphError && (err.isTokenError || err.isRateLimit)) throw err;
      problems.push(`página ${pageId}: ${errMsg(err).slice(0, 80)}`);
      continue;
    }
    const known = new Map(
      (await deps.db.adsLeadForm.findMany({ where: { clientId, pageId }, select: { id: true, leadsCount: true, lastFetchedAt: true } })).map((f) => [f.id, f])
    );
    // R5: formulário com pendência de roteamento aberta é relido mesmo com o contador igual
    const pendingForms = guard && deps.openPendencyForms ? await deps.openPendencyForms(forms.map((f) => String(f?.id ?? "")).filter(Boolean)) : new Set<string>();
    for (const f of forms) {
      if (!f?.id) continue;
      const formId = String(f.id);
      const leadsCount = Number.isFinite(Number(f.leads_count)) ? Number(f.leads_count) : null;
      const prev = known.get(formId);
      // leadsCount is only stored together with lastFetchedAt, after a successful download:
      // storing it before the fetch would make a transient failure hide the new leads (P0-2).
      const formUpsert = {
        where: { clientId_id: { clientId, id: formId } },
        create: { clientId, id: formId, pageId, pageName: managed.get(pageId) ?? null, name: f.name ?? null, status: f.status ?? null, leadsCount: null },
        update: { pageId, pageName: managed.get(pageId) ?? null, name: f.name ?? null, status: f.status ?? null },
      };
      // FIX-lead-cliente (V5-1): toda gravação do formulário passa pela trava do roteamento, que compara com a página
      // ATUAL (não com `known`, lido antes): troca de página e retirada da prova vão juntas, numa transação
      try {
        if (deps.formUpsert) await deps.formUpsert(formUpsert);
        else await deps.db.adsLeadForm.upsert(formUpsert);
      } catch (err) {
        // Rodada 9: troca de página com histórico grande pode passar do teto da trava (limitação aceita). Nada foi
        // gravado (rollback); o formulário fica para a próxima passada e os outros seguem. O webhook continua gravando.
        if (!isLockFailure(err)) throw err;
        logger.warn({ tipo: "lead_roteamento", clientId, formId, acao: "formulario_adiado_teto" }, "Roteamento do lead: formulário adiado (trava ocupada ou teto da transação)");
        continue;
      }
      if (canSkipLeadForm(prev, leadsCount, full) && !pendingForms.has(formId)) continue;
      if (leadsCount === 0) {
        await deps.db.adsLeadForm.update({ where: { clientId_id: { clientId, id: formId } }, data: { lastFetchedAt: new Date(), leadsCount } });
        continue;
      }
      const last = await deps.db.adsLead.findFirst({ where: { clientId, formId }, orderBy: { createdTime: "desc" }, select: { createdTime: true } });
      const sinceTs = last && !full ? Math.floor(last.createdTime.getTime() / 1000) - 86400 : Math.floor(Date.now() / 1000) - LEADS_FIRST_DAYS * 86400;
      let leads: any[];
      try {
        leads = await deps.pageGetAll(clientId, pageId, `${formId}/leads`, {
          fields: LEAD_FIELDS,
          filtering: JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: sinceTs }]),
          limit: 500,
        });
      } catch (err) {
        if (err instanceof AdsGraphError && (err.isTokenError || err.isRateLimit)) throw err;
        problems.push(`formulário ${formId}: ${errMsg(err).slice(0, 80)}`);
        continue;
      }
      const now = new Date();
      const cols = LEAD_COLS;
      // FIX-lead-cliente r4: época lida ANTES de montar o roteador (um por formulário, entradas frescas); a gravação
      // confere sob trava que ela não mudou (senão a linha fica retida para a reavaliação)
      const epoch = guard ? await (deps.epoch ?? (async () => null))() : null;
      const router = guard ? deps.router() : null;
      const ctx: LeadRowCtx = { clientId, adAccountId, pageId, formId, now, adAccountOf: (id) => adAcc.get(id) };
      let data = leads.map((l) => leadRowFromGraph(l, ctx)).filter((r): r is unknown[] => r !== null);
      if (router) {
        const refsOf = (l: any): LeadRefs => ({ adId: S(l?.ad_id), adsetId: S(l?.adset_id), campaignId: S(l?.campaign_id), pageId });
        await router.prime(leads.map(refsOf));
        data = [];
        const routedIds: string[] = [];
        for (const l of leads) {
          const route = await router.route(refsOf(l));
          const st = stateOf(route, clientId);
          if (st.state !== "OWNED") {
            // FIX-lead-cliente: de outro dono ou sem dono, não é gravado aqui; vira pendência durável (só ids), que o
            // replay grava no dono (mesmo sem busca agendada dele) quando o dono fica provado.
            if (l?.id) {
              if (!route.ok) quarantined++;
              logLeadRouting(logger, { origem: "busca", leadgenId: String(l.id), jobClientId: clientId, refs: refsOf(l), formId, route, acao: route.ok ? "pendencia_outro_dono" : "nao_gravado" });
              if (deps.pendency) await deps.pendency({ leadgenId: String(l.id), refs: refsOf(l), formId, route, origin: "busca", seenBy: clientId, now });
            }
            continue;
          }
          const own: LeadRowCtx = route.ok && route.via !== "pagina" && route.adAccountId
            ? { ...ctx, adAccountId: route.adAccountId, adAccountOf: undefined, routing: { state: "OWNED", owner: clientId, reason: st.reason, epoch } }
            : { ...ctx, routing: { state: "OWNED", owner: clientId, reason: st.reason, epoch } };
          const row = leadRowFromGraph(l, own);
          if (row) {
            data.push(row);
            routedIds.push(String(row[1]));
          }
        }
        // Linhas que estavam retidas com o aviso aberto (lidas antes da gravação): a espera do aviso recomeça
        const heldOpen = routedIds.length
          ? ((await deps.db.adsLead.findMany({
              where: { clientId, id: { in: routedIds }, notifiedAt: null, OR: [{ routingState: null }, { routingState: { not: "OWNED" } }] },
              select: { id: true },
            })) as Array<{ id: string }>).map((x) => x.id)
          : [];
        rows += await deps.upsertRows(clientId, cols, data);
        if (deps.reopen) await deps.reopen(clientId, routedIds, heldOpen);
        await deps.db.adsLeadForm.update({ where: { clientId_id: { clientId, id: formId } }, data: { lastFetchedAt: now, leadsCount } });
        continue;
      }
      rows += await deps.upsertRows(clientId, cols, data);
      await deps.db.adsLeadForm.update({ where: { clientId_id: { clientId, id: formId } }, data: { lastFetchedAt: now, leadsCount } });
    }
  }
  if (quarantined) problems.push(`${quarantined} lead(s) em quarentena (sem dono único provado; pendência gravada, sem aviso)`);
  await deps.db.adsAccount.update({ where: { clientId_adAccountId: { clientId, adAccountId } }, data: { lastLeadsSyncAt: new Date() } });
  // Com LEAD_NOTIFY_KICK=1 o aviso sai logo depois da busca, sem esperar o ciclo de 1 min.
  // rows conta também atualização: kick a mais não avisa ninguém.
  if (rows > 0 && process.env.LEAD_NOTIFY_KICK === "1") deps.kick({ clientId, rows });
  return { rows, partial: problems.length ? `${problems.length} problema(s): ${problems.slice(0, 4).join("; ")}` : null };
}

// ===========================================================================
// Orchestration
// ===========================================================================
const FULL_JOBS: AdsJob[] = ["conta", "estrutura", "insights", "criativos", "leads"];
const FIRST_JOBS: AdsJob[] = ["conta", "estrutura", "backfill", "criativos", "leads"];
/** first sync: structure before the backfill (avoids fetching hundreds of unknown ads one by one) */
const ORDER_FIRST: AdsJob[] = ["conta", "estrutura", "backfill", "insights", "criativos", "leads"];
/** daily: insights first, so the numbers are stored even if a later step fails */
const ORDER_DAILY: AdsJob[] = ["insights", "estrutura", "conta", "criativos", "leads", "backfill"];

export interface SyncOpts {
  jobs?: AdsJob[];
  reason?: "agendado" | "manual" | "primeira";
  /** insights only for missing days (no restatement, does not mark the day as done) */
  gapsOnly?: boolean;
  /** leads: re-read the whole 90-day window */
  fullLeads?: boolean;
}

export async function syncAdAccount(
  clientId: string,
  adAccountId: string,
  opts: SyncOpts = {}
): Promise<{ ok: boolean; jobs: Array<{ job: AdsJob; status: "ok" | "erro" | "parcial"; rows: number; message?: string }> }> {
  if (!/^act_\d+$/.test(adAccountId)) throw new Error("Conta de anúncios inválida");
  const key = runKey(clientId, adAccountId);
  if (running.has(key)) return { ok: false, jobs: [] };
  running.set(key, { leadsOnly: isLeadsOnlyRun(opts.jobs) });
  try {
    await ensureAccount(clientId, adAccountId);
    // multi-instance safety: transaction-scoped advisory lock held on one pooled connection
    // for the whole run (session locks are unsafe with Prisma's pool). Jobs use the normal client.
    const out = await prisma.$transaction(
      async (tx) => {
        const r = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext(${clientId} || '|' || ${adAccountId})) AS locked`;
        if (!r[0]?.locked) return null;
        return timeSync(isLeadsOnlyRun(opts.jobs), () => runJobs(clientId, adAccountId, opts));
      },
      { timeout: LOCK_TX_MS, maxWait: 15_000 }
    );
    if (!out) return { ok: false, jobs: [] }; // another instance is syncing this account
    await recordOutcome(clientId, adAccountId, out.ok);
    return out;
  } finally {
    running.delete(key);
  }
}

const LOCK_TX_MS = 2 * 3600_000;
const BACKOFF_BASE_MS = 10 * 60_000;
const BACKOFF_MAX_MS = 30 * 60_000;

/** Failure backoff in syncState (the scheduler reads nextAttemptAt). */
export function nextBackoff(failCount: number, now = Date.now()): string {
  const ms = Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, failCount - 1), BACKOFF_MAX_MS);
  return new Date(now + ms).toISOString();
}

/** Falhas seguidas do sync de uma conta que viram push alerta_conta (1x/24 h por cliente). */
export const SYNC_FAILS_TO_PUSH = 3;

async function recordOutcome(clientId: string, adAccountId: string, ok: boolean) {
  await patchState(clientId, adAccountId, (s) => {
    const { failCount, nextAttemptAt, ...rest } = s;
    void nextAttemptAt;
    if (ok) return rest;
    const n = (failCount ?? 0) + 1;
    if (n === SYNC_FAILS_TO_PUSH) pushSyncError(clientId, "tráfego", `${n} tentativas seguidas falharam na conta ${adAccountId}.`);
    return { ...rest, failCount: n, nextAttemptAt: nextBackoff(n) };
  }).catch((err) => logger.warn({ err: errMsg(err) }, "Falha ao gravar backoff do sync"));
}

async function runJobs(
  clientId: string,
  adAccountId: string,
  opts: SyncOpts
): Promise<{ ok: boolean; jobs: Array<{ job: AdsJob; status: "ok" | "erro" | "parcial"; rows: number; message?: string }> }> {
  const results: Array<{ job: AdsJob; status: "ok" | "erro" | "parcial"; rows: number; message?: string }> = [];
  {
    const acc = await prisma.adsAccount.findUnique({ where: { clientId_adAccountId: { clientId, adAccountId } }, select: { backfilledFrom: true } });
    let jobs = opts.jobs?.length ? [...new Set(opts.jobs)] : opts.reason === "primeira" || !acc?.backfilledFrom ? FIRST_JOBS : FULL_JOBS;
    // an account never backfilled gets the backfill instead of the 7-day refresh
    if (!acc?.backfilledFrom && jobs.includes("insights")) jobs = jobs.map((j) => (j === "insights" ? "backfill" : j));
    jobs = (jobs.includes("backfill") ? ORDER_FIRST : ORDER_DAILY).filter((j) => jobs.includes(j));
    let aborted: string | null = null;
    for (const job of jobs) {
      if (aborted) {
        results.push({ job, status: "erro", rows: 0, message: aborted });
        continue;
      }
      const log = await new JobLog(clientId, adAccountId, job).start();
      try {
        let rows = 0;
        let partial: string | null = null;
        if (job === "conta") rows = await jobConta(clientId, adAccountId);
        else if (job === "estrutura") rows = await jobEstrutura(clientId, adAccountId);
        else if (job === "insights") rows = await jobInsights(clientId, adAccountId, opts.gapsOnly ? "lacunas" : "diario");
        else if (job === "backfill") rows = await jobBackfill(clientId, adAccountId);
        else if (job === "criativos") ({ rows, partial } = await jobCriativos(clientId, adAccountId));
        else if (job === "leads") ({ rows, partial } = await jobLeads(clientId, adAccountId, !!opts.fullLeads));
        const status = partial ? "parcial" : "ok";
        await log.finish(status, rows, partial);
        results.push({ job, status, rows, ...(partial ? { message: partial } : {}) });
      } catch (err) {
        const message = errMsg(err);
        await log.finish("erro", 0, message);
        results.push({ job, status: "erro", rows: 0, message });
        logger.error({ clientId, adAccountId, job, err: message }, "Meta Ads: falha no job de sincronização");
        if (err instanceof AdsGraphError && err.isTokenError) aborted = "Token da Meta inválido: sincronização interrompida";
      }
    }
    const insightsOk = !opts.gapsOnly && results.some((r) => (r.job === "insights" || r.job === "backfill") && r.status !== "erro");
    const allOk = results.every((r) => r.status !== "erro");
    const structured = jobs.includes("estrutura") || !!(await prisma.adsAccount.findUnique({ where: { clientId_adAccountId: { clientId, adAccountId } }, select: { lastStructureSyncAt: true } }))?.lastStructureSyncAt;
    if (insightsOk && allOk && structured) {
      await prisma.adsAccount.update({ where: { clientId_adAccountId: { clientId, adAccountId } }, data: { lastFullSyncAt: new Date() } });
    }
    return { ok: allOk, jobs: results };
  }
}

/** Rows left "rodando" for more than 2 h (crashed process; another instance may still be running younger ones) become "erro". */
export async function unlockStaleSyncLogs(): Promise<void> {
  await prisma.adsSyncLog
    .updateMany({ where: { status: "rodando", startedAt: { lt: new Date(Date.now() - LOCK_TX_MS) } }, data: { status: "erro", finishedAt: new Date(), message: "Interrompida (servidor reiniciado)" } })
    .catch((err) => logger.warn({ err: errMsg(err) }, "Falha ao destravar ads_sync_log"));
}

// ===========================================================================
// Status
// ===========================================================================
const ALL_JOBS: AdsJob[] = ["conta", "estrutura", "insights", "backfill", "criativos", "leads"];

export async function getAdsSyncStatus(clientId: string, adAccountId: string): Promise<AdsSyncStatus> {
  const last = await prisma.$queryRaw<Array<{ job: string; started_at: Date; finished_at: Date | null; status: string; rows: number | null; message: string | null }>>`
    SELECT DISTINCT ON (job) job, started_at, finished_at, status, rows, message FROM ads_sync_log
    WHERE client_id = ${clientId} AND ad_account_id = ${adAccountId}
    ORDER BY job, started_at DESC`;
  const okRow = await prisma.adsSyncLog.findFirst({ where: { clientId, adAccountId, status: { in: ["ok", "parcial"] }, job: { in: ALL_JOBS } }, orderBy: { finishedAt: "desc" }, select: { finishedAt: true } });
  const byJob = new Map(last.map((r) => [r.job, r]));
  // latest error that was not followed by a success of the same job
  let lastError: AdsSyncStatus["lastError"] = null;
  for (const r of last) {
    if (r.status === "erro" && (!lastError || r.started_at.toISOString() > lastError.at)) lastError = { at: r.started_at.toISOString(), job: r.job, message: redactToken(r.message ?? "") };
  }
  const acc = await prisma.adsAccount.findUnique({ where: { clientId_adAccountId: { clientId, adAccountId } }, select: { backfilledFrom: true, syncState: true, timezoneName: true } });
  const cov = await coverageOf(clientId, adAccountId, acc);
  const isRunning = isAdsSyncRunning(clientId, adAccountId);
  return {
    running: isRunning,
    lastOkAt: okRow?.finishedAt?.toISOString() ?? null,
    lastError,
    jobs: ALL_JOBS.map((job) => {
      const r = byJob.get(job);
      const status = r ? (r.status === "rodando" && !isRunning ? "erro" : (r.status as "ok" | "erro" | "rodando" | "parcial")) : null;
      return {
        job,
        lastRunAt: r?.started_at.toISOString() ?? null,
        status,
        durationMs: r?.finished_at ? r.finished_at.getTime() - r.started_at.getTime() : null,
        rows: r?.rows ?? null,
        message: r?.message ? redactToken(r.message) : null,
      };
    }),
    backfilledFrom: isoDay(acc?.backfilledFrom),
    coverage: cov,
  };
}

/** Coverage = days fetched at ad level (sync state), from the backfill start to yesterday. */
export async function coverageOf(
  clientId: string,
  adAccountId: string,
  acc?: { backfilledFrom: Date | null; syncState: unknown; timezoneName: string | null } | null
): Promise<{ firstDay: string | null; lastDay: string | null; days: number; missingDays: string[] }> {
  const a = acc === undefined ? await prisma.adsAccount.findUnique({ where: { clientId_adAccountId: { clientId, adAccountId } }, select: { backfilledFrom: true, syncState: true, timezoneName: true } }) : acc;
  if (!a) return { firstDay: null, lastDay: null, days: 0, missingDays: [] };
  const covered = mergeRanges(((a.syncState as SyncState)?.covered ?? []) as Array<[string, string]>);
  if (!covered.length) return { firstDay: null, lastDay: null, days: 0, missingDays: [] };
  const firstDay = covered[0][0];
  const lastDay = covered[covered.length - 1][1];
  const yesterday = addDays(dayIn(a.timezoneName), -1);
  let days = 0;
  for (const [s, u] of covered) days += dayDiff(s, u) + 1;
  const missingDays: string[] = [];
  for (let i = 0; i < covered.length; i++) {
    const end = i + 1 < covered.length ? addDays(covered[i + 1][0], -1) : yesterday;
    for (let d = addDays(covered[i][1], 1); d <= end && missingDays.length < 400; d = addDays(d, 1)) missingDays.push(d);
  }
  return { firstDay, lastDay, days, missingDays };
}

// ===========================================================================
// Cache helpers + on-demand fetches
// ===========================================================================
async function putCache(clientId: string, adAccountId: string, cacheKey: string, payload: unknown, ttlMs: number) {
  const now = new Date();
  await prisma.adsInsightPeriodCache.upsert({
    where: { clientId_adAccountId_cacheKey: { clientId, adAccountId, cacheKey } },
    create: { clientId, adAccountId, cacheKey, payload: payload as Prisma.InputJsonValue, fetchedAt: now, expiresAt: new Date(now.getTime() + ttlMs) },
    update: { payload: payload as Prisma.InputJsonValue, fetchedAt: now, expiresAt: new Date(now.getTime() + ttlMs) },
  });
}

async function readCache<T>(clientId: string, adAccountId: string, cacheKey: string, maxStaleMs = 0): Promise<T | null> {
  const r = await prisma.adsInsightPeriodCache.findUnique({ where: { clientId_adAccountId_cacheKey: { clientId, adAccountId, cacheKey } } });
  return r && r.expiresAt.getTime() + maxStaleMs > Date.now() ? (r.payload as T) : null;
}

/** Periods touching the last 7 days (Meta still corrects them) use the live TTL; older ones 12 h. */
const OLD_PERIOD_TTL_MS = 12 * 3600_000;
/** When Meta fails, the last copy is shown for up to 30 days instead of an error. */
const STALE_FALLBACK_MS = 30 * 86400_000;
function periodTtlMs(until: string, tz: string | null): number {
  return until >= addDaysStr(dayIn(tz), -6) ? liveCacheMs() : OLD_PERIOD_TTL_MS;
}
function addDaysStr(d: string, n: number): string {
  const x = new Date(`${d}T12:00:00.000Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

/** single-flight per cache key (several panels asking at once → one Meta call) */
const inflight = new Map<string, Promise<unknown>>();
function once<T>(k: string, fn: () => Promise<T>): Promise<T> {
  const p = inflight.get(k) as Promise<T> | undefined;
  if (p) return p;
  const np = fn().finally(() => inflight.delete(k));
  inflight.set(k, np);
  return np;
}

function liveRow(r: any): LiveRow {
  const x = extractActions(r);
  const freq = Number(r?.frequency);
  return {
    adId: String(r?.ad_id ?? ""),
    adsetId: String(r?.adset_id ?? ""),
    campaignId: String(r?.campaign_id ?? ""),
    spend: Number(insightMoney(r?.spend)),
    impressions: toInt(r?.impressions),
    reach: toInt(r?.reach),
    frequency: Number.isFinite(freq) ? freq : 0,
    clicks: toInt(r?.clicks),
    inlineLinkClicks: toInt(r?.inline_link_clicks),
    ...x,
    purchaseValue: Number(x.purchaseValue),
  };
}

function addLive(a: LiveRow, b: LiveRow): LiveRow {
  const out = { ...a };
  for (const k of Object.keys(b) as Array<keyof LiveRow>) {
    if (typeof b[k] === "number" && k !== "frequency") (out as any)[k] = Math.round(((a[k] as number) + (b[k] as number)) * 100) / 100;
  }
  return out;
}

/** Graph calls made while a screen waits: fail fast on Meta pauses (the caller falls back to the cache). */
const INTERACTIVE = { interactive: true } as const;

/** Minutes today's live numbers stay cached (env LIVE_CACHE_MINUTES, default 15). */
export function liveCacheMs(): number {
  const n = Number(process.env.LIVE_CACHE_MINUTES);
  return (Number.isFinite(n) && n >= 1 && n <= 120 ? n : 15) * 60_000;
}

/** Live data for today (and yesterday up to the same hour). Not stored in ads_insights_daily; cached LIVE_CACHE_MINUTES. */
export async function fetchLiveToday(clientId: string, adAccountId: string): Promise<LiveToday> {
  const cached = await readCache<LiveToday>(clientId, adAccountId, "hoje");
  if (cached && cached.hourBRT === hourBRT()) return cached;
  return once(`${clientId}|${adAccountId}|hoje`, () =>
    liveTodayFresh(clientId, adAccountId).catch(async (err) => {
      // Meta paused/unavailable: today's last copy (same BRT day), if any, instead of an error
      const stale = await readCache<LiveToday>(clientId, adAccountId, "hoje", STALE_FALLBACK_MS).catch(() => null);
      if (stale && dayIn(null, new Date(stale.fetchedAt)) === dayIn(null)) {
        logger.warn({ clientId, adAccountId, err: errMsg(err) }, "Meta Ads: ao vivo indisponível, mostrando a última cópia de hoje");
        return stale;
      }
      throw err;
    })
  );
}

async function liveTodayFresh(clientId: string, adAccountId: string): Promise<LiveToday> {
  const hour = hourBRT();
  const today = await adsGetAll(clientId, `${adAccountId}/insights`, {
    level: "ad",
    date_preset: "today",
    fields: INSIGHT_FIELDS,
    use_unified_attribution_setting: "true",
    limit: 500,
  }, 100, INTERACTIVE);
  let yesterday: LiveRow[] = [];
  if (hour > 0) {
    const rows = await adsGetAll(clientId, `${adAccountId}/insights`, {
      level: "ad",
      date_preset: "yesterday",
      breakdowns: "hourly_stats_aggregated_by_advertiser_time_zone",
      fields: "ad_id,adset_id,campaign_id,spend,impressions,clicks,inline_link_clicks,actions,action_values",
      use_unified_attribution_setting: "true",
      limit: 500,
    }, 100, INTERACTIVE);
    const byAd = new Map<string, LiveRow>();
    for (const r of rows) {
      const h = Number(String(r?.hourly_stats_aggregated_by_advertiser_time_zone ?? "").slice(0, 2));
      if (!Number.isFinite(h) || h >= hour) continue;
      const lr = liveRow(r);
      const prev = byAd.get(lr.adId);
      byAd.set(lr.adId, prev ? addLive(prev, lr) : lr);
    }
    yesterday = [...byAd.values()];
  }
  const payload: LiveToday = { fetchedAt: new Date().toISOString(), hourBRT: hour, today: today.map(liveRow), yesterdaySameHour: yesterday };
  await putCache(clientId, adAccountId, "hoje", payload, liveCacheMs());
  return payload;
}

const BREAKDOWNS: Record<"estado" | "posicionamento" | "idade_genero" | "hora", string> = {
  estado: "region",
  posicionamento: "publisher_platform,platform_position",
  idade_genero: "age,gender",
  hora: "hourly_stats_aggregated_by_advertiser_time_zone",
};

export async function fetchBreakdown(
  clientId: string,
  adAccountId: string,
  recorte: "estado" | "posicionamento" | "idade_genero" | "hora",
  since: string,
  until: string
): Promise<BreakdownRow[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error("Período inválido");
  const key = `bd:${recorte}:${since}:${until}`;
  const cached = await readCache<BreakdownRow[]>(clientId, adAccountId, key);
  if (cached) return cached;
  return once(`${clientId}|${adAccountId}|${key}`, async () => {
    const { tz } = await getState(clientId, adAccountId);
    const bd = BREAKDOWNS[recorte];
    const withReach = recorte !== "hora";
    const log = await new JobLog(clientId, adAccountId, "publicos").start();
    try {
      const rows = await adsGetAll(clientId, `${adAccountId}/insights`, {
        level: "account",
        time_range: JSON.stringify({ since, until }),
        breakdowns: bd,
        fields: `spend,impressions,${withReach ? "reach," : ""}inline_link_clicks,actions,action_values`,
        use_unified_attribution_setting: "true",
        limit: 500,
      }, 100, INTERACTIVE);
      const keysOf = bd.split(",");
      const out: BreakdownRow[] = rows.map((r) => {
        const x = extractActions(r);
        const reach = Number(r?.reach);
        return {
          keys: Object.fromEntries(keysOf.map((k) => [k, String(r?.[k] ?? "")])),
          spend: Number(insightMoney(r?.spend)),
          impressions: toInt(r?.impressions),
          reach: withReach && r?.reach !== undefined && Number.isFinite(reach) ? reach : null,
          inlineLinkClicks: toInt(r?.inline_link_clicks),
          leads: x.leads,
          messages: x.messages,
          purchases: x.purchases,
          purchaseValue: Number(x.purchaseValue),
          registrations: x.registrations,
        };
      });
      await putCache(clientId, adAccountId, key, out, periodTtlMs(until, tz));
      await log.finish("ok", out.length, `${recorte} ${since}..${until}`);
      return out;
    } catch (err) {
      await log.finish("erro", 0, errMsg(err));
      const stale = await readCache<BreakdownRow[]>(clientId, adAccountId, key, STALE_FALLBACK_MS).catch(() => null);
      if (stale) {
        logger.warn({ clientId, adAccountId, key, err: errMsg(err) }, "Meta Ads: falha nos Públicos, mostrando a última cópia");
        return stale;
      }
      throw err;
    }
  });
}

export async function fetchPeriodReach(
  clientId: string,
  adAccountId: string,
  since: string,
  until: string,
  level: "account" | "campaign"
): Promise<Array<{ id: string; reach: number; impressions: number; frequency: number }>> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error("Período inválido");
  const key = `reach:${level}:${since}:${until}`;
  const cached = await readCache<Array<{ id: string; reach: number; impressions: number; frequency: number }>>(clientId, adAccountId, key);
  if (cached) return cached;
  return once(`${clientId}|${adAccountId}|${key}`, async () => {
    const { tz } = await getState(clientId, adAccountId);
    let rows: any[];
    try {
      rows = await adsGetAll(clientId, `${adAccountId}/insights`, {
        level,
        time_range: JSON.stringify({ since, until }),
        fields: level === "campaign" ? "campaign_id,reach,impressions,frequency" : "reach,impressions,frequency",
        use_unified_attribution_setting: "true",
        limit: 500,
      }, 100, INTERACTIVE);
    } catch (err) {
      const stale = await readCache<Array<{ id: string; reach: number; impressions: number; frequency: number }>>(clientId, adAccountId, key, STALE_FALLBACK_MS).catch(() => null);
      if (stale) {
        logger.warn({ clientId, adAccountId, key, err: errMsg(err) }, "Meta Ads: falha no alcance, mostrando a última cópia");
        return stale;
      }
      throw err;
    }
    const out = rows.map((r) => ({
      id: level === "campaign" ? String(r?.campaign_id ?? "") : adAccountId,
      reach: toInt(r?.reach),
      impressions: toInt(r?.impressions),
      frequency: Number.isFinite(Number(r?.frequency)) ? Number(r.frequency) : 0,
    }));
    await putCache(clientId, adAccountId, key, out, periodTtlMs(until, tz));
    return out;
  });
}

/** "Atualizar agora": drops today's caches (live numbers, reach and Públicos up to today) and fetches today again. */
export async function refreshToday(clientId: string, adAccountId: string): Promise<LiveToday> {
  const { tz } = await getState(clientId, adAccountId);
  const today = dayIn(tz);
  await prisma.adsInsightPeriodCache.deleteMany({ where: { clientId, adAccountId, OR: [{ cacheKey: "hoje" }, { cacheKey: { endsWith: `:${today}` } }] } });
  return fetchLiveToday(clientId, adAccountId);
}

/** Daily retention: expired caches (> 30 days past expiry, the error fallback window; except `mensal`) and sync logs older than 30 days. */
export async function cleanupTrafficData(): Promise<{ cache: number; logs: number }> {
  const cache = await prisma.adsInsightPeriodCache.deleteMany({ where: { cacheKey: { not: "mensal" }, expiresAt: { lt: new Date(Date.now() - STALE_FALLBACK_MS) } } });
  const logs = await prisma.adsSyncLog.deleteMany({ where: { startedAt: { lt: new Date(Date.now() - 30 * 86400_000) }, status: { not: "rodando" } } });
  return { cache: cache.count, logs: logs.count };
}
