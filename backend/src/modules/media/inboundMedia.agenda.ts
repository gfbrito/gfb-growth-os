/**
 * 1.12-3: agendador da fila de mídia recebida. Sobe no boot (boot/schedulers.ts) mas não faz nada sem
 * INBOUND_MEDIA_QUEUE_ENABLED=1: sem a chave não registra heartbeat nem cria timer. INBOUND_MEDIA_QUEUE_DISABLED=1
 * (FLAGS) é o freio: o server.ts nem chama o start.
 * Cada ciclo roda em runTick("inbound-media") com prazo MAX_RUN_MS; o ciclo para de pegar job quando faltar
 * menos que o lock para esse prazo (rodarCicloMidia).
 */
import { trackTimer } from "../../utils/shutdown.js";
import { registerScheduler } from "../ops/heartbeat.js";
import { inboundMediaLigada } from "./inboundMedia.js";
import { MAX_RUN_MS, rodarFilaMidia } from "./inboundMedia.fila.js";

export const TICK_MIDIA_MS = 30_000;
export const PRIMEIRO_TICK_MIDIA_MS = 45_000;

let started = false;

/** Chamado no boot (SCHEDULERS). Sem a chave de ligar, ou em teste, não faz nada. */
export function startFilaMidiaRecebida(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.INBOUND_MEDIA_QUEUE_DISABLED === "1" || !inboundMediaLigada()) return;
  started = true;
  registerScheduler("inbound-media", { intervalMs: TICK_MIDIA_MS, firstDelayMs: PRIMEIRO_TICK_MIDIA_MS, maxRunMs: MAX_RUN_MS });
  const first = trackTimer(
    setTimeout(() => {
      void rodarFilaMidia();
      const iv = trackTimer(setInterval(() => void rodarFilaMidia(), TICK_MIDIA_MS));
      iv.unref?.();
    }, PRIMEIRO_TICK_MIDIA_MS),
  );
  first.unref?.();
}
