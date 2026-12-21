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
import { escopoOrg, travar } from "../whatsapp/travaContato.js";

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

export const MAX_REVOKE_REASON_LEN = 500;

export type RevokeActorRole = "OWNER" | "ADMIN" | "SUPER_ADMIN";

export type RevokeTarget =
  | { by: "id"; suppressionId: string; organizationId: string | undefined; channel?: SuppressionChannel }
  | {
      by: "contact";
      channel: SuppressionChannel;
      scope: SuppressionScope;
      organizationId: string;
      clientId: string | null;
      contactKey: string;
    };

export interface RevokeSuppressionInput {
  target: RevokeTarget;
  actorUserId: string;
  actorRole: RevokeActorRole;
  reason: string;
  now?: Date;
}

export type RevokeSuppressionResult =
  | {
      status: "revoked";
      suppressionId: string;
      channel: SuppressionChannel;
      scope: SuppressionScope;
      clientId: string | null;
      revokedAt: Date;
      governanceEventId: string;
    }
  | {
      status: "already_revoked";
      suppressionId: string;
      channel: SuppressionChannel;
      scope: SuppressionScope;
      clientId: string | null;
      revokedAt: Date;
    }
  | { status: "not_found" }
  | { status: "forbidden_org_scope" };

type SuppressionRow = {
  id: string;
  channel: string;
  scope: string;
  organization_id: string;
  client_id: string | null;
  state: string;
  origin: string;
  revoked_at: Date | null;
};

type TransactionalDb = {
  $transaction<T>(fn: (tx: RawSql) => Promise<T>): Promise<T>;
};

/**
 * Revoga uma supressão sem apagar a linha e registra o evento em governance_events na mesma transação.
 * Escopo organization exige OWNER/SUPER_ADMIN; escopo client aceita OWNER/ADMIN/SUPER_ADMIN.
 * Idempotente: chamar de novo para uma supressão já revogada devolve already_revoked sem duplicar o evento.
 */
