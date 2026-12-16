/**
 * Gatilho de comentário do Instagram (IG.5/a): processador da entrada para itens `comment`.
 * Lê o comentário no corpo do evento, aplica as regras e chama emitTrigger.
 * Não é registrado no boot: Direct, postback e SAIR receberiam `ignorado` dele (L467).
 * Desligado sem a chave automations.run (ausente = desligado, L580).
 * Log: só ids, motivo e contagens. Nunca texto, @, IGSID ou hash.
 */
import { prisma, genId } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { emitTrigger } from "../automations/index.js";
import { casaPalavra } from "../automations/match.js";
import { automationsRunOn } from "../channels/sendAllowed.js";
import type { InboundHandler, InboundItem } from "../channels/inbound.cycle.js";

/** Mais velho que isso não dispara; 7 dias exatos ainda dispara. */
export const MAX_IDADE_MS = 7 * 24 * 3600_000;
export const JANELA_ROBO_MS = 10 * 60_000;
/** Comentários anteriores na janela que fazem deste um possível robô (o 3º em 10 min). */
export const LIMITE_ROBO = 2;
export const INTERVALO_PADRAO_S = 86_400;

export interface Comentario {
  commentId: string;
  texto: string;
  mediaId: string | null;
  fromId: string | null;
  parentId: string | null;
  em: Date | null;
}

export interface GatilhoComentario {
  id: string;
  flowId: string;
  allPosts: boolean;
  mediaIds: string[];
  keywords: string[];
  minIntervalSeconds: number;
  criadoEm?: Date;
}

export interface ContextoComentario {
  /** external_id da conta que recebeu o comentário. */
  contaExternalId: string;
  agora: Date;
  /** Vindo da consulta (via = 'poll'): só vale gatilho que já existia quando o comentário foi feito. */
  viaConsulta?: boolean;
  /** Já em ordem: o mais antigo primeiro (created_at, depois id). */
  gatilhos: GatilhoComentario[];
  /** Última execução do fluxo para este contato, por flowId. */
  ultimaExecucao: Record<string, Date | undefined>;
  /** Outros comentários do mesmo remetente na mesma conta nos 10 min antes deste. */
  recentes: number;
}

export type MotivoComentario =
  | "não é comentário"
  | "resposta a comentário"
  | "própria conta"
  | "comentário antigo"
  | "sem palavra"
  | "post fora do gatilho"
  | "intervalo mínimo"
  | "possível robô";

export type DecisaoComentario =
  | { disparar: false; motivo: MotivoComentario }
  | { disparar: true; gatilho: GatilhoComentario };

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
const orNull = (v: unknown) => str(v) || null;

