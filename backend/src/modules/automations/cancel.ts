/**
 * Cancela execuções abertas na transação de quem chama (IG.4a-c, L902). Sem Prisma e sem relógio:
 * recebe a transação e `agora`. O executor relê a linha travada e respeita `cancelada`.
 *
 * Alcance `contato` (IG.4a-c): só execuções e passos. Alcances `fluxo` e `conta` (IG.8/c, L387),
 * só com IG_SEND_LIMITS_ENABLED=1: também cancelam as linhas da fila do Instagram ainda não enviadas
 * (PENDING ou RETRY sem `ambiguous`). Nunca tocam linha SENDING, ambígua ou já final, nem a execução
 * que tem uma dessas aberta (ela termina pela conclusão da fila). Repetir não muda nada (idempotente).
 */
import { devolverVagasFluxo } from "./tetoDiario.js";

export interface CancelTx {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
}

export type CancelScope =
  | { tipo: "contato"; channelAccountId: string; externalId: string }
  | { tipo: "fluxo"; clientId: string; flowId: string }
  | { tipo: "conta"; channelAccountId: string };

export interface CancelCount {
  execucoes: number;
  passos: number;
  /** Linhas da fila do Instagram canceladas (só alcance fluxo e conta). */
  fila?: number;
}

/** IG.8/c: chave dos limites do Instagram (alcances fluxo e conta, parada por falha, teto do app). */
export const limitesIgLigados = (): boolean => process.env.IG_SEND_LIMITS_ENABLED === "1";

export async function cancelOpenFor(tx: CancelTx, alcance: CancelScope, motivo: string, agora: Date): Promise<CancelCount> {
  if ((alcance?.tipo === "fluxo" || alcance?.tipo === "conta") && limitesIgLigados()) return cancelarAmplo(tx, alcance, motivo, agora);
  if (alcance?.tipo !== "contato") throw new Error("cancelOpenFor: só o alcance contato existe por enquanto");
  if (!alcance.channelAccountId || !alcance.externalId) throw new Error("cancelOpenFor: conta e contato são obrigatórios");
  const [r] = await tx.$queryRaw<Array<{ execucoes: number; passos: number; canceladas: string[] }>>`
    WITH runs AS (
      UPDATE automation_runs r
      SET status = 'cancelada', reason = ${motivo}, finished_at = ${agora}, updated_at = ${agora}
      FROM channel_contacts c
      WHERE c.channel_account_id = ${alcance.channelAccountId} AND c.external_id = ${alcance.externalId}
        AND r.channel_contact_id = c.id AND r.channel_account_id = c.channel_account_id
        AND r.status IN ('nova', 'esperando', 'aguardando')
      RETURNING r.id
    ), passos AS (
      UPDATE automation_run_steps s
      SET state = 'cancelado', updated_at = ${agora}
      FROM runs
      WHERE s.run_id = runs.id AND s.state IN ('pendente', 'aguardando')
      RETURNING s.id, s.idempotency_key
    ), fila_wa AS (
      -- 4.4: envio do WhatsApp que ainda não saiu não sai mais (linha em envio já foi para o provedor).
      UPDATE whatsapp_outbox o SET status = 'CANCELED', status_reason = ${motivo}
      FROM passos WHERE o.source_type = 'AUTOMATION' AND o.source_id = passos.idempotency_key AND o.status IN ('PENDING', 'RETRY')
      RETURNING o.id, o.source_id
    )
    SELECT (SELECT count(*) FROM runs)::int AS execucoes, (SELECT count(*) FROM passos)::int AS passos,
      (SELECT count(*) FROM fila_wa)::int AS fila, (SELECT coalesce(array_agg(source_id), '{}') FROM fila_wa) AS canceladas`;
  // 4.8 (chave ligada): envio do WhatsApp cancelado antes de sair devolve a vaga do dia do fluxo.
  await devolverVagasFluxo(tx, r?.canceladas ?? [], agora);
  return { execucoes: r?.execucoes ?? 0, passos: r?.passos ?? 0 };
}

