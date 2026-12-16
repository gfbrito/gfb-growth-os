/**
 * 1B.14: qualidade e nível de envio do número mestre oficial pelo webhook `phone_number_quality_update`.
 * - Tudo atrás de WHATSAPP_MASTER_QUALITY_ENABLED=1 (desligada por padrão).
 * - Sem migração: grava qualidade e nível em app_settings por organização+conta (`whatsapp.master.quality:<cloudAccountId>`),
 *   no mesmo padrão do teto diário (masterCap.ts). As colunas em whatsapp_cloud_accounts ainda não existem.
 * - Idempotência e ordem:
 *   - No webhook, só eventos recém-inseridos em inbound_items (RETURNING dedupe_key) são processados (reentrega = noop).
 *   - `entry.time` (quando presente) funciona como ordem monotônica: evento mais antigo que o último aplicado é ignorado.
 *   - A marca de corte do amarelo (`yellowCapCutAt`) só é limpa quando a qualidade volta a GREEN (mesmo passando por RED).
 * - Nomes da Meta (DECISAO PROVISÓRIA até V3.12):
 *   - Aceita `max_daily_conversation_per_phone` (singular da Meta) e `max_daily_conversations_per_phone` (plural), além de cores.
 *   - Na conta mestre certa: `FLAGGED` conta como `RED` (qualidade baixa -> desliga `master.send`, registra governance_events,
 *     alerta crítico e push aos OWNER); o caminho amarelo (corta o teto pela metade 1x por degradação e avisa) vale só quando
 *     o evento trouxer `YELLOW`/`MEDIUM` explicitamente; `DOWNGRADE` (ou redução de tier) também desliga `master.send`.
 *   - `UNFLAGGED`, `UPGRADE` e `ONBOARDING` nunca religam `master.send` nem sobem o teto.
 * - Sem conta MASTER única no WABA:
 *   - 2 ou mais contas MASTER no WABA (ativas ou inativas): pausa `master.send` em `RED`/`FLAGGED`/`DOWNGRADE` e sempre gera
 *     log + alerta crítico "evento de qualidade sem conta única".
 *   - WABA só com conta MASTER inativa (DECISAO PROVISÓRIA): gera log + alerta crítico, sem pausar `master.send`.
 *   - WABA sem nenhuma conta MASTER, ativa ou não (ex.: WABA desconhecido ou conta CLIENT inativa): só log e aviso, não pausa.
 * - Chave global `master.send` pela rota (DECISAO PROVISÓRIA):
 *   - Apenas SUPER_ADMIN irrestrito pode religar ou desligar `master.send`; OWNER e ADMIN recebem 403.
 *   - Grava `governance_events` na organização da conta alvo e também na organização da conta que foi pausada.
 * - Nunca grava nem registra telefone (`display_phone_number`) ou token em logs, app_settings, alertas ou push.
 * - Sem import de services/db.js, config/env.ts, push.vapid.ts ou utils/logger.ts no topo (unitário roda sem variáveis).
 */
import { createHash } from "node:crypto";
import {
  MASTER_DAILY_CAP_DEFAULT,
  MASTER_DAILY_CAP_HARD_MAX,
  MASTER_DAILY_CAP_MIN,
  masterCapKey,
} from "./masterCap.js";

/** Organização de chaves globais em app_settings (mesmo valor de push.vapid.ts::SYSTEM_ORG). */
export const MASTER_SYSTEM_ORG = "_system";
export const MASTER_QUALITY_KEY_PREFIX = "whatsapp.master.quality:";
export const MASTER_SEND_SWITCH_KEY = "master.send";

/** "1" indica que a chave WHATSAPP_MASTER_QUALITY_ENABLED está ligada no ambiente. */
export function masterQualityEnabled(): boolean {
  return process.env.WHATSAPP_MASTER_QUALITY_ENABLED === "1";
}

export function masterQualityKey(cloudAccountId: string): string {
  return `${MASTER_QUALITY_KEY_PREFIX}${cloudAccountId}`;
}

export type MasterQualityRating = "GREEN" | "YELLOW" | "RED" | "UNKNOWN";

export interface MasterQualityState {
  qualityRating: MasterQualityRating;
  previousQualityRating: MasterQualityRating | null;
  messagingLimit: string | null;
  previousMessagingLimit: string | null;
  maxDailyConversations: number | null;
  lastEvent: string | null;
  lastEventHash: string | null;
  /** Último `entry.time` (Unix segundos) aplicado; eventos estritamente anteriores são ignorados. */
  lastEntryTime: number | null;
  /** Carimbo do corte de 50% por degradação amarela; só limpa ao voltar para GREEN (preservado em RED). */
  yellowCapCutAt: string | null;
  updatedAt: string;
}

export interface PhoneQualityWebhookUpdate {
  wabaId: string;
  phoneNumberId: string | null;
  event: string | null;
  qualityRating: MasterQualityRating | null;
  messagingLimit: string | null;
  previousLimit: string | null;
  maxDailyConversations: number | null;
  entryTime: number | null;
  eventHash: string;
  /** Mesmo dedupe_key gravado em `inbound_items` por `splitWhatsAppBody`. */
  dedupeKey: string;
}

export interface MasterQualityTransition {
  idempotentNoop: boolean;
  ignoredOutOfOrder: boolean;
  nextState: MasterQualityState;
  becameRed: boolean;
  limitDowngraded: boolean;
  shouldDisableMasterSend: boolean;
  shouldAlertCritical: boolean;
  shouldCutCapInHalf: boolean;
  shouldAlertYellow: boolean;
}

export interface MasterQualityLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
}

export interface MasterQualityOwnerPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export type MasterQualityPostAction =
  | {
      kind: "account";
      organizationId: string;
      cloudAccountId: string;
      qualityRating: MasterQualityRating;
      previousQualityRating: MasterQualityRating | null;
      messagingLimit: string | null;
      previousMessagingLimit: string | null;
      event: string | null;
      becameRed: boolean;
      limitDowngraded: boolean;
      masterSendDisabledNow: boolean;
      disableReason: string | null;
      disabledAtIso: string | null;
      shouldAlertCritical: boolean;
      shouldAlertYellow: boolean;
      capBefore: number | null;
      capAfter: number | null;
    }
    | {
      kind: "ambiguous";
      reason: "multiple_masters" | "inactive_master";
      wabaId: string;
      candidateCount: number;
      candidateOrgIds: string[];
      qualityRating: MasterQualityRating | null;
      messagingLimit: string | null;
      event: string | null;
      masterSendDisabledNow: boolean;
      disableReason: string | null;
      disabledAtIso: string | null;
    }
  | {
      kind: "unknown_waba";
      wabaId: string;
      qualityRating: MasterQualityRating | null;
      messagingLimit: string | null;
      event: string | null;
    };

