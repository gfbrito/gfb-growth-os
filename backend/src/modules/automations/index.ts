/**
 * Porta única do módulo de automações (L901 rodada 4 (c)). Quem está fora do módulo importa daqui.
 * Pendência: a webhook do Instagram ainda importa automations/match.js direto.
 */
import { genId } from "../../services/db.js";
import type { Evento } from "./engine.js";
import { modoValido, type ModoExecucao } from "./efeito.js";
import { gravarEvento, type EstadoGravado, type Sql } from "./executor.js";

export { runAutomationsOnce, type Contagens, type ResultadoCiclo } from "./executor.js";

export interface EntradaGatilho {
  clientId: string;
  organizationId: string;
  flowId: string;
  channelAccountId: string;
  channelContactId: string;
  evento: Evento;
  /** Única por fluxo: o mesmo item reprocessado não cria outra execução. */
  triggerKey: string;
  agora: Date;
  /** Só rebaixa o modo do fluxo (`real` em fluxo em_teste continua `sem_envio`). */
  modo?: ModoExecucao;
}

/**
 * Cria a execução na versão atual do fluxo `no_ar` (modo `real`) ou `em_teste` (modo `sem_envio`),
 * lido no mesmo INSERT. Rascunho, pausado, fluxo de outro cliente, `trigger_key`
 * repetida ou execução já aberta para o contato: não cria. Quem chama marca o item como feito
 * na mesma transação `tx` (L901 rodada 4 (a)).
 */
export async function emitTrigger(tx: Sql, g: EntradaGatilho): Promise<{ criada: boolean; runId?: string }> {
  const pedido = g.modo ?? "real";
  if (!modoValido(pedido)) throw new Error("modo de execução desconhecido");
  const estado: EstadoGravado = { evento: gravarEvento(g.evento) };
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO automation_runs (id, client_id, organization_id, flow_id, flow_version_id, channel_account_id,
      channel_contact_id, trigger_key, status, state, mode, next_run_at, created_at, updated_at)
    SELECT ${genId("arun")}, f.client_id, f.organization_id, f.id, f.current_version_id, ${g.channelAccountId},
      ${g.channelContactId}, ${g.triggerKey}, 'nova', ${JSON.stringify(estado)}::jsonb,
      CASE WHEN ${pedido} = 'simulacao' THEN 'simulacao'
        WHEN f.status = 'em_teste' OR ${pedido} = 'sem_envio' THEN 'sem_envio' ELSE 'real' END,
      ${g.agora}, ${g.agora}, ${g.agora}
    FROM automation_flows f
    WHERE f.id = ${g.flowId} AND f.client_id = ${g.clientId} AND f.organization_id = ${g.organizationId}
      AND EXISTS (SELECT 1 FROM channel_accounts a WHERE a.id = ${g.channelAccountId} AND a.scope <> 'MASTER')
      AND f.status IN ('no_ar', 'em_teste') AND f.current_version_id IS NOT NULL
      AND (f.channel_account_id IS NULL OR f.channel_account_id = ${g.channelAccountId})
    ON CONFLICT DO NOTHING
    RETURNING id`;
  return rows[0] ? { criada: true, runId: rows[0].id } : { criada: false };
}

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
): Promise<boolean> {
  const [p] = await tx.$queryRaw<Array<{ run_id: string }>>`
    UPDATE automation_run_steps SET state = ${outcome}, outcome = ${outcome}, done_at = ${agora}, updated_at = ${agora}
    WHERE idempotency_key = ${idempotencyKey} AND state IN ('pendente', 'aguardando')
    RETURNING run_id`;
  if (!p) return false;
  if (outcome === "feito") {
    await tx.$executeRaw`
      UPDATE automation_runs SET status = 'esperando', next_run_at = ${agora}, reason = NULL, updated_at = ${agora}
      WHERE id = ${p.run_id} AND status = 'aguardando'`;
  } else {
    const razao = motivo && motivo.trim() ? motivo.trim().slice(0, 200) : "envio falhou";
    await tx.$executeRaw`
      UPDATE automation_runs SET status = 'parada', reason = ${razao}, next_run_at = NULL, finished_at = ${agora}, updated_at = ${agora}
      WHERE id = ${p.run_id} AND status = 'aguardando'`;
  }
  return true;
}
