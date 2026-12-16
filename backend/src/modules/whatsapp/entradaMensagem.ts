/**
 * 1.9/1: processador de itens do WhatsApp para o ciclo de entrada (1.6).
 *
 * Item `message` de chip CLIENT: acha ou cria a conversa pela chave (cliente, número, contato) da 1.7-c,
 * grava a mensagem em chat_messages (direction IN, origin INBOUND, provider_message_id, message_at,
 * number_id, client_id) sem duplicar, anda lastInboundAt (marcarEntrada) e, com INBOX_SSE_ENABLED=1,
 * publica "message.new" no barramento da caixa de entrada.
 *
 * Idempotência por (number_id, provider_message_id) sem índice único: trava consultiva da transação
 * sobre a chave e releitura dentro da conversa (índice conversation_id). O ciclo já não repete o mesmo
 * item (inbound_items_dedupe_uniq); a trava cobre o reprocesso depois de queda e dois ciclos em corrida.
 *
 * DECISAO PROVISÓRIA D17 (conservadora): nada de conteúdo do contato é gravado. O texto fica vazio,
 * o nome do contato não é lido (contact_name "Contato") e o corpo do evento não é aberto; só
 * metadados (ids, hora do provedor, telefone como chave da conversa). Gravar o texto espera a D17
 * respondida e a 1.22 publicada. Com isso `kind` fica nulo (o tipo só se sabe lendo o corpo).
 *
 * Mestre (V3.11d) e item sem contato (grupo, lista de transmissão) são ignorados com motivo.
 * Eco `fromMe` (1.9/2), Receipt/status (1.9/3) e pedido de descadastro (1.10b) ficam ignorados com
 * last_error 'adiado:echo' | 'adiado:status' | 'adiado:optout', para essas tarefas devolverem o item a
 * 'recebido' dentro da janela de 14 dias. O pedido de descadastro nunca vira 'feito' aqui.
 * O motivo de todo item ignorado vai para last_error. Log só com ids e motivo; texto, telefone e nome nunca.
 *
 * Relógio do provedor: provider_at no futuro é limitado a agora + 5 min antes de message_at e de marcarEntrada.
 *
 * Nada é registrado no boot: registrarEntradaWhatsapp() só registra com WHATSAPP_INBOUND_CYCLE_ENABLED=1
 * e sem trava (channels/whatsappInbound.cycle.ts: TRATAMENTOS_PRONTOS); ninguém a chama por padrão.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { contactKey } from "../../utils/phone.js";
import { registerInboundHandler, type InboundHandler, type InboundItem, type InboundResult } from "../channels/inbound.cycle.js";
import { entradaWhatsappPodeRodar, TRATAMENTOS_PRONTOS, type TratamentoEntrada } from "../channels/whatsappInbound.cycle.js";
import { publish } from "../inbox/bus.js";
import { inboxSseEnabled } from "../inbox/sse.js";
import { acharOuCriarConversa, marcarEntrada } from "./chatIdentity.js";

export const entradaLigada = () => process.env.WHATSAPP_INBOUND_CYCLE_ENABLED === "1";

export type MotivoIgnorado =
  | "tipo_nao_tratado"
  | "item_sumiu"
  | "mestre"
  | "sem_dono"
  | "sem_contato"
  | "sem_id_provedor"
  | "conta_divergente"
  | "adiado:echo"
  | "adiado:status"
  | "adiado:optout";

/** Folga para relógio do provedor adiantado. */
export const FOLGA_RELOGIO_MS = 5 * 60_000;

/** min(hora do provedor, agora + 5 min): mensagem "do futuro" não empurra lastInboundAt nem a ordem. */
export function limitarRelogio(at: Date, agora: Date = new Date()): Date {
  const teto = agora.getTime() + FOLGA_RELOGIO_MS;
  return at.getTime() > teto ? new Date(teto) : at;
}

type Db = typeof prisma;

type Linha = {
  scope: string;
  kind: string;
  client_id: string | null;
  organization_id: string | null;
  channel_account_id: string | null;
  external_account_id: string;
  sender_external_id: string | null;
  dedupe_key: string;
  provider_at: Date | null;
  created_at: Date;
  optout_candidate: boolean;
};

const ID_PROVEDOR_RE = /^message:([A-Za-z0-9_.:-]{1,128})$/;

/** `message:<id>` vira o id do provedor; chave por hash (provedor sem id) não serve para idempotência. */
export function idDoProvedor(dedupeKey: string): string | null {
  return ID_PROVEDOR_RE.exec(dedupeKey)?.[1] ?? null;
}

function ignorar(itemId: string, motivo: MotivoIgnorado): InboundResult {
  logger.info({ itemId, motivo }, "Entrada WhatsApp: item ignorado");
  return "ignorado";
}

export interface ResultadoEntrada {
  resultado: InboundResult;
  motivo?: MotivoIgnorado;
  conversationId?: string;
  messageId?: string;
  gravou?: boolean;
}