export interface MasterQualityPostHooks {
  log?: MasterQualityLogger;
  alertOps?: (key: string, message: string) => Promise<void> | void;
  notifyOwners?: (organizationId: string, payload: MasterQualityOwnerPushPayload) => Promise<void> | void;
  sendPush?: (userIds: string[], payload: MasterQualityOwnerPushPayload) => Promise<unknown>;
  db?: Awaited<typeof import("../../services/db.js")>["prisma"];
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function nonEmptyStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function positiveInt(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Normaliza a avaliação de qualidade da Meta (GREEN/HIGH, YELLOW/MEDIUM, RED/LOW, UNKNOWN). */
export function normalizeQualityRating(raw: unknown): MasterQualityRating | null {
  const s = nonEmptyStr(raw)?.toUpperCase();
  if (!s) return null;
  if (s === "GREEN" || s === "HIGH") return "GREEN";
  if (s === "YELLOW" || s === "MEDIUM") return "YELLOW";
  if (s === "RED" || s === "LOW") return "RED";
  if (s === "UNKNOWN") return "UNKNOWN";
  return null;
}

/** Normaliza o nível de envio (messaging limit tier) da Meta, ex.: TIER_250, TIER_1K, TIER_10K, TIER_UNLIMITED. */
export function normalizeMessagingLimit(raw: unknown): string | null {
  const s = nonEmptyStr(raw)?.toUpperCase();
  if (!s) return null;
  return /^TIER_(?:\d+[KM]?|UNLIMITED)$/.test(s) ? s : null;
}

/** Ordem numérica do nível de envio para detectar queda (downgrade). */
export function messagingLimitRank(limit: string | null | undefined): number | null {
  const norm = normalizeMessagingLimit(limit);
  if (!norm) return null;
  if (norm === "TIER_UNLIMITED") return Number.MAX_SAFE_INTEGER;
  const m = /^TIER_(\d+)([KM])?$/.exec(norm);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base) || base <= 0) return null;
  const mult = m[2] === "M" ? 1_000_000 : m[2] === "K" ? 1_000 : 1;
  return base * mult;
}

/**
 * Converte `event` da Meta para qualidade quando não há cor explícita no payload.
 * DECISAO PROVISÓRIA (1B.14, até V3.12): FLAGGED significa qualidade baixa na Meta e conta como RED
 * (desliga master.send); amarelo fica só para YELLOW/MEDIUM explícito; UNFLAGGED conta como GREEN
 * (sem religar master.send); DOWNGRADE/UPGRADE/ONBOARDING mantêm a qualidade anterior.
 */
function inferQualityFromEvent(event: string | null): MasterQualityRating | null {
  if (!event) return null;
  if (event === "FLAGGED" || event === "RED" || event === "LOW") return "RED";
  if (event === "YELLOW" || event === "MEDIUM") return "YELLOW";
  if (event === "UNFLAGGED" || event === "GREEN" || event === "HIGH") return "GREEN";
  return null;
}

/** Eventos críticos que pausam `master.send` mesmo sem conta MASTER única no WABA (lado seguro). */
export function isCriticalQualityEventWithoutUniqueAccount(update: PhoneQualityWebhookUpdate): boolean {
  return update.qualityRating === "RED" || update.event === "FLAGGED" || update.event === "DOWNGRADE";
}

/**
 * Extrai atualizações de qualidade e nível de envio (`phone_number_quality_update`) do webhook da Meta. Pura.
 * Aceita `max_daily_conversation_per_phone` (singular da Meta) e `max_daily_conversations_per_phone` (plural).
 * Nunca lê nem expõe `display_phone_number` no retorno.
 */
export function extractPhoneQualityUpdates(body: unknown): PhoneQualityWebhookUpdate[] {
  const root = asRecord(body);
  if (!root || !Array.isArray(root.entry)) return [];
  const out: PhoneQualityWebhookUpdate[] = [];
  for (const rawEntry of root.entry) {
    const entry = asRecord(rawEntry);
    const wabaId = nonEmptyStr(entry?.id);
    if (!wabaId || !Array.isArray(entry?.changes)) continue;
    const entryTime = positiveInt(entry?.time);
    for (const rawChange of entry.changes) {
      const change = asRecord(rawChange);
      if (nonEmptyStr(change?.field) !== "phone_number_quality_update") continue;
      const val = asRecord(change?.value);
      if (!val) continue;
      const event = nonEmptyStr(val.event)?.toUpperCase() ?? null;
      const explicitQuality = normalizeQualityRating(
        val.current_quality_rating ?? val.quality_rating ?? val.new_quality_rating,
      );
      const qualityRating = explicitQuality ?? inferQualityFromEvent(event);
      const messagingLimit = normalizeMessagingLimit(val.current_limit ?? val.messaging_limit_tier ?? val.new_limit);
      const previousLimit = normalizeMessagingLimit(val.old_limit ?? val.previous_limit);
      const maxDailyConversations = positiveInt(
        val.max_daily_conversation_per_phone ?? val.max_daily_conversations_per_phone,
      );
      if (!event && !qualityRating && !messagingLimit && maxDailyConversations === null) continue;
      const meta = asRecord(val.metadata);
      const phoneNumberId = nonEmptyStr(val.phone_number_id) ?? nonEmptyStr(meta?.phone_number_id);
      const eventHash = createHash("sha256").update(JSON.stringify(change)).digest("hex");
      const dedupeKey = `account:phone_number_quality_update:${eventHash}`;
      out.push({
        wabaId,
        phoneNumberId,
        event,
        qualityRating,
        messagingLimit,
        previousLimit,
        maxDailyConversations,
        entryTime,
        eventHash,
        dedupeKey,
      });
    }
  }
  return out;
}

