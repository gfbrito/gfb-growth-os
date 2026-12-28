/**
 * Limpeza diária de dados velhos (1B.7), em lotes com teto.
 * - launch_webhook_deliveries com mais de 30 dias: conta; apaga só com DATA_RETENTION_DELETE=1.
 * - whatsapp_outbox finalizada com mais de 90 dias: só conta. A chave única da fila impede envio
 *   duplicado e a campanha conta pelas linhas, então apagar fica para outra tarefa.
 * - inbound_items do WhatsApp fechados com mais de 14 dias e o corpo dos eventos (1.9/3): só com
 *   WHATSAPP_INBOUND_RETENTION_ENABLED=1 (whatsapp/entradaRetencao.ts).
 * Heartbeat "data-retention" no /health/ready; DATA_RETENTION_DISABLED=1 desliga.
 */
import { prisma } from "../../services/db.js";
import { flag } from "../../config/flags.js";
import { logger } from "../../utils/logger.js";
import { trackTimer } from "../../utils/shutdown.js";
import { beatFail, beatOk, beatStart, registerScheduler } from "./heartbeat.js"; import { GUARDA_NOME, modoGuarda, runGuardaOnce, type GuardaDb, type ModoGuarda } from "./guardaAutomatica.js";
import { unlink } from "node:fs/promises"; import { mediaRoot } from "../media/media.storage.js"; import { resolveInsideRoot } from "../media/media.validation.js"; import { entradaRetencaoLigada, purgarEntradaWhatsapp, type RetencaoResultado } from "../whatsapp/entradaRetencao.js"; import { brtDayKey, MASTER_COUNT_KEY_PREFIX, MASTER_COUNT_RETENTION_DAYS, masterGuardActive } from "../channels/masterCap.js";

const DAY_MS = 86400_000;
export const WEBHOOK_DELIVERY_DAYS = 30;
export const OUTBOX_FINAL_DAYS = 90;
export const OUTBOX_FINAL_STATUSES = ["SENT", "FAILED", "NOT_SENT", "SKIPPED", "CANCELED"] as const;
/** Linhas por DELETE. Sem índice em occurred_at, lote pequeno segura cada varredura curta. */
export const DELETE_BATCH = 1000;
/** Teto de lotes por ciclo (até 50 mil linhas); o resto fica para o dia seguinte. */
export const MAX_BATCHES = 50;
const TICK_MS = 24 * 3600_000;
const FIRST_TICK_MS = 25 * 60_000;
const NAME = "data-retention";

export interface RetentionPlan {
  webhookDeliveriesBefore: Date;
  outboxBefore: Date;
  outboxStatuses: readonly string[];
}

/** Datas de corte. Pura. */
export function planRetention(now: Date): RetentionPlan {
  return {
    webhookDeliveriesBefore: new Date(now.getTime() - WEBHOOK_DELIVERY_DAYS * DAY_MS),
    outboxBefore: new Date(now.getTime() - OUTBOX_FINAL_DAYS * DAY_MS),
    outboxStatuses: OUTBOX_FINAL_STATUSES,
  };
}

/** O pedaço do Prisma que a limpeza usa (o teste passa um falso). */
export interface RetentionDb {
  launchWebhookDelivery: { count(args: { where: { occurredAt: { lt: Date } } }): Promise<number> };
  whatsAppOutbox: {
    count(args: { where: { status: { in: string[] }; createdAt: { lt: Date } } }): Promise<number>;
  };
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}

export interface RetentionDeps {
  db?: RetentionDb;
  now?: Date;
  /** Padrão: DATA_RETENTION_DELETE === "1". */
  deleteEnabled?: boolean;
  masterCapEnabled?: boolean;
  batchSize?: number;
  maxBatches?: number;
  /** Retenção da entrada do WhatsApp (1.9/3). Padrão: purgarEntradaWhatsapp, só com a chave ligada. */
  whatsappEntrada?: (now: Date) => Promise<RetencaoResultado>; /** IG.dm: retencaoDoCiclo (só com IG_DM_INBOX_ENABLED; independe da busca). */ caixaDirect?: (now: Date) => Promise<{ mensagens: number; previas: number } | undefined>;
}

export interface RetentionStats {
  deleteEnabled: boolean;
  webhookDeliveriesOld: number;
  webhookDeliveriesDeleted: number;
  webhookBatches: number;
  outboxFinalOld: number; masterCountsDeleted?: number;
  /** Só com WHATSAPP_INBOUND_RETENTION_ENABLED=1. */
  whatsappEntrada?: RetencaoResultado; caixaDirect?: { mensagens: number; previas: number };
}

export async function runRetentionOnce(deps: RetentionDeps = {}): Promise<RetentionStats> {
  const db = deps.db ?? (prisma as unknown as RetentionDb);
  const deleteEnabled = deps.deleteEnabled ?? process.env.DATA_RETENTION_DELETE === "1";
  const batchSize = deps.batchSize ?? DELETE_BATCH;
  const maxBatches = deps.maxBatches ?? MAX_BATCHES;
  const now = deps.now ?? new Date();
  const plan = planRetention(now);

  const webhookDeliveriesOld = await db.launchWebhookDelivery.count({
    where: { occurredAt: { lt: plan.webhookDeliveriesBefore } },
  });
  const outboxFinalOld = await db.whatsAppOutbox.count({
    where: { status: { in: [...plan.outboxStatuses] }, createdAt: { lt: plan.outboxBefore } },
  });

  let webhookDeliveriesDeleted = 0;
  let webhookBatches = 0;
  if (deleteEnabled && webhookDeliveriesOld > 0) {
    const before = plan.webhookDeliveriesBefore;
    while (webhookBatches < maxBatches) {
      const n = await db.$executeRaw`DELETE FROM "launch_webhook_deliveries" WHERE "id" IN (SELECT "id" FROM "launch_webhook_deliveries" WHERE "occurred_at" < ${before} LIMIT ${batchSize})`;
      webhookBatches++;
      webhookDeliveriesDeleted += n;
      if (n < batchSize) break;
    }
  }
  const stats: RetentionStats = { deleteEnabled, webhookDeliveriesOld, webhookDeliveriesDeleted, webhookBatches, outboxFinalOld, ...(await cleanMasterCountsIfEnabled(db, deps.now ?? new Date(), batchSize, maxBatches, deps.masterCapEnabled)) };
  if (entradaRetencaoLigada()) {
    stats.whatsappEntrada = await (deps.whatsappEntrada ?? ((agora: Date) => purgarEntradaWhatsapp({ agora })))(now);
  } const dm = await (deps.caixaDirect ?? (async (agora: Date) => (await import("../instagram/dmProjecao.js")).retencaoDoCiclo(agora)))(now); if (dm) stats.caixaDirect = dm; // IG.dm
  return stats;
}

