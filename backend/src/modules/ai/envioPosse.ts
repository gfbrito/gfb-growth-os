/**
 * FIX-sending-incerto: quem pode publicar a resposta aprovada. Sem migração: a posse é a linha da sugestão
 * (FOR UPDATE) mais os registros em governance_events (target 'ia_envio:<sugestão>'):
 *   `reenvio`  o resolvedor assumiu o envio (no máximo um por sugestão);
 *   `post`     um remetente (original ou reenvio) vai fazer o POST agora.
 * `tomarPosse` roda colado no POST, depois da fila do limite de chamadas: se a sugestão já não está SENDING, ou se o
 * remetente é o original e o resolvedor já assumiu, o POST não acontece. Do outro lado, o resolvedor só age
 * ESPERA_MS depois do último `post`. Só com AI_SEND_RESOLVE_ENABLED=1; desligada, o envio é o de antes.
 */
import type { Prisma, PrismaClient } from "@prisma/client";

export const envioResolverEnabled = (): boolean => process.env.AI_SEND_RESOLVE_ENABLED === "1";

type Sql = Pick<Prisma.TransactionClient, "$executeRaw" | "$queryRaw">;

const alvoTrilha = (sugestaoId: string) => `ia_envio:${sugestaoId}`;

export async function trilha(
  db: Sql, a: { organizationId: string; clientId: string; userId: string; sugestaoId: string; acao: string; motivo: string; agora: Date; extra?: Record<string, string> },
): Promise<void> {
  const after = JSON.stringify({ acao: a.acao, ...(a.extra ?? {}) });
  await db.$executeRaw`
    INSERT INTO governance_events (created_at, organization_id, client_id, actor_user_id, kind, target, after, motivo)
    VALUES (${a.agora}, ${a.organizationId}, ${a.clientId}, ${a.userId}, 'aprovacao', ${alvoTrilha(a.sugestaoId)}, ${after}::jsonb, ${a.motivo})`;
}

export type Marcas = {
  /** Hora em que o resolvedor assumiu o envio. */
  reenvio: Date | null;
  /** Hora do último POST iniciado (ou do reenvio assumido): a espera conta daqui. */
  ultimo: Date | null;
};

export async function marcasDoEnvio(db: Sql, sugestaoId: string): Promise<Marcas> {
  const [r] = await db.$queryRaw<Array<{ reenvio: Date | null; ultimo: Date | null }>>`
    SELECT max(created_at) FILTER (WHERE after->>'acao' = 'reenvio') AS reenvio, max(created_at) AS ultimo
      FROM governance_events
     WHERE kind = 'aprovacao' AND target = ${alvoTrilha(sugestaoId)} AND after->>'acao' IN ('reenvio', 'post')`;
  return { reenvio: r?.reenvio ?? null, ultimo: r?.ultimo ?? null };
}

/** O POST não aconteceu: a sugestão foi resolvida ou assumida por outro. */
export class EnvioAssumido extends Error {
  constructor() {
    super("envio assumido por outra ação");
    this.name = "EnvioAssumido";
  }
}

export async function tomarPosse(
  db: Pick<PrismaClient, "$transaction">,
  a: { sugestaoId: string; clientId: string; userId: string; origem: "original" | "reenvio"; agora: () => Date },
): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM clients WHERE id = ${a.clientId} FOR KEY SHARE`;
    const [s] = await tx.$queryRaw<Array<{ organization_id: string; send_status: string | null }>>`
      SELECT organization_id, send_status FROM ai_suggestions WHERE id = ${a.sugestaoId} AND client_id = ${a.clientId} FOR UPDATE`;
    if (!s || s.send_status !== "SENDING") throw new EnvioAssumido();
    if (a.origem === "original" && (await marcasDoEnvio(tx, a.sugestaoId)).reenvio) throw new EnvioAssumido();
    await trilha(tx, {
      organizationId: s.organization_id, clientId: a.clientId, userId: a.userId, sugestaoId: a.sugestaoId,
      acao: "post", motivo: "Publicação da resposta iniciada", agora: a.agora(), extra: { origem: a.origem },
    });
  }, { timeout: 15_000, maxWait: 15_000 });
}
