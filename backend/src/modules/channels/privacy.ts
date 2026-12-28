/**
 * LGPD do canal (IG.4a-l, L902): apaga channel_contacts e inbound_items do contato ou do cliente e
 * limpa o corpo dos inbound_events desses itens (D90). contact_suppressions nunca sai (L1020).
 * IG.dm: a caixa de Direct (ig_dm_messages, com o texto das mensagens, e ig_dm_conversations) sai antes do contato.
 * A exclusão integral de channel_contacts remove também whatsapp_opt_in_at/source/text_version/category
 * (1.21), tanto por titular quanto por cliente; não se retém prova de permissão.
 * Roda depois de automations (execução tem FK RESTRICT para o contato). Tabela ausente (migração
 * ainda não aplicada) devolve zero sem erro. Só SQL cru: o cliente Prisma pode não ter as tabelas.
 */
import { contactFilters, tableExists, type ContactRefLike, type PrivacyTx } from "../automations/privacy.js";

export interface ChannelCounts {
  contacts: number;
  items: number;
  eventBodies: number;
  outbox: number;
  dmConversations: number;
  dmMessages: number;
}

/** IG.dm: mensagens e conversas da caixa de Direct dos contatos (ids null = todas do cliente). */
async function apagarCaixaDm(tx: PrivacyTx, clientId: string, ids: string[] | null): Promise<{ dmConversations: number; dmMessages: number }> {
  if (!(await tableExists(tx, "ig_dm_conversations"))) return { dmConversations: 0, dmMessages: 0 };
  // Mesma ordem dos escritores da caixa (dmProjecao.travarClienteEConversa): conversas (FOR UPDATE, em ordem
  // de id) antes das mensagens. O cliente e o contato já vêm travados pelo chamador.
  await tx.$queryRaw`
    SELECT id FROM ig_dm_conversations WHERE client_id = ${clientId}
      AND (${ids}::text[] IS NULL OR channel_contact_id = ANY(${ids}::text[]))
    ORDER BY id FOR UPDATE`;
  const [m] = await tx.$queryRaw<Array<{ n: number }>>`
    WITH d AS (
      DELETE FROM ig_dm_messages WHERE client_id = ${clientId}
        AND (${ids}::text[] IS NULL OR conversation_id IN (
          SELECT id FROM ig_dm_conversations WHERE client_id = ${clientId} AND channel_contact_id = ANY(${ids}::text[])))
      RETURNING 1)
    SELECT count(*)::int AS n FROM d`;
  const [c] = await tx.$queryRaw<Array<{ n: number }>>`
    WITH d AS (
      DELETE FROM ig_dm_conversations WHERE client_id = ${clientId} AND (${ids}::text[] IS NULL OR channel_contact_id = ANY(${ids}::text[]))
      RETURNING 1)
    SELECT count(*)::int AS n FROM d`;
  return { dmConversations: c?.n ?? 0, dmMessages: m?.n ?? 0 };
}

