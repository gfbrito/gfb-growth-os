/**
 * 1.7-c e 1.8-c: identidade da conversa e colunas novas da mensagem.
 *
 * Tudo atrás de WHATSAPP_CHAT_IDENTITY_ENABLED=1 (D75). Desligada, quem chama não usa nada daqui
 * e o sistema grava exatamente as mesmas colunas de antes.
 *
 * Conversa: chave (client_id, number_id, contact_key), com number_id = channel_accounts.id do chip e
 * contact_key = utils/phone.contactKey. Índice único parcial chat_conversations_client_number_contact_key
 * (1.7-e2). Achar ou criar é seguro em corrida: INSERT ... ON CONFLICT DO NOTHING e releitura.
 * Antes de criar, adota a conversa antiga do mesmo contato e do mesmo chip (chip_key) ainda sem número
 * (plano L1106), uma linha por vez. A adoção não roda na mesma transação da criação (23505 só relê).
 *
 * Mensagem: direction IN | OUT, kind "text", origin (ORIGENS), client_id e number_id da conversa.
 * D18 provisória: origin nulo continua sendo "histórico ou indefinido"; o código novo nunca grava nulo.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient, Prisma } from "@prisma/client";
import { codigoPg } from "./chipConta.js";

export const chatIdentityEnabled = () => process.env.WHATSAPP_CHAT_IDENTITY_ENABLED === "1";

/** Id novo de conversa: não colide no mesmo milissegundo (o legado usa chat_<Date.now()>). */
export const novoIdConversa = () => `chat_${randomUUID()}`;

/**
 * Origem da mensagem. HISTORY = migrada sem data real (D18); PANEL = equipe pela tela; INBOUND = contato pelo provedor;
 * PHONE = equipe pelo celular do chip (eco fromMe sem envio da fila, 1.9/2).
 */
export const ORIGENS = ["HISTORY", "PANEL", "INBOUND", "PHONE"] as const;
export type OrigemMensagem = (typeof ORIGENS)[number];
export type DirecaoMensagem = "IN" | "OUT";

/** Colunas da 1.8 para uma mensagem nova. */
export function colunasMensagem(x: { direction: DirecaoMensagem; origin: OrigemMensagem; clientId: string; numberId: string | null; kind?: string }) {
  return { clientId: x.clientId, numberId: x.numberId, direction: x.direction, kind: x.kind ?? "text", origin: x.origin };
}

export interface ChaveConversa { clientId: string; numberId: string; contactKey: string }
export interface DadosConversa {
  phone: string;
  contactName: string;
  contactPhone: string;
  chipKey: string;
  leadId?: string | null;
  stage: string;
  lastMessage: string;
  lastMessageTime: string;
  tags: string[];
  at: Date;
}
export type ResultadoConversa = { id: string; criada: boolean; adotada: boolean };

type Raw = Pick<PrismaClient, "$queryRaw">;

async function achar(db: Raw, k: ChaveConversa): Promise<string | null> {
  const r = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM chat_conversations
    WHERE client_id = ${k.clientId} AND number_id = ${k.numberId} AND contact_key = ${k.contactKey}`;
  return r[0]?.id ?? null;
}

/**
 * Acha ou cria a conversa pela chave. Fora de transação de propósito: a adoção pode bater no índice
 * único (23505) quando outro processo criou a mesma chave, e aí só relê.
 */
export async function acharOuCriarConversa(db: Raw, k: ChaveConversa, d: DadosConversa): Promise<ResultadoConversa> {
  const ja = await achar(db, k);
  if (ja) return { id: ja, criada: false, adotada: false };

  // Adoção da conversa antiga do mesmo contato ainda sem número (uma linha; não é preenchimento em massa).
  try {
    const adotada = await db.$queryRaw<Array<{ id: string }>>`
      UPDATE chat_conversations SET number_id = ${k.numberId}
      WHERE id = (SELECT id FROM chat_conversations
                  WHERE client_id = ${k.clientId} AND contact_key = ${k.contactKey} AND number_id IS NULL
                    AND chip_key = ${d.chipKey}
                  ORDER BY id LIMIT 1 FOR UPDATE)
        AND number_id IS NULL
      RETURNING id`;
    if (adotada[0]) return { id: adotada[0].id, criada: false, adotada: true };
  } catch (e) {
    if (codigoPg(e) !== "23505") throw e;
  }

  const id = novoIdConversa();
  const criada = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO chat_conversations
      (id, client_id, lead_id, phone, contact_name, contact_phone, chip_key, stage,
       last_message, last_message_time, last_message_at, tags, number_id, contact_key)
    VALUES (${id}, ${k.clientId}, ${d.leadId ?? null}, ${d.phone}, ${d.contactName}, ${d.contactPhone}, ${d.chipKey}, ${d.stage},
       ${d.lastMessage}, ${d.lastMessageTime}, ${d.at}, ${d.tags}::text[], ${k.numberId}, ${k.contactKey})
    ON CONFLICT (client_id, number_id, contact_key) WHERE number_id IS NOT NULL AND contact_key IS NOT NULL
    DO NOTHING
    RETURNING id`;
  if (criada[0]) return { id: criada[0].id, criada: true, adotada: false };

  const outra = await achar(db, k);
  if (!outra) throw new Error("conversa sumiu entre o conflito e a releitura");
  return { id: outra, criada: false, adotada: false };
}

/** Mensagem que saiu (ou entrou na fila): lastMessageAt só anda para frente. */
export async function marcarSaida(db: Pick<Prisma.TransactionClient, "$executeRaw">, conversationId: string, at: Date): Promise<void> {
  await db.$executeRaw`
    UPDATE chat_conversations SET last_message_at = GREATEST(last_message_at, ${at}) WHERE id = ${conversationId}`;
}

/**
 * Mensagem que entrou: lastInboundAt é a hora do provedor (não a de chegada) e só anda para frente;
 * lastMessageAt acompanha. Para a porta de entrada da 1.9 (hoje nenhuma entrada grava conversa).
 */
export async function marcarEntrada(db: Pick<Prisma.TransactionClient, "$executeRaw">, conversationId: string, providerAt: Date): Promise<void> {
  await db.$executeRaw`
    UPDATE chat_conversations
    SET last_inbound_at = GREATEST(last_inbound_at, ${providerAt}),
        last_message_at = GREATEST(last_message_at, ${providerAt})
    WHERE id = ${conversationId}`;
}