/** Processa um item; devolve detalhes para teste. O processador do ciclo usa só `resultado`. */
export async function processarEntrada(item: Pick<InboundItem, "id">, db: Db = prisma): Promise<ResultadoEntrada> {
  if (!entradaLigada()) throw new Error("entrada de WhatsApp desligada");
  const ig = (motivo: MotivoIgnorado): ResultadoEntrada => ({ resultado: ignorar(item.id, motivo), motivo });

  // A linha é relida do banco: o item entregue ao processador não traz escopo, organização nem hora.
  const [it] = await db.$queryRaw<Linha[]>`
    SELECT scope, kind, client_id, organization_id, channel_account_id, external_account_id,
      sender_external_id, dedupe_key, provider_at, created_at, optout_candidate
    FROM inbound_items WHERE id = ${BigInt(item.id)} AND channel = 'whatsapp'`;
  if (!it) return ig("item_sumiu");
  if (it.scope === "MASTER") return ig("mestre");
  if (it.kind === "echo") return ig("adiado:echo");
  if (it.kind === "status") return ig("adiado:status");
  if (it.optout_candidate) return ig("adiado:optout");
  if (it.kind !== "message") return ig("tipo_nao_tratado");
  if (it.scope !== "CLIENT" || !it.client_id || !it.organization_id || !it.channel_account_id) return ig("sem_dono");
  if (!it.sender_external_id) return ig("sem_contato");
  const telefone = `+${it.sender_external_id}`;
  const chave = contactKey(telefone);
  if (!chave) return ig("sem_contato");
  const providerMessageId = idDoProvedor(it.dedupe_key);
  if (!providerMessageId) return ig("sem_id_provedor");

  // Isolamento: a conta do número ainda é do mesmo cliente, da mesma organização, e o cliente é da organização.
  const [conta] = await db.$queryRaw<Array<{ instance_key: string | null }>>`
    SELECT (SELECT i.instance_key FROM whatsapp_instances i
            WHERE i.channel_account_id = c.id AND i.organization_id = c.organization_id
              AND i.client_id = c.client_id
            ORDER BY i.instance_key LIMIT 1) AS instance_key
    FROM channel_accounts c JOIN clients cl ON cl.id = c.client_id
    WHERE c.id = ${it.channel_account_id} AND c.channel = 'whatsapp' AND c.scope = 'CLIENT'
      AND c.client_id = ${it.client_id} AND c.organization_id = ${it.organization_id}
      AND cl.organization_id = ${it.organization_id}`;
  if (!conta) return ig("conta_divergente");

  const clientId = it.client_id;
  const numberId = it.channel_account_id;
  const organizationId = it.organization_id;
  const quando = limitarRelogio(it.provider_at ?? it.created_at);

  const conv = await acharOuCriarConversa(db, { clientId, numberId, contactKey: chave }, {
    phone: telefone,
    contactName: "Contato",
    contactPhone: telefone,
    chipKey: conta.instance_key ?? it.external_account_id,
    stage: "Atendimento",
    lastMessage: "",
    lastMessageTime: "",
    tags: [],
    at: quando,
  });

  const gravada = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`chat_in:${numberId}:${providerMessageId}`}, 0))`;
    const [ja] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM chat_messages
      WHERE conversation_id = ${conv.id} AND number_id = ${numberId} AND provider_message_id = ${providerMessageId}
      LIMIT 1`;
    if (ja) return { id: ja.id, nova: false };
    const id = `msg_${randomUUID()}`;
    await tx.$executeRaw`
      INSERT INTO chat_messages
        (id, conversation_id, client_id, number_id, direction, kind, origin, message_at, provider_message_id,
         sender, text, status)
      VALUES (${id}, ${conv.id}, ${clientId}, ${numberId}, 'IN', NULL, 'INBOUND', ${quando}, ${providerMessageId},
         'CONTACT', '', 'RECEIVED')`;
    await tx.$executeRaw`UPDATE chat_conversations SET unread_count = unread_count + 1 WHERE id = ${conv.id}`;
    await marcarEntrada(tx, conv.id, quando);
    return { id, nova: true };
  });

  if (gravada.nova && inboxSseEnabled()) {
    publish({
      id: gravada.id,
      type: "message.new",
      organizationId,
      clientId,
      data: { conversationId: conv.id, messageId: gravada.id, numberId },
    });
  }
  return { resultado: "feito", conversationId: conv.id, messageId: gravada.id, gravou: gravada.nova };
}

/** Processador no formato do ciclo (1.6). */
export const processarItemWhatsapp: InboundHandler = async (item) => {
  const r = await processarEntrada(item);
  return r.resultado === "ignorado" && r.motivo ? { ignorado: r.motivo } : r.resultado;
};

/** Registra o processador só com a chave do ciclo ligada e sem trava. Ninguém chama isto no boot. */
export function registrarEntradaWhatsapp(
  register: typeof registerInboundHandler = registerInboundHandler,
  prontos: readonly TratamentoEntrada[] = TRATAMENTOS_PRONTOS,
): boolean {
  if (!entradaWhatsappPodeRodar(prontos)) return false;
  register("whatsapp", processarItemWhatsapp);
  return true;
}
