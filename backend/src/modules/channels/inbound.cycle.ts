/**
 * Ciclo único de entrada (IG.2q): aluga itens de inbound_items, chama o processador do canal
 * fora da transação, grava o resultado e limpa o corpo dos eventos (D90 provisória).
 * Nenhum processador é registrado aqui; no boot, o do WhatsApp (channels/whatsappInbound.agenda.ts, 1.9-boot) e,
 * com IG_INBOUND_PROCESS_ENABLED=1, o do Instagram (instagram/igInbound.agenda.ts, IG.poll).
 * SQL cru: o cliente Prisma gerado pode não ter as tabelas inbound_*.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../services/db.js";
import { flag } from "../../config/flags.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming } from "../../utils/shutdown.js";
import { gravarSaidaMestre, handleMasterInboundReply, MARCA_SAIDA_MESTRE, masterRepliesEnabled } from "./masterReplies.js";
import { optoutDiretoEnabled, saidaSemPerguntaAtiva, suppressionRevokeEnabled } from "../whatsapp/optout.js";
import { horaDeVarrer, varrerPedidosSemResposta } from "../whatsapp/descadastroDireto.js";
import { automationsRunOn, contasAutomacao } from "./sendAllowed.js";

export type InboundChannel = "instagram" | "whatsapp";

export interface InboundItem {
  id: string;
  channel: InboundChannel;
  externalAccountId: string;
  senderExternalId: string | null;
  clientId: string | null;
  kind: string;
  optoutCandidate: boolean;
  eventId: string | null;
}

export type InboundResult = "feito" | "ignorado";
/**
 * Ignorado com motivo gravado em last_error (ex.: "adiado:echo"). Motivo só com letras minúsculas, "_" e ":",
 * nunca dado pessoal. Serve para uma tarefa futura devolver esses itens a 'recebido' (1.9/1).
 */
export type InboundIgnoredWithReason = { ignorado: string };
/** 1.10b-2: feito com marca em last_error (mesmo formato do motivo), para o contador. Ex.: "optout:atrasado". */
export type InboundDoneWithMark = { feito: string };
export type InboundHandler = (item: InboundItem) => Promise<InboundResult | InboundIgnoredWithReason | InboundDoneWithMark>;

export const MOTIVO_IGNORADO_RE = /^[a-z_]{1,24}(:[a-z_]{1,24})?$/;

type Outcome = InboundResult | InboundIgnoredWithReason | InboundDoneWithMark | { error: string };

function validarResposta(r: unknown): Outcome {
  if (r === "feito" || r === "ignorado") return r;
  const m = (r as { ignorado?: unknown } | null)?.ignorado;
  if (typeof m === "string" && MOTIVO_IGNORADO_RE.test(m)) return { ignorado: m };
  const f = (r as { feito?: unknown } | null)?.feito;
  if (typeof f === "string" && MOTIVO_IGNORADO_RE.test(f)) return { feito: f };
  return { error: "resposta inválida do processador" };
}

export interface InboundCycleCounts {
  alugados: number;
  feitos: number;
  ignorados: number;
  falhas: number;
  falhouDeVez: number;
  pulados: number;
  corposLimpos: number;
  eventosApagados: number;
}

/** Itens por (canal, conta externa) por ciclo; INFERÊNCIA, L383 (b). */
export const PER_ACCOUNT = 20;
/** Itens por ciclo no total; INFERÊNCIA. */
export const BATCH = 100;
export const MAX_ATTEMPTS = 5;
export const LEASE_MS = 10 * 60_000;
export const RETRY_BASE_MS = 60_000;
export const MAX_AGE_MS = 24 * 3600_000;
/** D90 provisória: corpo some no máximo 7 dias depois da chegada. */
export const BODY_MAX_AGE_MS = 7 * 24 * 3600_000;
const PURGE_CHUNK = 500;
const PURGE_MAX_ROUNDS = 10;

type Db = typeof prisma;

const handlers = new Map<InboundChannel, InboundHandler>();
/** Canais registrados com exigeMotor: o ciclo não aluga nem expira item deles com automations.run desligada. */
const exigemMotor = new Set<InboundChannel>();