async function eraseContact(txIn: unknown, clientId: string, ref: ContactRefLike): Promise<ChannelCounts> {
  const tx = txIn as PrivacyTx;
  if (!clientId) throw new Error("privacy: clientId vazio");
  const f = contactFilters(ref);
  const out: ChannelCounts = { contacts: 0, items: 0, eventBodies: 0, outbox: 0, dmConversations: 0, dmMessages: 0 };

  let contatos: Array<{ id: string; channel_account_id: string; external_id: string }> = [];
  if (await tableExists(tx, "channel_contacts")) {
    contatos = await tx.$queryRaw`
      SELECT id, channel_account_id, external_id FROM channel_contacts
      WHERE client_id = ${clientId}
        AND ((${f.leadId}::text IS NOT NULL AND lead_ref = ${f.leadId}::text)
          OR (channel = ${f.channel}::text
            AND (external_id = ${f.externalId}::text OR lower(ltrim(username, '@')) = ${f.username}::text)))
      FOR UPDATE`;
  }

  if ((await tableExists(tx, "inbound_items")) && (await tableExists(tx, "inbound_events"))) {
    const contas = contatos.map((c) => c.channel_account_id);
    const externos = contatos.map((c) => c.external_id);
    // Pela chave, também os itens sem contato gravado (o remetente é o próprio titular).
    const [r] = await tx.$queryRaw<Array<{ items: number; bodies: number }>>`
      WITH itens AS (
        DELETE FROM inbound_items i
        WHERE i.client_id = ${clientId}
          AND ((i.channel_account_id, i.sender_external_id) IN (SELECT * FROM unnest(${contas}::text[], ${externos}::text[]))
            OR (i.channel = ${f.channel}::text AND i.sender_external_id = ${f.externalId}::text))
        RETURNING i.event_id
      ), corpos AS (
        UPDATE inbound_events e SET body = NULL, body_purged_at = CURRENT_TIMESTAMP
        WHERE e.id IN (SELECT event_id FROM itens WHERE event_id IS NOT NULL) AND e.body IS NOT NULL
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM itens)::int AS items, (SELECT count(*) FROM corpos)::int AS bodies`;
    out.items = r?.items ?? 0;
    out.eventBodies = r?.bodies ?? 0;
  }

  if (contatos.length) {
    const ids = contatos.map((c) => c.id);
    if (await tableExists(tx, "instagram_outbox")) {
      const [o] = await tx.$queryRaw<Array<{ n: number }>>`
        WITH d AS (DELETE FROM instagram_outbox WHERE client_id = ${clientId} AND channel_contact_id = ANY(${ids}::text[]) RETURNING 1)
        SELECT count(*)::int AS n FROM d`;
      out.outbox = o?.n ?? 0;
    }
    Object.assign(out, await apagarCaixaDm(tx, clientId, ids));
    const [d] = await tx.$queryRaw<Array<{ n: number }>>`
      WITH d AS (DELETE FROM channel_contacts WHERE client_id = ${clientId} AND id = ANY(${ids}::text[]) RETURNING 1)
      SELECT count(*)::int AS n FROM d`;
    out.contacts = d?.n ?? 0;
  }
  return out;
}

async function eraseClient(txIn: unknown, clientId: string): Promise<ChannelCounts> {
  const tx = txIn as PrivacyTx;
  if (!clientId) throw new Error("privacy: clientId vazio");
  const out: ChannelCounts = { contacts: 0, items: 0, eventBodies: 0, outbox: 0, dmConversations: 0, dmMessages: 0 };
  if (await tableExists(tx, "instagram_outbox")) {
    const [o] = await tx.$queryRaw<Array<{ n: number }>>`
      WITH d AS (DELETE FROM instagram_outbox WHERE client_id = ${clientId} RETURNING 1)
      SELECT count(*)::int AS n FROM d`;
    out.outbox = o?.n ?? 0;
  }
  if ((await tableExists(tx, "inbound_items")) && (await tableExists(tx, "inbound_events"))) {
    const [r] = await tx.$queryRaw<Array<{ items: number; bodies: number }>>`
      WITH itens AS (
        DELETE FROM inbound_items WHERE client_id = ${clientId} RETURNING event_id
      ), corpos AS (
        UPDATE inbound_events e SET body = NULL, body_purged_at = CURRENT_TIMESTAMP
        WHERE e.id IN (SELECT event_id FROM itens WHERE event_id IS NOT NULL) AND e.body IS NOT NULL
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM itens)::int AS items, (SELECT count(*) FROM corpos)::int AS bodies`;
    out.items = r?.items ?? 0;
    out.eventBodies = r?.bodies ?? 0;
  }
  Object.assign(out, await apagarCaixaDm(tx, clientId, null));
  if (await tableExists(tx, "channel_contacts")) {
    const [d] = await tx.$queryRaw<Array<{ n: number }>>`
      WITH d AS (DELETE FROM channel_contacts WHERE client_id = ${clientId} RETURNING 1)
      SELECT count(*)::int AS n FROM d`;
    out.contacts = d?.n ?? 0;
  }
  return out;
}

export const channelsPrivacy = {
  name: "channels",
  privacy: {
    tables: ["instagram_outbox", "ig_dm_messages", "ig_dm_conversations", "channel_contacts", "inbound_items", "inbound_events"] as const,
    eraseContact,
    eraseClient,
  },
};
