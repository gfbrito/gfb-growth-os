/**
 * IG.poll: agendador da fila de envio do Instagram (runInstagramOutboxOnce), atrás de IG_OUTBOX_ENABLED=1.
 * Sobe no boot (boot/schedulers.ts); sem a chave não registra heartbeat nem timer. Freio: IG_OUTBOX_DISABLED=1
 * (FLAGS), o server.ts nem chama o start.
 * A fila continua obedecendo automations.run (ausente = nada sai; reconfere antes de cada envio), sends.all,
 * instagram.send, os tetos por conta e, com IG_SEND_LIMITS_ENABLED, o teto do app.
 * Uma rodada por vez no processo (runTick "ig-outbox"); entre réplicas, o aluguel das linhas (FOR UPDATE SKIP
 * LOCKED + locked_until/lock_owner, LEASE_MS renovado antes do POST). Rodada que enviou pede outra (wake).
 */
import { trackTimer } from "../../utils/shutdown.js";
import { registerScheduler, runTick, wake } from "../ops/heartbeat.js";
import { idadeMaxFilaMs, runInstagramOutboxOnce, type RunInstagramOutboxOpts } from "./instagram.send.js";

export const NOME_AGENDA_FILA = "ig-outbox";
export const TICK_MS = 10_000;
export const PRIMEIRO_TICK_MS = 50_000;
export const MAX_RUN_MS = 5 * 60_000;

export const filaIgLigada = (env: NodeJS.ProcessEnv = process.env) => env.IG_OUTBOX_ENABLED === "1";

/** Uma rodada da fila com sinal de vida. `extra` só para testes (db, fetchFn, getPageTokenFn, minGapMs). */
export async function rodadaFilaInstagram(extra: Partial<RunInstagramOutboxOpts> = {}): Promise<void> {
  await runTick(NOME_AGENDA_FILA, async () => {
    // rev2 R2-P1-03: linha mais velha que IG_OUTBOX_MAX_AGE_MIN (padrão 60 min) vira CANCELED "expirada".
    await runInstagramOutboxOnce({ agora: new Date(), idadeMaxMs: idadeMaxFilaMs(), wake: () => void wake(NOME_AGENDA_FILA), ...extra });
  }, { maxRunMs: MAX_RUN_MS });
}

export interface DepsAgenda {
  registerScheduler: typeof registerScheduler;
  agendar: (fn: () => void, ms: number) => { unref?: () => void };
  repetir: (fn: () => void, ms: number) => { unref?: () => void };
  rodada: () => Promise<unknown>;
}

const depsPadrao: DepsAgenda = {
  registerScheduler,
  agendar: (fn, ms) => trackTimer(setTimeout(fn, ms)),
  repetir: (fn, ms) => trackTimer(setInterval(fn, ms)),
  rodada: () => rodadaFilaInstagram(),
};

/** Agenda as rodadas. false (e nada feito) sem a chave ou com o freio. */
export function iniciarFilaInstagram(deps: DepsAgenda = depsPadrao, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.IG_OUTBOX_DISABLED === "1" || !filaIgLigada(env)) return false;
  deps.registerScheduler(NOME_AGENDA_FILA, { intervalMs: TICK_MS, firstDelayMs: PRIMEIRO_TICK_MS, maxRunMs: MAX_RUN_MS });
  const first = deps.agendar(() => {
    void deps.rodada();
    const iv = deps.repetir(() => void deps.rodada(), TICK_MS);
    iv.unref?.();
  }, PRIMEIRO_TICK_MS);
  first.unref?.();
  return true;
}

let started = false;

/** Chamado no boot (SCHEDULERS). Em teste não faz nada. */
export function startFilaInstagram(): void {
  if (started || process.env.NODE_ENV === "test") return;
  started = iniciarFilaInstagram();
}
