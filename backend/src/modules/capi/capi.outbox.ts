/**
 * Fila única de envio à API de Conversões da Meta (SA-1), no padrão de traffic.leadsMeta:
 * - quem gera o evento grava uma linha em capi_outbox NA MESMA TRANSAÇÃO do fato (pedido, evento do
 *   site, conversão do WhatsApp). Nenhum envio síncrono dentro de requisição;
 * - um loop de 1 min (e um "chute" logo após o commit) aluga as linhas vencidas, resolve dataset e
 *   token pelo resolvedor único (metaTarget.ts) e envia em lotes de até 50 por dataset;
 * - timeout de 30 s, erro permanente (token, permissão, dado) vira ERROR final, temporário volta com
 *   espera de 1, 5, 15 e 60 min (no máximo 5 tentativas), evento com mais de 6,5 dias vira ERROR final;
 * - disjuntor POR DATASET (pixel do cliente), contando só falhas temporárias: o token vencido de um
 *   cliente não derruba o envio dos outros (BUG-2);
 * - o resultado volta para a origem (orders.capi_status, events_raw.capi_status, conversion_audit_logs).
 */
import { randomInt } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma, toJson } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming, trackTimer } from "../../utils/shutdown.js";
import { registerScheduler, runTick } from "../ops/heartbeat.js";
import { redactToken } from "../traffic/traffic.graph.js";
import { friendlyMetaError, isPermanentMetaError, isTooOldForMeta, nextRetryDelayMs, META_BATCH_SIZE, META_MAX_ATTEMPTS, MSG_PRAZO, type MetaCallError } from "../traffic/traffic.leadsMeta.js";
import { postCapiEvents } from "./capi.client.js";
import { resolveMetaTarget, type MetaTargetKind } from "./metaTarget.js";

export type CapiSource = "ORDER" | "EVENT_RAW" | "CONVERSION";

export interface CapiEnqueueInput {
  clientId: string;
  kind: Extract<MetaTargetKind, "web" | "waba">;
  source: CapiSource;
  sourceId: string;
  eventId: string;
  eventName: string;
  eventTime: Date;
  /** Evento sem event_name/event_id/event_time (o envio completa); user_data já em hash */
  event: Record<string, unknown>;
  datasetId?: string | null;
}

/**
 * Grava o evento na fila dentro da transação de quem chama. Idempotente por (cliente, event_id):
 * reenvio do mesmo webhook não duplica. Devolve false se o evento já estava na fila.
 */
export async function enqueueCapiEventTx(tx: Prisma.TransactionClient, e: CapiEnqueueInput): Promise<boolean> {
  const r = await tx.capiOutbox.createMany({
    data: [
      {
        clientId: e.clientId,
        kind: e.kind,
        source: e.source,
        sourceId: e.sourceId,
        eventId: e.eventId.slice(0, 200),
        eventName: e.eventName,
        payload: toJson(e.event),
        datasetId: e.datasetId ?? null,
        status: "PENDING",
        nextAt: new Date(),
        eventTime: e.eventTime,
      },
    ],
    skipDuplicates: true,
  });
  return r.count > 0;
}

/** Monta o evento final enviado à Meta. Pura. */
export function buildCapiEvent(row: { eventId: string; eventName: string; eventTime: Date; payload: unknown }): Record<string, unknown> {
  const base = row.payload && typeof row.payload === "object" ? (row.payload as Record<string, unknown>) : {};
  return { ...base, event_name: row.eventName, event_id: row.eventId, event_time: Math.floor(row.eventTime.getTime() / 1000) };
}

// ---------------------------------------------------------------------------
// Disjuntor por dataset (puro; estado em memória do processo)
// ---------------------------------------------------------------------------
export const BREAKER_THRESHOLD = 5;
const BREAKER_BASE_MS = 60_000;
const BREAKER_MAX_MS = 10 * 60_000;

export class DatasetBreaker {
  private state = new Map<string, { failures: number; openUntil: number; opens: number }>();

  /** true = pode chamar a Meta para este dataset agora. */
  canSend(key: string, now = Date.now()): boolean {
    const s = this.state.get(key);
    return !s || s.openUntil <= now;
  }

  openUntil(key: string): number {
    return this.state.get(key)?.openUntil ?? 0;
  }

