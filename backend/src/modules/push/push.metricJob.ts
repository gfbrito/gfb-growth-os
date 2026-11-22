/**
 * metrica_ruim: tarefa do monitor (ops/monitor.ts, a cada 5 min) que, uma vez por dia entre 09:00 e 11:59 BRT,
 * calcula a métrica principal da semana (dashboard/portfolio.metric.ts, a mesma da carteira) de cada cliente
 * ativo e avisa quem acessa o cliente quando o status é "ruim" (total ou algum produto). 1x por cliente por dia.
 * Separado de push.events.ts para não puxar o módulo de tráfego para dentro de alertOps/leadNotify.
 * PUSH_METRIC_DIGEST_DISABLED=1 (ou PUSH_DISABLED=1) desliga.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { addMonitorTask } from "../ops/monitor.js";
import { todayBRT } from "../traffic/traffic.metrics.js";
import { loadMainMetric, mapLimit, type MainMetric, type MetricWindow } from "../dashboard/portfolio.metric.js";
import { notifyEvent, prismaPushDeps, pushDisabled } from "./push.service.js";
import { pushUrls } from "./push.validation.js";

export const METRIC_HOUR_BRT = 9;
/** Depois disso no mesmo dia não manda mais (servidor fora de manhã = pula o dia). */
export const METRIC_LAST_HOUR_BRT = 11;

const brl = (v: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v);
const num = (v: number) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(v);

/** "8 compras · R$ 467 por compra (meta R$ 350)" etc. (puro) */
export function describeWindow(m: MainMetric, w: MetricWindow, targetCost: number | null): string {
  if (m.objetivo === "seguidores") {
    const meta = m.metaSeguidoresMes != null ? ` (meta do mês ${num(m.metaSeguidoresMes)})` : "";
    return `${w.resultados >= 0 ? "+" : ""}${num(w.resultados)} seguidores na semana${meta}`;
  }
  if (m.objetivo === "faturamento") {
    const meta = m.targetRoas != null ? ` (meta ${num(m.targetRoas)}x)` : "";
    return `ROAS ${num(w.roas ?? 0)}x${meta} · ${brl(w.investimento)} investidos`;
  }
  const plural = m.label.toLowerCase();
  const n = `${num(w.resultados)} ${w.resultados === 1 ? m.labelSingular : plural}`;
  if (w.custo == null) return `${n} com ${brl(w.investimento)} investidos${targetCost != null ? ` (meta ${brl(targetCost)} por ${m.labelSingular})` : ""}`;
  const por = m.tipo === "alcance" ? "por mil alcançadas" : `por ${m.labelSingular}`;
  return `${n} · ${brl(w.custo)} ${por}${targetCost != null ? ` (meta ${brl(targetCost)})` : ""}`;
}

/** Mensagem de métrica ruim da semana (total ou algum produto). null = nada ruim. (puro) */
export function badMetricMessage(clientName: string, m: MainMetric): { title: string; body: string } | null {
  const parts: string[] = [];
  if (m.semana.status === "ruim") parts.push(describeWindow(m, m.semana, m.targetCost));
  for (const p of m.produtos) if (p.semana.status === "ruim") parts.push(`${p.name}: ${describeWindow(m, p.semana, p.targetCost)}`);
  if (!parts.length) return null;
  return { title: `⚠️ ${clientName}: ${m.objetivoLabel} ruim`, body: `Últimos 7 dias — ${parts.join(" | ")}` };
}

/** Hora em BRT. */
function brtHour(now: Date): number {
  return new Date(now.getTime() - 3 * 3600_000).getUTCHours();
}

/** Tarefa do monitor (a cada 5 min): uma vez por dia, entre 09:00 e 11:59 BRT. */
export async function runBadMetricPush(now: Date = new Date()): Promise<void> {
  if (pushDisabled() || process.env.PUSH_METRIC_DIGEST_DISABLED === "1" || process.env.NODE_ENV === "test") return;
  const h = brtHour(now);
  if (h < METRIC_HOUR_BRT || h > METRIC_LAST_HOUR_BRT) return;
  const today = todayBRT(now.getTime());
  // Uma réplica por dia faz a varredura (a trava por cliente abaixo também impede repetição)
  if (!(await prismaPushDeps.takeDedupe(`metrica_ruim_job:${today}`, 20 * 3600_000, now))) return;
  const clients = await prisma.client.findMany({
    where: { isActive: true },
    select: {
      id: true, organizationId: true, name: true, tradeName: true, mainResultType: true, targetCplCents: true, targetRoas: true,
      monthlyFollowersGoal: true, goalProducts: true, selectedAdAccountIds: true, selectedInstagramAccounts: true,
    },
  });
  let sent = 0;
  await mapLimit(clients, 3, async (c) => {
    try {
      const m = await loadMainMetric(c, now.getTime());
      if (!m) return;
      const msg = badMetricMessage(c.tradeName || c.name, m);
      if (!msg) return;
      const r = await notifyEvent("metrica_ruim", {
        organizationId: c.organizationId,
        clientId: c.id,
        payload: { ...msg, url: m.objetivo === "seguidores" ? pushUrls.organic(c.id) : pushUrls.trafficOverview(c.id), tag: `metrica-${c.id}` },
        opts: { ttl: 12 * 3600, urgency: "normal" },
        dedupe: { key: `metrica_ruim:${c.id}:${today}`, windowMs: 20 * 3600_000 },
      });
      if (r.sent) sent++;
    } catch (err) {
      logger.warn({ clientId: c.id, err: (err as Error)?.message?.slice(0, 200) }, "Web Push: métrica ruim indisponível");
    }
  });
  logger.info({ clientes: clients.length, enviados: sent, dia: today }, "Web Push: varredura de métrica ruim");
}

let registered = false;
/** Boot (server.ts): registra a varredura diária no monitor. */
export function registerBadMetricPushTask(): void {
  if (registered || process.env.NODE_ENV === "test") return;
  registered = true;
  addMonitorTask({ name: "push-metrica-ruim", run: (now) => runBadMetricPush(now) });
}
