/**
 * Dados do contato lidos do banco, usados pelo executor e pelo simulador (uma função só para os dois):
 *  - lerUltimaEntrada: lastInboundAt do contato (a janela de 24 h, 3.1c e envio). Só mensagem recebida entra
 *    (Direct, WhatsApp); comentário não abre janela.
 *  - lerLeadCondicao (4.9): etapa e origem do lead do contato, sempre filtrado por client_id.
 */
import { acharLeadsDoContato } from "./parada.js";
import { ORIGENS_CONDICAO } from "./condicao.js";

export interface SqlContato {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
}

/** Maior entre o contato, as mensagens recebidas do Instagram e a conversa do WhatsApp (1.9/1). null = nunca recebeu. */
export async function lerUltimaEntrada(tx: SqlContato, q: { clientId: string; contactId: string; accountId: string }): Promise<Date | null> {
  const [r] = await tx.$queryRaw<Array<{ t: Date | null }>>`
    SELECT GREATEST(ct.last_inbound_at,
      (SELECT max(LEAST(i.provider_at, i.created_at)) FROM inbound_items i
        WHERE i.channel = 'instagram' AND i.external_account_id = a.external_id AND i.sender_external_id = ct.external_id AND i.kind = 'message'),
      (SELECT max(cc.last_inbound_at) FROM chat_conversations cc
        WHERE cc.client_id = ${q.clientId} AND cc.number_id = a.id AND cc.contact_key = ct.external_id)) AS t
    FROM channel_contacts ct, channel_accounts a
    WHERE ct.id = ${q.contactId} AND a.id = ${q.accountId}`;
  return r?.t ?? null;
}

export interface LeadCondicao {
  etapa: string | null;
  origem: string | null;
}

const origemValida = (o: unknown): o is string => typeof o === "string" && (ORIGENS_CONDICAO as readonly string[]).includes(o);

/**
 * Etapa e origem do lead do contato. Fontes, todas do cliente:
 *  - ads_leads (funil NOVO..DESQUALIFICADO; origem ORGANIC se is_organic, senão ADS);
 *  - leads (CRM; origem do enum Lead.origin; a etapa dele é outro vocabulário e não entra).
 * Referências explícitas: lead_ref da execução, lead_ref do contato e o lead da conversa do WhatsApp
 * (chat_conversations.lead_id, modelo Lead). Não há ligação provada entre ads_leads e leads: se as referências
 * achadas somam mais de um lead (mesma tabela, tabelas diferentes ou o mesmo id nas duas), é ambíguo = null.
 * Sem referência nenhuma: o telefone, só se achar exatamente um lead em ads_leads (4.7). Nada achado = null.
 */
export async function lerLeadCondicao(
  tx: SqlContato,
  q: { clientId: string; accountId: string; leadRef: string | null; contatoLead: string | null; externalId: string },
): Promise<LeadCondicao | null> {
  const [conv] = await tx.$queryRaw<Array<{ ids: string[] | null }>>`
    SELECT array_agg(DISTINCT cc.lead_id) AS ids FROM chat_conversations cc
    WHERE cc.client_id = ${q.clientId} AND cc.number_id = ${q.accountId} AND cc.contact_key = ${q.externalId} AND cc.lead_id IS NOT NULL`;
  const ids = [...new Set([q.leadRef, q.contatoLead, ...(conv?.ids ?? [])].filter((x): x is string => !!x))];

  if (ids.length === 0) {
    const achados = await acharLeadsDoContato(tx as never, { clientId: q.clientId, leadRef: null, contatoLead: null, externalId: q.externalId });
    if (achados.length !== 1) return null;
    return { etapa: achados[0]!.stage ?? null, origem: achados[0]!.origin ?? null };
  }
  const ads = await tx.$queryRaw<Array<{ id: string; stage: string; organic: boolean }>>`
    SELECT l.id, l.stage, l.is_organic AS organic FROM ads_leads l
    WHERE l.client_id = ${q.clientId} AND l.erased_at IS NULL AND l.id = ANY(${ids}::text[])`;
  const crm = await tx.$queryRaw<Array<{ id: string; origin: string | null }>>`
    SELECT l.id, l.origin FROM leads l WHERE l.client_id = ${q.clientId} AND l.id = ANY(${ids}::text[])`;
  // Ligação entre um ads_leads e um leads não existe no schema: dois leads quaisquer (mesma tabela, tabelas
  // diferentes ou o mesmo id nas duas) são ambíguos e a condição vale "não".
  if (ads.length + crm.length !== 1) return null;
  const f = ads[0]
    ? { etapa: ads[0].stage ?? null, origem: ads[0].organic ? "ORGANIC" : "ADS" }
    : { etapa: null, origem: origemValida(crm[0]!.origin) ? crm[0]!.origin : null };
  return { etapa: f.etapa, origem: f.origem };
}
