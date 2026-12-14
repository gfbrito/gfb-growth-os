/**
 * Scheduler of the Meta Ads sync (tick every 5 min, one account at a time).
 * - never synced → first full sync (conta, estrutura, backfill 90 days, criativos, leads);
 * - daily, from 01:30 BRT: insights of the last RESTATE_DAYS (28) days (+ any missing day) → estrutura → conta → criativos → leads (full pass).
 *   The day is marked done only when the insights were stored; otherwise it is retried (backoff 10/20/30 min);
 * - missing days between daily runs (server down, Meta failure): filled from 00:20 BRT on, retried every 30 min;
 * - leads every 5 min in business hours (default Mon–Sat 07:00–19:59 BRT, env TRAFFIC_LEADS_BUSINESS_DAYS /
 *   TRAFFIC_LEADS_BUSINESS_HOURS), every 15 min otherwise. The leads cadence runs in its own loop, outside the
 *   global "one heavy sync at a time" gate, so a long backfill of one account does not delay the leads of the others.
 * Today's numbers are never stored: they come live from Meta when a screen asks (cached LIVE_CACHE_MINUTES).
 * Disabled when NODE_ENV=test or TRAFFIC_SYNC_DISABLED=1.
 */
import { reprocessarCrmPendentes } from "./traffic.pipeline.js";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { pauseRemainingMs, redactToken } from "./traffic.graph.js";
import { syncAdAccount, isAnyAdsSyncRunning, isAdsSyncRunning, isLeadsOnlyRun, unlockStaleSyncLogs, cleanupTrafficData, pendingGaps, type AdsJob, type SyncOpts } from "./traffic.sync.js";
import { trackTimer } from "../../utils/shutdown.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "../ops/heartbeat.js";

const TICK_MS = 5 * 60_000;
const GAP_RETRY_MS = 30 * 60_000;
const FIRST_TICK_MS = 90_000;
const BRT_OFFSET_MS = -3 * 3600_000;
let started = false;
let ticking = false;
let leadsTicking = false;
let lastCleanupAt = 0;
const CLEANUP_EVERY_MS = 24 * 3600_000;

/** "123" → "act_123" (same as the routes' normAct); anything else unchanged. */
export function normAct(id: string): string {
  const s = String(id ?? "").trim();
  return /^\d+$/.test(s) ? `act_${s}` : s;
}

/** true while the account is in failure backoff (syncState.nextAttemptAt in the future). */
export function inBackoff(syncState: unknown, now = Date.now()): boolean {
  const t = Date.parse(String((syncState as { nextAttemptAt?: string } | null)?.nextAttemptAt ?? ""));
  return Number.isFinite(t) && t > now;
}

const brtNow = (d = new Date()) => new Date(d.getTime() + BRT_OFFSET_MS);
/** UTC instant of today's 01:30 BRT. */
function dailyCutoff(now = new Date()): Date {
  const b = brtNow(now);
  const cut = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate(), 1, 30) - BRT_OFFSET_MS;
  return new Date(cut);
}

export interface BusinessHours {
  /** first and last weekday, 0 = Sunday … 6 = Saturday (inclusive) */
  days: [number, number];
  /** start hour (inclusive) and end hour (exclusive), BRT */
  hours: [number, number];
}
/** Default: Mon–Sat, 07:00–19:59 BRT. */
export const DEFAULT_BUSINESS_HOURS: BusinessHours = { days: [1, 6], hours: [7, 20] };

/** "a-b" → [a, b] within [min, max] with a <= b; anything else → null. */
function parseRange(v: string | undefined, min: number, max: number): [number, number] | null {
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(v ?? "");
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a >= min && b <= max && a <= b ? [a, b] : null;
}

/**
 * Business hours of the leads cadence from env (invalid or empty → default):
 * TRAFFIC_LEADS_BUSINESS_DAYS="1-6" (0 = domingo) and TRAFFIC_LEADS_BUSINESS_HOURS="7-20" (fim exclusivo).
 */
