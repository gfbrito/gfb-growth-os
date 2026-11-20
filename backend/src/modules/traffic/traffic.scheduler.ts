/**
 * Scheduler of the Meta Ads sync (tick every 5 min, one account at a time).
 * - never synced → first full sync (conta, estrutura, backfill 90 days, criativos, leads);
 * - daily, from 01:30 BRT: insights of the last 7 days (+ any missing day) → estrutura → conta → criativos → leads (full pass).
 *   The day is marked done only when the insights were stored; otherwise it is retried (backoff 10/20/30 min);
 * - missing days between daily runs (server down, Meta failure): filled from 00:20 BRT on, retried every 30 min;
 * - leads every 5 min in business hours (Mon–Sat 08:00–19:59 BRT), every 15 min otherwise.
 * Today's numbers are never stored: they come live from Meta when a screen asks (cached LIVE_CACHE_MINUTES).
 * Disabled when NODE_ENV=test or TRAFFIC_SYNC_DISABLED=1.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { pauseRemainingMs, redactToken } from "./traffic.graph.js";
import { syncAdAccount, isAnyAdsSyncRunning, unlockStaleSyncLogs, cleanupTrafficData, pendingGaps, type AdsJob, type SyncOpts } from "./traffic.sync.js";
import { trackTimer } from "../../utils/shutdown.js";

const TICK_MS = 5 * 60_000;
const GAP_RETRY_MS = 30 * 60_000;
const FIRST_TICK_MS = 90_000;
const BRT_OFFSET_MS = -3 * 3600_000;
let started = false;
let ticking = false;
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

/** Business hours for the 5-min leads cadence: Mon–Sat 08:00–19:59 BRT. */
export function isBusinessHours(now = new Date()): boolean {
  const b = brtNow(now);
  const h = b.getUTCHours();
  const dow = b.getUTCDay();
  return dow >= 1 && dow <= 5 && h >= 8 && h < 18; // seg a sex, 08:00–18:00 (BRT)
}

/** Leads cadence in ms at this moment. */
export function leadsEveryMs(now = new Date()): number {
  return (isBusinessHours(now) ? 5 : 15) * 60_000;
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
  // 1 min of slack so a 5-min cadence is not pushed to 10 by the 5-min tick
  if (!acc.lastLeadsSyncAt || now.getTime() - acc.lastLeadsSyncAt.getTime() >= leadsEveryMs(now) - 60_000) return { jobs: ["leads"], reason: "agendado" };
  return null;
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    if (Date.now() - lastCleanupAt > CLEANUP_EVERY_MS) {
      lastCleanupAt = Date.now();
      await cleanupTrafficData()
        .then((r) => (r.cache || r.logs) && logger.info(r, "Meta Ads: limpeza de cache e registros antigos"))
        .catch((err) => logger.warn({ err: redactToken(String((err as Error)?.message || err)) }, "Meta Ads: falha na limpeza"));
    }
    const clients = await prisma.client.findMany({
      where: { isActive: true, metaTokenValid: true, AND: [{ metaToken: { not: null } }, { NOT: { metaToken: "" } }], NOT: { selectedAdAccountIds: { isEmpty: true } } },
      select: { id: true, selectedAdAccountIds: true },
    });
    for (const c of clients) {
      for (const adAccountId of [...new Set(c.selectedAdAccountIds.map(normAct))]) {
        if (!/^act_\d+$/.test(adAccountId)) continue;
        if (pauseRemainingMs(adAccountId) > 0 || isAnyAdsSyncRunning()) continue;
        const acc = await prisma.adsAccount.findUnique({
          where: { clientId_adAccountId: { clientId: c.id, adAccountId } },
          select: { lastFullSyncAt: true, lastInsightsSyncAt: true, lastLeadsSyncAt: true, backfilledFrom: true, syncState: true },
        });
        if (acc && inBackoff(acc.syncState)) continue;
        const gapList = acc?.backfilledFrom ? await pendingGaps(c.id, adAccountId).catch(() => []) : [];
        const gapTry = Date.parse(String((acc?.syncState as { gapTryAt?: string } | null)?.gapTryAt ?? ""));
        const due = dueJobs(acc, new Date(), { has: gapList.length > 0, lastTryAt: Number.isFinite(gapTry) ? new Date(gapTry) : null });
        if (!due) continue;
        try {
          if (due.opts?.gapsOnly) {
            logger.info({ clientId: c.id, adAccountId, gaps: gapList }, "Meta Ads: preenchendo dias sem dados");
            await markGapTry(c.id, adAccountId);
          }
          await syncAdAccount(c.id, adAccountId, { jobs: due.jobs, reason: due.reason, ...due.opts });
        } catch (err) {
          logger.error({ clientId: c.id, adAccountId, err: redactToken(String((err as Error)?.message || err)) }, "Meta Ads: erro no agendador");
        }
      }
    }
  } catch (err) {
    logger.error({ err: redactToken(String((err as Error)?.message || err)) }, "Meta Ads: erro no agendador");
  } finally {
    ticking = false;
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
  void unlockStaleSyncLogs();
  trackTimer(setTimeout(() => {
    void tick();
    trackTimer(setInterval(() => void tick(), TICK_MS));
  }, FIRST_TICK_MS));
}
