/**
 * 1.8a-status: Receipt da EvoGo/Evolution e status da Meta mudam a mensagem enviada para Entregue e Lida.
 *
 * Item de entrada kind 'status', chave `status:<id do provedor>:<estado>` (dedupeKey.ts; os três webhooks).
 * Plano 1.8: o status de entrega é separado do status da fila. Grava só delivery_status
 * (SENT | DELIVERED | READ | FAILED), delivered_at, read_at e delivery_error; `status` (fila) não muda.
 *
 * Regras (plano 1.8a):
 *  - Só avança: nulo < SENT < DELIVERED < READ. Status repetido ou mais velho não muda nada (item 'feito').
 *  - "Falhou" vale sempre (de qualquer estado), e FAILED não sai mais (nada volta dele).
 *  - A comparação é feita no próprio UPDATE (WHERE): dois status em corrida na mesma linha nunca voltam.
 *  - A mensagem é achada por (number_id, provider_message_id) do MESMO cliente (mensagem e conversa) que o
 *    item; o dono vem do banco (inbound_items, conferido com channel_accounts por quem chama).
 *  - Só mensagem de saída (OUT, ou legado sem direção e sender diferente de CONTACT). Recibo de mensagem
 *    recebida (ex.: lida no próprio celular) fica ignorado 'mensagem_de_entrada'.
 *  - Mensagem ainda desconhecida: se há envio de chat da fila em andamento para o mesmo contato pelo mesmo
 *    chip (SENDING/RETRY), ou já SENT com esse id (o executor ainda vai copiar o id para a mensagem), e o
 *    item tem menos de 5 min, lança StatusAguardandoMensagem e o ciclo tenta de novo. Senão fica ignorado
 *    'sem_mensagem' (ex.: status de envio de lançamento, que não tem mensagem de chat).
 *  - Estado que não é entrega/leitura/falha (read-self, retry, deleted...) fica ignorado 'estado_nao_tratado'.
 * Cursor da 3.2 (CHAT_CURSOR_ENABLED): mesmo caminho do executor, comCursor + tocarMensagens na mesma transação.
 * SSE: com INBOX_SSE_ENABLED=1 publica "message.status" só com ids, e só quando a linha mudou.
 * Log só com ids e motivo; texto e telefone nunca.
 */
import { prisma } from "../../services/db.js";
import { contactKey } from "../../utils/phone.js";
import { comCursor, tocarMensagens } from "../inbox/chatCursor.js";
import { publish } from "../inbox/bus.js";
import { inboxSseEnabled } from "../inbox/sse.js";
export * from "./statusEstado.js";
import { ORDEM, StatusAguardandoMensagem, estadoDeEntrega, lerChaveStatus, ESPERA_MENSAGEM_MS, type EstadoEntrega, type MotivoStatus } from "./statusEstado.js";

/** recipient da fila com ou sem DDI (ver mesmoContato em entradaMensagem.ts). */
function mesmoContato(recipient: string, chave: string): boolean {
  const d = recipient.replace(/\D/g, "");
  return contactKey(d) === chave || contactKey(`+${d}`) === chave;
}

type Db = typeof prisma;

export interface DadosStatus {
  clientId: string;
  organizationId: string;
  numberId: string;
  chipKey: string;
  dedupeKey: string;
  sender: string | null;
  quando: Date;
  /** Idade do item (agora - created_at). */
  idade: number;
  /** V3.13b: categoria e cobrança do status (só com WHATSAPP_PRICING_METER_ENABLED); nulo = nada a gravar. */
  preco?: { category: string | null; billable: boolean | null } | null;
}

export interface ResultadoStatus {
  motivo?: MotivoStatus | "sem_id_provedor";
  messageId?: string;
  status?: { estado: EstadoEntrega | null; mudou: boolean };
  /** V3.13b: o preço do status foi gravado agora na mensagem. */
  precoGravado?: boolean;
}