export function businessHoursFromEnv(env: Record<string, string | undefined> = process.env): BusinessHours {
  return {
    days: parseRange(env.TRAFFIC_LEADS_BUSINESS_DAYS, 0, 6) ?? DEFAULT_BUSINESS_HOURS.days,
    hours: parseRange(env.TRAFFIC_LEADS_BUSINESS_HOURS, 0, 24) ?? DEFAULT_BUSINESS_HOURS.hours,
  };
}
const BUSINESS_HOURS = businessHoursFromEnv();

/** Business hours for the 5-min leads cadence (default Mon–Sat 07:00–19:59 BRT). */
export function isBusinessHours(now = new Date(), bh: BusinessHours = BUSINESS_HOURS): boolean {
  const b = brtNow(now);
  const h = b.getUTCHours();
  const dow = b.getUTCDay();
  return dow >= bh.days[0] && dow <= bh.days[1] && h >= bh.hours[0] && h < bh.hours[1];
}

const DEFAULT_LEADS_EVERY_MIN = 5;

export type LeadsCadence = { everyMin: number; clients: Set<string> };

/**
 * Cadência rápida de leads por cliente: TRAFFIC_LEADS_EVERY_MIN (inteiro de 1 a 15, padrão 5) vale só
 * para os ids de TRAFFIC_LEADS_FAST_CLIENTS (separados por vírgula). Valor inválido → padrão.
 */
export function leadsCadenceFromEnv(env: Record<string, string | undefined> = process.env): LeadsCadence {
  const raw = (env.TRAFFIC_LEADS_EVERY_MIN ?? "").trim();
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const everyMin = n >= 1 && n <= 15 ? n : DEFAULT_LEADS_EVERY_MIN;
  const clients = new Set((env.TRAFFIC_LEADS_FAST_CLIENTS ?? "").split(",").map((c) => c.trim()).filter(Boolean));
  return { everyMin, clients };
}
const LEADS_CADENCE = leadsCadenceFromEnv();

/** Intervalo do laço de leads: só encurta com clientes escolhidos e everyMin abaixo de 5. */
export function leadsTickMs(c: LeadsCadence): number {
  return c.clients.size > 0 && c.everyMin < DEFAULT_LEADS_EVERY_MIN ? c.everyMin * 60_000 : TICK_MS;
}

/** Leads cadence in ms at this moment (everyMin vale só no horário comercial). */
export function leadsEveryMs(now = new Date(), bh: BusinessHours = BUSINESS_HOURS, everyMin = DEFAULT_LEADS_EVERY_MIN): number {
  return (isBusinessHours(now, bh) ? everyMin : 15) * 60_000;
}

/** true when the leads cadence is due. Folga de 60 s (cadência de 5 min não vira 10 pelo tick); 10 s abaixo de 5 min. */
export function leadsDue(lastLeadsSyncAt: Date | null, now = new Date(), bh: BusinessHours = BUSINESS_HOURS, everyMin = DEFAULT_LEADS_EVERY_MIN): boolean {
  const slack = everyMin >= DEFAULT_LEADS_EVERY_MIN ? 60_000 : 10_000;
  return !lastLeadsSyncAt || now.getTime() - lastLeadsSyncAt.getTime() >= leadsEveryMs(now, bh, everyMin) - slack;
}