  /** Só falhas temporárias (rede, 5xx, limite) contam; erro permanente é do evento/cliente, não da Meta. */
  recordFailure(key: string, permanent: boolean, now = Date.now()): void {
    if (permanent) return;
    const s = this.state.get(key) ?? { failures: 0, openUntil: 0, opens: 0 };
    s.failures += 1;
    if (s.failures >= BREAKER_THRESHOLD) {
      s.openUntil = now + Math.min(BREAKER_MAX_MS, BREAKER_BASE_MS * 2 ** s.opens);
      s.opens += 1;
      s.failures = 0;
    }
    this.state.set(key, s);
  }

  recordSuccess(key: string): void {
    this.state.delete(key);
  }
}

export const capiBreaker = new DatasetBreaker();

/** Ciclo do event_id "wa_<leadId>_<ruleId>_<ciclo>". Pura. */
export function cycleFromConversionEventId(eventId: string): number | null {
  const m = /_(\d{1,6})$/.exec(eventId || "");
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------------------
// Resultado → origem
// ---------------------------------------------------------------------------
type FinalStatus = "SENT" | "FAILED" | "NOT_SENT" | "PENDING";

async function reflectOnSource(rows: Array<{ source: string; sourceId: string }>, status: FinalStatus, traceId: string | null, reason: string | null): Promise<void> {
  const by = (src: string) => rows.filter((r) => r.source === src).map((r) => r.sourceId);
  const orders = by("ORDER");
  if (orders.length)
    await prisma.order.updateMany({ where: { id: { in: orders } }, data: { capiStatus: status, ...(traceId ? { capiFbTraceId: traceId } : {}) } });
  const events = by("EVENT_RAW");
  if (events.length)
    await prisma.eventRaw.updateMany({
      where: { id: { in: events } },
      data: { capiStatus: status, ...(traceId ? { fbTraceId: traceId } : {}), ...(reason ? { capiResponse: { error: reason } } : {}) },
    });
  const convs = by("CONVERSION");
  if (convs.length && status !== "PENDING") {
    await prisma.conversionAuditLog.updateMany({
      where: { id: { in: convs } },
      data: { status: status === "SENT" ? "DELIVERED" : status === "NOT_SENT" ? "NOT_SENT" : "ERROR", ...(reason ? { reason } : {}) },
    });
    // Conversão que não chegou à Meta libera a trava lead+regra+ciclo: pode sair de novo (TRK-6)
    if (status === "FAILED" || status === "NOT_SENT") {
      const logs = await prisma.conversionAuditLog.findMany({ where: { id: { in: convs } }, select: { leadId: true, ruleId: true, eventId: true } });
      for (const l of logs) {
        const cycle = cycleFromConversionEventId(l.eventId);
        if (l.ruleId && cycle !== null) await prisma.dispatchedRule.deleteMany({ where: { leadId: l.leadId, ruleId: l.ruleId, cycle } });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------
const TICK_MS = 60_000;
const FIRST_TICK_MS = 25_000;
export const LEASE_MS = 10 * 60_000;
const MAX_ROWS_PER_RUN = 500;
/** Linhas finalizadas (enviadas ou erro final) somem depois disso: o payload tem IP/UA (LGPD). */
const RETENTION_MS = 30 * 24 * 3600_000;

const dueWhere = (now: Date): Prisma.CapiOutboxWhereInput => ({
  status: { in: ["PENDING", "ERROR"] },
  nextAt: { not: null, lte: now },
  attempts: { lt: META_MAX_ATTEMPTS },
});

type Row = { id: string; clientId: string; kind: string; source: string; sourceId: string; eventId: string; eventName: string; payload: Prisma.JsonValue; datasetId: string | null; attempts: number; eventTime: Date };

async function finalize(rows: Row[], message: string, sourceStatus: FinalStatus): Promise<void> {
  if (!rows.length) return;
  await prisma.capiOutbox.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: "ERROR", nextAt: null, error: message } });
  await reflectOnSource(rows, sourceStatus, null, message);
}

async function markFailure(rows: Row[], err: MetaCallError, traceId: string | null): Promise<void> {
  const message = friendlyMetaError(err);
  const permanent = isPermanentMetaError(err);
  const now = Date.now();
  for (const r of rows) {
    const after = r.attempts + 1;
    const delay = permanent ? null : nextRetryDelayMs(after);
    await prisma.capiOutbox.update({
      where: { id: r.id },
      data: { status: "ERROR", attempts: after, nextAt: delay === null ? null : new Date(now + delay), error: message, traceId },
    });
    // Sem mais tentativas: a origem vira FAILED. Ainda tentando: continua PENDING.
    if (delay === null) await reflectOnSource([r], "FAILED", traceId, message);
  }
}

async function sendChunk(clientId: string, datasetId: string, token: string, testCode: string | null, rows: Row[]): Promise<void> {
  const events = rows.map(buildCapiEvent);
  const res = await postCapiEvents(datasetId, token, events, testCode);
  if (res.ok) {
    capiBreaker.recordSuccess(datasetId);
    await prisma.capiOutbox.updateMany({
      where: { id: { in: rows.map((r) => r.id) } },
      data: { status: "SENT", sentAt: new Date(), traceId: res.traceId, error: null, nextAt: null, attempts: { increment: 1 } },
    });
    await reflectOnSource(rows, "SENT", res.traceId, null);
    return;
  }
  capiBreaker.recordFailure(datasetId, isPermanentMetaError(res.error));
  // Dado inválido em um evento derruba o lote: manda um por um para isolar o culpado.
  if (rows.length > 1 && res.error.code === 100 && res.error.subcode !== 33) {
    for (const r of rows) await sendChunk(clientId, datasetId, token, testCode, [r]);
    return;
  }
  logger.warn({ clientId, datasetId, eventos: rows.length, code: res.error.code, status: res.error.status, fbtrace_id: res.traceId, err: redactToken(res.error.message) }, "CAPI: envio falhou");
  await markFailure(rows, res.error, res.traceId);
}

/**
 * Roda até `max` rodadas de aluguel; `round` devolve false quando não há mais o que pegar.
 * Desligando (stopClaiming): para antes do aluguel seguinte. Devolve quantas rodadas rodaram.
 */
export async function runClaimRounds(clientId: string, round: () => Promise<boolean>, max = 10): Promise<number> {
  for (let i = 0; i < max; i++) {
    if (stopClaiming()) {
      logger.info({ clientId, rodada: i }, "Desligando: CAPI parou de pegar envio novo");
      return i;
    }
    if (!(await round())) return i + 1;
  }
  return max;
}

function processClient(clientId: string): Promise<number> {
  return runClaimRounds(clientId, () => processRound(clientId));
}

/** Uma rodada: aluga até MAX_ROWS_PER_RUN linhas e envia. true = pode haver mais. */
async function processRound(clientId: string): Promise<boolean> {
  const now = new Date();
  const due = await prisma.capiOutbox.findMany({ where: { clientId, ...dueWhere(now) }, select: { id: true }, orderBy: { createdAt: "asc" }, take: MAX_ROWS_PER_RUN });
  if (!due.length) return false;
  const lease = new Date(now.getTime() + LEASE_MS + randomInt(0, 1000));
  await prisma.capiOutbox.updateMany({ where: { id: { in: due.map((d) => d.id) }, ...dueWhere(now) }, data: { nextAt: lease } });
  const rows: Row[] = await prisma.capiOutbox.findMany({
    where: { id: { in: due.map((d) => d.id) }, nextAt: lease },
    select: { id: true, clientId: true, kind: true, source: true, sourceId: true, eventId: true, eventName: true, payload: true, datasetId: true, attempts: true, eventTime: true },
    orderBy: { createdAt: "asc" },
  });
  if (!rows.length) return false;

  const old = rows.filter((r) => isTooOldForMeta(r.eventTime));
  await finalize(old, MSG_PRAZO, "FAILED");
  const fresh = rows.filter((r) => !old.includes(r));

  // Agrupa por alvo (kind + dataset fixo) e resolve dataset/token uma vez por grupo
  const groups = new Map<string, Row[]>();
  for (const r of fresh) {
    const k = `${r.kind}|${r.datasetId ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const [k, list] of groups) {
    const [kind, ds] = k.split("|");
    const target = await resolveMetaTarget(clientId, kind as MetaTargetKind, ds || null);
    if (!target.ok) {
      // Sem pixel/token: não adianta tentar; a origem fica NOT_SENT com o motivo
      await finalize(list, target.reason, "NOT_SENT");
      continue;
    }
    if (!capiBreaker.canSend(target.datasetId)) {
      // Disjuntor aberto só para este dataset: devolve à fila sem gastar tentativa
      await prisma.capiOutbox.updateMany({ where: { id: { in: list.map((r) => r.id) } }, data: { nextAt: new Date(capiBreaker.openUntil(target.datasetId)) } });
      continue;
    }
    for (let i = 0; i < list.length; i += META_BATCH_SIZE) {
      const chunk = list.slice(i, i + META_BATCH_SIZE);
      try {
        await sendChunk(clientId, target.datasetId, target.token, target.testCode, chunk);
      } catch (err) {
        const msg = redactToken(String((err as Error)?.message || err));
        logger.error({ clientId, err: msg }, "CAPI: erro interno no envio");
        await markFailure(chunk, { status: 0, code: null, subcode: null, message: msg }, null).catch(() => undefined);
      }
    }
  }
  return due.length >= MAX_ROWS_PER_RUN;
}

const running = new Map<string, Promise<void>>();
const again = new Set<string>();

function runClient(clientId: string): Promise<void> {
  const cur = running.get(clientId);
  if (cur) {
    again.add(clientId);
    return cur;
  }
  const p = (async () => {
    try {
      do {
        again.delete(clientId);
        await processClient(clientId);
      } while (again.has(clientId));
    } catch (err) {
      logger.error({ clientId, err: redactToken(String((err as Error)?.message || err)) }, "CAPI: falha na fila");
    } finally {
      running.delete(clientId);
    }
  })();
  running.set(clientId, p);
  return p;
}

/** Depois do commit: dispara o envio do cliente sem segurar a resposta. Nunca lança. */
export function kickCapiSender(clientId: string): void {
  try {
    if (!clientId || process.env.NODE_ENV === "test" || process.env.CAPI_OUTBOX_DISABLED === "1" || stopClaiming()) return;
    void runClient(clientId).catch(() => undefined);
  } catch {
    /* nunca lança */
  }
}

let started = false;

/** Prazo do ciclo. Passa do LEASE_MS: ciclo novo não pega linha ainda alugada pelo pendurado. */
export const CAPI_TICK_MAX_RUN_MS = 15 * 60_000;

async function capiCycle(): Promise<void> {
  const clients = await prisma.capiOutbox.findMany({ where: dueWhere(new Date()), select: { clientId: true }, distinct: ["clientId"], take: 200 });
  for (const c of clients) {
    if (stopClaiming()) return;
    await runClient(c.clientId);
  }
  await prisma.capiOutbox.deleteMany({
    where: { createdAt: { lt: new Date(Date.now() - RETENTION_MS) }, OR: [{ status: "SENT" }, { status: "ERROR", nextAt: null }] },
  });
}

export function registerCapiScheduler(): void {
  registerScheduler("capi-outbox", { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: CAPI_TICK_MAX_RUN_MS });
}

const logged = new WeakSet<object>();

/** Um ciclo da fila por runTick("capi-outbox"): trava, prazo e sinal de vida. */
export async function runCapiTick(cycle: () => Promise<void> = capiCycle): Promise<void> {
  const r = await runTick("capi-outbox", async () => {
    try {
      await cycle();
    } catch (err) {
      // O texto vai para o heartbeat (/health/ready): sem token
      throw new Error(redactToken(String((err as Error)?.message || err)));
    }
  }, { maxRunMs: CAPI_TICK_MAX_RUN_MS });
  if (!r.ok && !logged.has(r)) {
    logged.add(r);
    logger.error({ err: r.error }, "CAPI: falha no ciclo");
  }
}

/** Loop de 1 min (chamado no boot, server.ts). CAPI_OUTBOX_DISABLED=1 desliga. */
export function startCapiOutboxSender(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.CAPI_OUTBOX_DISABLED === "1") return;
  started = true;
  registerCapiScheduler();
  const first = trackTimer(setTimeout(() => {
    void runCapiTick();
    const iv = trackTimer(setInterval(() => void runCapiTick(), TICK_MS));
    iv.unref?.();
  }, FIRST_TICK_MS));
  first.unref?.();
}