export function registerInboundHandler(channel: InboundChannel, fn: InboundHandler, o: { exigeMotor?: boolean } = {}): void {
  handlers.set(channel, fn);
  if (o.exigeMotor) exigemMotor.add(channel);
  else exigemMotor.delete(channel);
}

export function resetInboundHandlersForTest(): void {
  handlers.clear();
  exigemMotor.clear();
}

/** Espera depois da falha número `attempts` (1, 2, 4, 8... vezes a base). */
export function retryDelayMs(attempts: number, baseMs = RETRY_BASE_MS): number {
  return baseMs * 2 ** Math.max(0, attempts - 1);
}

export interface Candidate {
  id: string;
  channel: string;
  externalAccountId: string;
  optoutCandidate: boolean;
  /** provider_at, ou created_at quando o provedor não mandou hora. */
  orderAt: Date;
}

/**
 * Escolhe o lote: descadastro primeiro, depois rodízio entre contas (o 1º de cada conta,
 * depois o 2º...), no máximo perAccount por conta e batch no total.
 */
export function pickFair<T extends Candidate>(cands: T[], perAccount = PER_ACCOUNT, batch = BATCH): T[] {
  const byTime = (a: T, b: T) => a.orderAt.getTime() - b.orderAt.getTime() || cmpId(a.id, b.id);
  const sorted = [...cands].sort((a, b) => Number(b.optoutCandidate) - Number(a.optoutCandidate) || byTime(a, b));
  const rank = new Map<T, number>();
  const seen = new Map<string, number>();
  for (const c of sorted) {
    const k = `${c.channel}:${c.externalAccountId}`;
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    rank.set(c, n);
  }
  return sorted
    .filter((c) => rank.get(c)! <= perAccount)
    .sort((a, b) => Number(b.optoutCandidate) - Number(a.optoutCandidate) || rank.get(a)! - rank.get(b)! || byTime(a, b))
    .slice(0, batch);
}

