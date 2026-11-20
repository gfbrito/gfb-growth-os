/**
 * /health (liveness, público, só {ok}) e /health/ready (protegido por HEALTH_TOKEN) — P1-01.
 *
 * /health/ready: banco (SELECT 1 com timeout de 3 s), heartbeats dos agendadores, última sync
 * de Meta Ads e Instagram, tokens Meta inválidos e avisos de lead FAILED nas últimas 24 h.
 * Responde 503 se o banco falhar ou algum agendador estiver parado, preso ou falhando.
 * Token: ?key=..., cabeçalho X-Health-Token ou Authorization: Bearer. Sem HEALTH_TOKEN → 404.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { prisma } from "../../services/db.js";
import { heartbeatSnapshot, schedulerProblems } from "./heartbeat.js";

const DB_TIMEOUT_MS = 3_000;

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Compara o token em tempo constante (puro). Token configurado vazio = nunca aceita. */
export function healthTokenOk(expected: string | undefined, given: unknown): boolean {
  if (!expected || typeof given !== "string" || !given) return false;
  return timingSafeEqual(digest(expected), digest(given));
}

function tokenFrom(req: Request): string | undefined {
  const q = req.query.key;
  if (typeof q === "string" && q) return q;
  const h = req.headers["x-health-token"];
  if (typeof h === "string" && h) return h;
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) return auth.slice(7);
  return undefined;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout ${ms} ms`)), ms);
    t.unref?.();
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function healthLive(_req: Request, res: Response): void {
  res.json({ ok: true });
}

export async function healthReady(req: Request, res: Response): Promise<void> {
  const expected = process.env.HEALTH_TOKEN;
  if (!expected) {
    res.status(404).json({ error: "Não encontrado" });
    return;
  }
  if (!healthTokenOk(expected, tokenFrom(req))) {
    res.status(401).json({ error: "Token inválido" });
    return;
  }

  const db: { ok: boolean; latencyMs: number | null; error?: string } = { ok: false, latencyMs: null };
  const t0 = Date.now();
  try {
    await withTimeout(prisma.$queryRaw`SELECT 1`, DB_TIMEOUT_MS);
    db.ok = true;
    db.latencyMs = Date.now() - t0;
  } catch (err) {
    db.error = (err as Error)?.message?.slice(0, 200);
  }

  let sync: Record<string, unknown> | null = null;
  if (db.ok) {
    try {
      const since = new Date(Date.now() - 24 * 3600_000);
      const [ads, ig, tokensInvalidos, avisosFalhos] = await withTimeout(
        Promise.all([
          prisma.adsAccount.aggregate({ _max: { lastInsightsSyncAt: true, lastLeadsSyncAt: true } }),
          prisma.organicStore.aggregate({ _max: { lastSyncedAt: true, lastStoriesSyncAt: true } }),
          prisma.client.count({ where: { isActive: true, metaTokenValid: false, AND: [{ metaToken: { not: null } }, { NOT: { metaToken: "" } }] } }),
          prisma.adsLead.count({ where: { notifyStatus: "FAILED", syncedAt: { gte: since } } }),
        ]),
        DB_TIMEOUT_MS
      );
      sync = {
        metaAdsInsights: iso(ads._max.lastInsightsSyncAt),
        metaAdsLeads: iso(ads._max.lastLeadsSyncAt),
        instagram: iso(ig._max.lastSyncedAt),
        instagramStories: iso(ig._max.lastStoriesSyncAt),
        clientesComTokenInvalido: tokensInvalidos,
        avisosDeLeadFalhos24h: avisosFalhos,
      };
    } catch (err) {
      sync = { error: (err as Error)?.message?.slice(0, 200) };
    }
  }

  const now = Date.now();
  const beats = heartbeatSnapshot();
  const problems = schedulerProblems(beats, now);
  const ok = db.ok && problems.length === 0;
  res.status(ok ? 200 : 503).json({
    ok,
    at: new Date(now).toISOString(),
    uptimeS: Math.round(process.uptime()),
    db,
    schedulers: beats.map((s) => ({
      name: s.name,
      intervalS: Math.round(s.intervalMs / 1000),
      running: s.runningSince != null,
      lastOkAt: s.lastOkAt ? new Date(s.lastOkAt).toISOString() : null,
      lastErrAt: s.lastErrAt ? new Date(s.lastErrAt).toISOString() : null,
      lastError: s.lastError,
      consecutiveFails: s.consecutiveFails,
      ticks: s.ticks,
    })),
    problems,
    sync,
  });
}