export async function revokeSuppression(db: TransactionalDb, input: RevokeSuppressionInput): Promise<RevokeSuppressionResult> {
  const actorUserId = input.actorUserId.trim();
  const reason = input.reason.trim();
  if (!actorUserId) throw new Error("revogação sem usuário");
  if (!reason || reason.length > MAX_REVOKE_REASON_LEN) throw new Error("motivo da revogação inválido");

  const { target } = input;
  let contactScopeHash: string | null = null;
  if (target.by === "contact") {
    if ((target.scope === "client") !== Boolean(target.clientId)) {
      throw new Error("escopo da revogação não bate com o cliente");
    }
    if (target.scope === "organization" && input.actorRole === "ADMIN") {
      return { status: "forbidden_org_scope" };
    }
    contactScopeHash = contactHash(target.channel, target.contactKey);
  }

  return db.$transaction(async (tx) => {
    let row: SuppressionRow | undefined;

    if (target.by === "id") {
      // FIX-travas-descadastro: a trava do contato vem antes da linha da supressão (mesma ordem do SAIR). A linha é
      // lida primeiro sem trava só para saber canal, escopo e hash, que nunca mudam.
      const [alvo] = await tx.$queryRaw<Array<{ channel: string; scope: string; organization_id: string; client_id: string | null; contact_hash: string }>>`
        SELECT channel, scope, organization_id, client_id, contact_hash
        FROM contact_suppressions
        WHERE id = ${target.suppressionId}
          AND (${target.organizationId === undefined} OR organization_id = ${target.organizationId ?? ""})
          AND (${target.channel === undefined} OR channel = ${target.channel ?? ""})`;
      if (alvo?.channel === "whatsapp") {
        await travar(tx, alvo.scope === "client" && alvo.client_id ? alvo.client_id : escopoOrg(alvo.organization_id), alvo.contact_hash);
      }
      const [found] = await tx.$queryRaw<SuppressionRow[]>`
        SELECT id, channel, scope, organization_id, client_id, state, origin, revoked_at
        FROM contact_suppressions
        WHERE id = ${target.suppressionId}
          AND (${target.organizationId === undefined} OR organization_id = ${target.organizationId ?? ""})
          AND (${target.channel === undefined} OR channel = ${target.channel ?? ""})
        FOR UPDATE`;
      row = found;
    } else {
      const clientId = target.scope === "client" ? target.clientId : null;
      const ownerId = clientId ?? target.organizationId;
      // FIX-travas-descadastro: mesma trava do contato do SAIR e do envio da IA (org:<id> no escopo da organização),
      // antes da trava da revogação e da linha da supressão.
      if (target.channel === "whatsapp") await travar(tx, clientId ?? escopoOrg(target.organizationId), contactScopeHash!);
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`supp_rev:${target.channel}:${target.scope}:${ownerId}:${contactScopeHash}`}, 0))`;
      const [active] = await tx.$queryRaw<SuppressionRow[]>`
        SELECT id, channel, scope, organization_id, client_id, state, origin, revoked_at
        FROM contact_suppressions
        WHERE channel = ${target.channel}
          AND scope = ${target.scope}
          AND organization_id = ${target.organizationId}
          AND ((${target.scope === "client"} AND client_id = ${clientId})
               OR (${target.scope === "organization"} AND client_id IS NULL))
          AND contact_hash = ${contactScopeHash}
          AND revoked_at IS NULL
        FOR UPDATE
        LIMIT 1`;
      if (active) {
        row = active;
      } else {
        const [prev] = await tx.$queryRaw<SuppressionRow[]>`
          SELECT id, channel, scope, organization_id, client_id, state, origin, revoked_at
          FROM contact_suppressions
          WHERE channel = ${target.channel}
            AND scope = ${target.scope}
            AND organization_id = ${target.organizationId}
            AND ((${target.scope === "client"} AND client_id = ${clientId})
                 OR (${target.scope === "organization"} AND client_id IS NULL))
            AND contact_hash = ${contactScopeHash}
            AND revoked_at IS NOT NULL
          ORDER BY revoked_at DESC, created_at DESC
          LIMIT 1`;
        row = prev;
      }
    }

    if (!row) return { status: "not_found" };
    if (row.scope === "organization" && input.actorRole === "ADMIN") {
      return { status: "forbidden_org_scope" };
    }
    if (row.revoked_at !== null) {
      return {
        status: "already_revoked",
        suppressionId: row.id,
        channel: row.channel as SuppressionChannel,
        scope: row.scope as SuppressionScope,
        clientId: row.client_id,
        revokedAt: row.revoked_at,
      };
    }

    const now = input.now ?? new Date();
    const [updated] = await tx.$queryRaw<Array<{ revoked_at: Date }>>`
      UPDATE contact_suppressions
      SET revoked_at = ${now},
          revoked_by_user_id = ${actorUserId},
          revoked_reason = ${reason},
          updated_at = ${now}
      WHERE id = ${row.id} AND revoked_at IS NULL
      RETURNING revoked_at`;
    if (!updated) {
      const [re] = await tx.$queryRaw<Array<{ revoked_at: Date | null }>>`
        SELECT revoked_at FROM contact_suppressions WHERE id = ${row.id}`;
      return {
        status: "already_revoked",
        suppressionId: row.id,
        channel: row.channel as SuppressionChannel,
        scope: row.scope as SuppressionScope,
        clientId: row.client_id,
        revokedAt: re?.revoked_at ?? now,
      };
    }

    const before = JSON.stringify({
      revoked: false,
      state: row.state,
      channel: row.channel,
      scope: row.scope,
      origin: row.origin,
    });
    const after = JSON.stringify({
      revoked: true,
      state: row.state,
      channel: row.channel,
      scope: row.scope,
      revokedByUserId: actorUserId,
    });
    const [gov] = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO governance_events
        (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
      VALUES
        (${row.organization_id}, ${row.client_id}, ${actorUserId}, 'aprovacao',
         ${`contact_suppression:${row.id}`}, ${before}::jsonb, ${after}::jsonb, ${reason})
      RETURNING id`;

    return {
      status: "revoked",
      suppressionId: row.id,
      channel: row.channel as SuppressionChannel,
      scope: row.scope as SuppressionScope,
      clientId: row.client_id,
      revokedAt: updated.revoked_at,
      governanceEventId: gov.id.toString(),
    };
  });
}