function cmpId(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

type ItemRow = {
  id: bigint;
  channel: InboundChannel;
  external_account_id: string;
  sender_external_id: string | null;
  client_id: string | null;
  organization_id: string | null;
  scope: string;
  kind: string;
  dedupe_key: string;
  optout_candidate: boolean;
  event_id: bigint | null;
  attempts: number;
  order_at: Date;
};

const zero = (): InboundCycleCounts => ({
  alugados: 0, feitos: 0, ignorados: 0, falhas: 0, falhouDeVez: 0, pulados: 0, corposLimpos: 0, eventosApagados: 0,
});

function logFinalFailure(it: { id: bigint | string; channel: string; kind: string; optout_candidate: boolean }): void {
  const ctx = { itemId: String(it.id), canal: it.channel, tipo: it.kind };
  if (it.optout_candidate) logger.error(ctx, "Entrada: descadastro falhou de vez");
  else logger.warn(ctx, "Entrada: item falhou de vez");
}

/**
 * Item preso há mais de 24 h, ou aluguel vencido na última tentativa, vira falhou.
 * 1.9-boot (R1): SAIR do WhatsApp com tratamento que não depende da idade não passa pelo teto de 24 h
 * (o SAIR nunca se perde): do cliente no descadastro direto (saidaSemPerguntaAtiva) e do mestre com a V3.17
 * (masterRepliesEnabled). Só sai daqui como 'falhou' depois de MAX_ATTEMPTS tentativas com erro.
 */
async function expireStuck(db: Db, channels: string[], now: Date, restricao: Restricao = null): Promise<number> {
  const cutoff = new Date(now.getTime() - MAX_AGE_MS);
  const cloudDisabled = flag("WHATSAPP_CLOUD_WEBHOOK_DISABLED");
  const direto = saidaSemPerguntaAtiva();
  const mestre = masterRepliesEnabled();
  const rows = await db.$queryRaw<Array<{ id: bigint; channel: string; kind: string; optout_candidate: boolean }>>`
    UPDATE inbound_items SET state = 'falhou', locked_until = NULL, updated_at = ${now},
      last_error = CASE WHEN state = 'processando' AND attempts >= ${MAX_ATTEMPTS} THEN 'aluguel venceu na última tentativa' ELSE 'passou de 24 h' END
    WHERE channel = ANY(${channels})
      AND NOT (${cloudDisabled} AND channel = 'whatsapp' AND coalesce(meta_app_key, '') = 'whatsapp_cloud')
      AND (state = 'recebido' OR (state = 'processando' AND locked_until <= ${now}))
      ${FORA_DA_LISTA(restricao, "")}
      AND ((created_at < ${cutoff} AND NOT (channel = 'whatsapp' AND optout_candidate
              AND ((scope = 'CLIENT' AND ${direto}) OR (scope = 'MASTER' AND ${mestre}))))
        OR (state = 'processando' AND attempts >= ${MAX_ATTEMPTS}))
    RETURNING id, channel, kind, optout_candidate`;
  rows.forEach(logFinalFailure);
  return rows.length;
}

/**
 * AUTOMATIONS_ACCOUNTS: item de canal com exigeMotor (Instagram) de conta fora da lista não é alugado nem expira
 * (fica em 'recebido', como com automations.run desligada). Sem lista ou sem canal restrito: nada muda.
 */
type Restricao = { canais: string[]; contas: string[] } | null;
const FORA_DA_LISTA = (r: Restricao, alias: "" | "i.") =>
  r === null
    ? Prisma.empty
    : Prisma.sql`AND NOT (${Prisma.raw(`${alias}channel`)} = ANY(${r.canais}::text[])
        AND NOT (coalesce(${Prisma.raw(`${alias}channel_account_id`)}, '') = ANY(${r.contas}::text[])))`;

const ELIGIBLE = (now: Date) => Prisma.sql`
  i.attempts < ${MAX_ATTEMPTS}
  AND ((i.state = 'recebido' AND (i.locked_until IS NULL OR i.locked_until <= ${now}))
    OR (i.state = 'processando' AND i.locked_until <= ${now}))`;

/** Transação curta, só banco: escolhe, trava a linha e o contato, marca processando. */
async function claim(db: Db, channels: string[], now: Date, perAccount: number, batch: number, restricao: Restricao = null) {
  const cloudDisabled = flag("WHATSAPP_CLOUD_WEBHOOK_DISABLED");
  return db.$transaction(async (tx) => {
    // Ordem por contato: (canal, conta externa, remetente), nunca channel_account_id (3.04).
    const pool = await tx.$queryRaw<Array<ItemRow & { rn: bigint }>>`
      WITH c AS (
        SELECT i.id, i.channel, i.external_account_id, i.optout_candidate,
          coalesce(i.provider_at, i.created_at) AS order_at,
          row_number() OVER (PARTITION BY i.channel, i.external_account_id
            ORDER BY i.optout_candidate DESC, coalesce(i.provider_at, i.created_at), i.id) AS rn
        FROM inbound_items i
        WHERE i.channel = ANY(${channels}) AND ${ELIGIBLE(now)} ${FORA_DA_LISTA(restricao, "i.")}
          AND NOT (${cloudDisabled} AND i.channel = 'whatsapp' AND coalesce(i.meta_app_key, '') = 'whatsapp_cloud')
          AND (i.optout_candidate OR NOT EXISTS (
            SELECT 1 FROM inbound_items o
            WHERE o.channel = i.channel AND o.external_account_id = i.external_account_id
              AND o.sender_external_id IS NOT DISTINCT FROM i.sender_external_id
              AND o.state IN ('recebido', 'processando') AND o.id <> i.id
              AND (coalesce(o.provider_at, o.created_at), o.id) < (coalesce(i.provider_at, i.created_at), i.id)))
      )
      SELECT * FROM c WHERE rn <= ${perAccount}
      ORDER BY optout_candidate DESC, rn, order_at, id
      LIMIT ${batch * 2}`;
    if (pool.length === 0) return { items: [] as ItemRow[], pulados: 0 };

    const locked = await tx.$queryRaw<ItemRow[]>`
      SELECT i.id, i.channel, i.external_account_id, i.sender_external_id, i.client_id, i.kind,
        i.optout_candidate, i.event_id, i.attempts, coalesce(i.provider_at, i.created_at) AS order_at
      FROM inbound_items i
      WHERE i.id = ANY(${pool.map((r) => r.id.toString())}::bigint[]) AND ${ELIGIBLE(now)}
      FOR UPDATE SKIP LOCKED`;
    const picked = pickFair(
      locked.map((r) => ({ row: r, id: r.id.toString(), channel: r.channel, externalAccountId: r.external_account_id, optoutCandidate: r.optout_candidate, orderAt: r.order_at })),
      perAccount,
      batch,
    );

    const ids: string[] = [];
    let pulados = 0;
    for (const c of picked) {
      if (stopClaiming()) break;
      const r = c.row;
      const [lk] = await tx.$queryRaw<Array<{ ok: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(
          ${r.channel} || ':' || ${r.external_account_id} || ':' || ${r.sender_external_id ?? ""}, 0)) AS ok`;
      if (lk?.ok) ids.push(c.id);
      else pulados++;
    }
    if (ids.length === 0) return { items: [] as ItemRow[], pulados };

    const leaseUntil = new Date(now.getTime() + LEASE_MS);
    const items = await tx.$queryRaw<ItemRow[]>`
      UPDATE inbound_items SET state = 'processando', attempts = attempts + 1,
        locked_until = ${leaseUntil}, updated_at = ${now}
      WHERE id = ANY(${ids}::bigint[])
      RETURNING id, channel, external_account_id, sender_external_id, client_id, organization_id, scope, kind,
        dedupe_key, optout_candidate, event_id, attempts, coalesce(provider_at, created_at) AS order_at`;
    const order = new Map(ids.map((id, n) => [id, n]));
    items.sort((a, b) => order.get(a.id.toString())! - order.get(b.id.toString())!);
    return { items, pulados };
  }, { timeout: 15_000 });
}

/** Grava o fim do item; o filtro por attempts ignora um aluguel que já foi tomado por outro ciclo. */
async function finish(db: Db, it: ItemRow, outcome: Outcome, now: Date, out: InboundCycleCounts) {
  if (typeof outcome === "object" && "ignorado" in outcome) {
    const motivo = outcome.ignorado;
    await db.$executeRaw`
      UPDATE inbound_items SET state = 'ignorado', locked_until = NULL, last_error = ${motivo}, updated_at = ${now}
      WHERE id = ${it.id} AND state = 'processando' AND attempts = ${it.attempts}`;
    out.ignorados++;
    return;
  }
  if (typeof outcome === "object" && "feito" in outcome) {
    await db.$executeRaw`
      UPDATE inbound_items SET state = 'feito', locked_until = NULL, last_error = ${outcome.feito}, updated_at = ${now}
      WHERE id = ${it.id} AND state = 'processando' AND attempts = ${it.attempts}`;
    out.feitos++;
    return;
  }
  if (typeof outcome === "string") {
    await db.$executeRaw`
      UPDATE inbound_items SET state = ${outcome}, locked_until = NULL, last_error = NULL, updated_at = ${now}
      WHERE id = ${it.id} AND state = 'processando' AND attempts = ${it.attempts}`;
    if (outcome === "feito") out.feitos++;
    else out.ignorados++;
    return;
  }
  out.falhas++;
  if (it.attempts >= MAX_ATTEMPTS) {
    const n = await db.$executeRaw`
      UPDATE inbound_items SET state = 'falhou', locked_until = NULL, last_error = ${outcome.error}, updated_at = ${now}
      WHERE id = ${it.id} AND state = 'processando' AND attempts = ${it.attempts}`;
    if (n > 0) {
      out.falhouDeVez++;
      logFinalFailure(it);
    }
    return;
  }
  const retryAt = new Date(now.getTime() + retryDelayMs(it.attempts));
  await db.$executeRaw`
    UPDATE inbound_items SET state = 'recebido', locked_until = ${retryAt}, last_error = ${outcome.error}, updated_at = ${now}
    WHERE id = ${it.id} AND state = 'processando' AND attempts = ${it.attempts}`;
}

function toItem(r: ItemRow): InboundItem {
  return {
    id: r.id.toString(),
    channel: r.channel,
    externalAccountId: r.external_account_id,
    senderExternalId: r.sender_external_id,
    clientId: r.client_id,
    kind: r.kind,
    optoutCandidate: r.optout_candidate,
    eventId: r.event_id === null ? null : r.event_id.toString(),
  };
}

/**
 * Apaga o corpo do evento sem item pendente ou com mais de 7 dias (D90 provisória)
 * e apaga o evento sem item com mais de 24 h. Lotes de PURGE_CHUNK, até PURGE_MAX_ROUNDS.
 */
export async function cleanupInboundBodies(now: Date = new Date(), db: Db = prisma): Promise<{ corposLimpos: number; eventosApagados: number }> {
  const bodyCutoff = new Date(now.getTime() - BODY_MAX_AGE_MS);
  const eventCutoff = new Date(now.getTime() - MAX_AGE_MS);
  let corposLimpos = 0;
  let eventosApagados = 0;
  for (let round = 0; round < PURGE_MAX_ROUNDS; round++) {
    const n = await db.$executeRaw`
      UPDATE inbound_events SET body = NULL, body_purged_at = ${now}
      WHERE id IN (
        SELECT e.id FROM inbound_events e
        WHERE e.body IS NOT NULL
          AND (e.received_at < ${bodyCutoff} OR NOT EXISTS (
            SELECT 1 FROM inbound_items i WHERE i.event_id = e.id AND i.state IN ('recebido', 'processando')))
        LIMIT ${PURGE_CHUNK} FOR UPDATE SKIP LOCKED)`;
    corposLimpos += n;
    if (n < PURGE_CHUNK) break;
  }
  for (let round = 0; round < PURGE_MAX_ROUNDS; round++) {
    const n = await db.$executeRaw`
      DELETE FROM inbound_events WHERE id IN (
        SELECT e.id FROM inbound_events e
        WHERE e.received_at < ${eventCutoff}
          AND NOT EXISTS (SELECT 1 FROM inbound_items i WHERE i.event_id = e.id)
        LIMIT ${PURGE_CHUNK} FOR UPDATE SKIP LOCKED)`;
    eventosApagados += n;
    if (n < PURGE_CHUNK) break;
  }
  return { corposLimpos, eventosApagados };
}

export interface InboundCycleOptions {
  now?: Date;
  perAccount?: number;
  batch?: number;
  db?: Db;
  handlers?: ReadonlyMap<InboundChannel, InboundHandler>;
  /** Padrão true. O agendador do boot limpa os corpos no máximo 1x por minuto (1.9-boot, R4). */
  limparCorpos?: boolean;
  /**
   * Canais de `handlers` que exigem o motor (o processador do Instagram): com AUTOMATIONS_ACCOUNTS preenchida, item
   * deles de conta fora da lista não é alugado nem expira. Sem `handlers`, vale o registro global (exigeMotor).
   */
  exigeMotor?: readonly InboundChannel[];
}

/** Uma rodada: teto de 24 h, aluguel, processadores um a um, limpeza do corpo. */
export async function runInboundCycleOnce(opts: InboundCycleOptions = {}): Promise<InboundCycleCounts> {
  const now = opts.now ?? new Date();
  const db = opts.db ?? prisma;
  const out = zero();
  const activeHandlers = opts.handlers ?? handlers;
  let channels: string[] = [...activeHandlers.keys()];
  // IG.poll (rev1 P2-01): canal registrado com exigeMotor (o processador do Instagram) não é alugado nem expira com
  // o motor parado (automations.run), em nenhum ciclo que use o registro global; os itens esperam em 'recebido'.
  // O WhatsApp (e o SAIR dele) segue igual.
  if (!opts.handlers && channels.some((c) => exigemMotor.has(c as InboundChannel)) && !(await automationsRunOn(db))) {
    channels = channels.filter((c) => !exigemMotor.has(c as InboundChannel));
  }

  // AUTOMATIONS_ACCOUNTS: com a lista preenchida, o mesmo vale por conta para os canais com exigeMotor.
  const contas = contasAutomacao();
  const restritos = channels.filter((c) => (opts.handlers ? (opts.exigeMotor ?? []).includes(c as InboundChannel) : exigemMotor.has(c as InboundChannel)));
  const restricao: Restricao = contas && restritos.length > 0 ? { canais: restritos, contas } : null;

  if (channels.length > 0) {
    out.falhouDeVez += await expireStuck(db, channels, now, restricao);
    if (!stopClaiming()) {
      const { items, pulados } = await claim(db, channels, now, opts.perAccount ?? PER_ACCOUNT, opts.batch ?? BATCH, restricao);
      out.alugados = items.length;
      out.pulados = pulados;
      for (const it of items) {
        const fn = activeHandlers.get(it.channel);
        let outcome: Outcome;
        try {
          if (it.channel === "whatsapp" && it.scope === "MASTER" && it.kind === "message") {
            if (masterRepliesEnabled()) {
              const r = await handleMasterInboundReply(db, {
                id: it.id,
                organizationId: it.organization_id,
                externalAccountId: it.external_account_id,
                senderExternalId: it.sender_external_id,
                dedupeKey: it.dedupe_key,
                optoutCandidate: it.optout_candidate,
                eventId: it.event_id,
              });
              outcome = r.outcome;
            } else if (it.optout_candidate && optoutDiretoEnabled() && it.organization_id && it.sender_external_id) {
              // FIX-cloud-sair: com o descadastro direto da 1.10b-2 (decisão do dono: o SAIR nunca se perde), o SAIR
              // no mestre sem a V3.17 grava a supressão da organização (D28) e cancela a fila, sem tarefa nem resposta.
              const r = await gravarSaidaMestre(db, { itemId: it.id, organizationId: it.organization_id, sender: it.sender_external_id }, now);
              outcome = r ? { feito: MARCA_SAIDA_MESTRE } : { ignorado: "adiado:optout_mestre" };
            } else {
              // 1.9-boot: SAIR no mestre sem a V3.17 (e sem a 1.10b-2) não é tratado nem some; a retenção guarda o
              // item com optout_candidate fora de 'feito' (entradaRetencao.ts) até a chave do mestre ligar.
              outcome = it.optout_candidate ? { ignorado: "adiado:optout_mestre" } : "ignorado";
            }
          } else {
            if (!fn) throw new Error("sem processador");
            outcome = validarResposta(await fn(toItem(it)));
          }
        } catch (err) {
          // Só o tipo do erro: a mensagem pode trazer dado pessoal.
          outcome = { error: `falha no processador (${String((err as Error)?.name ?? "Error").slice(0, 40)})` };
        }
        await finish(db, it, outcome, now, out);
      }
    }
  }

  // 1.10b-2: SAIR sem SIM em 24 h vira descadastro (varredor no próprio ciclo, sem agendador novo).
  if (activeHandlers.has("whatsapp") && optoutDiretoEnabled() && suppressionRevokeEnabled() && !stopClaiming() && horaDeVarrer(now)) {
    try {
      const v = await varrerPedidosSemResposta(db, now);
      if (v.vistos > 0) logger.info({ ...v }, "Entrada WhatsApp: varredor do SAIR sem resposta");
    } catch (err) {
      logger.error({ err: String((err as Error)?.name ?? "Error").slice(0, 40) }, "Entrada WhatsApp: varredor do SAIR falhou");
    }
  }

  if (opts.limparCorpos !== false) {
    const cl = await cleanupInboundBodies(now, db);
    out.corposLimpos = cl.corposLimpos;
    out.eventosApagados = cl.eventosApagados;
  }
  if (out.alugados + out.falhouDeVez + out.corposLimpos + out.eventosApagados > 0) {
    logger.info({ ...out }, "Entrada: ciclo concluído");
  }
  return out;
}
