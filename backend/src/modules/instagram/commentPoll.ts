/**
 * Ponte da consulta de comentários do Orgânico para o motor (IG.2b).
 * Grava `inbound_items` com via = 'poll' e a mesma dedupe_key do webhook, para o ciclo de entrada
 * e o processador de comentário tratarem igual. Atrás de automations.run; não liga nada sozinha.
 * Log: só ids e contagens. Nunca texto, @, nome ou IGSID.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { dedupeKey } from "../channels/dedupeKey.js";
import { automationsRunOn } from "../channels/sendAllowed.js";
import { cleanForPg } from "./instagram.webhook.js";

type Db = typeof prisma;

/** Comentário com 6 dias ou mais não vai para o motor (L899). */
export const IDADE_MAX_MS = 6 * 24 * 3600_000;
/**
 * IG.poll: comentário de mais de 2 h, ou anterior ao cadastro da conta, não vai para o motor, venha da consulta
 * periódica ou da ponte do Orgânico. Ligar o motor não responde comentário velho em massa.
 */
export const CORTE_ANTIGO_MS = 2 * 3600_000;

/** IG.poll: a consulta periódica (commentPoll.job.ts) ligada; com ela, a ponte do Orgânico não avisa o motor. */
export const igCommentsPollOn = (env: NodeJS.ProcessEnv = process.env) => env.IG_COMMENTS_POLL_ENABLED === "1";

/**
 * IG.poll (rev1 P2-06): o corte de 2 h e do cadastro da conta só vale com uma chave nova ligada (consulta periódica
 * ou processador do ciclo de entrada). Com todas desligadas, a ponte do Orgânico grava como antes do IG.poll.
 */
export const corteAntigoOn = (env: NodeJS.ProcessEnv = process.env) =>
  igCommentsPollOn(env) || env.IG_INBOUND_PROCESS_ENABLED === "1";

/** Janela da consulta periódica: só mídias publicadas nos últimos 7 dias (commentPoll.job.ts). */
export const JANELA_CONSULTA_MS = 7 * 24 * 3600_000;
/** Sobreposição na troca de fonte: a ponte já cobre a mídia 1 h antes de ela sair da janela da consulta. */
export const SOBRA_PONTE_MS = 3600_000;

/**
 * IG.poll (rev1 P2-04): a ponte do Orgânico avisa o motor? Com a consulta desligada, sempre (como antes). Com ela
 * ligada, só para mídia fora da janela da consulta (ou de data desconhecida): comentário novo em post de mais de
 * 7 dias continua chegando pela ponte. Repetir o mesmo comentário pelas duas fontes não duplica (dedupe por id).
 * A consulta só lê posts marcados em automação (postMonitorado): a ponte confere isso antes de deixar um post
 * recente para a consulta (avisarMotor, organic.sync.ts).
 */
export function ponteAvisaMotor(mediaAt: string | undefined, agora: Date, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!igCommentsPollOn(env)) return true;
  const at = mediaAt ? Date.parse(mediaAt) : NaN;
  if (!Number.isFinite(at)) return true;
  return agora.getTime() - at > JANELA_CONSULTA_MS - SOBRA_PONTE_MS;
}

/**
 * IG.poll: o post está marcado em gatilho de comentário ligado de fluxo no ar e publicado do cliente (o mesmo
 * conjunto que a consulta periódica lê). Gatilho de "qualquer post" não marca nada.
 */
export async function postMonitorado(clientId: string, mediaId: string, db: Db = prisma): Promise<boolean> {
  const [r] = await db.$queryRaw<Array<{ ok: number }>>`
    SELECT 1 AS ok FROM automation_triggers t
    JOIN automation_flows f ON f.id = t.flow_id AND f.client_id = t.client_id
    WHERE t.client_id = ${clientId} AND t.kind = 'comentario' AND t.enabled AND NOT t.all_posts
      AND ${mediaId} = ANY(t.media_ids) AND f.status = 'no_ar' AND f.current_version_id IS NOT NULL
    LIMIT 1`;
  return !!r;
}

export interface LinhaConsulta {
  id: string;
  mediaId: string;
  parentId: string | null;
  text: string;
  userId: string | null;
  postedAt: Date;
  fromProfile: boolean;
}

/** Só comentário de topo, de outra pessoa, com autor e com menos de 6 dias. */
export function paraMotor<T extends Pick<LinhaConsulta, "parentId" | "fromProfile" | "userId" | "postedAt">>(rows: T[], agora: Date): T[] {
  return rows.filter(
    (r) => r.parentId === null && r.fromProfile === false && !!r.userId && agora.getTime() - r.postedAt.getTime() < IDADE_MAX_MS,
  );
}

