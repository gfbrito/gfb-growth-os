/** Volta do resultado de um passo aguardando (IG.6 e 4.4). Fora de index.ts para o executor usar sem ciclo de import. */
import type { Sql } from "./executor.js";
import { paradasOn } from "./parada.js";
import { devolverVagasFluxo } from "./tetoDiario.js";

/**
 * Resultado de um passo que ficou aguardando (ex.: envio da fila da IG.6). Só grava, sem rede
 * (L901 rodada 4 (b)). Chave desconhecida ou passo já final: devolve false.
 */
export async function reportStepOutcome(
  tx: Sql,
  idempotencyKey: string,
  outcome: "feito" | "falhou",
  agora: Date,
  motivo?: string,
  /** 4.4: cliente da linha da fila; com ele, chave de outro cliente não muda nada. */
  clientId?: string,
): Promise<boolean> {
  // 4.7 (chave ligada): trava a execução antes do passo, na mesma ordem da parada (execução, passo, fila).
  if (paradasOn()) {
    await tx.$queryRaw`
      SELECT r.id FROM automation_run_steps s JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
      WHERE s.idempotency_key = ${idempotencyKey} AND (${clientId ?? null}::text IS NULL OR s.client_id = ${clientId ?? null})
      FOR UPDATE OF r`;
  }
  const [p] = await tx.$queryRaw<Array<{ run_id: string }>>`
    UPDATE automation_run_steps SET state = ${outcome}, outcome = ${outcome}, done_at = ${agora}, updated_at = ${agora}
    WHERE idempotency_key = ${idempotencyKey} AND state IN ('pendente', 'aguardando')
      AND (${clientId ?? null}::text IS NULL OR client_id = ${clientId ?? null})
    RETURNING run_id`;
  if (!p) return false;
  if (outcome === "feito") {
    await tx.$executeRaw`
      UPDATE automation_runs SET status = 'esperando', next_run_at = ${agora}, reason = NULL, updated_at = ${agora}
      WHERE id = ${p.run_id} AND status = 'aguardando'`;
  } else {
    // 4.8 (chave ligada): envio que não saiu devolve a vaga do dia do fluxo (só passo que reservou).
    await devolverVagasFluxo(tx, [idempotencyKey], agora);
    const razao = motivo && motivo.trim() ? motivo.trim().slice(0, 200) : "envio falhou";
    await tx.$executeRaw`
      UPDATE automation_runs SET status = 'parada', reason = ${razao}, next_run_at = NULL, finished_at = ${agora}, updated_at = ${agora}
      WHERE id = ${p.run_id} AND status = 'aguardando'`;
  }
  return true;
}