function parseStoredQualityState(value: unknown): MasterQualityState | null {
  const obj = asRecord(value);
  if (!obj) return null;
  const qualityRating = normalizeQualityRating(obj.qualityRating) ?? "UNKNOWN";
  return {
    qualityRating,
    previousQualityRating: normalizeQualityRating(obj.previousQualityRating),
    messagingLimit: normalizeMessagingLimit(obj.messagingLimit),
    previousMessagingLimit: normalizeMessagingLimit(obj.previousMessagingLimit),
    maxDailyConversations: positiveInt(obj.maxDailyConversations),
    lastEvent: nonEmptyStr(obj.lastEvent),
    lastEventHash: nonEmptyStr(obj.lastEventHash),
    lastEntryTime: positiveInt(obj.lastEntryTime),
    yellowCapCutAt: nonEmptyStr(obj.yellowCapCutAt),
    updatedAt: nonEmptyStr(obj.updatedAt) ?? "",
  };
}

function parseStoredCap(value: unknown): number {
  const obj = asRecord(value);
  if (!obj) return MASTER_DAILY_CAP_DEFAULT;
  const raw = obj.dailyCap;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < MASTER_DAILY_CAP_MIN || n > MASTER_DAILY_CAP_HARD_MAX) return MASTER_DAILY_CAP_DEFAULT;
  return n;
}

/**
 * Avalia de forma pura a transição de estado e as ações para um evento `phone_number_quality_update`.
 * - Ignora replay exato (`lastEventHash === update.eventHash`).
 * - Ignora evento fora de ordem (`update.entryTime < prev.lastEntryTime`).
 * - Preserva `yellowCapCutAt` enquanto a qualidade não voltar a GREEN (inclusive passando por RED: YELLOW->RED->YELLOW corta só 1x).
 */
export function evaluateMasterQualityTransition(
  prev: MasterQualityState | null,
  update: PhoneQualityWebhookUpdate,
  nowIso: string,
): MasterQualityTransition {
  if (prev && prev.lastEventHash && prev.lastEventHash === update.eventHash) {
    return {
      idempotentNoop: true,
      ignoredOutOfOrder: false,
      nextState: prev,
      becameRed: false,
      limitDowngraded: false,
      shouldDisableMasterSend: false,
      shouldAlertCritical: false,
      shouldCutCapInHalf: false,
      shouldAlertYellow: false,
    };
  }

  if (prev && prev.lastEntryTime !== null && update.entryTime !== null && update.entryTime < prev.lastEntryTime) {
    return {
      idempotentNoop: true,
      ignoredOutOfOrder: true,
      nextState: prev,
      becameRed: false,
      limitDowngraded: false,
      shouldDisableMasterSend: false,
      shouldAlertCritical: false,
      shouldCutCapInHalf: false,
      shouldAlertYellow: false,
    };
  }

  const effectiveQuality: MasterQualityRating = update.qualityRating ?? prev?.qualityRating ?? "UNKNOWN";
  const effectiveLimit = update.messagingLimit ?? prev?.messagingLimit ?? null;
  const effectiveMaxDaily = update.maxDailyConversations ?? prev?.maxDailyConversations ?? null;
  const effectiveEvent = update.event ?? prev?.lastEvent ?? null;
  const nextEntryTime =
    update.entryTime !== null
      ? prev?.lastEntryTime !== null && prev?.lastEntryTime !== undefined
        ? Math.max(prev.lastEntryTime, update.entryTime)
        : update.entryTime
      : (prev?.lastEntryTime ?? null);

  const refPrevLimit = update.previousLimit ?? prev?.messagingLimit ?? null;
  const prevRank = messagingLimitRank(refPrevLimit);
  const nextRank = messagingLimitRank(update.messagingLimit);
  const rankDropped = prevRank !== null && nextRank !== null && nextRank < prevRank;
  const explicitDowngrade =
    update.event === "DOWNGRADE" &&
    !(prev?.lastEvent === "DOWNGRADE" && prev.messagingLimit === effectiveLimit && !rankDropped);
  const limitDowngraded = rankDropped || explicitDowngrade;

  const becameRed = effectiveQuality === "RED" && prev?.qualityRating !== "RED";
  const shouldDisableMasterSend = becameRed || limitDowngraded;
  const shouldAlertCritical = shouldDisableMasterSend;

  // Marca de corte do amarelo vale por toda a degradação e só limpa ao voltar para GREEN (mesmo passando por RED).
  const alreadyCutForYellow = prev?.yellowCapCutAt !== null && prev?.yellowCapCutAt !== undefined;
  const shouldCutCapInHalf = effectiveQuality === "YELLOW" && !alreadyCutForYellow;
  const shouldAlertYellow = shouldCutCapInHalf && !shouldAlertCritical;

  const nextYellowCapCutAt =
    effectiveQuality === "GREEN"
      ? null
      : shouldCutCapInHalf
        ? nowIso
        : (prev?.yellowCapCutAt ?? null);

  const previousQualityRating =
    prev && prev.qualityRating !== effectiveQuality
      ? prev.qualityRating
      : (prev?.previousQualityRating ?? null);

  const previousMessagingLimit =
    update.previousLimit && update.previousLimit !== effectiveLimit
      ? update.previousLimit
      : prev?.messagingLimit && effectiveLimit && prev.messagingLimit !== effectiveLimit
        ? prev.messagingLimit
        : (prev?.previousMessagingLimit ?? null);

  const nextState: MasterQualityState = {
    qualityRating: effectiveQuality,
    previousQualityRating,
    messagingLimit: effectiveLimit,
    previousMessagingLimit,
    maxDailyConversations: effectiveMaxDaily,
    lastEvent: effectiveEvent,
    lastEventHash: update.eventHash,
    lastEntryTime: nextEntryTime,
    yellowCapCutAt: nextYellowCapCutAt,
    updatedAt: nowIso,
  };

  const stateUnchanged =
    !!prev &&
    prev.qualityRating === nextState.qualityRating &&
    prev.messagingLimit === nextState.messagingLimit &&
    prev.maxDailyConversations === nextState.maxDailyConversations &&
    prev.lastEvent === nextState.lastEvent &&
    prev.lastEntryTime === nextState.lastEntryTime &&
    prev.yellowCapCutAt === nextState.yellowCapCutAt;

  if (!shouldDisableMasterSend && !shouldCutCapInHalf && !shouldAlertYellow && stateUnchanged) {
    return {
      idempotentNoop: true,
      ignoredOutOfOrder: false,
      nextState: prev,
      becameRed: false,
      limitDowngraded: false,
      shouldDisableMasterSend: false,
      shouldAlertCritical: false,
      shouldCutCapInHalf: false,
      shouldAlertYellow: false,
    };
  }

  return {
    idempotentNoop: false,
    ignoredOutOfOrder: false,
    nextState,
    becameRed,
    limitDowngraded,
    shouldDisableMasterSend,
    shouldAlertCritical,
    shouldCutCapInHalf,
    shouldAlertYellow,
  };
}