/** Which jobs are due for an account (exported for tests/diagnostics). */
export function dueJobs(
  acc: { lastFullSyncAt: Date | null; lastInsightsSyncAt: Date | null; lastLeadsSyncAt: Date | null; backfilledFrom: Date | null } | null,
  now = new Date(),
  gaps: { has: boolean; lastTryAt: Date | null } = { has: false, lastTryAt: null }
): { jobs: AdsJob[]; reason: "primeira" | "agendado"; opts?: Pick<SyncOpts, "gapsOnly" | "fullLeads"> } | null {
  if (!acc || !acc.backfilledFrom) return { jobs: ["conta", "estrutura", "backfill", "criativos", "leads"], reason: "primeira" };
  const cut = dailyCutoff(now);
  if (now >= cut && (!acc.lastInsightsSyncAt || acc.lastInsightsSyncAt < cut)) {
    return { jobs: ["insights", "estrutura", "conta", "criativos", "leads"], reason: "agendado", opts: { fullLeads: true } };
  }
  // missing days outside the daily run; from 00:20 BRT so "yesterday" is closed at Meta
  const b = brtNow(now);
  const afterMidnight = b.getUTCHours() > 0 || b.getUTCMinutes() >= 20;
  if (gaps.has && afterMidnight && (!gaps.lastTryAt || now.getTime() - gaps.lastTryAt.getTime() >= GAP_RETRY_MS - 60_000)) {
    return { jobs: ["insights"], reason: "agendado", opts: { gapsOnly: true } };
  }
  if (leadsDue(acc.lastLeadsSyncAt, now)) return { jobs: ["leads"], reason: "agendado" };
  return null;
}

/** Active clients with a valid token and selected ad accounts → (clientId, act_…) pairs. */
async function scheduledAccounts(): Promise<Array<{ clientId: string; adAccountId: string }>> {
  const clients = await prisma.client.findMany({
    where: { isActive: true, metaTokenValid: true, AND: [{ metaToken: { not: null } }, { NOT: { metaToken: "" } }], NOT: { selectedAdAccountIds: { isEmpty: true } } },
    select: { id: true, selectedAdAccountIds: true },
  });
  const out: Array<{ clientId: string; adAccountId: string }> = [];
  for (const c of clients) {
    for (const adAccountId of [...new Set(c.selectedAdAccountIds.map(normAct))]) {
      if (/^act_\d+$/.test(adAccountId)) out.push({ clientId: c.id, adAccountId });
    }
  }
  return out;
}

/** Heavy jobs (first sync, daily, missing days), one account at a time. The leads cadence is in leadsTick. */
async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  beatStart("meta-ads");
  try {
    if (Date.now() - lastCleanupAt > CLEANUP_EVERY_MS) {
      lastCleanupAt = Date.now();
      await cleanupTrafficData()
        .then((r) => (r.cache || r.logs) && logger.info(r, "Meta Ads: limpeza de cache e registros antigos"))
        .catch((err) => logger.warn({ err: redactToken(String((err as Error)?.message || err)) }, "Meta Ads: falha na limpeza"));
    }
    for (const { clientId, adAccountId } of await scheduledAccounts()) {
      if (pauseRemainingMs(adAccountId) > 0 || isAnyAdsSyncRunning() || isAdsSyncRunning(clientId, adAccountId)) continue;
      const acc = await prisma.adsAccount.findUnique({
        where: { clientId_adAccountId: { clientId, adAccountId } },
        select: { lastFullSyncAt: true, lastInsightsSyncAt: true, lastLeadsSyncAt: true, backfilledFrom: true, syncState: true },
      });
      if (acc && inBackoff(acc.syncState)) continue;
      const gapList = acc?.backfilledFrom ? await pendingGaps(clientId, adAccountId).catch(() => []) : [];
      const gapTry = Date.parse(String((acc?.syncState as { gapTryAt?: string } | null)?.gapTryAt ?? ""));
      const due = dueJobs(acc, new Date(), { has: gapList.length > 0, lastTryAt: Number.isFinite(gapTry) ? new Date(gapTry) : null });
      if (!due || isLeadsOnlyRun(due.jobs)) continue; // leads-only → leadsTick
      try {
        if (due.opts?.gapsOnly) {
          logger.info({ clientId, adAccountId, gaps: gapList }, "Meta Ads: preenchendo dias sem dados");
          await markGapTry(clientId, adAccountId);
        }
        await syncAdAccount(clientId, adAccountId, { jobs: due.jobs, reason: due.reason, ...due.opts });
      } catch (err) {
        logger.error({ clientId, adAccountId, err: redactToken(String((err as Error)?.message || err)) }, "Meta Ads: erro no agendador");
      }
    }
    beatOk("meta-ads");
  } catch (err) {
    beatFail("meta-ads", redactToken(String((err as Error)?.message || err)));
    logger.error({ err: redactToken(String((err as Error)?.message || err)) }, "Meta Ads: erro no agendador");
  } finally {
    ticking = false;
  }
}

