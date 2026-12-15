/**
 * Purga de inbound_items (IG.2p): apaga em lotes os itens feito ou ignorado com mais de 14 dias.
 * Nada chama esta função em produção: sem agendador, sem flag, sem timer.
 * DECISAO PROVISÓRIA: D17 = só inbound_items; passos e trilha ficam (apagar é para sempre).
 * SQL cru: o cliente Prisma gerado pode não ter as tabelas inbound_*.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming } from "../../utils/shutdown.js";

/** Janela mínima de reenvio da Meta e dos comentários (L900). INFERÊNCIA: número da Meta não conferido. */
export const PURGE_AFTER_DAYS = 14;
/** Itens por lote; INFERÊNCIA. */
export const PURGE_BATCH = 1000;
/** Lotes por chamada; INFERÊNCIA. */
export const PURGE_MAX_BATCHES = 50;

const DAY_MS = 24 * 3600_000;

export interface PurgeResult {
  apagados: number;
  lotes: number;
  parouNoTeto: boolean;
}

export interface PurgeOptions {
  agora?: Date;
  dias?: number;
  lote?: number;
  maxLotes?: number;
  db?: Pick<typeof prisma, "$executeRaw">;
}

/** Só sai item criado antes deste instante (14 dias exatos ficam). */
export function purgeCutoff(agora: Date, dias = PURGE_AFTER_DAYS): Date {
  if (!Number.isFinite(dias) || dias < PURGE_AFTER_DAYS) {
    throw new Error(`dias da purga não pode ser menor que ${PURGE_AFTER_DAYS}`);
  }
  return new Date(agora.getTime() - dias * DAY_MS);
}

export async function purgeInboundItems(opts: PurgeOptions = {}): Promise<PurgeResult> {
  const db = opts.db ?? prisma;
  const lote = opts.lote ?? PURGE_BATCH;
  const maxLotes = opts.maxLotes ?? PURGE_MAX_BATCHES;
  if (!Number.isInteger(lote) || lote < 1 || !Number.isInteger(maxLotes) || maxLotes < 1) {
    throw new Error("lote e maxLotes precisam ser inteiros positivos");
  }
  const corte = purgeCutoff(opts.agora ?? new Date(), opts.dias);
  const out: PurgeResult = { apagados: 0, lotes: 0, parouNoTeto: false };

  while (!stopClaiming()) {
    if (out.lotes >= maxLotes) {
      out.parouNoTeto = true;
      break;
    }
    // MATERIALIZED impede que o plano reexecute o LIMIT para cada linha do DELETE.
    // SKIP LOCKED deixa passar o que o ciclo está usando.
    const n = await db.$executeRaw`
      WITH lote AS MATERIALIZED (
        SELECT id FROM inbound_items
        WHERE state IN ('feito', 'ignorado') AND created_at < ${corte}
        ORDER BY id LIMIT ${lote} FOR UPDATE SKIP LOCKED)
      DELETE FROM inbound_items WHERE id IN (SELECT id FROM lote)`;
    if (n === 0) break;
    out.lotes++;
    out.apagados += n;
    if (n < lote) break;
  }

  if (out.lotes > 0) logger.info({ apagados: out.apagados, lotes: out.lotes, parouNoTeto: out.parouNoTeto }, "Entrada: purga de itens");
  return out;
}
