/**
 * FIX-travas-descadastro: opt-out manual do WhatsApp no CRM (leads.whatsapp_opt_out) com a mesma trava consultiva
 * do contato que SAIR, SIM, ENTRAR, botão da Meta, varredor e o envio da IA (6.8/1, conferirEnvioSobTrava) usam.
 * O portão da IA lê o opt-out do lead depois da trava do contato; sem ela, marcar ou desmarcar o opt-out no meio de um
 * envio não era visto nem esperado (o lead só fica em FOR KEY SHARE no envio, que não segura um UPDATE comum).
 *
 * Quais contatos (B1 da revisão): o portão bloqueia a conversa pelo opt-out do lead da conversa (`lead_id`) OU de
 * qualquer lead do cliente com o telefone da conversa, e trava o contato pelo telefone da conversa. Então o CRM trava:
 * - o telefone de cada conversa do cliente ligada a este lead (mesmo que divirja do telefone do lead, ou que o lead
 *   tenha ficado sem telefone);
 * - o telefone de cada conversa do cliente que o portão liga a este lead pelo telefone (o mesmo predicado do portão,
 *   aplicado ao telefone atual e ao novo do lead);
 * - o telefone atual e o novo do lead (para as demais rotas de descadastro, que partem do telefone do contato).
 * O telefone da conversa é normalizado como no portão (`telefoneDa`: só dígitos de `phone` ou, vazio, `contact_phone`,
 * depois `contactKey`). O do lead entra pelos dois jeitos (E.164 cru e só dígitos). Tudo sem repetição e em ordem fixa.
 *
 * Ordem (B2): cliente FOR KEY SHARE, lead FOR NO KEY UPDATE, contatos, UPDATE. Com o offboarding em curso (cliente
 * FOR UPDATE), o CRM espera no cliente sem segurar o lead nem contato.
 *
 * Sem APP_ENCRYPTION_KEY (B3): mudança de opt-out ou de telefone é recusada (ChaveDescadastroAusente) e a transação
 * desfeita, como o portão, que falha fechado sem o hash. Os demais campos seguem.
 */
import type { Prisma } from "@prisma/client";
import { contactHash, suppressionKey } from "../channels/suppressions.js";
import { travar } from "../whatsapp/travaContato.js";
import { contactKey, phoneVariants } from "../../utils/phone.js";

type Tx = Prisma.TransactionClient;
type Db = { $transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> };

export class ChaveDescadastroAusente extends Error {
  override name = "ChaveDescadastroAusente";
  constructor() {
    super("Chave de proteção não configurada: não é possível mudar o descadastro ou o telefone do contato agora.");
  }
}

/** O UPDATE mexe no descadastro (opt-out ou telefone)? */
export function mexeNoDescadastro(data: Prisma.LeadUpdateInput): boolean {
  return data.whatsappOptOut !== undefined || data.phone !== undefined;
}

/** Contato do telefone da conversa, igual ao portão (whatsappPortao.store telefoneDa + contactKey). */
export function chaveDaConversa(phone: string | null, contactPhone: string | null): string | null {
  const d = (phone || contactPhone || "").replace(/\D/g, "");
  return d ? contactKey(d) : null;
}

/** Contatos do telefone do lead: E.164 cru e só dígitos (o portão e as rotas de entrada partem de dígitos). */
export function chavesDoTelefone(t: string | null | undefined): string[] {
  if (!t) return [];
  const d = t.replace(/\D/g, "");
  return [contactKey(t), d ? contactKey(d) : null].filter((k): k is string => !!k);
}

/** Sem a chave do hash não há trava possível: recusa (falha fechada, como o portão). */
export function exigirChaveDoHash(): void {
  try {
    suppressionKey();
  } catch {
    throw new ChaveDescadastroAusente();
  }
}

/** Trava a lista de contatos no cliente, sem repetição e em ordem fixa. Sem a chave do hash, recusa. */
export async function travarContatos(tx: Tx, clientId: string, chaves: string[]): Promise<number> {
  exigirChaveDoHash();
  const unicas = [...new Set(chaves)].sort();
  for (const k of unicas) await travar(tx, clientId, contactHash("whatsapp", k));
  return unicas.length;
}

/**
 * Contatos que o portão enxerga para este lead, com o telefone atual e o novo. O portão bloqueia a conversa se o lead
 * dela é este ou se `leads.phone = ANY(phoneVariants(dígitos da conversa))`. Essa relação não é simétrica para dados
 * antigos (ex.: conversa `0014155552671`, lead `14155552671`), então o CRM aplica o mesmo predicado do portão em
 * memória, sobre as conversas do cliente com os mesmos 8 dígitos finais (as variantes nunca mudam o final do número).
 * As conversas são lidas depois do lead travado: quem cria ou troca o vínculo espera essa trava (whatsapp/vinculoLead.ts).
 */
export async function contatosDoLead(tx: Tx, ref: { id: string; clientId: string }, telefones: Array<string | null | undefined>): Promise<string[]> {
  const doLead = telefones.filter((t): t is string => !!t);
  const finais = [...new Set(doLead.map((t) => t.replace(/\D/g, "")).filter((d) => d.length >= 8).map((d) => d.slice(-8)))];
  const convs = await tx.$queryRaw<Array<{ lead_id: string | null; phone: string | null; contact_phone: string | null }>>`
    SELECT lead_id, phone, contact_phone FROM chat_conversations
    WHERE client_id = ${ref.clientId}
      AND (lead_id = ${ref.id}
        OR right(regexp_replace(coalesce(nullif(phone, ''), contact_phone, ''), '[^0-9]', '', 'g'), 8) = ANY(${finais}::text[]))`;
  const vistas = convs.filter((c) => {
    if (c.lead_id === ref.id) return true;
    const d = (c.phone || c.contact_phone || "").replace(/\D/g, "");
    if (!d) return false;
    const variantes = phoneVariants(d);
    return doLead.some((t) => variantes.includes(t));
  });
  return [
    ...doLead.flatMap((t) => chavesDoTelefone(t)),
    ...vistas.map((c) => chaveDaConversa(c.phone, c.contact_phone)).filter((k): k is string => !!k),
  ];
}

/** UPDATE do lead do CRM; com opt-out ou telefone no meio, na ordem cliente, lead, contatos, UPDATE. */
export async function atualizarLead(db: Db, ref: { id: string; clientId: string }, data: Prisma.LeadUpdateInput) {
  return db.$transaction(async (tx) => {
    if (mexeNoDescadastro(data)) {
      exigirChaveDoHash();
      await tx.$executeRaw`SELECT 1 FROM clients WHERE id = ${ref.clientId} FOR KEY SHARE`;
      const [l] = await tx.$queryRaw<Array<{ phone: string | null }>>`
        SELECT phone FROM leads WHERE id = ${ref.id} AND client_id = ${ref.clientId} FOR NO KEY UPDATE`;
      if (l) {
        const novo = typeof data.phone === "string" ? data.phone : null;
        await travarContatos(tx, ref.clientId, await contatosDoLead(tx, ref, [l.phone, novo]));
      }
    }
    return tx.lead.update({ where: { id: ref.id }, data });
  });
}
