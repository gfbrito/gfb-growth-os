/**
 * IG.poll: agendador da consulta de comentários do Instagram (commentPoll.job.ts). Sobe no boot
 * (boot/schedulers.ts) mas não faz nada sem IG_COMMENTS_POLL_ENABLED=1: sem a chave não registra
 * heartbeat nem cria timer. IG_COMMENTS_POLL_DISABLED=1 (FLAGS) é o freio: o server.ts nem chama o start.
 * Intervalo em IG_COMMENTS_POLL_INTERVAL_MIN (padrão 3 min). Cada rodada roda em runTick("ig-comments-poll").
 */
import { trackTimer } from "../../utils/shutdown.js";
import { registerScheduler, runTick } from "../ops/heartbeat.js";
import { MAX_RUN_MS, configConsulta, igCommentsPollOn, rodarConsultaComentarios } from "./commentPoll.job.js";

export const PRIMEIRO_TICK_MS = 60_000;

let started = false;

const rodada = () => runTick("ig-comments-poll", () => rodarConsultaComentarios(), { maxRunMs: MAX_RUN_MS });

/** Chamado no boot (SCHEDULERS). Sem a chave de ligar, ou em teste, não faz nada. */
export function startConsultaComentariosIg(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.IG_COMMENTS_POLL_DISABLED === "1" || !igCommentsPollOn()) return;
  started = true;
  const { intervaloMs } = configConsulta();
  registerScheduler("ig-comments-poll", { intervalMs: intervaloMs, firstDelayMs: PRIMEIRO_TICK_MS, maxRunMs: MAX_RUN_MS });
  const first = trackTimer(
    setTimeout(() => {
      void rodada();
      const iv = trackTimer(setInterval(() => void rodada(), intervaloMs));
      iv.unref?.();
    }, PRIMEIRO_TICK_MS),
  );
  first.unref?.();
}
