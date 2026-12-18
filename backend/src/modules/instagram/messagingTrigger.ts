/**
 * Gatilhos do Direct do Instagram (IG.5/b): processador da entrada para itens `message`, `postback`
 * e `referral`. Lê o evento no corpo, decide o gatilho e chama emitTrigger com o gatilho já casado.
 *   - palavra no Direct (`mensagem`): palavra inteira, sem acento e caixa (casaPalavra, a mesma do comentário);
 *     gatilho sem palavra nunca casa (não dispara em todo Direct);
 *   - resposta a Story (`resposta_story`): sem palavra = qualquer resposta; por Story ou todos (all_posts);
 *   - menção em Story (`mencao_story`): qualquer menção; a mídia nunca é lida nem guardada;
 *   - ig.me com ref (`link_ref`): ref igual ao do gatilho; vem no referral (conversa que já existe),
 *     no postback.referral (conversa nova, ice breaker) ou no message.referral.
 * Uma regra por evento, nesta ordem: link_ref, mencao_story, resposta_story, mensagem; dentro do tipo,
 * o gatilho mais antigo. Resposta a Story que não casou tenta a palavra no Direct.
 * Eco, mensagem da própria conta e mensagem apagada não disparam. Evento com mais de 24 h não dispara.
 * Intervalo mínimo por contato e fluxo; 2 execuções do contato nos últimos 10 min = possível robô.
 * Idempotência: trigger_key = dedupe_key do item (mid; hash no referral), única por fluxo.
 * Desligado sem IG_MESSAGING_TRIGGERS_ENABLED=1 ou sem a chave automations.run. Não é registrado no boot.
 * Log: só ids, motivo e contagens. Nunca texto, ref, IGSID ou hash.
 */
import { prisma, genId } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { emitTrigger } from "../automations/index.js";
import { casaPalavra } from "../automations/match.js";
import { automationsRunOn } from "../channels/sendAllowed.js";
import type { InboundHandler, InboundItem } from "../channels/inbound.cycle.js";
import { acharMessaging, igMessagingTriggersOn } from "./instagram.webhook.js";
import { criarProcessadorComentario, INTERVALO_PADRAO_S } from "./commentTrigger.js";
import { passosV1bOn } from "../automations/passosV1b.js";
import { entregarResposta } from "./respostaFluxo.js";

/** Janela do Direct: evento mais velho que isso não dispara (INFERÊNCIA: a resposta sairia fora da janela). */
export const MAX_IDADE_MS = 24 * 3600_000;
export const JANELA_ROBO_MS = 10 * 60_000;
/** Execuções do contato nos 10 min antes que fazem desta um possível robô (o 3º gatilho em 10 min). */
export const LIMITE_ROBO = 2;
const REF_MAX = 512;

export type TipoGatilhoMensagem = "mensagem" | "resposta_story" | "mencao_story" | "link_ref";
export const TIPOS_MENSAGEM: readonly TipoGatilhoMensagem[] = ["link_ref", "mencao_story", "resposta_story", "mensagem"];

export interface MensagemLida {
  remetente: string | null;
  texto: string;
  storyId: string | null;
  mencao: boolean;
  ref: string | null;
  eco: boolean;
  apagada: boolean;
  /** Postback sem referral (botão ou ice breaker sem ref): fora da IG.5/b. */
  botao: boolean;
  em: Date | null;
}

export interface GatilhoMensagem {
  id: string;
  flowId: string;
  kind: TipoGatilhoMensagem;
  allPosts: boolean;
  mediaIds: string[];
  keywords: string[];
  ref: string | null;
  minIntervalSeconds: number;
}

export interface ContextoMensagem {
  contaExternalId: string;
  agora: Date;
  /** Já em ordem: o mais antigo primeiro. */
  gatilhos: GatilhoMensagem[];
  ultimaExecucao: Record<string, Date | undefined>;
  /** Execuções do contato criadas nos 10 min antes de agora. */
  recentes: number;
}

export type MotivoMensagem =
  | "não é mensagem"
  | "própria conta"
  | "mensagem apagada"
  | "botão fora do gatilho"
  | "evento antigo"
  | "possível robô"
  | "sem gatilho"
  | "intervalo mínimo";

export type DecisaoMensagem =
  | { disparar: false; motivo: MotivoMensagem }
  | { disparar: true; gatilho: GatilhoMensagem };

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
const orNull = (v: unknown) => str(v) || null;