export async function processarStatus(db: Db, d: DadosStatus): Promise<ResultadoStatus> {
  const chave = lerChaveStatus(d.dedupeKey);
  if (!chave) return { motivo: "sem_id_provedor" };
  const estado = estadoDeEntrega(chave.estado);
  if (!estado) return { motivo: "estado_nao_tratado", status: { estado: null, mudou: false } };
  const pid = chave.providerMessageId;

  const [m] = await db.$queryRaw<Array<{ id: string; conversation_id: string; saida: boolean }>>`
    SELECT m.id, m.conversation_id,
      (m.direction = 'OUT' OR (m.direction IS NULL AND m.sender <> 'CONTACT')) AS saida
    FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
    WHERE m.number_id = ${d.numberId} AND m.provider_message_id = ${pid}
      AND m.client_id = ${d.clientId} AND c.client_id = ${d.clientId}
    ORDER BY m.id LIMIT 1`;

  if (!m) {
    if (d.idade < ESPERA_MENSAGEM_MS && (await filaEmAndamento(db, d, pid))) throw new StatusAguardandoMensagem();
    return { motivo: "sem_mensagem", status: { estado, mudou: false } };
  }
  if (!m.saida) return { motivo: "mensagem_de_entrada", messageId: m.id, status: { estado, mudou: false } };

  const precoGravado = d.preco ? await gravarPreco(db, d, m.id, d.preco) : false;

  const rank = estado === "FAILED" ? 0 : ORDEM[estado];
  const mudou = await comCursor(db, d.clientId, async (q) => {
    const linhas = await q.$queryRaw<Array<{ id: string }>>`
      UPDATE chat_messages SET
        delivery_status = ${estado},
        delivered_at = CASE WHEN ${estado} IN ('DELIVERED', 'READ') THEN COALESCE(delivered_at, ${d.quando}) ELSE delivered_at END,
        read_at = CASE WHEN ${estado} = 'READ' THEN COALESCE(read_at, ${d.quando}) ELSE read_at END,
        delivery_error = CASE WHEN ${estado} = 'FAILED' THEN 'provedor' ELSE delivery_error END
      WHERE id = ${m.id} AND delivery_status IS DISTINCT FROM 'FAILED'
        AND (${estado} = 'FAILED'
             OR (CASE delivery_status WHEN 'SENT' THEN 1 WHEN 'DELIVERED' THEN 2 WHEN 'READ' THEN 3 ELSE 0 END) < ${rank})
      RETURNING id`;
    return linhas.map((l) => l.id);
  }, (tx, ids) => tocarMensagens(tx, { ids }));

  if (mudou.length && inboxSseEnabled()) {
    publish({
      id: `${m.id}:${estado}`,
      type: "message.status",
      organizationId: d.organizationId,
      clientId: d.clientId,
      data: { conversationId: m.conversation_id, messageId: m.id, numberId: d.numberId },
    });
  }
  return { messageId: m.id, status: { estado, mudou: mudou.length > 0 }, ...(precoGravado ? { precoGravado } : {}) };
}

/**
 * V3.13b: grava categoria e cobrança juntas, do mesmo status, só onde as duas ainda são desconhecidas (o par do primeiro status com preço fica; repetição não troca),
 * independente de o estado de entrega avançar. Mesmo cliente da mensagem; não mexe em updated_at nem no cursor.
 */
async function gravarPreco(db: Db, d: DadosStatus, id: string, p: NonNullable<DadosStatus["preco"]>): Promise<boolean> {
  return gravarParDePreco(db, { clientId: d.clientId, numberId: d.numberId, messageId: id }, p);
}

/** O par (categoria, cobrável) vem sempre de um mesmo status: só grava se os dois ainda são desconhecidos. */
export async function gravarParDePreco(
  db: Pick<Db, "$queryRaw">,
  alvo: { clientId: string; numberId: string; messageId?: string; providerMessageId?: string },
  p: NonNullable<DadosStatus["preco"]>,
): Promise<boolean> {
  const linhas = await db.$queryRaw<Array<{ id: string }>>`
    UPDATE chat_messages SET pricing_category = ${p.category}, pricing_billable = ${p.billable}
    WHERE client_id = ${alvo.clientId} AND number_id = ${alvo.numberId}
      AND (${alvo.messageId ?? null}::text IS NULL OR id = ${alvo.messageId ?? null})
      AND (${alvo.providerMessageId ?? null}::text IS NULL OR provider_message_id = ${alvo.providerMessageId ?? null})
      AND (${alvo.messageId ?? null}::text IS NOT NULL OR ${alvo.providerMessageId ?? null}::text IS NOT NULL)
      AND (direction = 'OUT' OR (direction IS NULL AND sender <> 'CONTACT'))
      AND pricing_category IS NULL AND pricing_billable IS NULL
    RETURNING id`;
  return linhas.length > 0;
}

/**
 * Envio de chat da fila que ainda pode virar esta mensagem: em andamento para o mesmo contato pelo mesmo
 * chip, ou já SENT com este id (o executor copia o id para a mensagem logo depois).
 */
async function filaEmAndamento(db: Db, d: DadosStatus, pid: string): Promise<boolean> {
  const linhas = await db.$queryRaw<Array<{ recipient: string; mesmo_id: boolean }>>`
    SELECT recipient, (provider_message_id IS NOT DISTINCT FROM ${pid}) AS mesmo_id FROM whatsapp_outbox
    WHERE client_id = ${d.clientId} AND source_type IN ('CHAT', 'AI_REPLY') AND recipient_kind = 'CONTACT'
      AND (channel_account_id = ${d.numberId} OR instance_key = ${d.chipKey})
      AND (status IN ('SENDING', 'RETRY') OR (status = 'SENT' AND provider_message_id = ${pid}))`;
  if (linhas.some((l) => l.mesmo_id)) return true;
  const chave = d.sender ? contactKey(`+${d.sender}`) : null;
  return !!chave && linhas.some((l) => mesmoContato(l.recipient, chave));
}
