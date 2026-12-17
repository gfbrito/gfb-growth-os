/**
 * 1.10b-2: o descadastro cancela o que ainda não saiu para o contato (atrás de WHATSAPP_OPTOUT_DIRECT_ENABLED;
 * quem chama confere a chave). Roda na transação de quem grava a supressão. Idempotente: só mexe em linha
 * aberta, e repetir não acha mais nada.
 *
 * - Fila (whatsapp_outbox): linhas PENDING ou RETRY de envio em massa e automação (LAUNCH_MESSAGE,
 *   CRM_BROADCAST, AUTOMATION) para o contato (CONTACT, por todas as variantes do telefone) viram SKIPPED com
 *   o mesmo motivo que o portão daria ("não enviado: contato pediu para não receber (opt-out)").
 *   A fila não tem QUEUED: RETRY é a linha que espera nova tentativa.
 * - Ficam na fila (plano, 1.10b e IG.2: só "linhas abertas" de marketing e passos de automação): resposta
 *   da caixa (CHAT, LAUNCH_INBOX), modelo de utilidade (UTILITY_TEMPLATE), aviso de lead (LEAD_NOTIFY, TEAM)
 *   e as respostas do próprio descadastro (OPTOUT_ASK, OPTOUT_DONE). O portão continua recusando toda linha
 *   CONTACT de contato descadastrado (menos a OPTOUT_DONE), com volta à origem pelo executor; a OPTOUT_DONE
 *   precisa ficar para confirmar o descadastro.
 * - Linha SENDING não é desfeita (D22: já foi ao provedor).
 * - Motor (automation_runs e passos): execuções abertas do contato (channel_contacts do WhatsApp, external_id
 *   = contactKey) viram 'cancelada' com motivo "descadastro", e os passos abertos 'cancelado'. É o mesmo
 *   cancelamento do IG.4a-c (automations/cancel.ts), aqui por cliente ou organização, não por conta.
 * Escopo: 'client' só no cliente; 'organization' (número mestre, D28) em todos os clientes da organização.
 * Sem log de telefone; quem chama loga só ids e contagens.
 */
import { phoneVariants } from "../../utils/phone.js";

export const FONTES_CANCELADAS = ["LAUNCH_MESSAGE", "CRM_BROADCAST", "AUTOMATION"] as const;
/** Igual a notSentText(NOT_SENT_WHY.OPT_OUT) do portão (sendGate.ts; conferido no teste, sem importar o banco aqui). */
export const MOTIVO_FILA_DESCADASTRO = "não enviado: contato pediu para não receber (opt-out)";
export const MOTIVO_MOTOR_DESCADASTRO = "descadastro";

type Sql = {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
};

export interface AlvoFila {
  escopo: "client" | "organization";
  /** obrigatório no escopo client */
  clientId: string | null;
  organizationId: string;
  /** telefone como veio (com ou sem DDI); as variantes cobrem com e sem 55 e com e sem o 9 */
  telefone: string;
  /** contactKey do contato (external_id do motor no WhatsApp) */
  chave: string;
}

export interface FilaCancelada {
  fila: number;
  execucoes: number;
  passos: number;
}

export async function cancelarFilaDoContato(tx: Sql, alvo: AlvoFila, agora: Date): Promise<FilaCancelada> {
  if ((alvo.escopo === "client") !== Boolean(alvo.clientId)) throw new Error("escopo do cancelamento não bate com o cliente");
  const fones = phoneVariants(alvo.telefone);
  if (!fones.length || !alvo.chave) return { fila: 0, execucoes: 0, passos: 0 };
  const chaves = [...new Set([alvo.chave, ...fones, ...phoneVariants(alvo.chave)])];
  fones.push(...phoneVariants(alvo.chave).filter((v) => !fones.includes(v)));
  const cliente = alvo.escopo === "client" ? alvo.clientId : null;
  const org = alvo.organizationId;
  const fontes = [...FONTES_CANCELADAS];

  // 1. Motor primeiro: a execução cancelada não grava passo novo na fila.
  const [m] = await tx.$queryRaw<Array<{ execucoes: number; passos: number }>>`
    WITH runs AS (
      UPDATE automation_runs r
      SET status = 'cancelada', reason = ${MOTIVO_MOTOR_DESCADASTRO}, next_run_at = NULL,
        finished_at = COALESCE(r.finished_at, ${agora}), updated_at = ${agora}
      FROM channel_contacts c
      WHERE c.channel = 'whatsapp' AND c.external_id = ANY(${chaves})
        AND c.organization_id = ${org} AND (${cliente}::text IS NULL OR c.client_id = ${cliente})
        AND r.channel_contact_id = c.id AND r.channel_account_id = c.channel_account_id AND r.client_id = c.client_id
        AND r.status IN ('nova', 'esperando', 'aguardando')
      RETURNING r.id
    ), passos AS (
      UPDATE automation_run_steps s
      SET state = 'cancelado', updated_at = ${agora}
      FROM runs
      WHERE s.run_id = runs.id AND s.state IN ('pendente', 'aguardando')
      RETURNING s.id
    )
    SELECT (SELECT count(*) FROM runs)::int AS execucoes, (SELECT count(*) FROM passos)::int AS passos`;

  // 2. Fila: massa e automação ainda não enviadas.
  const linhas = await tx.$queryRaw<Array<{ id: string }>>`
    UPDATE whatsapp_outbox o
    SET status = 'SKIPPED', status_reason = ${MOTIVO_FILA_DESCADASTRO}
    WHERE o.source_type = ANY(${fontes}) AND o.recipient_kind = 'CONTACT' AND o.status IN ('PENDING', 'RETRY')
      AND o.recipient = ANY(${fones})
      AND o.client_id IN (
        SELECT cl.id FROM clients cl
        WHERE cl.organization_id = ${org} AND (${cliente}::text IS NULL OR cl.id = ${cliente}))
    RETURNING o.id`;
  return { fila: linhas.length, execucoes: m?.execucoes ?? 0, passos: m?.passos ?? 0 };
}