/** Hora da Meta em changes: segundos (ou ms, por garantia). */
function toDate(v: unknown): Date | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  const d = new Date(v < 1e12 ? v * 1000 : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Id do comentário pela dedupe_key `comment:<id>` ou pelo id do provedor. */
function idDoItem(item: { dedupeKey?: string | null; providerId?: string | null }): string | null {
  if (item.providerId) return item.providerId;
  const k = item.dedupeKey ?? "";
  return k.startsWith("comment:") && k.length > "comment:".length ? k.slice("comment:".length) : null;
}

/** Acha no corpo a mudança `comments` deste item. Com `externalAccountId`, só olha o entry dessa conta. */
export function lerComentario(
  corpo: unknown,
  item: { dedupeKey?: string | null; providerId?: string | null; externalAccountId?: string | null },
): Comentario | null {
  const alvo = idDoItem(item);
  if (!alvo || !isObj(corpo) || !Array.isArray(corpo.entry)) return null;
  for (const e of corpo.entry) {
    if (!isObj(e) || !Array.isArray(e.changes)) continue;
    if (item.externalAccountId && str(e.id) !== item.externalAccountId) continue;
    for (const ch of e.changes) {
      if (!isObj(ch) || ch.field !== "comments" || !isObj(ch.value) || str(ch.value.id) !== alvo) continue;
      const v = ch.value;
      return {
        commentId: alvo,
        texto: typeof v.text === "string" ? v.text : "",
        mediaId: isObj(v.media) ? orNull(v.media.id) : null,
        fromId: isObj(v.from) ? orNull(v.from.id) : null,
        parentId: orNull(v.parent_id),
        em: toDate(v.timestamp) ?? toDate(e.time),
      };
    }
  }
  return null;
}

/** Regras do gatilho, sem banco. Uma regra por evento: o gatilho mais antigo que casa. */
export function decidirComentario(c: Comentario | null, ctx: ContextoComentario): DecisaoComentario {
  if (!c) return { disparar: false, motivo: "não é comentário" };
  if (c.parentId) return { disparar: false, motivo: "resposta a comentário" };
  if (c.fromId && c.fromId === ctx.contaExternalId) return { disparar: false, motivo: "própria conta" };
  if (!c.em || ctx.agora.getTime() - c.em.getTime() > MAX_IDADE_MS) return { disparar: false, motivo: "comentário antigo" };
  if (ctx.recentes >= LIMITE_ROBO) return { disparar: false, motivo: "possível robô" };

  const vigentes = ctx.viaConsulta ? ctx.gatilhos.filter((g) => !g.criadoEm || g.criadoEm <= c.em!) : ctx.gatilhos;
  const comPalavra = vigentes.filter((g) => casaPalavra(c.texto, g.keywords));
  if (comPalavra.length === 0) return { disparar: false, motivo: "sem palavra" };
  const gatilho = comPalavra.find((g) => g.allPosts || (c.mediaId !== null && g.mediaIds.includes(c.mediaId)));
  if (!gatilho) return { disparar: false, motivo: "post fora do gatilho" };

  const ultima = ctx.ultimaExecucao[gatilho.flowId];
  const intervaloMs = (gatilho.minIntervalSeconds ?? INTERVALO_PADRAO_S) * 1000;
  if (ultima && ctx.agora.getTime() - ultima.getTime() < intervaloMs) return { disparar: false, motivo: "intervalo mínimo" };
  return { disparar: true, gatilho };
}

type Db = typeof prisma;

type ItemDb = {
  channel_account_id: string | null;
  organization_id: string | null;
  client_id: string | null;
  external_account_id: string;
  sender_external_id: string | null;
  dedupe_key: string;
  kind: string;
  via: string;
  quando: Date;
  body: unknown;
};

type GatilhoDb = {
  id: string;
  flow_id: string;
  all_posts: boolean;
  media_ids: string[];
  keywords: string[];
  min_interval_seconds: number;
  created_at: Date;
};

export function criarProcessadorComentario(opts: { db?: Db; agora?: () => Date } = {}): InboundHandler {
  const db = opts.db ?? prisma;
  const relogio = opts.agora ?? (() => new Date());

  return async (item: InboundItem) => {
    if (!(await automationsRunOn(db))) return "ignorado";
    if (item.channel !== "instagram" || item.kind !== "comment") return "ignorado";
    const agora = relogio();
    const log = (extra: Record<string, unknown>, msg: string) =>
      logger.info({ itemId: item.id, ...extra }, msg);
    const ignorar = (motivo: string, extra: Record<string, unknown> = {}) => {
      log({ motivo, ...extra }, "Comentário ignorado");
      return "ignorado" as const;
    };

    const [it] = await db.$queryRaw<ItemDb[]>`
      SELECT i.channel_account_id, i.organization_id, i.client_id, i.external_account_id, i.sender_external_id,
        i.dedupe_key, i.kind, i.via, coalesce(i.provider_at, i.created_at) AS quando, e.body
      FROM inbound_items i LEFT JOIN inbound_events e ON e.id = i.event_id
      WHERE i.id = ${item.id}::bigint`;
    if (!it || it.kind !== "comment") return ignorar("não é comentário");
    const contaId = it.channel_account_id;
    if (!contaId || !it.client_id || !it.organization_id) return ignorar("sem cliente", { contaId });
    if (it.body == null) return ignorar("sem corpo", { contaId });

    const lido = lerComentario(it.body, { dedupeKey: it.dedupe_key, externalAccountId: it.external_account_id });
    const c = lido ? { ...lido, em: lido.em ?? it.quando } : null;
    const triggerKey = c ? `comment:${c.commentId}` : "";

    // Reprocessamento (aluguel vencido): a execução deste comentário já existe.
    if (c) {
      const [ja] = await db.$queryRaw<Array<{ flow_id: string }>>`
        SELECT flow_id FROM automation_runs WHERE client_id = ${it.client_id} AND trigger_key = ${triggerKey} LIMIT 1`;
      if (ja) {
        log({ contaId, flowId: ja.flow_id, motivo: "já disparado" }, "Comentário já tinha execução");
        return "feito";
      }
    }

    const gatilhos = await db.$queryRaw<GatilhoDb[]>`
      SELECT t.id, t.flow_id, t.all_posts, t.media_ids, t.keywords, t.min_interval_seconds, t.created_at
      FROM automation_triggers t
      JOIN automation_flows f ON f.id = t.flow_id AND f.client_id = t.client_id
      WHERE t.kind = 'comentario' AND t.enabled
        AND t.client_id = ${it.client_id} AND t.organization_id = ${it.organization_id}
        AND f.organization_id = ${it.organization_id} AND f.status = 'no_ar' AND f.current_version_id IS NOT NULL
        AND (f.channel_account_id IS NULL OR f.channel_account_id = ${contaId})
      ORDER BY t.created_at, t.id`;

    const remetente = c?.fromId ?? it.sender_external_id;
    let recentes = 0;
    const ultimaExecucao: Record<string, Date> = {};
    if (c && remetente) {
      const desde = new Date(it.quando.getTime() - JANELA_ROBO_MS);
      const [r] = await db.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM inbound_items
        WHERE channel = 'instagram' AND external_account_id = ${it.external_account_id}
          AND sender_external_id = ${remetente} AND kind = 'comment' AND id <> ${item.id}::bigint
          AND coalesce(provider_at, created_at) >= ${desde} AND coalesce(provider_at, created_at) <= ${it.quando}`;
      recentes = r?.n ?? 0;
      const runs = await db.$queryRaw<Array<{ flow_id: string; ultima: Date }>>`
        SELECT r.flow_id, max(r.created_at) AS ultima FROM automation_runs r
        JOIN channel_contacts ct ON ct.id = r.channel_contact_id
        WHERE ct.channel_account_id = ${contaId} AND ct.external_id = ${remetente} AND r.client_id = ${it.client_id}
        GROUP BY r.flow_id`;
      for (const x of runs) ultimaExecucao[x.flow_id] = x.ultima;
    }

    const d = decidirComentario(c, {
      contaExternalId: it.external_account_id,
      agora,
      gatilhos: gatilhos.map((g) => ({
        id: g.id, flowId: g.flow_id, allPosts: g.all_posts, mediaIds: g.media_ids, keywords: g.keywords, minIntervalSeconds: g.min_interval_seconds, criadoEm: g.created_at,
      })),
      viaConsulta: it.via === "poll",
      ultimaExecucao,
      recentes,
    });
    if (!d.disparar) return ignorar(d.motivo, { contaId, gatilhos: gatilhos.length, recentes });
    if (!c || !remetente) return ignorar("sem remetente", { contaId });

    const clientId = it.client_id;
    const organizationId = it.organization_id;
    const res = await db.$transaction(async (tx) => {
      // IG.4b: origem post; a primeira origem vence.
      await tx.$executeRaw`
        INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at, origin_kind, origin_ref, origin_at)
        VALUES (${genId("ctt")}, ${contaId}, ${clientId}, ${organizationId}, 'instagram', ${remetente}, ${agora}, 'post', ${c.mediaId}, ${agora})
        ON CONFLICT (channel_account_id, external_id) DO UPDATE
          SET origin_kind = EXCLUDED.origin_kind, origin_ref = EXCLUDED.origin_ref, origin_at = EXCLUDED.origin_at, updated_at = EXCLUDED.updated_at
          WHERE channel_contacts.origin_kind IS NULL AND channel_contacts.client_id = EXCLUDED.client_id`;
      const [ct] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM channel_contacts
        WHERE channel_account_id = ${contaId} AND external_id = ${remetente} AND client_id = ${clientId}`;
      if (!ct) return { criada: false, semContato: true };
      const r = await emitTrigger(tx, {
        clientId,
        organizationId,
        flowId: d.gatilho.flowId,
        channelAccountId: contaId,
        channelContactId: ct.id,
        evento: { id: c.commentId, tipo: "comentario", texto: c.texto, em: c.em },
        triggerKey,
        agora,
      });
      if (!r.criada) {
        // Corrida com outro ciclo no mesmo item: a chave já gravada conta como feito.
        const [ja] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM automation_runs WHERE flow_id = ${d.gatilho.flowId} AND trigger_key = ${triggerKey}`;
        if (ja) return { criada: true, runId: ja.id, semContato: false };
      }
      return { criada: r.criada, runId: r.runId, semContato: false };
    });

    const base = { contaId, flowId: d.gatilho.flowId, gatilhoId: d.gatilho.id };
    if (res.semContato) return ignorar("contato de outro cliente", base);
    if (!res.criada) return ignorar("execução não criada", base);
    log({ ...base, runId: res.runId }, "Comentário disparou o fluxo");
    return "feito";
  };
}
