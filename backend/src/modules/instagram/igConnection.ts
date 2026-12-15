/**
 * IG.6b-a: conexão do Instagram caiu. Pausa as automações do cliente com motivo escrito,
 * avisa os OWNER (1x a cada 24 h) e dá a situação para a tela. Tudo atrás de IG_CONNECTION_PAUSE_ENABLED.
 * Retomar é sempre manual: reconectar não religa nada.
 */
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { createDeduper } from "../ops/alertOps.js";
import { sendToUsers } from "../push/push.service.js";
import { pushUrls } from "../push/push.validation.js";
import type { PushPayload } from "../push/push.validation.js";

type Db = typeof prisma;

export const IG_DISCONNECT_DEDUP_MS = 24 * 3600_000;
export const MOTIVO_PREFIXO = "conta desconectada";
const ligada = () => process.env.IG_CONNECTION_PAUSE_ENABLED === "1";
const deduperPadrao = createDeduper(IG_DISCONNECT_DEDUP_MS);

/** no_ar vira pausada nas contas instagram do cliente; um evento 'pausa' por fluxo. Devolve quantos pausou. */
export async function pauseIgAutomationsForDisconnect(
  db: Db,
  p: { clientId: string; motivo: string; agora: Date },
): Promise<number> {
  if (!ligada()) return 0;
  const motivo = `${MOTIVO_PREFIXO}: ${p.motivo.slice(0, 120)}`;
  return db.$transaction(async (tx) => {
    const pausados = await tx.$queryRaw<Array<{ id: string; organization_id: string }>>`
      UPDATE automation_flows
      SET status = 'pausada', updated_at = ${p.agora}
      WHERE client_id = ${p.clientId}
        AND status = 'no_ar'
        AND channel_account_id IN (SELECT id FROM channel_accounts WHERE client_id = ${p.clientId} AND channel = 'instagram')
      RETURNING id, organization_id`;
    for (const f of pausados) {
      await tx.$executeRaw`
        INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
        VALUES (${f.organization_id}, ${p.clientId}, NULL, 'pausa', ${f.id},
                '{"status":"no_ar"}'::jsonb, '{"status":"pausada"}'::jsonb, ${motivo})`;
    }
    return pausados.length;
  });
}

export interface IgConnectionStatus {
  situacao: "conectada" | "desconectada" | "sem_verificacao";
  verificadaEm: string | null;
  fluxosPausadosPorConexao: number;
  desde: string | null;
}

/** Situação do token do cliente e quantos fluxos continuam parados por conexão caída. */
export async function igConnectionStatus(db: Pick<Db, "$queryRaw">, clientId: string): Promise<IgConnectionStatus> {
  const [tok] = await db.$queryRaw<Array<{ invalidos: number; validos: number; verificada_em: Date | null }>>`
    SELECT count(*) FILTER (WHERE token_is_valid = false)::int AS invalidos,
           count(*) FILTER (WHERE token_is_valid = true)::int AS validos,
           max(token_checked_at) AS verificada_em
    FROM organic_stores WHERE client_id = ${clientId}`;
  const [pa] = await db.$queryRaw<Array<{ n: number; desde: Date | null }>>`
    SELECT count(*)::int AS n, min(e.created_at) AS desde
    FROM automation_flows f
    JOIN LATERAL (
      SELECT motivo, created_at FROM governance_events
      WHERE client_id = ${clientId} AND target = f.id
      ORDER BY id DESC LIMIT 1
    ) e ON true
    WHERE f.client_id = ${clientId} AND f.status = 'pausada' AND e.motivo LIKE ${MOTIVO_PREFIXO + "%"}`;
  const situacao = tok?.invalidos ? "desconectada" : tok?.validos ? "conectada" : "sem_verificacao";
  return {
    situacao,
    verificadaEm: tok?.verificada_em ? tok.verificada_em.toISOString() : null,
    fluxosPausadosPorConexao: pa?.n ?? 0,
    desde: pa?.desde ? pa.desde.toISOString() : null,
  };
}

export interface NotifyDeps {
  /** Dono(s) ativos da organização do cliente e nome do cliente; null se o cliente não existe. */
  alvo: (clientId: string) => Promise<{ ownerIds: string[]; nome: string } | null>;
  enviar: (userIds: string[], payload: PushPayload) => Promise<unknown>;
  deduper: ReturnType<typeof createDeduper>;
  agora: () => number;
}

const depsPadrao: NotifyDeps = {
  alvo: async (clientId) => {
    const c = await prisma.client.findUnique({ where: { id: clientId }, select: { organizationId: true, name: true, tradeName: true } });
    if (!c) return null;
    const donos = await prisma.organizationMember.findMany({
      where: { organizationId: c.organizationId, role: "OWNER", user: { isActive: true } },
      select: { userId: true },
    });
    return { ownerIds: donos.map((d) => d.userId), nome: c.tradeName || c.name };
  },
  enviar: (ids, payload) => sendToUsers(ids, payload),
  deduper: deduperPadrao,
  agora: () => Date.now(),
};

/** Push aos OWNER, no máximo 1 por cliente a cada 24 h. Nunca lança. */
export async function notifyOwnersDisconnect(clientId: string, n: number, deps: Partial<NotifyDeps> = {}): Promise<void> {
  try {
    if (!ligada() || n <= 0) return;
    const d = { ...depsPadrao, ...deps };
    if (!d.deduper.take(clientId, d.agora())) return;
    const alvo = await d.alvo(clientId);
    if (!alvo || !alvo.ownerIds.length) return;
    await d.enviar(alvo.ownerIds, {
      title: "Instagram desconectado",
      body: `As automações do Instagram de ${alvo.nome} pararam. Reconecte o acesso no cadastro do cliente.`,
      url: pushUrls.organic(clientId),
      tag: `ig-desconectado-${clientId}`,
    });
  } catch (err) {
    logger.warn({ clientId, err: String((err as Error)?.message || err).slice(0, 200) }, "Aviso de Instagram desconectado falhou");
  }
}