/**
 * Leads cadence in its own loop: runs even while another account does a heavy sync (backfill,
 * daily). Safe because the Graph client limits concurrency per account and globally, and the
 * per-account advisory lock still applies. Skips accounts that are syncing or never synced.
 */
async function leadsTick(): Promise<void> {
  if (leadsTicking) return;
  leadsTicking = true;
  beatStart("meta-ads-leads");
  try {
    for (const { clientId, adAccountId } of await scheduledAccounts()) {
      if (pauseRemainingMs(adAccountId) > 0 || isAdsSyncRunning(clientId, adAccountId)) continue;
      const acc = await prisma.adsAccount.findUnique({
        where: { clientId_adAccountId: { clientId, adAccountId } },
        select: { lastLeadsSyncAt: true, backfilledFrom: true, syncState: true },
      });
      if (!acc?.backfilledFrom || inBackoff(acc.syncState) || !leadsDue(acc.lastLeadsSyncAt, new Date(), BUSINESS_HOURS, LEADS_CADENCE.clients.has(clientId) ? LEADS_CADENCE.everyMin : DEFAULT_LEADS_EVERY_MIN)) continue;
      try {
        await syncAdAccount(clientId, adAccountId, { jobs: ["leads"], reason: "agendado" });
      } catch (err) {
        logger.error({ clientId, adAccountId, err: redactToken(String((err as Error)?.message || err)) }, "Meta Ads: erro no agendador de leads");
      }
    }
    await reprocessarCrmPendentes();
    beatOk("meta-ads-leads");
  } catch (err) {
    beatFail("meta-ads-leads", redactToken(String((err as Error)?.message || err)));
    logger.error({ err: redactToken(String((err as Error)?.message || err)) }, "Meta Ads: erro no agendador de leads");
  } finally {
    leadsTicking = false;
  }
}

async function markGapTry(clientId: string, adAccountId: string): Promise<void> {
  const a = await prisma.adsAccount.findUnique({ where: { clientId_adAccountId: { clientId, adAccountId } }, select: { syncState: true } });
  const st = ((a?.syncState as Record<string, unknown>) || {}) as Record<string, unknown>;
  await prisma.adsAccount.update({ where: { clientId_adAccountId: { clientId, adAccountId } }, data: { syncState: { ...st, gapTryAt: new Date().toISOString() } as never } });
}

export function startTrafficSyncScheduler(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.TRAFFIC_SYNC_DISABLED === "1") return;
  started = true;
  // Tick pesado (backfill de conta nova) pode levar mais de uma hora: só é "preso" depois de 3 h
  registerScheduler("meta-ads", { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: 3 * 3600_000 });
  registerScheduler("meta-ads-leads", { intervalMs: leadsTickMs(LEADS_CADENCE), firstDelayMs: FIRST_TICK_MS + 30_000, maxRunMs: 30 * 60_000 });
  if (leadsTickMs(LEADS_CADENCE) < TICK_MS) logger.info({ everyMin: LEADS_CADENCE.everyMin, clients: LEADS_CADENCE.clients.size }, "Meta Ads: cadência rápida de leads ligada");
  void unlockStaleSyncLogs();
  trackTimer(setTimeout(() => {
    void tick();
    trackTimer(setInterval(() => void tick(), TICK_MS));
    // offset so both loops do not hit the Graph API in the same second
    trackTimer(setTimeout(() => {
      void leadsTick();
      trackTimer(setInterval(() => void leadsTick(), leadsTickMs(LEADS_CADENCE)));
    }, 30_000));
  }, FIRST_TICK_MS));
}
