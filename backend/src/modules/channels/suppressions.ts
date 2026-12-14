/**
 * Descadastro por canal (IG.4a-c): hash do contato, gravação e leitura única em contact_suppressions.
 *
 * Hash: HMAC-SHA256 em hex de `<canal>:<chave>` (IGSID no Instagram; E.164 só com dígitos no WhatsApp).
 * Chave derivada de APP_ENCRYPTION_KEY por HKDF. Sem chave, lança: SHA puro de IGSID ou telefone se
 * desfaz por tentativa (L392 (b)). Trocar APP_ENCRYPTION_KEY faz os hashes antigos deixarem de bater.
 * Só SQL cru: o cliente Prisma gerado pode não ter a tabela.
 */
import { createHmac, hkdfSync, randomUUID } from "node:crypto";
import { parseEncryptionKey } from "../../utils/crypto.js";

export type SuppressionChannel = "instagram" | "whatsapp";
export type SuppressionScope = "client" | "organization";
export type SuppressionOrigin = "mensagem" | "botao" | "manual";

const HKDF_INFO = "growthos:contact-suppression";

type RawSql = {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
};

let cache: { raw: string; key: Buffer } | null = null;

/** Chave do hash. Lê o ambiente a cada chamada (só deriva de novo se o valor mudar). */
export function suppressionKey(raw: string | undefined = process.env.APP_ENCRYPTION_KEY): Buffer {
  const v = (raw ?? "").trim();
  if (cache && cache.raw === v) return cache.key;
  const master = parseEncryptionKey(v);
  if (!master) throw new Error("APP_ENCRYPTION_KEY ausente: o descadastro não grava sem a chave do hash");
  const key = Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), HKDF_INFO, 32));
  cache = { raw: v, key };
  return key;
}

export function contactHash(channel: SuppressionChannel, key: string, chave: Buffer = suppressionKey()): string {
  const k = key.trim();
  if (!k) throw new Error("contato sem chave para o hash do descadastro");
  return createHmac("sha256", chave).update(`${channel}:${k}`, "utf8").digest("hex");
}

export interface NewSuppression {
  channel: SuppressionChannel;
  scope: SuppressionScope;
  clientId: string | null;
  organizationId: string;
  contactKey: string;
  origin: SuppressionOrigin;
  sourceItemId: bigint | null;
}

/** Grava pending_review; se já há uma ativa igual, não faz nada. Chamar dentro da transação do item. */
export async function recordSuppression(tx: Pick<RawSql, "$executeRaw">, s: NewSuppression): Promise<{ criada: boolean }> {
  if ((s.scope === "client") !== Boolean(s.clientId)) throw new Error("escopo do descadastro não bate com o cliente");
  const hash = contactHash(s.channel, s.contactKey);
  const clientId = s.scope === "client" ? s.clientId : null;
  const n = await tx.$executeRaw`
    INSERT INTO contact_suppressions (id, channel, scope, organization_id, client_id, contact_hash, origin, source_item_id)
    VALUES (${randomUUID()}, ${s.channel}, ${s.scope}, ${s.organizationId}, ${clientId}, ${hash}, ${s.origin}, ${s.sourceItemId})
    ON CONFLICT ("channel", "scope", (COALESCE("client_id", "organization_id")), "contact_hash") WHERE "revoked_at" IS NULL
    DO NOTHING`;
  return { criada: n > 0 };
}

export interface SuppressionQuery {
  channel: SuppressionChannel;
  clientId: string | null;
  organizationId: string;
  contactKey: string;
}

/** Leitura única do portão: ativa (não revogada) no escopo do cliente ou da organização. */
export async function isSuppressed(db: Pick<RawSql, "$queryRaw">, q: SuppressionQuery): Promise<boolean> {
  const hash = contactHash(q.channel, q.contactKey);
  const [r] = await db.$queryRaw<Array<{ ok: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM contact_suppressions
      WHERE channel = ${q.channel} AND contact_hash = ${hash} AND revoked_at IS NULL
        AND state IN ('pending_review', 'confirmed')
        AND ((scope = 'client' AND client_id = ${q.clientId}) OR (scope = 'organization' AND organization_id = ${q.organizationId}))
    ) AS ok`;
  return r?.ok === true;
}

export interface SuppressionBatchQuery {
  channel: SuppressionChannel;
  clientId: string | null;
  organizationId: string;
  contactKeys: string[];
}

/** Versão em lote de isSuppressed, numa consulta: devolve as contactKeys suprimidas. */
export async function suppressedKeys(db: Pick<RawSql, "$queryRaw">, q: SuppressionBatchQuery): Promise<Set<string>> {
  const byHash = new Map<string, string>();
  for (const k of q.contactKeys) if (k.trim()) byHash.set(contactHash(q.channel, k), k);
  if (!byHash.size) return new Set();
  const rows = await db.$queryRaw<Array<{ contact_hash: string }>>`
    SELECT DISTINCT contact_hash FROM contact_suppressions
    WHERE channel = ${q.channel} AND contact_hash = ANY(${[...byHash.keys()]}::text[]) AND revoked_at IS NULL
      AND state IN ('pending_review', 'confirmed')
      AND ((scope = 'client' AND client_id = ${q.clientId}) OR (scope = 'organization' AND organization_id = ${q.organizationId}))`;
  return new Set(rows.map((r) => byHash.get(r.contact_hash)).filter((k): k is string => !!k));
}
