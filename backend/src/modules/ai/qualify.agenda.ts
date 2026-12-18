/**
 * 6.5/1: agendador da fila de qualificação de lead. Sobe no boot (boot/schedulers.ts), mas não faz nada sem
 * AI_LEAD_QUALIFY_ENABLED=1: sem a chave não registra heartbeat nem cria timer. Com a chave e faltando
 * AI_CLIENT_ENABLED, AI_CONTEXT_ENABLED ou AI_BUDGET_ENABLED, também não sobe (avisa no log uma vez).
 * AI_LEAD_QUALIFY_DISABLED=1 (FLAGS) é o freio: o server.ts nem chama o start.
 * Cada ciclo roda em runTick("ai-qualify"); a pausa `ai.run` é lida a cada ciclo, sem cache.
 */
import { stopClaiming, trackTimer } from "../../utils/shutdown.js";
import { registerScheduler } from "../ops/heartbeat.js";
import { qualifyEnabled, qualifyPrereqsFaltando, readQualifyConfig } from "./qualify.js";

export const TICK_QUALIFICACAO_MS = 60_000;
export const PRIMEIRO_TICK_QUALIFICACAO_MS = 90_000;
export const MAX_RUN_QUALIFICACAO_MS = 30 * 60_000;

let started = false;

/** Um ciclo (para o agendador e para o runbook). Sem a chave, não faz nada. */
export async function rodarFilaQualificacao(): Promise<void> {
  if (!qualifyEnabled() || qualifyPrereqsFaltando().length) return;
  const [{ runTick }, { prisma }, { aiRunAllowed }, { runAi }, { aiLeadRefKey }, { readAiConfig }, { logger }, fila] = await Promise.all([
    import("../ops/heartbeat.js"), import("../../services/db.js"), import("../channels/sendAllowed.js"), import("./client.js"),
    import("./context.js"), import("../../config/aiSchema.js"), import("../../utils/logger.js"), import("./qualify.fila.js"),
  ]);
  await runTick("ai-qualify", async () => {
    const ai = readAiConfig();
    const config = readQualifyConfig();
    // Modelo da qualificação sem tarifa: falha o ciclo (heartbeat e monitor avisam) em vez de queimar a fila em `falhou`.
    if (config.model && !Object.hasOwn(ai.prices, config.model)) throw new Error("AI_QUALIFY_MODEL sem tarifa em AI_MODEL_PRICES_JSON");
    const c = await fila.rodarCicloQualificacao({
      db: prisma, run: runAi, key: aiLeadRefKey(), allowed: () => aiRunAllowed(prisma), config,
      prazoAluguelMs: fila.prazoAluguelMs(ai), parar: stopClaiming,
      log: (level, fields, msg) => logger[level](fields, msg),
    });
    if (c.alugados || c.vencidos) logger.info({ ai: "qualify_ciclo", ...c }, "IA: ciclo da fila de qualificação");
  }, { maxRunMs: MAX_RUN_QUALIFICACAO_MS });
}

/** Chamado no boot (SCHEDULERS). Sem a chave de ligar, ou em teste, não faz nada. */
export function startFilaQualificacao(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.AI_LEAD_QUALIFY_DISABLED === "1" || !qualifyEnabled()) return;
  const faltam = qualifyPrereqsFaltando();
  if (faltam.length) {
    void import("../../utils/logger.js").then(({ logger }) =>
      logger.warn({ ai: "qualify_nao_subiu", faltam }, "IA: AI_LEAD_QUALIFY_ENABLED ligada sem as chaves obrigatórias; fila de qualificação não sobe"));
    return;
  }
  started = true;
  registerScheduler("ai-qualify", { intervalMs: TICK_QUALIFICACAO_MS, firstDelayMs: PRIMEIRO_TICK_QUALIFICACAO_MS, maxRunMs: MAX_RUN_QUALIFICACAO_MS });
  const first = trackTimer(
    setTimeout(() => {
      void rodarFilaQualificacao();
      const iv = trackTimer(setInterval(() => void rodarFilaQualificacao(), TICK_QUALIFICACAO_MS));
      iv.unref?.();
    }, PRIMEIRO_TICK_QUALIFICACAO_MS),
  );
  first.unref?.();
}