function limitTransitionText(previousLimit: string | null, messagingLimit: string | null): string {
  if (previousLimit && messagingLimit && previousLimit !== messagingLimit) {
    return ` de ${previousLimit} para ${messagingLimit}`;
  }
  if (messagingLimit) return ` para ${messagingLimit}`;
  return "";
}

export function masterQualityDisableReason(params: {
  becameRed: boolean;
  limitDowngraded: boolean;
  messagingLimit: string | null;
  previousLimit: string | null;
}): string {
  const lim = limitTransitionText(params.previousLimit, params.messagingLimit);
  if (params.becameRed && params.limitDowngraded) {
    return `Qualidade do número mestre caiu para vermelha e nível de envio caiu${lim} (webhook da Meta).`;
  }
  if (params.becameRed) {
    return "Qualidade do número mestre caiu para vermelha (webhook da Meta).";
  }
  return `Nível de envio do número mestre caiu${lim} (webhook da Meta).`;
}

export function masterQualityCriticalAlertText(params: {
  becameRed: boolean;
  limitDowngraded: boolean;
  messagingLimit: string | null;
  previousLimit: string | null;
}): string {
  const lim = limitTransitionText(params.previousLimit, params.messagingLimit);
  if (params.becameRed && params.limitDowngraded) {
    return `Número da agência: qualidade caiu para vermelha e nível de envio caiu${lim}. Envio pelo mestre foi desligado (master.send); só o administrador da plataforma pode religar.`;
  }
  if (params.becameRed) {
    const nivel = params.messagingLimit ? ` (nível ${params.messagingLimit})` : "";
    return `Número da agência: qualidade caiu para vermelha${nivel}. Envio pelo mestre foi desligado (master.send); só o administrador da plataforma pode religar.`;
  }
  return `Número da agência: nível de envio caiu${lim}. Envio pelo mestre foi desligado (master.send); só o administrador da plataforma pode religar.`;
}

export function masterQualityYellowAlertText(params: {
  messagingLimit: string | null;
  capBefore: number;
  capAfter: number;
}): string {
  const nivel = params.messagingLimit ? ` (nível ${params.messagingLimit})` : "";
  if (params.capAfter < params.capBefore) {
    return `Número da agência: qualidade caiu para amarela${nivel}. Teto diário reduzido pela metade (${params.capBefore} para ${params.capAfter} envios).`;
  }
  return `Número da agência: qualidade caiu para amarela${nivel}. Teto diário mantido no mínimo (${params.capAfter} envio).`;
}

export function masterQualityAmbiguousAlertText(params: {
  reason: "multiple_masters" | "inactive_master";
  wabaId: string;
  candidateCount: number;
  masterSendDisabledNow: boolean;
}): string {
  if (params.reason === "inactive_master") {
    return `Número da agência: evento de qualidade em WABA só com conta mestre inativa (WABA ${params.wabaId}). Envio pelo mestre não foi desligado automaticamente; confira o cadastro.`;
  }
  if (params.masterSendDisabledNow) {
    return `Número da agência: evento de qualidade sem conta única (WABA ${params.wabaId}, ${params.candidateCount} conta(s) mestre). Por segurança, o envio pelo mestre foi desligado (master.send).`;
  }
  return `Número da agência: evento de qualidade sem conta única (WABA ${params.wabaId}, ${params.candidateCount} conta(s) mestre). Confira o cadastro do número mestre.`;
}

export function masterQualityUnknownWabaAlertText(params: {
  wabaId: string;
  event: string | null;
  messagingLimit: string | null;
}): string {
  const ev = params.event ? ` (evento ${params.event})` : "";
  const lim = params.messagingLimit ? `, nível ${params.messagingLimit}` : "";
  return `Número da agência: evento de qualidade recebido para WABA sem conta mestre cadastrada (${params.wabaId}${ev}${lim}). Nenhuma pausa foi acionada.`;
}

export function masterQualityOwnerPushPayload(targetId: string, body: string): MasterQualityOwnerPushPayload {
  return {
    title: "Número mestre pausado",
    body,
    url: "/?view=notificacoes",
    tag: `master-quality-${targetId}`,
  };
}

export type MasterSendSwitchVerdict =
  | { ok: true; desligado: boolean; motivo: string }
  | { ok: false; status: 400 | 403; code: string; error: string };

/**
 * Valida alteração manual da chave global `master.send`:
 * - DECISAO PROVISÓRIA (1B.14): apenas SUPER_ADMIN irrestrito pode religar ou desligar pela rota.
 * - OWNER de qualquer organização, ADMIN ou usuário restrito recebem 403 com texto verdadeiro.
 * - Motivo obrigatório.
 */
export function validateMasterSendSwitchChange(params: {
  role: string | null | undefined;
  scoped: boolean;
  desligado: unknown;
  motivo: unknown;
}): MasterSendSwitchVerdict {
  const role = String(params.role ?? "");
  if (params.scoped || role !== "SUPER_ADMIN") {
    return {
      ok: false,
      status: 403,
      code: "MASTER_SEND_SUPER_ADMIN_ONLY",
      error:
        params.desligado === false
          ? "Só o administrador da plataforma religa o envio pelo número mestre."
          : "Só o administrador da plataforma altera o envio pelo número mestre.",
    };
  }
  if (typeof params.desligado !== "boolean") {
    return { ok: false, status: 400, code: "INVALID_SWITCH_VALUE", error: "Informe desligado como verdadeiro ou falso." };
  }
  const motivo = typeof params.motivo === "string" ? params.motivo.trim().slice(0, 500) : "";
  if (!motivo) {
    return { ok: false, status: 400, code: "MOTIVO_OBRIGATORIO", error: "Informe o motivo da alteração do envio pelo número mestre." };
  }
  return { ok: true, desligado: params.desligado, motivo };
}

type PrismaClient = Awaited<typeof import("../../services/db.js")>["prisma"];
type PrismaTx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

async function getPrisma(db?: PrismaClient): Promise<PrismaClient> {
  return db ?? (await import("../../services/db.js")).prisma;
}

async function getLogger(log?: MasterQualityLogger): Promise<MasterQualityLogger> {
  return log ?? (await import("../../utils/logger.js")).logger;
}

