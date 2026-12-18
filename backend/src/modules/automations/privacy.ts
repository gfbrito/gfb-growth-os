/**
 * LGPD do motor (IG.4a-l, L902): apaga as execuções do contato ou do cliente; os passos e as respostas
 * entregues (IG.7b/2, automation_run_replies) saem pelo ON DELETE CASCADE. Os cliques do link rastreado
 * (automation_link_clicks, FK RESTRICT para a execução e o contato) são apagados antes. Trilha (governance_events) e configuração do fluxo ficam (L384 (d)).
 * Sem Prisma e sem relógio: recebe a transação de privacy.service. Tabela ausente (migração ainda
 * não aplicada) devolve zero sem erro.
 */

export interface PrivacyTx {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
}

/** Mesmo formato do ContactRef do registro (o motor não importa registry/). */
export type ContactRefLike = { leadId: string } | { channel: string; key: string };

export interface RunCounts {
  runs: number;
  steps: number;
  replies: number;
  clicks: number;
}

const ZERO: RunCounts = { runs: 0, steps: 0, replies: 0, clicks: 0 };

/** Respostas (saem em cascata) e cliques (apagados aqui) das execuções; `ids` null = todas do cliente. */
async function apagarFilhas(tx: PrivacyTx, clientId: string, ids: string[] | null): Promise<{ replies: number; clicks: number }> {
  let replies = 0;
  let clicks = 0;
  if (await tableExists(tx, "automation_run_replies")) {
    const [r] = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM automation_run_replies WHERE client_id = ${clientId} AND (${ids}::text[] IS NULL OR run_id = ANY(${ids}::text[]))`;
    replies = r?.n ?? 0;
  }
  if (await tableExists(tx, "automation_link_clicks")) {
    const [c] = await tx.$queryRaw<Array<{ n: number }>>`
      WITH d AS (DELETE FROM automation_link_clicks WHERE client_id = ${clientId} AND (${ids}::text[] IS NULL OR run_id = ANY(${ids}::text[])) RETURNING 1)
      SELECT count(*)::int AS n FROM d`;
    clicks = c?.n ?? 0;
  }
  return { replies, clicks };
}

export async function tableExists(tx: PrivacyTx, table: string): Promise<boolean> {
  const [r] = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT to_regclass(${`public.${table}`}) IS NOT NULL AS ok`;
  return r?.ok === true;
}

/**
 * Filtros do contato: lead_ref pelo Lead; pela chave, IGSID ou telefone em external_id,
 * @usuario em username (sem o @, minúsculo).
 */
export function contactFilters(ref: ContactRefLike): { leadId: string | null; channel: string | null; externalId: string | null; username: string | null } {
  if ("leadId" in ref) {
    if (!ref.leadId) throw new Error("privacy: leadId vazio");
    return { leadId: ref.leadId, channel: null, externalId: null, username: null };
  }
  const key = (ref.key ?? "").trim().toLowerCase();
  if (!ref.channel || !key || key === "@") throw new Error("privacy: canal e chave são obrigatórios");
  if (key.startsWith("@")) return { leadId: null, channel: ref.channel, externalId: null, username: key.slice(1) };
  return { leadId: null, channel: ref.channel, externalId: key, username: null };
}

async function eraseContact(txIn: unknown, clientId: string, ref: ContactRefLike): Promise<RunCounts> {
  const tx = txIn as PrivacyTx;
  if (!clientId) throw new Error("privacy: clientId vazio");
  const f = contactFilters(ref);
  if (!(await tableExists(tx, "automation_runs")) || !(await tableExists(tx, "channel_contacts"))) return { ...ZERO };
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT r.id FROM automation_runs r
    WHERE r.client_id = ${clientId}
      AND ((${f.leadId}::text IS NOT NULL AND r.lead_ref = ${f.leadId}::text)
        OR r.channel_contact_id IN (
          SELECT c.id FROM channel_contacts c
          WHERE c.client_id = ${clientId}
            AND ((${f.leadId}::text IS NOT NULL AND c.lead_ref = ${f.leadId}::text)
              OR (c.channel = ${f.channel}::text
                AND (c.external_id = ${f.externalId}::text OR lower(ltrim(c.username, '@')) = ${f.username}::text)))))
    FOR UPDATE`;
  const ids = rows.map((r) => r.id);
  if (!ids.length) return { ...ZERO };
  const [s] = await tx.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM automation_run_steps WHERE client_id = ${clientId} AND run_id = ANY(${ids}::text[])`;
  const filhas = await apagarFilhas(tx, clientId, ids);
  const [d] = await tx.$queryRaw<Array<{ n: number }>>`
    WITH d AS (DELETE FROM automation_runs WHERE client_id = ${clientId} AND id = ANY(${ids}::text[]) RETURNING 1)
    SELECT count(*)::int AS n FROM d`;
  return { runs: d?.n ?? 0, steps: s?.n ?? 0, ...filhas };
}

async function eraseClient(txIn: unknown, clientId: string): Promise<RunCounts> {
  const tx = txIn as PrivacyTx;
  if (!clientId) throw new Error("privacy: clientId vazio");
  if (!(await tableExists(tx, "automation_runs"))) return { ...ZERO };
  const [s] = await tx.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM automation_run_steps WHERE client_id = ${clientId}`;
  const filhas = await apagarFilhas(tx, clientId, null);
  const [d] = await tx.$queryRaw<Array<{ n: number }>>`
    WITH d AS (DELETE FROM automation_runs WHERE client_id = ${clientId} RETURNING 1)
    SELECT count(*)::int AS n FROM d`;
  return { runs: d?.n ?? 0, steps: s?.n ?? 0, ...filhas };
}

/** Entra em boot/modules.ts antes de channels (execução tem FK RESTRICT para o contato). */
export const automationsPrivacy = {
  name: "automations",
  privacy: {
    tables: ["automation_runs", "automation_run_steps", "automation_run_replies", "automation_link_clicks"] as const,
    eraseContact,
    eraseClient,
  },
};