/** Corpo no formato do webhook (`entry[].changes[]`), para o processador ler sem mudar. Sem username. */
export function corpoSintetico(igUserId: string, mediaId: string, rows: LinhaConsulta[], agora: Date = new Date()) {
  return {
    object: "instagram",
    entry: [
      {
        id: igUserId,
        time: Math.floor(agora.getTime() / 1000),
        changes: rows.map((r) => ({
          field: "comments",
          value: {
            id: r.id,
            text: r.text,
            timestamp: Math.floor(r.postedAt.getTime() / 1000),
            media: { id: mediaId },
            from: { id: r.userId },
          },
        })),
      },
    ],
  };
}

/** O post diz ter mais comentários do que a consulta leu. */
export function consultaIncompleta(commentsCount: number, lidos: number): boolean {
  return commentsCount > lidos;
}

export interface GravarArgs {
  db?: Db;
  clientId: string;
  igUserId: string;
  mediaId: string;
  rows: LinhaConsulta[];
  agora?: Date;
}

type Conta = { id: string; organization_id: string; scope: string; meta_app_key: string; created_at: Date };

/**
 * `suspensa`: nada foi gravado porque a gravação não pôde acontecer (motor parado ou conta fora), não porque não
 * havia o que gravar. Quem leu (commentPoll.job.ts) não pode tomar a leitura como confirmada (rev2 R2-P1-02).
 */
export type ResultadoGravacao = { gravados: number; jaExistiam: number; suspensa?: "automations.run" | "conta" };

export async function gravarComentariosDaConsulta(a: GravarArgs): Promise<ResultadoGravacao> {
  const db = a.db ?? prisma;
  const agora = a.agora ?? new Date();
  const vazio = { gravados: 0, jaExistiam: 0 };
  if (!(await automationsRunOn(db))) return { ...vazio, suspensa: "automations.run" };

  const [conta] = await db.$queryRaw<Conta[]>`
    SELECT id, organization_id, scope, meta_app_key, created_at FROM channel_accounts
    WHERE channel = 'instagram' AND external_id = ${a.igUserId} AND status = 'active' AND client_id = ${a.clientId}
    LIMIT 1`;
  if (!conta) return { ...vazio, suspensa: "conta" };

  const piso = corteAntigoOn() ? Math.max(conta.created_at.getTime(), agora.getTime() - CORTE_ANTIGO_MS) : -Infinity;
  const validos = paraMotor(a.rows, agora).filter((r) => r.mediaId === a.mediaId && r.postedAt.getTime() >= piso);
  const itens = validos.flatMap((r) => {
    const key = dedupeKey({ kind: "comment", providerId: r.id, account: a.igUserId });
    return key ? [{ r, key }] : [];
  });
  if (!itens.length) return vazio;

  const corpo = JSON.stringify(cleanForPg(corpoSintetico(a.igUserId, a.mediaId, itens.map((x) => x.r), agora)));
  const gravados = await db.$transaction(async (tx) => {
    const [ev] = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_events (channel, meta_app_key, body, body_bytes)
      VALUES ('instagram', ${conta.meta_app_key}, ${corpo}::jsonb, ${Buffer.byteLength(corpo)})
      RETURNING id`;
    const values = itens.map(
      ({ r, key }) => Prisma.sql`(${ev.id}, 'instagram', ${conta.id}, ${a.igUserId}, ${r.userId}, ${a.clientId},
        ${conta.organization_id}, ${conta.scope}, 'comment', ${key}, 'poll', ${conta.meta_app_key}, ${r.postedAt})`,
    );
    const novos = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO inbound_items (event_id, channel, channel_account_id, external_account_id, sender_external_id,
        client_id, organization_id, scope, kind, dedupe_key, via, meta_app_key, provider_at)
      VALUES ${Prisma.join(values)}
      ON CONFLICT (channel, external_account_id, dedupe_key) DO NOTHING
      RETURNING id`;
    // Sem item novo, o evento não fica órfão.
    if (novos.length === 0) await tx.$executeRaw`DELETE FROM inbound_events WHERE id = ${ev.id}`;
    return novos.length;
  });
  return { gravados, jaExistiam: itens.length - gravados };
}

/** Itens de comentário que só a consulta trouxe na janela [desde, ate). Base do aviso da IG.6b. */
export async function contarSoPorConsulta(a: { db?: Db; channelAccountId: string; desde: Date; ate: Date }): Promise<number> {
  const db = a.db ?? prisma;
  const [r] = await db.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM inbound_items
    WHERE channel_account_id = ${a.channelAccountId} AND via = 'poll' AND kind = 'comment'
      AND created_at >= ${a.desde} AND created_at < ${a.ate}`;
  return r?.n ?? 0;
}