/**
 * Aplica um evento `phone_number_quality_update` de conta MASTER única dentro de uma transação Postgres.
 * Usa trava consultiva + FOR UPDATE para ser idempotente e seguro sob concorrência.
 */
export async function applyMasterQualityUpdateTx(
  tx: PrismaTx,
  params: {
    organizationId: string;
    cloudAccountId: string;
    update: PhoneQualityWebhookUpdate;
    now?: Date;
  },
): Promise<MasterQualityPostAction | null> {
  const nowIso = (params.now ?? new Date()).toISOString();
  const qKey = masterQualityKey(params.cloudAccountId);
  const lockKey = `master_quality:${params.organizationId}:${params.cloudAccountId}`;

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
  const lockedQual = await tx.$queryRaw<Array<{ value: unknown }>>`
    SELECT value FROM app_settings
    WHERE organization_id = ${params.organizationId} AND key = ${qKey}
    FOR UPDATE`;
  const prevState = parseStoredQualityState(lockedQual[0]?.value);
  const transition = evaluateMasterQualityTransition(prevState, params.update, nowIso);
  if (transition.idempotentNoop) return null;

  await tx.appSetting.upsert({
    where: { organizationId_key: { organizationId: params.organizationId, key: qKey } },
    create: {
      organizationId: params.organizationId,
      key: qKey,
      value: transition.nextState as unknown as object,
      updatedBy: null,
    },
    update: {
      value: transition.nextState as unknown as object,
      updatedBy: null,
    },
  });

  let capBefore: number | null = null;
  let capAfter: number | null = null;
  if (transition.shouldCutCapInHalf) {
    const cKey = masterCapKey(params.cloudAccountId);
    const lockedCap = await tx.$queryRaw<Array<{ value: unknown }>>`
      SELECT value FROM app_settings
      WHERE organization_id = ${params.organizationId} AND key = ${cKey}
      FOR UPDATE`;
    const currentCap = parseStoredCap(lockedCap[0]?.value);
    const nextCap = Math.max(MASTER_DAILY_CAP_MIN, Math.floor(currentCap / 2));
    capBefore = currentCap;
    capAfter = nextCap;
    const nextCapValue = { dailyCap: nextCap, updatedAt: nowIso, updatedBy: null, reason: "qualidade_amarela" };
    await tx.appSetting.upsert({
      where: { organizationId_key: { organizationId: params.organizationId, key: cKey } },
      create: { organizationId: params.organizationId, key: cKey, value: nextCapValue, updatedBy: null },
      update: { value: nextCapValue, updatedBy: null },
    });
    const target = `master.dailyCap:${params.cloudAccountId}`;
    const beforeJson = JSON.stringify({ dailyCap: currentCap });
    const afterJson = JSON.stringify({ dailyCap: nextCap, qualityRating: "YELLOW", event: transition.nextState.lastEvent });
    const motivo = "Qualidade do número mestre caiu para amarela; teto diário reduzido pela metade.";
    await tx.$executeRaw`
      INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
      VALUES (${params.organizationId}, NULL, NULL, 'teto', ${target}, ${beforeJson}::jsonb, ${afterJson}::jsonb, ${motivo})`;
  }

  let masterSendDisabledNow = false;
  let disableReason: string | null = null;
  let disabledAtIso: string | null = null;
  if (transition.shouldDisableMasterSend) {
    disableReason = masterQualityDisableReason({
      becameRed: transition.becameRed,
      limitDowngraded: transition.limitDowngraded,
      messagingLimit: transition.nextState.messagingLimit,
      previousLimit: transition.nextState.previousMessagingLimit,
    });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('switch:master.send'))`;
    const lockedSwitch = await tx.$queryRaw<Array<{ value: unknown }>>`
      SELECT value FROM app_settings
      WHERE organization_id = ${MASTER_SYSTEM_ORG} AND key = ${MASTER_SEND_SWITCH_KEY}
      FOR UPDATE`;
    const prevSwitchObj = asRecord(lockedSwitch[0]?.value);
    const wasAlreadyOff = prevSwitchObj?.desligado === true;
    if (!wasAlreadyOff) {
      const nextSwitchValue = {
        desligado: true,
        motivo: disableReason,
        por: "sistema",
        em: nowIso,
        pausedOrganizationId: params.organizationId,
        pausedCloudAccountId: params.cloudAccountId,
      };
      await tx.appSetting.upsert({
        where: { organizationId_key: { organizationId: MASTER_SYSTEM_ORG, key: MASTER_SEND_SWITCH_KEY } },
        create: { organizationId: MASTER_SYSTEM_ORG, key: MASTER_SEND_SWITCH_KEY, value: nextSwitchValue, updatedBy: "sistema" },
        update: { value: nextSwitchValue, updatedBy: "sistema" },
      });
      const beforeJson = JSON.stringify({ desligado: false });
      const afterJson = JSON.stringify({
        desligado: true,
        cloudAccountId: params.cloudAccountId,
        qualityRating: transition.nextState.qualityRating,
        messagingLimit: transition.nextState.messagingLimit,
        event: transition.nextState.lastEvent,
      });
      await tx.$executeRaw`
        INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
        VALUES (${params.organizationId}, NULL, NULL, 'switch', ${MASTER_SEND_SWITCH_KEY}, ${beforeJson}::jsonb, ${afterJson}::jsonb, ${disableReason})`;
      masterSendDisabledNow = true;
      disabledAtIso = nowIso;
    }
  }

  return {
    kind: "account",
    organizationId: params.organizationId,
    cloudAccountId: params.cloudAccountId,
    qualityRating: transition.nextState.qualityRating,
    previousQualityRating: transition.nextState.previousQualityRating,
    messagingLimit: transition.nextState.messagingLimit,
    previousMessagingLimit: transition.nextState.previousMessagingLimit,
    event: transition.nextState.lastEvent,
    becameRed: transition.becameRed,
    limitDowngraded: transition.limitDowngraded,
    masterSendDisabledNow,
    disableReason,
    disabledAtIso,
    shouldAlertCritical: transition.shouldAlertCritical,
    shouldAlertYellow: transition.shouldAlertYellow,
    capBefore,
    capAfter,
  };
}

/**
 * Trata evento `phone_number_quality_update` em WABA com 2+ contas MASTER (ativas ou inativas) ou só com conta MASTER inativa:
 * - Com 2+ contas MASTER (`reason === "multiple_masters"`): RED, FLAGGED ou DOWNGRADE pausa `master.send` mesmo assim e registra em `governance_events`;
 *   qualquer evento gera log e alerta crítico "evento de qualidade sem conta única".
 * - Só com conta MASTER inativa (`reason === "inactive_master"`, DECISAO PROVISÓRIA): gera log e alerta crítico, sem pausar `master.send`.
 */
export async function applyMasterQualityAmbiguousTx(
  tx: PrismaTx,
  params: {
    reason: "multiple_masters" | "inactive_master";
    wabaId: string;
    candidateOrgIds: string[];
    candidateCount: number;
    update: PhoneQualityWebhookUpdate;
    now?: Date;
  },
): Promise<MasterQualityPostAction> {
  const nowIso = (params.now ?? new Date()).toISOString();
  const uniqueOrgs = [...new Set(params.candidateOrgIds.filter(Boolean))];
  const shouldPause =
    params.reason === "multiple_masters" &&
    params.candidateCount >= 2 &&
    isCriticalQualityEventWithoutUniqueAccount(params.update);

  let masterSendDisabledNow = false;
  let disableReason: string | null = null;
  let disabledAtIso: string | null = null;

  if (shouldPause) {
    disableReason = `Evento de qualidade sem conta única (WABA ${params.wabaId}, evento ${params.update.event ?? params.update.qualityRating ?? "crítico"}); master.send desligada por segurança.`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('switch:master.send'))`;
    const lockedSwitch = await tx.$queryRaw<Array<{ value: unknown }>>`
      SELECT value FROM app_settings
      WHERE organization_id = ${MASTER_SYSTEM_ORG} AND key = ${MASTER_SEND_SWITCH_KEY}
      FOR UPDATE`;
    const prevSwitchObj = asRecord(lockedSwitch[0]?.value);
    const wasAlreadyOff = prevSwitchObj?.desligado === true;
    if (!wasAlreadyOff) {
      const nextSwitchValue = {
        desligado: true,
        motivo: disableReason,
        por: "sistema",
        em: nowIso,
        pausedOrganizationIds: uniqueOrgs,
        pausedWabaId: params.wabaId,
      };
      await tx.appSetting.upsert({
        where: { organizationId_key: { organizationId: MASTER_SYSTEM_ORG, key: MASTER_SEND_SWITCH_KEY } },
        create: { organizationId: MASTER_SYSTEM_ORG, key: MASTER_SEND_SWITCH_KEY, value: nextSwitchValue, updatedBy: "sistema" },
        update: { value: nextSwitchValue, updatedBy: "sistema" },
      });
      const beforeJson = JSON.stringify({ desligado: false });
      const afterJson = JSON.stringify({
        desligado: true,
        wabaId: params.wabaId,
        candidateCount: params.candidateCount,
        qualityRating: params.update.qualityRating,
        messagingLimit: params.update.messagingLimit,
        event: params.update.event,
      });
      const govOrgs: Array<string | null> = uniqueOrgs.length ? uniqueOrgs : [null];
      for (const orgId of govOrgs) {
        await tx.$executeRaw`
          INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
          VALUES (${orgId}, NULL, NULL, 'switch', ${MASTER_SEND_SWITCH_KEY}, ${beforeJson}::jsonb, ${afterJson}::jsonb, ${disableReason})`;
      }
      masterSendDisabledNow = true;
      disabledAtIso = nowIso;
    }
  }

  return {
    kind: "ambiguous",
    reason: params.reason,
    wabaId: params.wabaId,
    candidateCount: params.candidateCount,
    candidateOrgIds: uniqueOrgs,
    qualityRating: params.update.qualityRating,
    messagingLimit: params.update.messagingLimit,
    event: params.update.event,
    masterSendDisabledNow,
    disableReason,
    disabledAtIso,
  };
}

