/**
 * FIX-travas-descadastro (B1, rev2): vínculo da conversa com o lead (`chat_conversations.lead_id`) sob a trava dos leads.
 *
 * O opt-out manual do CRM (crm/optoutLead.ts) trava o cliente FOR KEY SHARE, o lead FOR NO KEY UPDATE e só então lê as
 * conversas do lead para saber quais contatos travar. Para essa leitura ficar estável até o commit do CRM, todo caminho
 * que cria ou troca o vínculo pega o cliente FOR KEY SHARE e os leads envolvidos (o novo e o antigo, em ordem de id)
 * FOR SHARE antes de gravar a conversa:
 * - FOR SHARE conflita com o FOR NO KEY UPDATE do CRM: o vínculo espera o CRM terminar (ou o CRM espera o vínculo);
 * - FOR SHARE é compatível com o FOR KEY SHARE do portão da 6.8/1 (que relê o lead da conversa e responde CONFLITO);
 * - a ordem cliente, lead, conversa é a mesma do portão e da exclusão LGPD (eraseSubject: cliente, lead FOR UPDATE,
 *   conversas). Com o cursor da 3.2 ligado, a trava compartilhada dele vem antes de tudo (regra do chatCursor).
 * Mudar o telefone de uma conversa já ligada também muda o contato do lead: trava o lead atual.
 */
import type { Prisma } from "@prisma/client";
import { chatCursorEnabled, tocarConversas, travarEscrita } from "../inbox/chatCursor.js";

type Tx = Prisma.TransactionClient;
type Db = { $transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> };

/** Cliente FOR KEY SHARE e os leads (sem repetição, em ordem de id) FOR SHARE. */
export async function travarLeadsDoVinculo(tx: Tx, clientId: string, leadIds: Array<string | null | undefined>): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM clients WHERE id = ${clientId} FOR KEY SHARE`;
  const ids = [...new Set(leadIds.filter((x): x is string => !!x))].sort();
  if (ids.length) await tx.$executeRaw`SELECT id FROM leads WHERE id = ANY(${ids}::text[]) AND client_id = ${clientId} ORDER BY id FOR SHARE`;
}

export class VinculoMudou extends Error {
  override name = "VinculoMudou";
}

/**
 * Atualiza a conversa (vínculo com lead e/ou telefone) com a trava dos leads. Lê o lead atual sem trava, trava os leads
 * e confere de novo com a linha da conversa travada; se o vínculo mudou no meio, refaz (até 3 vezes).
 * `soSeSemLead`: só grava o lead se a conversa ainda não tem (abertura de conversa).
 */
export async function atualizarConversaComVinculo(
  db: Db,
  a: { clientId: string; conversationId: string; patch: { leadId?: string | null; phone?: string; contactKey?: string }; soSeSemLead?: boolean },
) {
  for (let tentativa = 1; ; tentativa++) {
    try {
      return await db.$transaction(async (tx) => {
        if (chatCursorEnabled()) await travarEscrita(tx, a.clientId);
        const [antes] = await tx.$queryRaw<Array<{ lead_id: string | null }>>`
          SELECT lead_id FROM chat_conversations WHERE id = ${a.conversationId} AND client_id = ${a.clientId}`;
        if (!antes) return null;
        await travarLeadsDoVinculo(tx, a.clientId, [antes.lead_id, a.patch.leadId]);
        const [agora] = await tx.$queryRaw<Array<{ lead_id: string | null }>>`
          SELECT lead_id FROM chat_conversations WHERE id = ${a.conversationId} FOR NO KEY UPDATE`;
        if (!agora) return null;
        if (agora.lead_id !== antes.lead_id) throw new VinculoMudou("o vínculo da conversa mudou durante a gravação");
        const data = { ...a.patch };
        if (a.soSeSemLead && agora.lead_id) delete data.leadId;
        const r = await tx.chatConversation.update({ where: { id: a.conversationId }, data, omit: { messages: true } });
        if (chatCursorEnabled()) await tocarConversas(tx, a.clientId, [r.id]);
        return r;
      });
    } catch (e) {
      if (e instanceof VinculoMudou && tentativa < 3) continue;
      throw e;
    }
  }
}

/** Cria a conversa já ligada a um lead, com a trava do lead (cliente, lead, conversa). */
export async function criarConversaComVinculo<T>(db: Db, clientId: string, leadId: string | null, criar: (tx: Tx) => Promise<T & { id: string }>) {
  return db.$transaction(async (tx) => {
    if (chatCursorEnabled()) await travarEscrita(tx, clientId);
    await travarLeadsDoVinculo(tx, clientId, [leadId]);
    const r = await criar(tx);
    if (chatCursorEnabled()) await tocarConversas(tx, clientId, [r.id]);
    return r;
  });
}
