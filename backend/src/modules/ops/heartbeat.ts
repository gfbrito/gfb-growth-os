/**
 * Heartbeat dos agendadores em processo (P1-01).
 *
 * Cada agendador se registra no start (registerScheduler) e marca cada tick com
 * beatStart / beatOk / beatFail. O estado fica num Map exposto em /health/ready e
 * conferido pelo monitor (ops.monitor.ts): sem tick concluído há mais de 3x o
 * intervalo, tick preso além de maxRunMs ou 3 falhas seguidas → alertOps.
 */
import { stopClaiming } from "../../utils/shutdown.js";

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
  /** duração do último ciclo terminado (ok ou falha) */
  lastDurationMs: number | null;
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
    lastDurationMs: null,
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
  s.lastDurationMs = s.runningSince != null ? Math.max(0, now - s.runningSince) : s.lastDurationMs;
  s.runningSince = null;
  s.lastOkAt = now;
  s.lastFinishedAt = now;
  s.consecutiveFails = 0;
  s.ticks++;
}

export function beatFail(name: string, err: unknown, now = Date.now()): void {
  const s = states.get(name);
  if (!s) return;
  s.lastDurationMs = s.runningSince != null ? Math.max(0, now - s.runningSince) : s.lastDurationMs;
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
  inFlight.clear();
  lastRun.clear();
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

// ---------------------------------------------------------------------------
// runTick / waitInFlight / wake (0.6-b)
// ---------------------------------------------------------------------------

export interface TickOpts {
  /** prazo do ciclo; sem valor usa o maxRunMs do registerScheduler */
  maxRunMs?: number;
}

export interface TickResult {
  ok: boolean;
  timedOut?: boolean;
  error?: string;
}

/** Prazo quando o nome não foi registrado e não veio maxRunMs. */
export const DEFAULT_TICK_MAX_RUN_MS = 10 * 60_000;

interface Tick {
  promise: Promise<TickResult>;
  rerun: boolean;
}

const inFlight = new Map<string, Tick>();
const lastRun = new Map<string, { fn: () => unknown; opts: TickOpts }>();

/**
 * Roda um ciclo do agendador `name` com beatStart/beatOk/beatFail.
 * Se já houver ciclo do mesmo nome em andamento, devolve a promessa dele e não roda `fn`.
 * Passou de maxRunMs: marca falha e solta a trava. A promessa de `fn` não é cancelada
 * (JS não deixa); se ela terminar depois, o resultado é ignorado.
 * Nunca rejeita.
 */
export function runTick(name: string, fn: () => unknown, opts: TickOpts = {}): Promise<TickResult> {
  const current = inFlight.get(name);
  if (current) return current.promise;

  lastRun.set(name, { fn, opts });
  const maxRunMs = opts.maxRunMs ?? states.get(name)?.maxRunMs ?? DEFAULT_TICK_MAX_RUN_MS;

  let settle!: (r: TickResult) => void;
  const tick: Tick = { promise: new Promise((res) => { settle = res; }), rerun: false };
  inFlight.set(name, tick);

  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (r: TickResult) => {
    if (done) return;
    done = true;
    if (timer !== undefined) clearTimeout(timer);
    if (r.ok) beatOk(name);
    else beatFail(name, r.error);
    if (inFlight.get(name) === tick) inFlight.delete(name);
    settle(r);
    if (tick.rerun) wake(name);
  };

  beatStart(name);
  timer = setTimeout(() => finish({ ok: false, timedOut: true, error: `ciclo passou do prazo de ${maxRunMs} ms` }), maxRunMs);
  (timer as { unref?: () => void }).unref?.();

  new Promise<unknown>((res) => res(fn())).then(
    () => finish({ ok: true }),
    (err) => finish({ ok: false, error: String((err as Error)?.message ?? err).slice(0, 300) }),
  );
  return tick.promise;
}

/**
 * Espera os ciclos em andamento (inclusive os que um wake disparar) terminarem, até `ms`.
 * Devolve quantos ainda estavam rodando no fim.
 */
export async function waitInFlight(ms: number): Promise<{ pending: number }> {
  const deadline = Date.now() + ms;
  while (inFlight.size > 0) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<"timeout">((res) => { timer = setTimeout(() => res("timeout"), left); });
    const r = await Promise.race([Promise.all([...inFlight.values()].map((t) => t.promise)), expired]);
    clearTimeout(timer);
    if (r === "timeout") break;
  }
  return { pending: inFlight.size };
}

/**
 * Dispara o ciclo `name` agora, com a última `fn` passada ao runTick.
 * Se já estiver rodando, marca para rodar mais uma vez ao terminar (várias chamadas viram uma).
 * Só dentro deste processo. Devolve false se o nome nunca rodou por runTick
 * ou se o processo está desligando (stopClaiming): o rerun pendente também não roda.
 */
export function wake(name: string): boolean {
  if (stopClaiming()) return false;
  const current = inFlight.get(name);
  if (current) {
    current.rerun = true;
    return true;
  }
  const last = lastRun.get(name);
  if (!last) return false;
  void runTick(name, last.fn, last.opts);
  return true;
}