/**
 * Três instruções, nesta ordem, cada uma com o retrato novo do READ COMMITTED:
 * 1. trava as execuções abertas do alcance (espera o passo do executor em andamento terminar e gravar a fila);
 * 2. cancela as linhas da fila ainda não enviadas, agora visíveis;
 * 3. cancela execuções e passos abertos, menos as que ainda têm linha em envio ou ambígua.
 * Execução criada depois da trava (corrida com o gatilho) é barrada na saída pela fila (fluxo fora do ar).
 */
async function cancelarAmplo(
  tx: CancelTx,
  alcance: Extract<CancelScope, { tipo: "fluxo" | "conta" }>,
  motivo: string,
  agora: Date,
): Promise<CancelCount> {
  const fluxo = alcance.tipo === "fluxo" ? alcance.flowId : null;
  const cliente = alcance.tipo === "fluxo" ? alcance.clientId : null;
  const conta = alcance.tipo === "conta" ? alcance.channelAccountId : null;
  if (alcance.tipo === "fluxo" && (!fluxo || !cliente)) throw new Error("cancelOpenFor: fluxo e cliente são obrigatórios");
  if (alcance.tipo === "conta" && !conta) throw new Error("cancelOpenFor: conta é obrigatória");

  await tx.$queryRaw`
    SELECT r.id FROM automation_runs r
    WHERE r.status IN ('nova', 'esperando', 'aguardando')
      AND ((${fluxo}::text IS NOT NULL AND r.flow_id = ${fluxo} AND r.client_id = ${cliente})
        OR (${conta}::text IS NOT NULL AND r.channel_account_id = ${conta}))
    ORDER BY r.id
    FOR UPDATE OF r`;

  const fila = await tx.$queryRaw<Array<{ id: string }>>`
    UPDATE instagram_outbox o
    SET status = 'CANCELED', last_error = ${motivo}, locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
    FROM automation_run_steps s, automation_runs r
    WHERE o.source_type = 'AUTOMATION' AND o.source_id = s.idempotency_key AND r.id = s.run_id
      AND s.client_id = r.client_id AND o.client_id = r.client_id
      AND o.status IN ('PENDING', 'RETRY') AND o.ambiguous = false
      AND ((${fluxo}::text IS NOT NULL AND r.flow_id = ${fluxo} AND r.client_id = ${cliente})
        OR (${conta}::text IS NOT NULL AND o.channel_account_id = ${conta} AND r.channel_account_id = o.channel_account_id))
    RETURNING o.id`;

  const [r] = await tx.$queryRaw<Array<{ execucoes: number; passos: number }>>`
    WITH runs AS (
      UPDATE automation_runs r
      SET status = 'cancelada', reason = ${motivo}, finished_at = ${agora}, updated_at = ${agora}
      WHERE r.status IN ('nova', 'esperando', 'aguardando')
        AND ((${fluxo}::text IS NOT NULL AND r.flow_id = ${fluxo} AND r.client_id = ${cliente})
          OR (${conta}::text IS NOT NULL AND r.channel_account_id = ${conta}))
        AND NOT EXISTS (
          SELECT 1 FROM automation_run_steps s
          JOIN instagram_outbox o ON o.source_id = s.idempotency_key AND o.source_type = 'AUTOMATION' AND o.client_id = r.client_id
          WHERE s.run_id = r.id AND s.client_id = r.client_id AND s.state IN ('pendente', 'aguardando')
            AND o.status IN ('PENDING', 'SENDING', 'RETRY'))
      RETURNING r.id
    ), passos AS (
      UPDATE automation_run_steps s
      SET state = 'cancelado', updated_at = ${agora}
      FROM runs
      WHERE s.run_id = runs.id AND s.state IN ('pendente', 'aguardando')
      RETURNING s.id
    )
    SELECT (SELECT count(*) FROM runs)::int AS execucoes, (SELECT count(*) FROM passos)::int AS passos`;
  return { execucoes: r?.execucoes ?? 0, passos: r?.passos ?? 0, fila: fila.length };
}