async function sendOwnerPushDefault(
  organizationId: string,
  payload: MasterQualityOwnerPushPayload,
  hooks: MasterQualityPostHooks,
): Promise<void> {
  if (hooks.notifyOwners) {
    await hooks.notifyOwners(organizationId, payload);
    return;
  }
  const prisma = await getPrisma(hooks.db);
  const owners = await prisma.organizationMember.findMany({
    where: { organizationId, role: "OWNER", user: { isActive: true } },
    select: { userId: true },
  });
  const ownerIds = owners.map((o) => o.userId);
  if (!ownerIds.length) return;
  const sendFn = hooks.sendPush ?? (await import("../push/push.service.js")).sendToUsers;
  await sendFn(ownerIds, payload);
}

/**
 * Executa os efeitos pós-commit do webhook de qualidade (logs sem PII, linha GOV, alertOps e Web Push aos OWNER).
 * Nunca lança erro para não derrubar a resposta HTTP 200 do webhook.
 */
export async function dispatchMasterQualityPostActions(
  actions: readonly MasterQualityPostAction[],
  hooks: MasterQualityPostHooks = {},
): Promise<void> {
  if (!actions.length) return;
  const log = await getLogger(hooks.log);
  for (const a of actions) {
    if (a.kind === "unknown_waba") {
      log.warn(
        {
          tipo: "whatsapp_master_qualidade_waba_sem_mestre",
          wabaId: a.wabaId,
          qualityRating: a.qualityRating,
          messagingLimit: a.messagingLimit,
          event: a.event,
        },
        "WhatsApp mestre: evento de qualidade recebido para WABA sem conta mestre cadastrada",
      );
      const msg = masterQualityUnknownWabaAlertText({
        wabaId: a.wabaId,
        event: a.event,
        messagingLimit: a.messagingLimit,
      });
      try {
        const alertFn = hooks.alertOps ?? (await import("../ops/alertOps.js")).alertOps;
        await alertFn(`master-quality-unknown-waba:${a.wabaId}`, msg);
      } catch (err) {
        log.warn(
          { tipo: "whatsapp_master_qualidade_alerta_falhou", wabaId: a.wabaId, err: String((err as Error)?.message ?? err).slice(0, 120) },
          "WhatsApp mestre: falha ao disparar aviso de WABA sem conta mestre",
        );
      }
      continue;
    }

    if (a.kind === "ambiguous") {
      log.warn(
        {
          tipo: a.reason === "inactive_master" ? "whatsapp_master_qualidade_mestre_inativo" : "whatsapp_master_qualidade_sem_conta_unica",
          reason: a.reason,
          wabaId: a.wabaId,
          candidateCount: a.candidateCount,
          qualityRating: a.qualityRating,
          messagingLimit: a.messagingLimit,
          event: a.event,
          masterSendDisabledNow: a.masterSendDisabledNow,
        },
        a.reason === "inactive_master"
          ? "WhatsApp mestre: evento de qualidade em WABA só com conta mestre inativa"
          : "WhatsApp mestre: evento de qualidade sem conta única",
      );
      if (a.masterSendDisabledNow && a.disableReason && a.disabledAtIso) {
        log.info(
          {
            gov: "switch",
            chave: MASTER_SEND_SWITCH_KEY,
            desligado: true,
            por: "sistema",
            motivo: a.disableReason,
            em: a.disabledAtIso,
          },
          "GOV master.send desligada",
        );
      }
      const msg = masterQualityAmbiguousAlertText({
        reason: a.reason,
        wabaId: a.wabaId,
        candidateCount: a.candidateCount,
        masterSendDisabledNow: a.masterSendDisabledNow,
      });
      try {
        const alertFn = hooks.alertOps ?? (await import("../ops/alertOps.js")).alertOps;
        await alertFn(`master-quality-ambiguous:${a.wabaId}`, msg);
      } catch (err) {
        log.warn(
          { tipo: "whatsapp_master_qualidade_alerta_falhou", wabaId: a.wabaId, err: String((err as Error)?.message ?? err).slice(0, 120) },
          "WhatsApp mestre: falha ao disparar alerta de conta não única",
        );
      }
      if (a.masterSendDisabledNow && a.candidateOrgIds.length) {
        for (const orgId of a.candidateOrgIds) {
          try {
            await sendOwnerPushDefault(orgId, masterQualityOwnerPushPayload(a.wabaId, msg), hooks);
          } catch (err) {
            log.warn(
              { tipo: "whatsapp_master_qualidade_push_falhou", wabaId: a.wabaId, err: String((err as Error)?.message ?? err).slice(0, 120) },
              "WhatsApp mestre: falha ao enviar push ao dono",
            );
          }
        }
      }
      continue;
    }

    log.info(
      {
        tipo: "whatsapp_master_qualidade_atualizada",
        organizationId: a.organizationId,
        cloudAccountId: a.cloudAccountId,
        qualityRating: a.qualityRating,
        previousQualityRating: a.previousQualityRating,
        messagingLimit: a.messagingLimit,
        previousMessagingLimit: a.previousMessagingLimit,
        event: a.event,
        masterSendDisabledNow: a.masterSendDisabledNow,
        capBefore: a.capBefore,
        capAfter: a.capAfter,
      },
      "WhatsApp mestre: qualidade ou nível de envio atualizado pelo webhook da Meta",
    );

    if (a.masterSendDisabledNow && a.disableReason && a.disabledAtIso) {
      log.info(
        {
          gov: "switch",
          chave: MASTER_SEND_SWITCH_KEY,
          desligado: true,
          por: "sistema",
          motivo: a.disableReason,
          em: a.disabledAtIso,
        },
        "GOV master.send desligada",
      );
    }

    if (a.shouldAlertCritical) {
      const msg = masterQualityCriticalAlertText({
        becameRed: a.becameRed,
        limitDowngraded: a.limitDowngraded,
        messagingLimit: a.messagingLimit,
        previousLimit: a.previousMessagingLimit,
      });
      try {
        const alertFn = hooks.alertOps ?? (await import("../ops/alertOps.js")).alertOps;
        await alertFn(`master-quality-critical:${a.organizationId}:${a.cloudAccountId}`, msg);
      } catch (err) {
        log.warn(
          { tipo: "whatsapp_master_qualidade_alerta_falhou", cloudAccountId: a.cloudAccountId, err: String((err as Error)?.message ?? err).slice(0, 120) },
          "WhatsApp mestre: falha ao disparar alerta crítico de qualidade",
        );
      }
      try {
        await sendOwnerPushDefault(a.organizationId, masterQualityOwnerPushPayload(a.cloudAccountId, msg), hooks);
      } catch (err) {
        log.warn(
          { tipo: "whatsapp_master_qualidade_push_falhou", cloudAccountId: a.cloudAccountId, err: String((err as Error)?.message ?? err).slice(0, 120) },
          "WhatsApp mestre: falha ao enviar push ao dono",
        );
      }
    } else if (a.shouldAlertYellow && a.capBefore !== null && a.capAfter !== null) {
      const msg = masterQualityYellowAlertText({
        messagingLimit: a.messagingLimit,
        capBefore: a.capBefore,
        capAfter: a.capAfter,
      });
      try {
        const alertFn = hooks.alertOps ?? (await import("../ops/alertOps.js")).alertOps;
        await alertFn(`master-quality-yellow:${a.organizationId}:${a.cloudAccountId}`, msg);
      } catch (err) {
        log.warn(
          { tipo: "whatsapp_master_qualidade_alerta_falhou", cloudAccountId: a.cloudAccountId, err: String((err as Error)?.message ?? err).slice(0, 120) },
          "WhatsApp mestre: falha ao disparar alerta amarelo de qualidade",
        );
      }
    }
  }
}

