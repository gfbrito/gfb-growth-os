/**
 * 2.1c (absorve a 2.4): marcos do tempo de resposta e reabertura da conversa, chamados dentro da transação
 * de quem grava a mensagem. Sem import de services/db nem config/env (recebe a transação).
 *
 * - first_inbound_at: primeira mensagem recebida com origem INBOUND (ciclo de entrada da 1.9), pela hora do
 *   provedor. LEAST: entrada atrasada mais antiga puxa o marco para trás.
 * - first_response_at: primeira resposta humana (PANEL ou PHONE) depois da primeira entrada; grava uma vez.
 * - Reabertura: a situação nova sai de situacaoAoReceber; quem chama avança o cursor e publica conversation.updated.
 * - D18 PROVISÓRIA: HISTORY ou origem desconhecida não gravam marco. Nada aqui reescreve o histórico: conversa
 *   antiga só ganha marco quando entrar mensagem nova com a chave ligada.
 * Chave CONVERSATION_SITUATION_ENABLED desligada: não faz nada.
 */
import type { Prisma } from "@prisma/client";
import { contaComoEntrada, contaComoResposta, conversationSituationEnabled, situacaoAoReceber } from "./situacaoRegras.js";

type Exec = Pick<Prisma.TransactionClient, "$executeRaw">;
type ExecQuery = Pick<Prisma.TransactionClient, "$executeRaw" | "$queryRaw">;

/**
 * Mensagem recebida: marca a primeira entrada e reabre a conversa sem situação ou resolvida (situacaoAoReceber).
 * Devolve a situação nova quando ela mudou (quem chama avança o cursor e avisa a tela), senão null.
 */
export async function marcarEntradaResposta(db: ExecQuery, conversationId: string, origin: string | null, at: Date): Promise<string | null> {
  if (!conversationSituationEnabled() || !contaComoEntrada(origin)) return null;
  const [atual] = await db.$queryRaw<Array<{ situation: string | null }>>`
    SELECT situation FROM chat_conversations WHERE id = ${conversationId} FOR UPDATE`;
  if (!atual) return null;
  const nova = situacaoAoReceber(atual.situation);
  await db.$executeRaw`
    UPDATE chat_conversations
    SET first_inbound_at = LEAST(COALESCE(first_inbound_at, ${at}), ${at}), situation = ${nova}
    WHERE id = ${conversationId}`;
  return nova !== atual.situation ? nova : null;
}

/** Resposta humana: grava first_response_at só se já houve entrada antes dela e ainda não há resposta. */
export async function marcarRespostaHumana(db: Exec, conversationId: string, origin: string | null, at: Date): Promise<void> {
  if (!conversationSituationEnabled() || !contaComoResposta(origin)) return;
  await db.$executeRaw`
    UPDATE chat_conversations SET first_response_at = ${at}
    WHERE id = ${conversationId} AND first_response_at IS NULL
      AND first_inbound_at IS NOT NULL AND first_inbound_at <= ${at}`;
}
