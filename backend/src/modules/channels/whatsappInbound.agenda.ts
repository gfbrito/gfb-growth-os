/**
 * 1.9-boot: agendador do ciclo de entrada (IG.2q) com o processador do WhatsApp (1.9/1).
 * Sobe no boot (boot/schedulers.ts), mas só faz algo com WHATSAPP_INBOUND_CYCLE_ENABLED=1 e sem trava
 * (whatsappInbound.cycle.ts: tratamentosProntos(), que exige WHATSAPP_SUPPRESSIONS_ENABLED=1 para o SAIR).
 * Desligado ou travado: não registra processador, não registra heartbeat e não cria timer.
 * WHATSAPP_INBOUND_CYCLE_DISABLED=1 (FLAGS) é o freio: o server.ts nem chama o start.
 *
 * Instagram: nada é registrado. O único processador do canal (instagram/commentTrigger.ts) trata só
 * comentário e devolveria 'ignorado' para Direct, postback e SAIR (L467); sem processador o ciclo nem aluga
 * itens do Instagram, que ficam em 'recebido'.
 *
 * Cada rodada vai em runTick("whatsapp-inbound") (sem rodadas sobrepostas no processo; entre processos, o
 * aluguel de inbound_items). Rodada que alugou algo pede mais uma logo em seguida (wake), para a fila de um
 * mesmo contato (um item por contato por rodada) não esperar o intervalo.
 */
import { trackTimer } from "../../utils/shutdown.js";
import { registerScheduler, runTick, wake } from "../ops/heartbeat.js";
import { registrarEntradaWhatsapp } from "../whatsapp/entradaMensagem.js";
import { registerInboundHandler, runInboundCycleOnce } from "./inbound.cycle.js";

export const NOME_AGENDA_ENTRADA = "whatsapp-inbound";
/** INFERÊNCIA: 5 s entre rodadas; a rodada que alugou item chama a próxima na hora. */
export const TICK_ENTRADA_MS = 5_000;
export const PRIMEIRO_TICK_ENTRADA_MS = 20_000;
/** Abaixo do aluguel de 10 min (LEASE_MS) do ciclo. */
export const MAX_RUN_ENTRADA_MS = 5 * 60_000;

export interface DepsAgendaEntrada {
  register: typeof registerInboundHandler;
  registerScheduler: typeof registerScheduler;
  agendar: (fn: () => void, ms: number) => { unref?: () => void };
  repetir: (fn: () => void, ms: number) => { unref?: () => void };
  rodada: () => Promise<unknown>;
}

/** R4: a limpeza dos corpos (2 varreduras em inbound_events) roda no máximo 1x por este intervalo. */
export const LIMPEZA_CORPOS_MS = 60_000;
let ultimaLimpeza = 0;

/** true no máximo uma vez a cada LIMPEZA_CORPOS_MS; marca a hora quando devolve true. */
export function vezDeLimpar(agora: number = Date.now()): boolean {
  if (agora - ultimaLimpeza < LIMPEZA_CORPOS_MS) return false;
  ultimaLimpeza = agora;
  return true;
}

export function resetLimpezaParaTeste(): void {
  ultimaLimpeza = 0;
}

/** Uma rodada com sinal de vida; com item alugado, pede outra logo depois. */
export async function rodadaEntradaWhatsapp(): Promise<void> {
  await runTick(NOME_AGENDA_ENTRADA, async () => {
    const r = await runInboundCycleOnce({ limparCorpos: vezDeLimpar() });
    if (r.alugados > 0) wake(NOME_AGENDA_ENTRADA);
  }, { maxRunMs: MAX_RUN_ENTRADA_MS });
}

const depsPadrao: DepsAgendaEntrada = {
  register: registerInboundHandler,
  registerScheduler,
  agendar: (fn, ms) => trackTimer(setTimeout(fn, ms)),
  repetir: (fn, ms) => trackTimer(setInterval(fn, ms)),
  rodada: rodadaEntradaWhatsapp,
};

/**
 * Registra o processador e agenda as rodadas. Devolve false (e não faz nada) com a chave desligada,
 * com o freio ou com a trava. Separado do start para o teste sem banco.
 */
export function iniciarEntradaWhatsapp(deps: DepsAgendaEntrada = depsPadrao): boolean {
  if (process.env.WHATSAPP_INBOUND_CYCLE_DISABLED === "1") return false;
  if (!registrarEntradaWhatsapp(deps.register)) return false;
  deps.registerScheduler(NOME_AGENDA_ENTRADA, {
    intervalMs: TICK_ENTRADA_MS, firstDelayMs: PRIMEIRO_TICK_ENTRADA_MS, maxRunMs: MAX_RUN_ENTRADA_MS,
  });
  const first = deps.agendar(() => {
    void deps.rodada();
    const iv = deps.repetir(() => void deps.rodada(), TICK_ENTRADA_MS);
    iv.unref?.();
  }, PRIMEIRO_TICK_ENTRADA_MS);
  first.unref?.();
  return true;
}

let started = false;

/** Chamado no boot (SCHEDULERS). Em teste não faz nada. */
export function startEntradaWhatsapp(): void {
  if (started || process.env.NODE_ENV === "test") return;
  started = iniciarEntradaWhatsapp();
}