let started = false;
let ticking = false;

/** Um ciclo com heartbeat e log. Exportado para o teste. */
export async function retentionTick(deps: RetentionDeps = {}): Promise<void> {
  if (ticking) return;
  ticking = true;
  beatStart(NAME);
  try {
    const stats = await runRetentionOnce(deps);
    beatOk(NAME);
    logger.info(stats, "Limpeza de dados velhos");
  } catch (err) {
    beatFail(NAME, err);
    logger.error({ err: (err as Error)?.message }, "Limpeza de dados velhos: falha");
  } finally {
    await guardaTick(); ticking = false;
  }
}

/** Chamado no boot (server.ts). DATA_RETENTION_DISABLED=1 desliga. */
export function startDataRetention(): void {
  if (started) return;
  if (process.env.NODE_ENV === "test" || flag("DATA_RETENTION_DISABLED")) return;
  started = true;
  registerScheduler(NAME, { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: 2 * 3600_000 });
  // 2.5: a guarda roda no fim deste mesmo ciclo; só aparece no painel de saúde quando ligada.
  if (modoGuarda(process.env.GUARDA_AUTOMATICA_ENABLED) !== "desligada") {
    registerScheduler(GUARDA_NOME, { intervalMs: TICK_MS, firstDelayMs: FIRST_TICK_MS, maxRunMs: 2 * 3600_000 });
  }
  const first = trackTimer(setTimeout(() => {
    void retentionTick();
    const iv = trackTimer(setInterval(() => void retentionTick(), TICK_MS));
    iv.unref?.();
  }, FIRST_TICK_MS));
  first.unref?.();
}

/** Dia de corte (YYYY-MM-DD BRT): contadores do mestre estritamente anteriores a este dia têm mais de 7 dias. */
export function masterCountCutoffDay(now: Date): string {
  return brtDayKey(new Date(now.getTime() - MASTER_COUNT_RETENTION_DAYS * DAY_MS));
}

/** Limpa app_settings whatsapp.master.count:<conta>:<dia> com mais de 7 dias (só com as chaves do mestre ligadas). */
export async function cleanMasterCountsIfEnabled(
  db: Pick<RetentionDb, "$executeRaw">,
  now: Date,
  batchSize = DELETE_BATCH,
  maxBatches = MAX_BATCHES,
  enabled?: boolean,
): Promise<{ masterCountsDeleted?: number }> {
  if (!(enabled ?? masterGuardActive())) return {};
  const cutoffDay = masterCountCutoffDay(now);
  const prefixLike = `${MASTER_COUNT_KEY_PREFIX}%`;
  let deleted = 0;
  for (let b = 0; b < maxBatches; b++) {
    const n = await db.$executeRaw`DELETE FROM "app_settings" WHERE ("organization_id", "key") IN (SELECT "organization_id", "key" FROM "app_settings" WHERE "key" LIKE ${prefixLike} AND right("key", 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND substring("key" from length("key") - 10 for 1) = ':' AND right("key", 10) < ${cutoffDay} LIMIT ${batchSize})`;
    deleted += n;
    if (n < batchSize) break;
  }
  return { masterCountsDeleted: deleted };
}

/**
 * Guarda automática (2.5) no fim do ciclo diário. GUARDA_AUTOMATICA_ENABLED: "simular" só conta,
 * "1" apaga; sem ela não faz nada (nem consulta o banco). Nunca lança: falha ou freio (GuardaAbortada)
 * vira beatFail e log.
 * Log só com ids de cliente e contagens.
 */
export async function guardaTick(deps: { modo?: ModoGuarda; db?: GuardaDb; apagarArquivo?: (rel: string) => Promise<void> } = {}): Promise<void> {
  const modo = deps.modo ?? modoGuarda(process.env.GUARDA_AUTOMATICA_ENABLED);
  if (modo === "desligada") return;
  beatStart(GUARDA_NOME);
  try {
    const stats = await runGuardaOnce({ modo, db: deps.db ?? (prisma as unknown as GuardaDb), apagarArquivo: deps.apagarArquivo ?? (async (rel) => { await unlink(resolveInsideRoot(mediaRoot(), rel)); }) });
    beatOk(GUARDA_NOME);
    logger.info(stats, modo === "simular" ? "Guarda automática: simulação (nada apagado)" : "Guarda automática");
    if (stats.listaCortada) logger.warn({ mostrados: stats.clientes.length, clientesOrfaos: stats.clientesOrfaos }, "Guarda automática: lista de clientes cortada no log");
  } catch (err) {
    beatFail(GUARDA_NOME, err);
    logger.error({ err: (err as Error)?.message }, "Guarda automática: falha");
  }
}