function toDate(v: unknown): Date | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  const d = new Date(v < 1e12 ? v * 1000 : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function lerRef(r: unknown): string | null {
  if (!isObj(r) || typeof r.ref !== "string") return null;
  const t = r.ref.trim();
  return t && t.length <= REF_MAX ? t : null;
}

/** Lê um evento de messaging (formato da Meta; ver test-fixtures/meta/instagramMessaging.ts). */
export function lerMensagem(ev: unknown): MensagemLida | null {
  if (!isObj(ev)) return null;
  const vazio = { texto: "", storyId: null, mencao: false, ref: null, eco: false, apagada: false, botao: false };
  const em = toDate(ev.timestamp);
  const remetente = isObj(ev.sender) ? orNull(ev.sender.id) : null;
  if (isObj(ev.message)) {
    const m = ev.message;
    const anexos = Array.isArray(m.attachments) ? m.attachments : [];
    return {
      ...vazio,
      remetente,
      em,
      texto: typeof m.text === "string" ? m.text : "",
      storyId: isObj(m.reply_to) && isObj(m.reply_to.story) ? orNull(m.reply_to.story.id) : null,
      mencao: anexos.some((a: unknown) => isObj(a) && a.type === "story_mention"),
      ref: lerRef(m.referral),
      eco: m.is_echo === true,
      apagada: m.is_deleted === true || m.is_unsupported === true,
    };
  }
  if (isObj(ev.postback)) {
    const ref = lerRef(ev.postback.referral);
    return { ...vazio, remetente, em, ref, botao: !ref };
  }
  if (isObj(ev.referral)) return { ...vazio, remetente, em, ref: lerRef(ev.referral) };
  return null;
}

function casa(g: GatilhoMensagem, m: MensagemLida, tipo: TipoGatilhoMensagem): boolean {
  if (g.kind !== tipo) return false;
  switch (tipo) {
    case "link_ref":
      return g.ref !== null && g.ref.trim() === m.ref;
    case "mencao_story":
      return true;
    case "resposta_story":
      if (!g.allPosts && !(m.storyId !== null && g.mediaIds.includes(m.storyId))) return false;
      return g.keywords.length === 0 || casaPalavra(m.texto, g.keywords);
    case "mensagem":
      return g.keywords.length > 0 && casaPalavra(m.texto, g.keywords);
  }
}

/** Tipos que este evento pode disparar, em ordem de prioridade. */
export function tiposDoEvento(m: MensagemLida): TipoGatilhoMensagem[] {
  const tipos: TipoGatilhoMensagem[] = [];
  if (m.ref) tipos.push("link_ref");
  if (m.mencao) tipos.push("mencao_story");
  if (m.storyId) tipos.push("resposta_story");
  if (!m.mencao && m.texto.trim()) tipos.push("mensagem");
  return tipos;
}

/** Regras do gatilho, sem banco. Uma regra por evento. */
export function decidirMensagem(m: MensagemLida | null, ctx: ContextoMensagem): DecisaoMensagem {
  if (!m) return { disparar: false, motivo: "não é mensagem" };
  if (m.eco || (m.remetente !== null && m.remetente === ctx.contaExternalId)) return { disparar: false, motivo: "própria conta" };
  if (m.apagada) return { disparar: false, motivo: "mensagem apagada" };
  if (m.botao) return { disparar: false, motivo: "botão fora do gatilho" };
  if (!m.em || ctx.agora.getTime() - m.em.getTime() > MAX_IDADE_MS) return { disparar: false, motivo: "evento antigo" };
  if (ctx.recentes >= LIMITE_ROBO) return { disparar: false, motivo: "possível robô" };

  let gatilho: GatilhoMensagem | undefined;
  for (const tipo of tiposDoEvento(m)) {
    gatilho = ctx.gatilhos.find((g) => casa(g, m, tipo));
    if (gatilho) break;
  }
  if (!gatilho) return { disparar: false, motivo: "sem gatilho" };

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
  scope: string;
  external_account_id: string;
  sender_external_id: string | null;
  dedupe_key: string;
  kind: string;
  quando: Date;
  body: unknown;
};

type GatilhoDb = {
  id: string;
  flow_id: string;
  kind: TipoGatilhoMensagem;
  all_posts: boolean;
  media_ids: string[];
  keywords: string[];
  ref: string | null;
  min_interval_seconds: number;
};

export const KINDS_MENSAGEM = new Set(["message", "postback", "referral"]);

export function criarProcessadorMensagem(opts: { db?: Db; agora?: () => Date } = {}): InboundHandler {
  const db = opts.db ?? prisma;
  const relogio = opts.agora ?? (() => new Date());

  return async (item: InboundItem) => {
    // IG.7b/2: resposta a uma execução parada em botões ou pedir dado vai para ela (inclusive "SAIR") e não abre outro fluxo.
    // Entregue (ou já entregue antes, em outro processamento do mesmo item): feito. Execução com resposta ainda não
    // consumida: lança, e o item volta para a fila (sem sobrescrever e sem cair nos gatilhos). Botão de pergunta
    // que ninguém espera mais: ignorado, sem abrir fluxo.
    if (passosV1bOn() && item.channel === "instagram" && (item.kind === "message" || item.kind === "postback") && (await automationsRunOn(db))) {
      const e = await entregarResposta(db, item.id, relogio());
      if (e.tipo === "entregue" || e.tipo === "ja_entregue") {
        logger.info({ itemId: item.id, runId: e.runId, repetido: e.tipo === "ja_entregue" }, "Direct entregue à execução que esperava resposta");
        return "feito";
      }
      if (e.tipo === "ocupada") throw new Error(`execução ${e.runId} ainda não consumiu a resposta anterior; tenta de novo`);
      if (e.tipo === "botao_antigo") return { ignorado: "resposta:botao_antigo" };
    }
    if (!igMessagingTriggersOn()) return "ignorado";
    if (!(await automationsRunOn(db))) return "ignorado";
    if (item.channel !== "instagram" || !KINDS_MENSAGEM.has(item.kind)) return "ignorado";
    // SAIR é da webhook (descadastro na gravação); nunca abre fluxo.
    if (item.optoutCandidate) return "ignorado";
    const agora = relogio();
    const log = (extra: Record<string, unknown>, msg: string) => logger.info({ itemId: item.id, ...extra }, msg);
    const ignorar = (motivo: string, extra: Record<string, unknown> = {}) => {
      log({ motivo, ...extra }, "Direct ignorado");
      return "ignorado" as const;
    };

    const [it] = await db.$queryRaw<ItemDb[]>`
      SELECT i.channel_account_id, i.organization_id, i.client_id, i.scope, i.external_account_id, i.sender_external_id,
        i.dedupe_key, i.kind, coalesce(i.provider_at, i.created_at) AS quando, e.body
      FROM inbound_items i LEFT JOIN inbound_events e ON e.id = i.event_id
      WHERE i.id = ${item.id}::bigint`;
    if (!it || !KINDS_MENSAGEM.has(it.kind)) return ignorar("não é mensagem");
    const contaId = it.channel_account_id;
    if (!contaId || it.scope !== "CLIENT" || !it.client_id || !it.organization_id) return ignorar("sem cliente", { contaId });
    if (it.body == null) return ignorar("sem corpo", { contaId });

    const ev = acharMessaging(it.body, it.external_account_id, it.dedupe_key);
    const lida = ev ? lerMensagem(ev) : null;
    const m = lida ? { ...lida, em: lida.em ?? it.quando } : null;
    // O remetente vem do item (o mesmo que a webhook gravou); o do corpo só confere.
    const remetente = it.sender_external_id;
    if (m && remetente && m.remetente && m.remetente !== remetente && !m.eco) return ignorar("remetente diferente", { contaId });
    const triggerKey = it.dedupe_key;

    // Reprocessamento (aluguel vencido): a execução deste evento já existe.
    const [ja] = await db.$queryRaw<Array<{ flow_id: string }>>`
      SELECT flow_id FROM automation_runs WHERE client_id = ${it.client_id} AND trigger_key = ${triggerKey} LIMIT 1`;
    if (ja) {
      log({ contaId, flowId: ja.flow_id, motivo: "já disparado" }, "Direct já tinha execução");
      return "feito";
    }

    const gatilhos = await db.$queryRaw<GatilhoDb[]>`
      SELECT t.id, t.flow_id, t.kind, t.all_posts, t.media_ids, t.keywords, t.ref, t.min_interval_seconds
      FROM automation_triggers t
      JOIN automation_flows f ON f.id = t.flow_id AND f.client_id = t.client_id
      WHERE t.kind IN ('mensagem', 'resposta_story', 'mencao_story', 'link_ref') AND t.enabled
        AND t.client_id = ${it.client_id} AND t.organization_id = ${it.organization_id}
        AND f.organization_id = ${it.organization_id} AND f.status = 'no_ar' AND f.current_version_id IS NOT NULL
        AND (f.channel_account_id IS NULL OR f.channel_account_id = ${contaId})
      ORDER BY t.created_at, t.id`;

    let recentes = 0;
    const ultimaExecucao: Record<string, Date> = {};
    if (m && remetente) {
      const runs = await db.$queryRaw<Array<{ flow_id: string; ultima: Date; recentes: number }>>`
        SELECT r.flow_id, max(r.created_at) AS ultima,
          count(*) FILTER (WHERE r.created_at >= ${new Date(agora.getTime() - JANELA_ROBO_MS)})::int AS recentes
        FROM automation_runs r
        JOIN channel_contacts ct ON ct.id = r.channel_contact_id
        WHERE ct.channel_account_id = ${contaId} AND ct.external_id = ${remetente} AND r.client_id = ${it.client_id}
        GROUP BY r.flow_id`;
      for (const x of runs) {
        ultimaExecucao[x.flow_id] = x.ultima;
        recentes += x.recentes;
      }
    }

    const d = decidirMensagem(m, {
      contaExternalId: it.external_account_id,
      agora,
      gatilhos: gatilhos.map((g) => ({
        id: g.id, flowId: g.flow_id, kind: g.kind, allPosts: g.all_posts, mediaIds: g.media_ids, keywords: g.keywords, ref: g.ref, minIntervalSeconds: g.min_interval_seconds,
      })),
      ultimaExecucao,
      recentes,
    });
    if (!d.disparar) return ignorar(d.motivo, { contaId, gatilhos: gatilhos.length, recentes });
    if (!m || !remetente) return ignorar("sem remetente", { contaId });

    const clientId = it.client_id;
    const organizationId = it.organization_id;
    const tipo = d.gatilho.kind;
    // IG.4b: origem ref só pelo ig.me; a primeira origem vence.
    const origemKind = tipo === "link_ref" ? "ref" : null;
    const origemRef = tipo === "link_ref" ? m.ref : null;
    // Direct, resposta e menção em Story, referral e postback com ref contam como entrada da pessoa e abrem a
    // janela de 24 h (referral e postback: DOC no Messenger, INFERIDO no Instagram). O envio (instagram.send) lê
    // last_inbound_at, então ele é gravado aqui também para o ig.me.
    const ultimaEntrada = new Date(Math.min(m.em!.getTime(), agora.getTime()));
    const res = await db.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO channel_contacts (id, channel_account_id, client_id, organization_id, channel, external_id, updated_at,
          origin_kind, origin_ref, origin_at, last_inbound_at)
        VALUES (${genId("ctt")}, ${contaId}, ${clientId}, ${organizationId}, 'instagram', ${remetente}, ${agora},
          ${origemKind}, ${origemRef}, ${origemKind ? agora : null}, ${ultimaEntrada})
        ON CONFLICT (channel_account_id, external_id) DO UPDATE SET
          origin_kind = coalesce(channel_contacts.origin_kind, EXCLUDED.origin_kind),
          origin_ref = CASE WHEN channel_contacts.origin_kind IS NULL THEN EXCLUDED.origin_ref ELSE channel_contacts.origin_ref END,
          origin_at = CASE WHEN channel_contacts.origin_kind IS NULL THEN EXCLUDED.origin_at ELSE channel_contacts.origin_at END,
          last_inbound_at = GREATEST(channel_contacts.last_inbound_at, EXCLUDED.last_inbound_at),
          updated_at = EXCLUDED.updated_at
          WHERE channel_contacts.client_id = EXCLUDED.client_id`;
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
        // Menção e ig.me não têm texto; a mídia da menção nunca entra.
        evento: { id: triggerKey, tipo: "mensagem", texto: tipo === "mencao_story" || tipo === "link_ref" ? "" : m.texto, em: m.em! },
        triggerKey,
        agora,
        gatilhoCasado: tipo,
      });
      if (!r.criada) {
        const [ja2] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM automation_runs WHERE flow_id = ${d.gatilho.flowId} AND trigger_key = ${triggerKey}`;
        if (ja2) return { criada: true, runId: ja2.id, semContato: false };
      }
      return { criada: r.criada, runId: r.runId, semContato: false };
    });

    const base = { contaId, flowId: d.gatilho.flowId, gatilhoId: d.gatilho.id, tipo };
    if (res.semContato) return ignorar("contato de outro cliente", base);
    if (!res.criada) return ignorar("execução não criada", base);
    log({ ...base, runId: res.runId }, "Direct disparou o fluxo");
    return "feito";
  };
}

/**
 * Processador único do Instagram: comentário (IG.5/a) e Direct, Story e ig.me (IG.5/b).
 * Não é registrado no boot; quem ligar o ciclo de entrada do Instagram registra este.
 */
export function criarProcessadorInstagram(opts: { db?: Db; agora?: () => Date } = {}): InboundHandler {
  const comentario = criarProcessadorComentario(opts);
  const mensagem = criarProcessadorMensagem(opts);
  return async (item) => {
    if (item.kind === "comment") return comentario(item);
    if (KINDS_MENSAGEM.has(item.kind)) return mensagem(item);
    return "ignorado";
  };
}