export interface MasterQualityStatusView {
  cloudAccountId: string;
  organizationId: string;
  qualityRating: MasterQualityRating;
  previousQualityRating: MasterQualityRating | null;
  messagingLimit: string | null;
  previousMessagingLimit: string | null;
  maxDailyConversations: number | null;
  lastEvent: string | null;
  lastEntryTime: number | null;
  updatedAt: string | null;
  masterSendDisabled: boolean;
  masterSendMotivo: string | null;
  masterSendUpdatedAt: string | null;
}

/**
 * Lê a qualidade, o nível de envio e o estado de `master.send` de uma conta mestre.
 * Quando `organizationId` é null (SUPER_ADMIN global), aceita qualquer conta MASTER; senão filtra pela organização.
 */
export async function readMasterQualityStatus(
  organizationId: string | null,
  cloudAccountId: string,
  deps: { db?: PrismaClient } = {},
): Promise<MasterQualityStatusView | null> {
  const prisma = await getPrisma(deps.db);
  const acc = await prisma.whatsAppCloudAccount.findUnique({
    where: { id: cloudAccountId },
    select: { id: true, channelAccount: { select: { organizationId: true, scope: true, channel: true } } },
  });
  if (
    !acc ||
    acc.channelAccount.channel !== "whatsapp" ||
    acc.channelAccount.scope !== "MASTER" ||
    (organizationId !== null && acc.channelAccount.organizationId !== organizationId)
  ) {
    return null;
  }

  const accOrgId = acc.channelAccount.organizationId;
  const [qualRow, switchRow] = await Promise.all([
    prisma.appSetting.findUnique({
      where: { organizationId_key: { organizationId: accOrgId, key: masterQualityKey(cloudAccountId) } },
      select: { value: true },
    }),
    prisma.appSetting.findUnique({
      where: { organizationId_key: { organizationId: MASTER_SYSTEM_ORG, key: MASTER_SEND_SWITCH_KEY } },
      select: { value: true },
    }),
  ]);

  const qual = parseStoredQualityState(qualRow?.value);
  const sw = asRecord(switchRow?.value);
  return {
    cloudAccountId,
    organizationId: accOrgId,
    qualityRating: qual?.qualityRating ?? "UNKNOWN",
    previousQualityRating: qual?.previousQualityRating ?? null,
    messagingLimit: qual?.messagingLimit ?? null,
    previousMessagingLimit: qual?.previousMessagingLimit ?? null,
    maxDailyConversations: qual?.maxDailyConversations ?? null,
    lastEvent: qual?.lastEvent ?? null,
    lastEntryTime: qual?.lastEntryTime ?? null,
    updatedAt: qual?.updatedAt || null,
    masterSendDisabled: sw?.desligado === true,
    masterSendMotivo: nonEmptyStr(sw?.motivo),
    masterSendUpdatedAt: nonEmptyStr(sw?.em),
  };
}

