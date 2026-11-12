/**
 * Scheduler of the Meta Ads sync (tick every 10 min, one account at a time).
 * - never synced → first full sync (conta, estrutura, backfill, criativos, leads);
 * - daily full (conta, estrutura, insights, criativos, leads) once a day from 01:30 BRT;
 * - leads + conta + estrutura every 30 min between 07:00 and 23:00 BRT, every 2 h otherwise.
 * Disabled when NODE_ENV=test or TRAFFIC_SYNC_DISABLED=1.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { pauseRemainingMs, redactToken } from "./traffic.graph.js";
import { syncAdAccount, isAnyAdsSyncRunning, unlockStaleSyncLogs, cleanupTrafficData, type AdsJob } from "./traffic.sync.js";

const TICK_MS = 10 * 60_000;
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

/** Which jobs are due for an account (exported for tests/diagnostics). */
export function dueJobs(
  acc: { lastFullSyncAt: Date | null; lastInsightsSyncAt: Date | null; lastLeadsSyncAt: Date | null; backfilledFrom: Date | null } | null,
  now = new Date()
): { jobs: AdsJob[]; reason: "primeira" | "agendado" } | null {
  if (!acc || !acc.backfilledFrom) return { jobs: ["conta", "estrutura", "backfill", "criativos", "leads"], reason: "primeira" };
  const cut = dailyCutoff(now);
  if (now >= cut && (!acc.lastInsightsSyncAt || acc.lastInsightsSyncAt < cut)) return { jobs: ["conta", "estrutura", "insights", "criativos", "leads"], reason: "agendado" };
  const h = brtNow(now).getUTCHours();
  const every = h >= 7 && h < 23 ? 30 * 60_000 : 2 * 3600_000;
  // 1 min of slack so a 30-min cadence is not pushed to 40 by the 10-min tick
  if (!acc.lastLeadsSyncAt || now.getTime() - acc.lastLeadsSyncAt.getTime() >= every - 60_000) return { jobs: ["conta", "estrutura", "leads"], reason: "agendado" };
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
        const due = dueJobs(acc);
        if (!due) continue;
        try {
          await syncAdAccount(c.id, adAccountId, due);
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

export function startTrafficSyncScheduler(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.TRAFFIC_SYNC_DISABLED === "1") return;
  started = true;
  void unlockStaleSyncLogs();
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), TICK_MS);
  }, FIRST_TICK_MS);
}
