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

type Conta = { id: string; organization_id: string; scope: string; meta_app_key: string };

export async function gravarComentariosDaConsulta(a: GravarArgs): Promise<{ gravados: number; jaExistiam: number }> {
  const db = a.db ?? prisma;
  const agora = a.agora ?? new Date();
  const vazio = { gravados: 0, jaExistiam: 0 };
  if (!(await automationsRunOn(db))) return vazio;

  const [conta] = await db.$queryRaw<Conta[]>`
    SELECT id, organization_id, scope, meta_app_key FROM channel_accounts
    WHERE channel = 'instagram' AND external_id = ${a.igUserId} AND status = 'active' AND client_id = ${a.clientId}
    LIMIT 1`;
  if (!conta) return vazio;

  const validos = paraMotor(a.rows, agora).filter((r) => r.mediaId === a.mediaId);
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
