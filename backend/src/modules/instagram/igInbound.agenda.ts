/**
 * IG.poll: processador do Instagram no ciclo de entrada (IG.2q), atrás de IG_INBOUND_PROCESS_ENABLED=1.
 * Sobe no boot (boot/schedulers.ts). Sem a chave: não registra processador, heartbeat nem timer, e os itens do
 * Instagram ficam em 'recebido' como antes. IG_INBOUND_PROCESS_DISABLED=1 (FLAGS) é o freio: o server.ts nem chama.
 *
 * Com a chave: registerInboundHandler("instagram", criarProcessadorInstagram), o processador único de comentário
 * (IG.5/a) e Direct, Story e ig.me (IG.5/b, este só com IG_MESSAGING_TRIGGERS_ENABLED=1), e uma rodada própria do
 * ciclo só com o Instagram a cada TICK_MS (o ciclo do WhatsApp, se estiver ligado, também passa a alugar itens do
 * Instagram pelo mesmo registro; o aluguel de inbound_items evita processar duas vezes).
 * - Sem automations.run a rodada própria não roda: o processador marcaria tudo 'ignorado'; assim os itens esperam
 *   (o teto de 24 h do ciclo continua valendo).
 * - Comentário de mais de 2 h (CORTE_ANTIGO_MS) fecha 'ignorado' com motivo "comentario:antigo", sem passar pelos
 *   gatilhos: ligar a chave não responde fila velha do webhook.
 * O processador só cria a execução (automation_runs). Quem anda o fluxo e envia é o motor (runAutomationsOnce) e a
 * fila do Instagram (runInstagramOutboxOnce).
 */
import { prisma } from "../../services/db.js";
import { trackTimer } from "../../utils/shutdown.js";
import { registerScheduler, runTick, wake } from "../ops/heartbeat.js";
import { automationsRunOn } from "../channels/sendAllowed.js";
import { registerInboundHandler, runInboundCycleOnce, type InboundHandler } from "../channels/inbound.cycle.js";
import { vezDeLimpar } from "../channels/whatsappInbound.agenda.js";
import { CORTE_ANTIGO_MS } from "./commentPoll.js";
import { criarProcessadorInstagram } from "./messagingTrigger.js";
import { idadeMaxFilaMs } from "./instagram.send.js";

type Db = typeof prisma;

export const NOME_AGENDA_IG = "ig-inbound";
export const TICK_MS = 10_000;
export const PRIMEIRO_TICK_MS = 30_000;
export const MAX_RUN_MS = 5 * 60_000;
export const MOTIVO_ANTIGO = "comentario:antigo";

export const igInboundProcessOn = (env: NodeJS.ProcessEnv = process.env) => env.IG_INBOUND_PROCESS_ENABLED === "1";

/**
 * Processador do boot: o único do Instagram, com o corte de comentário velho antes dos gatilhos. O corte é o menor
 * entre 2 h e a idade máxima da resposta (IG_OUTBOX_MAX_AGE_MIN, rev3 R3-P1-01), a mesma que o motor e a fila conferem.
 */
export function criarProcessadorEntradaInstagram(opts: { db?: Db; agora?: () => Date; idadeMaxMs?: number } = {}): InboundHandler {
  const db = opts.db ?? prisma;
  const relogio = opts.agora ?? (() => new Date());
  const corte = Math.min(CORTE_ANTIGO_MS, opts.idadeMaxMs ?? idadeMaxFilaMs());
  const base = criarProcessadorInstagram({ db, agora: relogio });
  return async (item) => {
    if (item.channel === "instagram" && item.kind === "comment") {
      const [r] = await db.$queryRaw<Array<{ quando: Date }>>`
        SELECT coalesce(provider_at, created_at) AS quando FROM inbound_items WHERE id = ${item.id}::bigint`;
      if (r && relogio().getTime() - r.quando.getTime() > corte) return { ignorado: MOTIVO_ANTIGO };
    }
    return base(item);
  };
}

/** Uma rodada do ciclo só com o Instagram. Sem automations.run, não aluga nada. */
export async function rodarEntradaInstagram(o: { db?: Db; agora?: Date; handler: InboundHandler; limparCorpos?: boolean }) {
  const db = o.db ?? prisma;
  if (!(await automationsRunOn(db))) return { parada: "automations.run" as const };
  return runInboundCycleOnce({ db, now: o.agora, handlers: new Map([["instagram", o.handler]]), exigeMotor: ["instagram"], limparCorpos: o.limparCorpos ?? false });
}

export interface DepsAgendaIg {
  register: typeof registerInboundHandler;
  registerScheduler: typeof registerScheduler;
  agendar: (fn: () => void, ms: number) => { unref?: () => void };
  repetir: (fn: () => void, ms: number) => { unref?: () => void };
  rodada: (handler: InboundHandler) => Promise<unknown>;
}

async function rodadaPadrao(handler: InboundHandler): Promise<void> {
  await runTick(NOME_AGENDA_IG, async () => {
    const r = await rodarEntradaInstagram({ handler, limparCorpos: vezDeLimpar() });
    if ("alugados" in r && r.alugados > 0) wake(NOME_AGENDA_IG);
  }, { maxRunMs: MAX_RUN_MS });
}

const depsPadrao: DepsAgendaIg = {
  register: registerInboundHandler,
  registerScheduler,
  agendar: (fn, ms) => trackTimer(setTimeout(fn, ms)),
  repetir: (fn, ms) => trackTimer(setInterval(fn, ms)),
  rodada: rodadaPadrao,
};

/** Registra o processador e agenda as rodadas. false (e nada feito) com a chave desligada ou com o freio. */
export function iniciarEntradaInstagram(deps: DepsAgendaIg = depsPadrao, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.IG_INBOUND_PROCESS_DISABLED === "1" || !igInboundProcessOn(env)) return false;
  const handler = criarProcessadorEntradaInstagram();
  deps.register("instagram", handler, { exigeMotor: true });
  deps.registerScheduler(NOME_AGENDA_IG, { intervalMs: TICK_MS, firstDelayMs: PRIMEIRO_TICK_MS, maxRunMs: MAX_RUN_MS });
  const first = deps.agendar(() => {
    void deps.rodada(handler);
    const iv = deps.repetir(() => void deps.rodada(handler), TICK_MS);
    iv.unref?.();
  }, PRIMEIRO_TICK_MS);
  first.unref?.();
  return true;
}

let started = false;

/** Chamado no boot (SCHEDULERS). Em teste não faz nada. */
export function startEntradaInstagram(): void {
  if (started || process.env.NODE_ENV === "test") return;
  started = iniciarEntradaInstagram();
}
