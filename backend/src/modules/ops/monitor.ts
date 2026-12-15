/**
 * Monitor do operador (P1-01): a cada 5 min confere os heartbeats dos agendadores e chama
 * alertOps para agendador parado (sem tick há mais de 3x o intervalo), preso ou falhando.
 * Também dispara o resumo diário de alertas de tráfego das 08:00 BRT (trafficDigest.ts, P1-20).
 * A tarefa leads-sync-alarm abre tarefa de sistema por cliente com a busca de leads parada (0.19c).
 * Desligado com NODE_ENV=test ou OPS_MONITOR_DISABLED=1.
 */
import { logger } from "../../utils/logger.js";
import { trackTimer } from "../../utils/shutdown.js";
import { alertOps, niveisLigados, resumoDaManha, sendOpsMessage } from "./alertOps.js";
import { sendTelegram, telegramFromEnv } from "./alertTelegram.js";
import { heartbeatSnapshot, schedulerProblems } from "./heartbeat.js";
import { runLeadsSyncAlarm } from "./leadsSyncAlarm.js";
import { runTrafficDigest } from "./trafficDigest.js";

const TICK_MS = 5 * 60_000;
const FIRST_TICK_MS = 2 * 60_000;

/** Tarefas extras do monitor (ex.: resumo diário de alertas de tráfego). */
type MonitorTask = { name: string; run: (now: Date) => Promise<void> };
const tasks: MonitorTask[] = [];
export function addMonitorTask(t: MonitorTask): void {
  tasks.push(t);
}

let started = false;
let ticking = false;

export async function runMonitorOnce(now = new Date()): Promise<void> {
  for (const p of schedulerProblems(heartbeatSnapshot(), now.getTime())) {
    void alertOps(`scheduler-${p.kind}:${p.name}`, p.message);
  }
  for (const t of tasks) {
    try {
      await t.run(now);
    } catch (err) {
      logger.error({ task: t.name, err: (err as Error)?.message }, "Monitor: falha na tarefa");
    }
  }
}

/** Manda o resumo da manhã uma vez por dia, se houver item guardado. */
export async function runAlertDigest(now: Date): Promise<void> {
  if (!resumoDaManha.devido(now)) return;
  if (resumoDaManha.tamanho() === 0) {
    resumoDaManha.marcarFeito(now);
    return;
  }
  const { assunto, texto } = resumoDaManha.montar(now);
  const tg = telegramFromEnv();
  let tgOk = 0;
  if (tg) {
    const t = await sendTelegram(tg, `${assunto}\n\n${texto}`);
    if (t.ok) tgOk = 1;
    else logger.warn({ erro: t.erro }, "Resumo da manhã: Telegram falhou");
  }
  const r = await sendOpsMessage(assunto, texto);
  if (!r.sent && !tgOk) logger.error({ errors: r.errors }, "Resumo da manhã: nenhum destino recebeu");
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await runMonitorOnce();
  } catch (err) {
    logger.error({ err: (err as Error)?.message }, "Monitor: falha no ciclo");
  } finally {
    ticking = false;
  }
}

export function startOpsMonitor(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || process.env.OPS_MONITOR_DISABLED === "1") return;
  started = true;
  addMonitorTask({ name: "traffic-digest", run: runTrafficDigest });
  addMonitorTask({ name: "leads-sync-alarm", run: async (now) => void (await runLeadsSyncAlarm(now)) });
  if (niveisLigados()) addMonitorTask({ name: "alert-digest", run: runAlertDigest });
  const first = trackTimer(setTimeout(() => {
    void tick();
    const iv = trackTimer(setInterval(() => void tick(), TICK_MS));
    iv.unref?.();
  }, FIRST_TICK_MS));
  first.unref?.();
}
