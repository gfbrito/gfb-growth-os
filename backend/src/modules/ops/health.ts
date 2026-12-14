/**
 * /health (liveness, público, só {ok}) e /health/ready (protegido por HEALTH_TOKEN) — P1-01.
 *
 * /health/ready: banco (SELECT 1 com timeout de 3 s), heartbeats dos agendadores, última sync
 * de Meta Ads e Instagram, tokens Meta inválidos e avisos de lead FAILED nas últimas 24 h.
 * Responde 503 se o banco falhar ou algum agendador estiver parado, preso ou falhando.
 * Também traz `fila.whatsapp` (idade da linha mais velha vencida em PENDING/RETRY, SENDING, FAILED 24 h),
 * `sync.leadsPiorCliente` (cliente com a busca de leads mais atrasada, 0.19c), `schedulers[].lastDurationMs` e `buildSha`. Esses números não mudam o 200/503.
 * 0.19b: `recursos` (memória, loop, pool, disco) e `metas`. Meta estourada só dá 503 com HEALTH_READY_METAS_503=1.
 * Token: ?key=..., cabeçalho X-Health-Token ou Authorization: Bearer. Sem HEALTH_TOKEN → 404.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Request, Response } from "express";
import { prisma } from "../../services/db.js";
import { loadLeadsSyncRows, staleLeadsSync, type LeadsSyncDb } from "./leadsSyncAlarm.js";
import { heartbeatSnapshot, schedulerProblems, type SchedulerState } from "./heartbeat.js";
import { avaliarMetas, lerRecursos, type Recursos } from "./resources.js";
import { env } from "../../config/env.js";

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

/** Lê o sha gravado pelo deploy.sh. Arquivo ausente ou vazio = null. */
export function readShaFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

export const BUILD_SHA_PATH = resolve(process.cwd(), "scripts/BUILD_SHA");

/** Cria um leitor que lê o arquivo uma vez e guarda o resultado (inclusive null). */
export function makeShaReader(path: string = BUILD_SHA_PATH): () => string | null {
  let cached: { v: string | null } | undefined;
  return () => (cached ??= { v: readShaFile(path) }).v;
}

const defaultShaReader = makeShaReader();

/** Parte do prisma que o /health/ready usa; o teste injeta um falso. */
export interface HealthDb {
  $queryRaw: (...a: any[]) => Promise<unknown>;
  adsAccount: { aggregate: (a: any) => Promise<any>; findMany: LeadsSyncDb["adsAccount"]["findMany"] };
  organicStore: { aggregate: (a: any) => Promise<any> };
  client: { count: (a: any) => Promise<number>; findMany: LeadsSyncDb["client"]["findMany"] };
  adsLead: { count: (a: any) => Promise<number> };
  whatsAppOutbox: { aggregate: (a: any) => Promise<any>; count: (a: any) => Promise<number> };
}

export interface ReadyDeps {
  db: HealthDb;
  readSha: () => string | null;
  beats: SchedulerState[];
  now: number;
  /** Leitor de memória, loop, pool e disco. Sem ele, `recursos` vai nulo. */
  recursos?: () => Promise<Recursos>;
  /** HEALTH_READY_METAS_503: meta estourada vira 503. */
  metas503?: boolean;
}

/**
 * Fila do WhatsApp. A idade conta de nextAttemptAt: linha em espera de retry ainda não venceu
 * e não é atraso. Sem linha vencida, idade null.
 */
async function filaWhatsapp(db: HealthDb, now: number) {
  const agora = new Date(now);
  const since = new Date(now - 24 * 3600_000);
  const [vencida, sending, failed24h] = await Promise.all([
    db.whatsAppOutbox.aggregate({ _min: { nextAttemptAt: true }, where: { status: { in: ["PENDING", "RETRY"] }, nextAttemptAt: { lte: agora } } }),
    db.whatsAppOutbox.count({ where: { status: "SENDING" } }),
    db.whatsAppOutbox.count({ where: { status: "FAILED", createdAt: { gte: since } } }),
  ]);
  const min: Date | null | undefined = vencida?._min?.nextAttemptAt;
  return {
    oldestQueuedAgeS: min ? Math.max(0, Math.round((now - min.getTime()) / 1000)) : null,
    sending,
    failed24h,
  };
}

/** Cliente com a busca de leads mais atrasada, ou null. Não muda o 200/503. */
async function leadsPiorCliente(db: HealthDb, now: number) {
  const pior = staleLeadsSync(await loadLeadsSyncRows(db), new Date(now))[0];
  return pior ? { clientId: pior.clientId, ultimaBusca: iso(pior.ultimaBusca), ciclosAtrasados: pior.ciclosAtrasados } : null;
}

/** Monta a resposta do /health/ready. O status segue só banco e agendadores. */
export async function buildReadyBody(deps: ReadyDeps): Promise<{ status: number; body: Record<string, unknown> }> {
  const { db: prisma, beats, now } = deps;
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
  let fila: Record<string, unknown> | null = null;
  if (db.ok) {
    try {
      const since = new Date(now - 24 * 3600_000);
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
        leadsPiorCliente: null as unknown,
      };
      try {
        sync.leadsPiorCliente = await withTimeout(leadsPiorCliente(prisma, now), DB_TIMEOUT_MS);
      } catch {
        // falha aqui não derruba o resto do bloco
      }
    } catch (err) {
      sync = { error: (err as Error)?.message?.slice(0, 200) };
    }
    try {
      fila = { whatsapp: await withTimeout(filaWhatsapp(prisma, now), DB_TIMEOUT_MS) };
    } catch (err) {
      fila = { error: (err as Error)?.message?.slice(0, 200) };
    }
  } else {
    fila = { error: db.error ?? "banco fora" };
  }

  let recursos: Recursos = { memoria: null, loop: null, pool: null, disco: null };
  try {
    if (deps.recursos) recursos = await deps.recursos();
  } catch {
    // recursos ficam nulos; o resto do corpo e o status não mudam
  }
  const filaIdade = ((fila?.whatsapp as { oldestQueuedAgeS?: number | null } | undefined)?.oldestQueuedAgeS) ?? null;
  const metas = avaliarMetas({
    filaIdadeS: filaIdade,
    heapPct: recursos.memoria?.heapPct ?? null,
    loopP99Ms: recursos.loop?.p99Ms ?? null,
    discoUsadoPct: recursos.disco?.usadoPct ?? null,
    poolConexoes: recursos.pool?.conexoes ?? null,
  });
  const metasDerrubam = deps.metas503 === true && metas.some((m) => m.estourada);

  const problems = schedulerProblems(beats, now);
  const ok = db.ok && problems.length === 0 && !metasDerrubam;
  return {
    status: ok ? 200 : 503,
    body: {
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
        lastDurationMs: s.lastDurationMs,
      })),
      problems,
      sync,
      fila,
      recursos,
      metas,
      metasDerrubam,
      buildSha: deps.readSha(),
    },
  };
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
  const db = prisma as unknown as HealthDb;
  const { status, body } = await buildReadyBody({
    db,
    readSha: defaultShaReader,
    beats: heartbeatSnapshot(),
    now: Date.now(),
    recursos: () => lerRecursos(db, (p) => withTimeout(p, DB_TIMEOUT_MS)),
    metas503: env.HEALTH_READY_METAS_503 === "1",
  });
  res.status(status).json(body);
}