export type SetMasterSendSwitchResult =
  | { ok: true; desligado: boolean; previousDesligado: boolean; motivo: string; em: string }
  | { ok: false; status: 400 | 403 | 404; code: string; error: string };

/**
 * Liga ou desliga a chave global `master.send` (em `_system`).
 * Exige WHATSAPP_MASTER_QUALITY_ENABLED=1 e SUPER_ADMIN irrestrito (DECISAO PROVISÓRIA).
 * Grava trilha em `governance_events` na organização da conta alvo e também na organização da conta que foi pausada.
 */
export async function setMasterSendSwitch(
  params: {
    actorOrganizationId?: string | null;
    cloudAccountId: string;
    actorUserId: string;
    role: string | null | undefined;
    scoped: boolean;
    desligado: unknown;
    motivo: unknown;
  },
  deps: { db?: PrismaClient; log?: MasterQualityLogger; now?: () => Date; enabled?: () => boolean } = {},
): Promise<SetMasterSendSwitchResult> {
  if (!(deps.enabled ?? masterQualityEnabled)()) {
    return { ok: false, status: 404, code: "NOT_FOUND", error: "Não encontrado" };
  }
  const check = validateMasterSendSwitchChange({
    role: params.role,
    scoped: params.scoped,
    desligado: params.desligado,
    motivo: params.motivo,
  });
  if (!check.ok) return check;

  const prisma = await getPrisma(deps.db);
  const log = await getLogger(deps.log);
  const em = (deps.now ?? (() => new Date()))().toISOString();

  const result = await prisma.$transaction(async (tx): Promise<SetMasterSendSwitchResult> => {
    const acc = await tx.whatsAppCloudAccount.findUnique({
      where: { id: params.cloudAccountId },
      select: { id: true, channelAccount: { select: { organizationId: true, scope: true, channel: true } } },
    });
    if (!acc || acc.channelAccount.channel !== "whatsapp" || acc.channelAccount.scope !== "MASTER") {
      return { ok: false, status: 404, code: "MASTER_ACCOUNT_NOT_FOUND", error: "Conta oficial mestre não encontrada." };
    }

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('switch:master.send'))`;
    const locked = await tx.$queryRaw<Array<{ value: unknown }>>`
      SELECT value FROM app_settings
      WHERE organization_id = ${MASTER_SYSTEM_ORG} AND key = ${MASTER_SEND_SWITCH_KEY}
      FOR UPDATE`;
    const prevObj = asRecord(locked[0]?.value);
    const previousDesligado = prevObj?.desligado === true;

    const pausedOrgs: string[] = [];
    const singlePausedOrg = nonEmptyStr(prevObj?.pausedOrganizationId);
    if (singlePausedOrg) pausedOrgs.push(singlePausedOrg);
    if (Array.isArray(prevObj?.pausedOrganizationIds)) {
      for (const rawOrg of prevObj.pausedOrganizationIds) {
        const s = nonEmptyStr(rawOrg);
        if (s) pausedOrgs.push(s);
      }
    }

    const nextValue = check.desligado
      ? {
          desligado: true,
          motivo: check.motivo,
          por: params.actorUserId,
          em,
          pausedOrganizationId: acc.channelAccount.organizationId,
          pausedCloudAccountId: params.cloudAccountId,
        }
      : { desligado: false, motivo: check.motivo, por: params.actorUserId, em };

    await tx.appSetting.upsert({
      where: { organizationId_key: { organizationId: MASTER_SYSTEM_ORG, key: MASTER_SEND_SWITCH_KEY } },
      create: { organizationId: MASTER_SYSTEM_ORG, key: MASTER_SEND_SWITCH_KEY, value: nextValue, updatedBy: params.actorUserId },
      update: { value: nextValue, updatedBy: params.actorUserId },
    });

    const govOrgs = new Set<string>([acc.channelAccount.organizationId, ...pausedOrgs]);
    if (params.actorOrganizationId) govOrgs.add(params.actorOrganizationId);

    const beforeJson = JSON.stringify({ desligado: previousDesligado });
    const afterJson = JSON.stringify({ desligado: check.desligado, cloudAccountId: params.cloudAccountId });
    for (const orgId of govOrgs) {
      await tx.$executeRaw`
        INSERT INTO governance_events (organization_id, client_id, actor_user_id, kind, target, before, after, motivo)
        VALUES (${orgId}, NULL, ${params.actorUserId}, 'switch', ${MASTER_SEND_SWITCH_KEY}, ${beforeJson}::jsonb, ${afterJson}::jsonb, ${check.motivo})`;
    }

    return { ok: true, desligado: check.desligado, previousDesligado, motivo: check.motivo, em };
  });

  if (result.ok) {
    log.info(
      {
        gov: "switch",
        chave: MASTER_SEND_SWITCH_KEY,
        desligado: result.desligado,
        por: params.actorUserId,
        motivo: result.motivo,
        em: result.em,
      },
      `GOV ${MASTER_SEND_SWITCH_KEY} ${result.desligado ? "desligada" : "ligada"}`,
    );
  }
  return result;
}
