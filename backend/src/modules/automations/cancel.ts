/**
 * Cancela execuções abertas na transação de quem chama (IG.4a-c, L902). Só o alcance contato;
 * fluxo e conta são da IG.8. Sem Prisma e sem relógio: recebe a transação e `agora`.
 * O executor relê a linha travada e respeita `cancelada`.
 */

export interface CancelTx {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
}

export type CancelScope = { tipo: "contato"; channelAccountId: string; externalId: string };

export interface CancelCount {
  execucoes: number;
  passos: number;
}

export async function cancelOpenFor(tx: CancelTx, alcance: CancelScope, motivo: string, agora: Date): Promise<CancelCount> {
  if (alcance?.tipo !== "contato") throw new Error("cancelOpenFor: só o alcance contato existe por enquanto");
  if (!alcance.channelAccountId || !alcance.externalId) throw new Error("cancelOpenFor: conta e contato são obrigatórios");
  const [r] = await tx.$queryRaw<Array<{ execucoes: number; passos: number }>>`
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
      RETURNING o.id
    )
    SELECT (SELECT count(*) FROM runs)::int AS execucoes, (SELECT count(*) FROM passos)::int AS passos,
      (SELECT count(*) FROM fila_wa)::int AS fila`;
  return { execucoes: r?.execucoes ?? 0, passos: r?.passos ?? 0 };
}
