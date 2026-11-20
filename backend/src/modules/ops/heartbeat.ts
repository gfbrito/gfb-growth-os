/**
 * Heartbeat dos agendadores em processo (P1-01).
 *
 * Cada agendador se registra no start (registerScheduler) e marca cada tick com
 * beatStart / beatOk / beatFail. O estado fica num Map exposto em /health/ready e
 * conferido pelo monitor (ops.monitor.ts): sem tick concluído há mais de 3x o
 * intervalo, tick preso além de maxRunMs ou 3 falhas seguidas → alertOps.
 */

export interface SchedulerOpts {
  /** intervalo normal entre ticks */
  intervalMs: number;
  /** atraso do primeiro tick depois do boot */
  firstDelayMs?: number;
  /** quanto um tick pode durar antes de ser considerado preso (default 3x o intervalo) */
  maxRunMs?: number;
}

export interface SchedulerState {
  name: string;
  intervalMs: number;
  firstDelayMs: number;
  maxRunMs: number;
  registeredAt: number;
  runningSince: number | null;
  lastOkAt: number | null;
  lastErrAt: number | null;
  lastError: string | null;
  lastFinishedAt: number | null;
  consecutiveFails: number;
  ticks: number;
}

export const STALE_FACTOR = 3;
export const FAILS_TO_ALERT = 3;

const states = new Map<string, SchedulerState>();

export function registerScheduler(name: string, opts: SchedulerOpts, now = Date.now()): void {
  states.set(name, {
    name,
    intervalMs: opts.intervalMs,
    firstDelayMs: opts.firstDelayMs ?? 0,
    maxRunMs: opts.maxRunMs ?? STALE_FACTOR * opts.intervalMs,
    registeredAt: now,
    runningSince: null,
    lastOkAt: null,
    lastErrAt: null,
    lastError: null,
    lastFinishedAt: null,
    consecutiveFails: 0,
    ticks: 0,
  });
}

export function beatStart(name: string, now = Date.now()): void {
  const s = states.get(name);
  if (s) s.runningSince = now;
}

export function beatOk(name: string, now = Date.now()): void {
  const s = states.get(name);
  if (!s) return;
  s.runningSince = null;
  s.lastOkAt = now;
  s.lastFinishedAt = now;
  s.consecutiveFails = 0;
  s.ticks++;
}

export function beatFail(name: string, err: unknown, now = Date.now()): void {
  const s = states.get(name);
  if (!s) return;
  s.runningSince = null;
  s.lastErrAt = now;
  s.lastFinishedAt = now;
  s.lastError = String((err as Error)?.message ?? err).slice(0, 300);
  s.consecutiveFails++;
  s.ticks++;
}

/** Cópia do estado (para /health/ready e para o monitor). */
export function heartbeatSnapshot(): SchedulerState[] {
  return [...states.values()].map((s) => ({ ...s }));
}

/** Só para testes. */
export function resetHeartbeatsForTests(): void {
  states.clear();
}

export interface SchedulerProblem {
  name: string;
  kind: "stale" | "stuck" | "failing";
  message: string;
}

const mins = (ms: number) => Math.round(ms / 60_000);

/** Problemas de cada agendador neste instante (função pura). */
export function schedulerProblems(list: SchedulerState[], now = Date.now()): SchedulerProblem[] {
  const out: SchedulerProblem[] = [];
  for (const s of list) {
    if (s.runningSince != null) {
      const run = now - s.runningSince;
      if (run > s.maxRunMs) out.push({ name: s.name, kind: "stuck", message: `Agendador "${s.name}" com tick rodando há ${mins(run)} min (limite ${mins(s.maxRunMs)} min)` });
    } else {
      const since = s.lastFinishedAt ?? s.registeredAt + s.firstDelayMs;
      const gap = now - since;
      if (gap > STALE_FACTOR * s.intervalMs) {
        out.push({ name: s.name, kind: "stale", message: `Agendador "${s.name}" sem tick há ${mins(gap)} min (intervalo ${mins(s.intervalMs)} min)` });
      }
    }
    if (s.consecutiveFails >= FAILS_TO_ALERT) {
      out.push({ name: s.name, kind: "failing", message: `Agendador "${s.name}" falhou ${s.consecutiveFails} vezes seguidas: ${s.lastError ?? "erro desconhecido"}` });
    }
  }
  return out;
}
