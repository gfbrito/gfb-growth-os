/**
 * IG.poll: agendador do motor de automações (runAutomationsOnce), atrás de AUTOMATIONS_ENGINE_ENABLED=1.
 * Sobe no boot (boot/schedulers.ts); sem a chave não registra heartbeat nem timer. Freio:
 * AUTOMATIONS_ENGINE_DISABLED=1 (FLAGS), o server.ts nem chama o start.
 * Só o Instagram: o ciclo agendado chama o motor com canais = ["instagram"], sem alugar execução do WhatsApp e
 * sem as varreduras dele. O WhatsApp só entra com AUTOMATIONS_ENGINE_WHATSAPP_ENABLED=1 (desligada: o despacho
 * de automação do WhatsApp ainda não confere automations.run nem trata envio ambíguo, IG.poll-rev1 P1-01/P1-02).
 * Continua obedecendo automations.run (ausente = não anda nada).
 * Uma rodada por vez no processo (runTick "automations-engine"); entre réplicas, o aluguel das execuções
 * (alugar: FOR UPDATE SKIP LOCKED + locked_until/lock_owner, ALUGUEL_MS). Rodada com passo que deixou envio
 * aguardando pede outra logo em seguida (wake).
 */
import { idadeMaxFilaMs } from "../instagram/instagram.send.js";
import { trackTimer } from "../../utils/shutdown.js";
import { registerScheduler, runTick, wake } from "./heartbeat.js";
import { runAutomationsOnce } from "../automations/index.js";
import type { OpcoesCiclo } from "../automations/executor.js";

export const NOME_AGENDA_MOTOR = "automations-engine";
export const TICK_MS = 10_000;
export const PRIMEIRO_TICK_MS = 40_000;
export const MAX_RUN_MS = 4 * 60_000;

export const motorLigado = (env: NodeJS.ProcessEnv = process.env) => env.AUTOMATIONS_ENGINE_ENABLED === "1";

/** Canais do motor agendado: Instagram; WhatsApp só com AUTOMATIONS_ENGINE_WHATSAPP_ENABLED=1. */
export function canaisDoMotor(env: NodeJS.ProcessEnv = process.env): string[] {
  return env.AUTOMATIONS_ENGINE_WHATSAPP_ENABLED === "1" ? ["instagram", "whatsapp"] : ["instagram"];
}

/** Uma rodada do motor com sinal de vida. `extra` só para testes (db, atrasoEnvioMs). */
export async function rodadaMotor(extra: Partial<OpcoesCiclo> = {}): Promise<void> {
  await runTick(NOME_AGENDA_MOTOR, async () => {
    // rev3 R3-P1-01: comentário mais velho que IG_OUTBOX_MAX_AGE_MIN não começa a execução (pausa antes do 1º passo).
    await runAutomationsOnce({
      agora: new Date(), canais: canaisDoMotor(), idadeMaxComentarioMs: idadeMaxFilaMs(), wake: () => void wake(NOME_AGENDA_MOTOR), ...extra,
    });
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
  rodada: () => rodadaMotor(),
};

/** Agenda as rodadas. false (e nada feito) sem a chave ou com o freio. */
export function iniciarMotor(deps: DepsAgenda = depsPadrao, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.AUTOMATIONS_ENGINE_DISABLED === "1" || !motorLigado(env)) return false;
  deps.registerScheduler(NOME_AGENDA_MOTOR, { intervalMs: TICK_MS, firstDelayMs: PRIMEIRO_TICK_MS, maxRunMs: MAX_RUN_MS });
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
export function startMotorAutomacoes(): void {
  if (started || process.env.NODE_ENV === "test") return;
  started = iniciarMotor();
}
