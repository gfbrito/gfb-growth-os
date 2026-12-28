/**
 * Envio do Instagram (IG.6/a): resposta privada por comment_id via graphWrite, classificação
 * pura de erros (mapa 5.7), throttle por conta independente do Orgânico e worker da fila
 * instagram_outbox com conclusão transacional no motor.
 *
 * Freios:
 * - bloqueado sem a chave `automations.run` (ausente = bloqueado, L580);
 * - confere `sendAllowed` (`sends.all`, `instagram.send`, pausa do cliente) logo antes da chamada;
 * - confere descadastro (`contatoDescadastrado`), prazo de 7 dias e comentário apagado;
 * - 1 tentativa HTTP por chamada; resultado ambíguo persiste `ambiguous = true` e
 *   `retry_reason = 'ambiguous'` e termina em FAILED até confirmar a regra da Meta na IG.0.
 * - agendador no boot só com IG_OUTBOX_ENABLED=1 (igOutbox.agenda.ts, IG.poll); logs só com ids e contagens (nunca texto, nome, @, IGSID ou token).
 *
 * IG.6/c (atrás de IG_PUBLIC_REPLY_ENABLED): linha com `comment_id = pub:<id>` é resposta pública,
 * POST /{comment-id}/replies. Uma por comentário (índice único), mesmo ritmo e teto da conta mais um
 * teto próprio por hora; ambíguo = FAILED sem reenvio e sem "enviado antes" (D106). Chave desligada
 * com linha pública na fila: a linha fica segurada, sem chamar a Meta.
 */
import { randomUUID } from "node:crypto";
import { prisma, genId } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { stopClaiming } from "../../utils/shutdown.js";
import { redeDeRetomadas } from "./dmRetomada.js";
import { reportStepOutcome } from "../automations/index.js";
import { canalInstagram } from "../automations/policy.js";
import { passosV1On } from "../automations/passosV1.js";
import { montarMensagemDirect, type MensagemDirect } from "./igPassos.js";

/** IG.7b/2: Direct da automação sem texto e sem a chave da IG.7b/1 (imagem que perdeu o formato). */
export const MOTIVO_TEXTO_VAZIO_CHAVE = "texto vazio: imagem com IG_FLOW_STEPS_V1_ENABLED desligada";
import { alvoDaLinha, PREFIXO_PUBLICA, respostaPublicaLigada, TETO_PUBLICA_HORA } from "../automations/respostaPublica.js";
import { automationsRunOn, contasAutomacao, contatoDescadastrado, sendAllowed, switchHoldText } from "../channels/sendAllowed.js";
import { alertMetaTokenInvalid, createDeduper } from "../ops/alertOps.js";
import { GraphError, graphWrite } from "../organic/organic.graph.js";
import { fluxoDaLinhaNoAr, limitesIgLigados, MOTIVO_FLUXO_FORA, MOTIVO_TETO_APP, pararFluxosPorFalha, vagaNoTetoApp } from "./igLimites.js";
import { AdsGraphError, getPageToken } from "../traffic/traffic.graph.js";

export type IgOutboxStatus = "PENDING" | "SENDING" | "RETRY" | "SENT" | "FAILED" | "NOT_SENT" | "SKIPPED" | "CANCELED";
export const OPEN_IG_OUTBOX: readonly IgOutboxStatus[] = ["PENDING", "SENDING", "RETRY"];
export const TERMINAL_IG_OUTBOX: readonly IgOutboxStatus[] = ["SENT", "FAILED", "NOT_SENT", "SKIPPED", "CANCELED"];

export const BATCH = 50;
/** Rodízio justo por conta (1 por conta por ciclo respeita o ritmo de 1/s por conta). */
export const PER_ACCOUNT_PER_CYCLE = 1;
// L904 item j: inferência de idempotência da Meta pendente de confirmação na IG.0.
const RETRY_AMBIGUOUS_COMMENT_ID = false;
/** Transações do envio esperam fila (lock da conta, pool de conexões): 5 s padrão do Prisma expira sob carga (P2028). */
const TX_OPTS = { maxWait: 15_000, timeout: 30_000 } as const;
export const LEASE_MS = 2 * 60_000;
export const MAX_ATTEMPTS = 4;
/** Tabela 5.7: espera crescente para limite de uso (1, 2, 5 e 10 min). */
export const RATE_LIMIT_WAIT_MIN = [1, 2, 5, 10] as const;
/** Espera entre tentativas depois de resultado ambíguo em resposta privada por comment_id. */
export const AMBIGUOUS_RETRY_DELAYS_MS = [60_000, 2 * 60_000, 5 * 60_000] as const;
export const HOLD_RECHECK_MS = 5 * 60_000;
/**
 * IG.poll (rev2 R2-P1-03): idade máxima da linha na hora do envio. Mais velha que isso (depois de uma pausa do motor
 * ou da fila), vira CANCELED "expirada" sem chamar a Meta, resposta pública ou privada. IG_OUTBOX_MAX_AGE_MIN, padrão
 * 60 min; nunca além da janela de 7 dias da resposta privada.
 */
export const IDADE_MAX_FILA_PADRAO_MIN = 60;
export const IDADE_MAX_FILA_TETO_MIN = 7 * 24 * 60;
export const MOTIVO_EXPIRADA = "expirada: linha antiga na fila";
export function idadeMaxFilaMs(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.IG_OUTBOX_MAX_AGE_MIN;
  const n = Number(v);
  const min = v !== undefined && v.trim() !== "" && Number.isInteger(n) && n >= 1 ? Math.min(n, IDADE_MAX_FILA_TETO_MIN) : IDADE_MAX_FILA_PADRAO_MIN;
  return min * 60_000;
}
export const LOAD_ERROR_RETRY_MS = 60_000;
/** L904: ritmo de 1 envio por segundo por conta. */
export const MIN_GAP_MS = 1_000;
/** D93: teto padrão de 200 envios por hora por conta (abaixo dos 750/h da Meta). */
export const HOURLY_CAP_DEFAULT = 200;
/** L577: timeout de 30 s é AMBIGUO. */
export const SEND_TIMEOUT_MS = 30_000;
/** L904 rodada 3 (k): aviso de token inválido no máximo 1x por conta a cada 24 h. */
export const TOKEN_ALERT_DEDUP_MS = 24 * 3600_000;
const USAGE_PAUSE_MIN_MS = 60_000;
const USAGE_PAUSE_MAX_MS = 5 * 60_000;
const USAGE_STALE_MS = 5 * 60_000;

export type Db = typeof prisma;
export type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];
export type Sql = Pick<Tx, "$queryRaw" | "$executeRaw">;

// ---------------------------------------------------------------------------
// Classificação pura de erros (L577 + mapa 5.7)
// ---------------------------------------------------------------------------
export type IgSendErrorKind =
  | "JANELA_FECHADA"
  | "PESSOA_INDISPONIVEL"
  | "ESPERA"
  | "TOKEN"
  | "PERMISSAO"
  | "AMBIGUO"
  | "OUTRO";

export type IgSendErrorSubtype = "JA_RESPONDIDO" | "COMENTARIO_APAGADO" | "COMENTARIO_EXPIRADO";

export interface IgSendErrorClassification {
  acao: IgSendErrorKind;
  esperaMin?: number;
  subtipo?: IgSendErrorSubtype;
  /** Motivo curto fixo em português, sem ecoar mensagem bruta da Meta nem dado pessoal. */
  motivo: string;
}

const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);

export function classifyIgSendError(
  code: number | undefined,
  subcode: number | undefined,
  message: string,
  httpStatus?: number,
  attempt = 1,
): IgSendErrorClassification {
  const msg = typeof message === "string" ? message : "";

  if (code === 190 || code === 102) {
    return { acao: "TOKEN", motivo: "token inválido" };
  }
  if (code === 10 && subcode === 2018278) {
    return { acao: "JANELA_FECHADA", motivo: "pulado, janela fechada" };
  }
  if (code === 551) {
    return { acao: "PESSOA_INDISPONIVEL", motivo: "pessoa indisponível" };
  }
  if (
    subcode === 2534022 ||
    subcode === 2018336 ||
    /already\s+(?:sent\s+a\s+)?(?:private\s+)?repl|private\s+reply.*already|já\s+respondid/i.test(msg)
  ) {
    return { acao: "OUTRO", subtipo: "JA_RESPONDIDO", motivo: "comentário já respondido" };
  }
  if (
    subcode === 2534023 ||
    /more\s+than\s+7\s+days|older\s+than\s+7\s+days|7\s+days|mais\s+de\s+7\s+dias|comment.*expired/i.test(msg)
  ) {
    return { acao: "OUTRO", subtipo: "COMENTARIO_EXPIRADO", motivo: "expirado" };
  }
  if (
    (code === 100 || subcode === 33) &&
    /does\s+not\s+exist|not\s+found|deleted|removed|oculto|apagado/i.test(msg)
  ) {
    return { acao: "OUTRO", subtipo: "COMENTARIO_APAGADO", motivo: "comentário apagado" };
  }
  if (
    (code !== undefined && (RATE_LIMIT_CODES.has(code) || (code >= 80001 && code <= 80006))) ||
    httpStatus === 429
  ) {
    const idx = Math.min(Math.max(1, attempt), RATE_LIMIT_WAIT_MIN.length) - 1;
    return { acao: "ESPERA", esperaMin: RATE_LIMIT_WAIT_MIN[idx], motivo: "limite de uso da Meta" };
  }
  if (code === 10 || (code !== undefined && code >= 200 && code <= 299)) {
    return { acao: "PERMISSAO", motivo: "falta permissão" };
  }
  if (
    (httpStatus !== undefined && httpStatus >= 500) ||
    code === 1 ||
    code === 2 ||
    (httpStatus !== undefined && httpStatus >= 200 && httpStatus < 300) ||
    (code === undefined && (httpStatus === undefined || httpStatus === 0)) ||
    /timeout|tempo\s+esgotado|falha\s+de\s+rede|network|econnreset|etimedout|socket\s+hang\s+up/i.test(msg)
  ) {
    return { acao: "AMBIGUO", motivo: "resultado ambíguo no envio" };
  }
  return { acao: "OUTRO", motivo: "erro no envio" };
}

// ---------------------------------------------------------------------------
// Throttle por conta (independente do throttle global do Orgânico; sem sleep)
// ---------------------------------------------------------------------------
interface AccountUsageState {
  usagePct: number;
  usageAt: number;
  pauseUntil: number;
}

export interface AccountThrottle {
  recordUsage(channelAccountId: string, usage: { pct: number | null; regainMin: number }, agoraMs: number): void;
  blockedUntil(channelAccountId: string, agoraMs: number): Date | null;
  usagePct(channelAccountId: string, agoraMs: number): number;
  reset(): void;
}

export function createAccountThrottle(): AccountThrottle {
  const byAccount = new Map<string, AccountUsageState>();
  return {
    recordUsage(channelAccountId, { pct, regainMin }, agoraMs) {
      if (pct === null && regainMin <= 0) return;
      const prev = byAccount.get(channelAccountId) ?? { usagePct: 0, usageAt: 0, pauseUntil: 0 };
      const nextPct = pct ?? prev.usagePct;
      let pauseUntil = prev.pauseUntil;
      if ((pct !== null && pct >= 90) || regainMin > 0) {
        const pauseMs = Math.min(Math.max(USAGE_PAUSE_MIN_MS, regainMin * 60_000), USAGE_PAUSE_MAX_MS);
        pauseUntil = Math.max(pauseUntil, agoraMs + pauseMs);
      }
      byAccount.set(channelAccountId, { usagePct: nextPct, usageAt: agoraMs, pauseUntil });
    },
    blockedUntil(channelAccountId, agoraMs) {
      const s = byAccount.get(channelAccountId);
      if (!s || s.pauseUntil <= agoraMs) return null;
      return new Date(s.pauseUntil);
    },
    usagePct(channelAccountId, agoraMs) {
      const s = byAccount.get(channelAccountId);
      if (!s || agoraMs - s.usageAt > USAGE_STALE_MS) return 0;
      return s.usagePct;
    },
    reset() {
      byAccount.clear();
    },
  };
}

const defaultAccountThrottle = createAccountThrottle();
const defaultTokenAlertDeduper = createDeduper(TOKEN_ALERT_DEDUP_MS);

// ---------------------------------------------------------------------------
// Cliente de envio: resposta privada por comment_id via graphWrite
// ---------------------------------------------------------------------------
const SAFE_META_ID = /^[A-Za-z0-9_.-]{1,128}$/;

export interface PrivateReplyParams {
  pageId: string;
  pageToken: string;
  commentId: string;
  text: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  onUsage?: (usage: { pct: number | null; regainMin: number }) => void;
}

async function sendDirect(p: Omit<PrivateReplyParams, "commentId"> & { recipientId: string; message?: MensagemDirect }): Promise<PrivateReplyResult> {
  if (!SAFE_META_ID.test(p.pageId) || !SAFE_META_ID.test(p.recipientId)) throw new GraphError("Destinatário inválido para envio", "other", 100, undefined, { httpStatus: 400 });
  const res = await graphWrite<{ message_id?: unknown; recipient_id?: unknown }>("dm", `${p.pageId}/messages`, p.pageToken,
    { recipient: { id: p.recipientId }, message: p.message ?? { text: p.text } },
    { singleAttempt: true, skipGlobalThrottle: true, jsonBody: true, timeoutMs: p.timeoutMs ?? SEND_TIMEOUT_MS, fetchFn: p.fetchFn, onUsage: p.onUsage });
  const messageId = typeof res?.message_id === "string" ? res.message_id.trim() : "";
  if (!messageId) throw new GraphError("Resposta da Meta sem message_id", "other", undefined, undefined, { httpStatus: 200 });
  return { messageId, recipientId: typeof res.recipient_id === "string" ? res.recipient_id : null };
}

export interface PublicReplyParams {
  commentId: string;
  pageToken: string;
  text: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  onUsage?: (usage: { pct: number | null; regainMin: number }) => void;
}

/**
 * IG.6/c: 1 resposta pública por POST /{comment-id}/replies via graphWrite("reply_public"),
 * na versão da Graph de config/metaGraph.ts. 1 tentativa HTTP, sem sleep, fora do throttle do Orgânico.
 */
export async function sendPublicReply(p: PublicReplyParams): Promise<PrivateReplyResult> {
  if (!SAFE_META_ID.test(p.commentId)) {
    throw new GraphError("Comentário inválido para envio", "other", 100, undefined, { httpStatus: 400 });
  }
  const res = await graphWrite<{ id?: unknown }>("reply_public", `${p.commentId}/replies`, p.pageToken, { message: p.text }, {
    singleAttempt: true,
    skipGlobalThrottle: true,
    jsonBody: true,
    timeoutMs: p.timeoutMs ?? SEND_TIMEOUT_MS,
    fetchFn: p.fetchFn,
    onUsage: p.onUsage,
  });
  const id = typeof res?.id === "string" ? res.id.trim() : "";
  if (!id) throw new GraphError("Resposta da Meta sem id", "other", undefined, undefined, { httpStatus: 200 });
  return { messageId: id, recipientId: null };
}

export interface PrivateReplyResult {
  messageId: string;
  recipientId: string | null;
}

/**
 * Monta o corpo documentado da Meta para resposta privada a comentário:
 * POST /{page-id}/messages  { recipient: { comment_id }, message: { text } }
 */
export function buildPrivateReplyPayload(commentId: string, text: string): {
  recipient: { comment_id: string };
  message: { text: string };
} {
  return {
    recipient: { comment_id: commentId },
    message: { text },
  };
}

/**
 * Envia 1 resposta privada por comment_id via graphWrite("dm", ...).
 * Faz exatamente 1 tentativa HTTP, sem sleep e sem dividir o throttle global do Orgânico.
 */
export async function sendPrivateReply(p: PrivateReplyParams): Promise<PrivateReplyResult> {
  if (!SAFE_META_ID.test(p.pageId)) {
    throw new GraphError("Página inválida para envio", "other", 100, undefined, { httpStatus: 400 });
  }
  if (!SAFE_META_ID.test(p.commentId)) {
    throw new GraphError("Comentário inválido para envio", "other", 100, undefined, { httpStatus: 400 });
  }
  const payload = buildPrivateReplyPayload(p.commentId, p.text);
  const res = await graphWrite<{ message_id?: unknown; recipient_id?: unknown }>(
    "dm",
    `${p.pageId}/messages`,
    p.pageToken,
    payload,
    {
      singleAttempt: true,
      skipGlobalThrottle: true,
      jsonBody: true,
      timeoutMs: p.timeoutMs ?? SEND_TIMEOUT_MS,
      fetchFn: p.fetchFn,
      onUsage: p.onUsage,
    },
  );
  const messageId = typeof res?.message_id === "string" ? res.message_id.trim() : "";
  if (!messageId) {
    throw new GraphError("Resposta da Meta sem message_id", "other", undefined, undefined, { httpStatus: 200 });
  }
  const recipientId = typeof res?.recipient_id === "string" && res.recipient_id.trim() ? res.recipient_id.trim() : null;
  return { messageId, recipientId };
}

// ---------------------------------------------------------------------------
// Fila instagram_outbox: enfileiramento, cancelamento e handlers de conclusão
// ---------------------------------------------------------------------------
export interface EnqueueInstagramInput {
  clientId: string;
  channelAccountId: string;
  channelContactId: string;
  sourceType: string;
  sourceId: string;
  commentId: string | null;
  text: string;
  nextAttemptAt: Date;
  expiresAt: Date;
  agora: Date;
}

/** Insere na fila de forma idempotente (ON CONFLICT source_id DO NOTHING) na transação do chamador. */
export async function enqueueInstagramOutbox(tx: Sql, item: EnqueueInstagramInput): Promise<boolean> {
  const n = await tx.$executeRaw`
    INSERT INTO instagram_outbox (
      id, client_id, channel_account_id, channel_contact_id, source_type, source_id,
      comment_id, text, status, next_attempt_at, expires_at, created_at, updated_at
    ) VALUES (
      ${genId("igo")}, ${item.clientId}, ${item.channelAccountId}, ${item.channelContactId},
      ${item.sourceType}, ${item.sourceId}, ${item.commentId}, ${item.text},
      'PENDING', ${item.nextAttemptAt}, ${item.expiresAt}, ${item.agora}, ${item.agora}
    )
    ON CONFLICT DO NOTHING`;
  return n > 0;
}

export interface InstagramOutboxCompletionRow {
  id: string;
  clientId: string;
  channelAccountId: string;
  channelContactId: string;
  sourceType: string;
  sourceId: string;
  status: IgOutboxStatus;
  presumed: boolean;
  ambiguous: boolean;
  lastError: string | null;
}

export type InstagramOutboxCompletion = (
  tx: Sql,
  row: InstagramOutboxCompletionRow,
  agora: Date,
) => Promise<void>;

const completionHandlers = new Map<string, InstagramOutboxCompletion>();

export function registerInstagramOutboxCompletion(sourceType: string, fn: InstagramOutboxCompletion): void {
  completionHandlers.set(sourceType, fn);
}

async function defaultAutomationCompletion(tx: Sql, row: InstagramOutboxCompletionRow, agora: Date): Promise<void> {
  const outcome = row.status === "SENT" ? "feito" : "falhou";
  await reportStepOutcome(tx, row.sourceId, outcome, agora, row.lastError ?? undefined);
}

async function runCompletionHandler(
  tx: Sql,
  row: InstagramOutboxCompletionRow,
  agora: Date,
  override?: InstagramOutboxCompletion,
): Promise<void> {
  if (override) {
    await override(tx, row, agora);
    return;
  }
  const fn = completionHandlers.get(row.sourceType);
  if (fn) {
    await fn(tx, row, agora);
    return;
  }
  if (row.sourceType === "AUTOMATION") {
    await defaultAutomationCompletion(tx, row, agora);
  }
}

export async function cancelOpenInstagramOutboxFor(
  tx: Sql,
  alvo: { channelAccountId: string; channelContactId: string },
  opts: { motivo: string; alcance: "todos" | "automacao" },
  agora: Date,
): Promise<number> {
  const rows = opts.alcance === "automacao"
    ? await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE instagram_outbox
        SET status = 'CANCELED', last_error = ${opts.motivo}, locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
        WHERE channel_account_id = ${alvo.channelAccountId}
          AND channel_contact_id = ${alvo.channelContactId}
          AND source_type = 'AUTOMATION'
          AND status IN ('PENDING', 'RETRY')
        RETURNING id`
    : await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE instagram_outbox
        SET status = 'CANCELED', last_error = ${opts.motivo}, locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
        WHERE channel_account_id = ${alvo.channelAccountId}
          AND channel_contact_id = ${alvo.channelContactId}
          AND status IN ('PENDING', 'RETRY')
        RETURNING id`;
  return rows.length;
}

/** Conta desconectada: PENDING/RETRY da conta viram CANCELED e o passo de cada linha fecha como falha. */
export async function cancelOpenInstagramOutboxForAccount(
  tx: Sql,
  channelAccountId: string,
  motivo: string,
  agora: Date,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ id: string; client_id: string; source_type: string; source_id: string; channel_contact_id: string }>>`
    UPDATE instagram_outbox
    SET status = 'CANCELED', last_error = ${motivo}, locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
    WHERE channel_account_id = ${channelAccountId}
      AND status IN ('PENDING', 'RETRY')
    RETURNING id, client_id, source_type, source_id, channel_contact_id`;
  for (const r of rows) {
    await runCompletionHandler(
      tx,
      {
        id: r.id,
        clientId: r.client_id,
        channelAccountId,
        channelContactId: r.channel_contact_id,
        sourceType: r.source_type,
        sourceId: r.source_id,
        status: "CANCELED",
        presumed: false,
        ambiguous: false,
        lastError: motivo,
      },
      agora,
    );
  }
  return rows.length;
}

// ---------------------------------------------------------------------------
// Worker da fila instagram_outbox
// ---------------------------------------------------------------------------
interface OutboxDbRow {
  id: string;
  client_id: string;
  channel_account_id: string;
  channel_contact_id: string;
  source_type: string;
  source_id: string;
  comment_id: string | null;
  text: string;
  status: string;
  attempts: number;
  ambiguous: boolean;
  presumed: boolean;
  retry_reason: string | null;
  next_attempt_at: Date;
  expires_at: Date;
  created_at: Date;
}

interface AccountContactRow {
  account_external_id: string;
  account_status: string;
  page_id: string | null;
  organization_id: string;
  contact_external_id: string;
  human_takeover_until: Date | null;
  last_inbound_at: Date | null;
}

export interface InstagramOutboxCounts {
  alugadas: number;
  enviadas: number;
  presumidas: number;
  retentativas: number;
  seguradas: number;
  puladas: number;
  canceladas: number;
  falhas: number;
  pausasToken: number;
  alugueisPerdidos: number;
}

export type InstagramOutboxResult = InstagramOutboxCounts | { bloqueado: "automations.run" };

const ZERO = (): InstagramOutboxCounts => ({
  alugadas: 0,
  enviadas: 0,
  presumidas: 0,
  retentativas: 0,
  seguradas: 0,
  puladas: 0,
  canceladas: 0,
  falhas: 0,
  pausasToken: 0,
  alugueisPerdidos: 0,
});

export interface RunInstagramOutboxOpts {
  agora: Date;
  db?: Db;
  lote?: number;
  porConta?: number;
  dono?: string;
  minGapMs?: number;
  hourlyCap?: number;
  /** IG.6/c: teto por hora só das respostas públicas da conta. */
  publicHourlyCap?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  getPageTokenFn?: (clientId: string, pageId: string) => Promise<string>;
  throttle?: AccountThrottle;
  tokenAlertDeduper?: ReturnType<typeof createDeduper>;
  onTokenInvalidAlert?: (clientId: string, channelAccountId: string) => Promise<void> | void;
  onComplete?: InstagramOutboxCompletion;
  wake?: () => void;
  /** Só testes: relógio do ciclo parado em `agora` (sem somar o tempo real decorrido), para não depender da carga da máquina. */
  relogioParado?: boolean;
  /** Idade máxima da linha na hora do envio; o agendador (igOutbox.agenda.ts) passa idadeMaxFilaMs(). Ausente: sem corte por idade. */
  idadeMaxMs?: number;
}

/** Aluga até `lote` linhas com rodízio justo por conta; aluguel vencido de SENDING marca `ambiguous = true`. */
async function alugarOutbox(
  db: Db,
  agora: Date,
  dono: string,
  lote: number,
  porConta: number,
  minGapMs: number,
): Promise<OutboxDbRow[]> {
  const ate = new Date(agora.getTime() + LEASE_MS);
  // RETURNING de UPDATE ... FROM não preserva a ordem do ORDER BY da CTE: o SELECT final reimpõe a ordem de envio.
  // Conta com envio dentro do intervalo mínimo não entra no aluguel (sem custo de adiar depois).
  const aposEnvio = new Date(agora.getTime() - Math.max(minGapMs, 0));
  const ritmoOn = minGapMs > 0;
  // AUTOMATIONS_ACCOUNTS: com a lista preenchida, só linhas das contas listadas; as outras ficam na fila.
  const contas = contasAutomacao();
  const semLista = contas === null;
  return db.$queryRaw<OutboxDbRow[]>`
    WITH elegiveis AS (
      SELECT o.id,
        row_number() OVER (PARTITION BY o.channel_account_id ORDER BY o.next_attempt_at, o.id) AS rn,
        o.next_attempt_at
      FROM instagram_outbox o
      WHERE ((o.status IN ('PENDING', 'RETRY') AND o.next_attempt_at <= ${agora} AND (o.locked_until IS NULL OR o.locked_until <= ${agora}))
         OR (o.status = 'SENDING' AND o.locked_until <= ${agora}))
        AND (${semLista} OR o.channel_account_id = ANY(${contas ?? []}::text[]))
        AND (NOT ${ritmoOn} OR NOT EXISTS (
          SELECT 1 FROM instagram_outbox x
          WHERE x.channel_account_id = o.channel_account_id AND x.last_attempt_at > ${aposEnvio}))
    ), escolhidas AS (
      SELECT o.id, e.rn
      FROM instagram_outbox o
      JOIN elegiveis e ON e.id = o.id
      WHERE e.rn <= ${porConta}
        AND (
          (o.status IN ('PENDING', 'RETRY') AND o.next_attempt_at <= ${agora} AND (o.locked_until IS NULL OR o.locked_until <= ${agora}))
          OR (o.status = 'SENDING' AND o.locked_until <= ${agora})
        )
      ORDER BY e.rn, e.next_attempt_at, o.id
      LIMIT ${lote}
      FOR UPDATE OF o SKIP LOCKED
    ), alugadas AS (
    UPDATE instagram_outbox o
    SET status = 'SENDING',
        ambiguous = CASE WHEN o.status = 'SENDING' AND o.locked_until <= ${agora} AND o.attempts > 0 THEN true ELSE o.ambiguous END,
        retry_reason = CASE WHEN o.status = 'SENDING' AND o.locked_until <= ${agora} AND o.attempts > 0 THEN 'ambiguous' ELSE o.retry_reason END,
        locked_until = ${ate},
        lock_owner = ${dono},
        updated_at = ${agora}
    FROM escolhidas c
    WHERE o.id = c.id
      AND (
        (o.status IN ('PENDING', 'RETRY') AND o.next_attempt_at <= ${agora} AND (o.locked_until IS NULL OR o.locked_until <= ${agora}))
        OR (o.status = 'SENDING' AND o.locked_until <= ${agora})
      )
    RETURNING o.id, o.client_id, o.channel_account_id, o.channel_contact_id, o.source_type, o.source_id,
      o.comment_id, o.text, o.status, o.attempts, o.ambiguous, o.presumed, o.retry_reason,
      o.next_attempt_at, o.expires_at, o.created_at, c.rn AS ordem_rn
    )
    SELECT id, client_id, channel_account_id, channel_contact_id, source_type, source_id,
      comment_id, text, status, attempts, ambiguous, presumed, retry_reason,
      next_attempt_at, expires_at, created_at
    FROM alugadas
    ORDER BY ordem_rn, next_attempt_at, id`;
}

async function liberarLinha(
  db: Db,
  row: OutboxDbRow,
  dono: string,
  agora: Date,
  nextAttemptAt: Date,
  lastError: string | null,
  extra: { ambiguous?: boolean; retryReason?: string | null } = {},
): Promise<boolean> {
  const nextStatus: IgOutboxStatus = row.attempts > 0 || extra.ambiguous ? "RETRY" : "PENDING";
  const amb = extra.ambiguous ?? row.ambiguous;
  const rReason = extra.retryReason !== undefined ? extra.retryReason : row.retry_reason;
  const n = await db.$executeRaw`
    UPDATE instagram_outbox
    SET status = ${nextStatus},
        ambiguous = ${amb},
        retry_reason = ${rReason},
        next_attempt_at = ${nextAttemptAt},
        last_error = ${lastError},
        locked_until = NULL,
        lock_owner = NULL,
        updated_at = ${agora}
    WHERE id = ${row.id} AND lock_owner = ${dono} AND status = 'SENDING'`;
  return n > 0;
}

async function concluirLinha(
  db: Db,
  row: OutboxDbRow,
  dono: string,
  agora: Date,
  final: {
    status: IgOutboxStatus;
    lastError: string | null;
    presumed?: boolean;
    ambiguous?: boolean;
    retryReason?: string | null;
    providerMessageId?: string | null;
    sentAt?: Date | null;
  },
  onComplete?: InstagramOutboxCompletion,
  extraTx?: (tx: Tx) => Promise<void>,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const amb = final.ambiguous ?? row.ambiguous;
    const pres = final.presumed ?? false;
    const rReason = final.retryReason !== undefined ? final.retryReason : row.retry_reason;
    const [updated] = await tx.$queryRaw<Array<{ id: string }>>`
      UPDATE instagram_outbox
      SET status = ${final.status},
          ambiguous = ${amb},
          presumed = ${pres},
          retry_reason = ${rReason},
          provider_message_id = COALESCE(${final.providerMessageId ?? null}::text, provider_message_id),
          sent_at = COALESCE(${final.sentAt ?? null}::timestamptz, sent_at),
          last_error = ${final.lastError},
          locked_until = NULL,
          lock_owner = NULL,
          updated_at = ${agora}
      WHERE id = ${row.id} AND lock_owner = ${dono} AND status = 'SENDING'
      RETURNING id`;
    if (!updated) return false;

    const completionRow: InstagramOutboxCompletionRow = {
      id: row.id,
      clientId: row.client_id,
      channelAccountId: row.channel_account_id,
      channelContactId: row.channel_contact_id,
      sourceType: row.source_type,
      sourceId: row.source_id,
      status: final.status,
      presumed: pres,
      ambiguous: amb,
      lastError: final.lastError,
    };
    await runCompletionHandler(tx, completionRow, agora, onComplete);
    if (extraTx) await extraTx(tx);
    return true;
  }, TX_OPTS);
}

async function reservarVagaConta(
  db: Db,
  row: OutboxDbRow,
  dono: string,
  agora: Date,
  minGapMs: number,
  hourlyCap: number,
  publicHourlyCap: number | null = null,
): Promise<{ ok: true; attempt: number } | { ok: false; deferUntil: Date; motivo: string }> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ig_outbox_acct'), hashtext(${row.channel_account_id}))`;
    const [atual] = await tx.$queryRaw<Array<{ status: string; lock_owner: string | null; attempts: number }>>`
      SELECT status, lock_owner, attempts FROM instagram_outbox WHERE id = ${row.id} FOR UPDATE`;
    if (!atual || atual.status !== "SENDING" || atual.lock_owner !== dono) {
      return { ok: false as const, deferUntil: new Date(agora.getTime() + 5_000), motivo: "linha solta" };
    }

    const umaHoraAtras = new Date(agora.getTime() - 3_600_000);
    const pubLike = `${PREFIXO_PUBLICA}%`;
    const [stats] = await tx.$queryRaw<Array<{
      ultimo_envio: Date | null;
      na_hora: number;
      mais_antigo_hora: Date | null;
      na_hora_publica: number;
      mais_antigo_publica: Date | null;
    }>>`
      SELECT
        max(attempted_at) AS ultimo_envio,
        count(*) FILTER (
          WHERE attempted_at > ${umaHoraAtras}
        )::int AS na_hora,
        min(attempted_at) FILTER (
          WHERE attempted_at > ${umaHoraAtras}
        ) AS mais_antigo_hora,
        count(*) FILTER (
          WHERE attempted_at > ${umaHoraAtras} AND comment_id LIKE ${pubLike}
        )::int AS na_hora_publica,
        min(attempted_at) FILTER (
          WHERE attempted_at > ${umaHoraAtras} AND comment_id LIKE ${pubLike}
        ) AS mais_antigo_publica
      FROM instagram_outbox CROSS JOIN LATERAL unnest(attempt_times) AS attempted_at
      WHERE channel_account_id = ${row.channel_account_id}
        AND last_attempt_at >= ${umaHoraAtras}`;

    if (minGapMs > 0 && stats?.ultimo_envio) {
      const proximoLivre = stats.ultimo_envio.getTime() + minGapMs;
      if (proximoLivre > agora.getTime()) {
        const nextStatus: IgOutboxStatus = row.attempts > 0 ? "RETRY" : "PENDING";
        await tx.$executeRaw`
          UPDATE instagram_outbox
          SET status = ${nextStatus}, next_attempt_at = ${new Date(proximoLivre)},
              last_error = 'ritmo da conta (1/s)', locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
          WHERE id = ${row.id} AND lock_owner = ${dono} AND status = 'SENDING'`;
        return { ok: false as const, deferUntil: new Date(proximoLivre), motivo: "ritmo da conta (1/s)" };
      }
    }

    if ((stats?.na_hora ?? 0) >= hourlyCap) {
      const deferMs = stats?.mais_antigo_hora
        ? Math.max(agora.getTime() + 1_000, stats.mais_antigo_hora.getTime() + 3_600_000)
        : agora.getTime() + 60_000;
      const nextStatus: IgOutboxStatus = row.attempts > 0 ? "RETRY" : "PENDING";
      await tx.$executeRaw`
        UPDATE instagram_outbox
        SET status = ${nextStatus}, next_attempt_at = ${new Date(deferMs)},
            last_error = 'teto por hora da conta', locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
        WHERE id = ${row.id} AND lock_owner = ${dono} AND status = 'SENDING'`;
      // Conta no teto: adia junto as outras linhas abertas e soltas, para não alugá-las a cada ciclo.
      // Quem vence antes da hora livre fica de fora e segue o caminho de vencida.
      await tx.$executeRaw`
        UPDATE instagram_outbox
        SET next_attempt_at = ${new Date(deferMs)}, last_error = 'teto por hora da conta', updated_at = ${agora}
        WHERE channel_account_id = ${row.channel_account_id}
          AND status IN ('PENDING', 'RETRY') AND locked_until IS NULL
          AND next_attempt_at < ${new Date(deferMs)} AND expires_at > ${new Date(deferMs)}`;
      return { ok: false as const, deferUntil: new Date(deferMs), motivo: "teto por hora da conta" };
    }

    // IG.6/c: teto próprio das respostas públicas; adia só as linhas públicas da conta.
    if (publicHourlyCap !== null && (stats?.na_hora_publica ?? 0) >= publicHourlyCap) {
      const deferMs = stats?.mais_antigo_publica
        ? Math.max(agora.getTime() + 1_000, stats.mais_antigo_publica.getTime() + 3_600_000)
        : agora.getTime() + 60_000;
      const nextStatus: IgOutboxStatus = row.attempts > 0 ? "RETRY" : "PENDING";
      await tx.$executeRaw`
        UPDATE instagram_outbox
        SET status = ${nextStatus}, next_attempt_at = ${new Date(deferMs)},
            last_error = 'teto por hora da resposta pública', locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
        WHERE id = ${row.id} AND lock_owner = ${dono} AND status = 'SENDING'`;
      await tx.$executeRaw`
        UPDATE instagram_outbox
        SET next_attempt_at = ${new Date(deferMs)}, last_error = 'teto por hora da resposta pública', updated_at = ${agora}
        WHERE channel_account_id = ${row.channel_account_id} AND comment_id LIKE ${pubLike}
          AND status IN ('PENDING', 'RETRY') AND locked_until IS NULL
          AND next_attempt_at < ${new Date(deferMs)} AND expires_at > ${new Date(deferMs)}`;
      return { ok: false as const, deferUntil: new Date(deferMs), motivo: "teto por hora da resposta pública" };
    }

    // IG.8/c: teto do app (todas as contas), depois da trava da conta; no teto a linha espera.
    if (limitesIgLigados()) {
      const app = await vagaNoTetoApp(tx, agora);
      if (!app.ok) {
        const nextStatus: IgOutboxStatus = row.attempts > 0 ? "RETRY" : "PENDING";
        await tx.$executeRaw`
          UPDATE instagram_outbox
          SET status = ${nextStatus}, next_attempt_at = ${app.deferUntil},
              last_error = ${MOTIVO_TETO_APP}, locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
          WHERE id = ${row.id} AND lock_owner = ${dono} AND status = 'SENDING'`;
        return { ok: false as const, deferUntil: app.deferUntil, motivo: MOTIVO_TETO_APP };
      }
    }

    const [reserved] = await tx.$queryRaw<Array<{ attempts: number }>>`
      UPDATE instagram_outbox
      SET attempts = attempts + 1, attempt_times = array_append(attempt_times, ${agora}::timestamptz), last_attempt_at = ${agora}, updated_at = ${agora}
      WHERE id = ${row.id} AND lock_owner = ${dono} AND status = 'SENDING'
      RETURNING attempts`;
    return { ok: true as const, attempt: reserved?.attempts ?? atual.attempts + 1 };
  }, TX_OPTS);
}

export function extractIgErrorFields(err: unknown): {
  code?: number;
  subcode?: number;
  httpStatus?: number;
  message: string;
} {
  if (err instanceof GraphError) {
    return {
      code: err.code,
      subcode: err.subcode,
      httpStatus: err.httpStatus,
      message: err.message,
    };
  }
  if (err instanceof AdsGraphError) {
    return {
      code: err.code ?? undefined,
      subcode: err.subcode ?? undefined,
      httpStatus: err.code === 190 ? 401 : undefined,
      message: err.message,
    };
  }
  const e = err as { code?: unknown; subcode?: unknown; status?: unknown; httpStatus?: unknown; message?: unknown } | null;
  return {
    code: typeof e?.code === "number" ? e.code : undefined,
    subcode: typeof e?.subcode === "number" ? e.subcode : undefined,
    httpStatus: typeof e?.httpStatus === "number" ? e.httpStatus : typeof e?.status === "number" ? e.status : undefined,
    message: typeof e?.message === "string" ? e.message : "erro no envio",
  };
}

export async function runInstagramOutboxOnce(opts: RunInstagramOutboxOpts): Promise<InstagramOutboxResult> {
  const db = opts.db ?? prisma;
  const inicioRelogio = Date.now();
  const agoraInicial = opts.agora;
  const agora = agoraInicial;
  // L580: ausente = bloqueado.
  if (!(await automationsRunOn(db))) return { bloqueado: "automations.run" };

  const cont = ZERO();
  if (stopClaiming()) return cont;

  try {
    // IG.dm: rede de segurança das retomadas da caixa de Direct (envio que ficou no sentinela da pausa).
    await redeDeRetomadas(db as never, "instagram_outbox", agora);
  } catch (err) {
    logger.warn({ err: (err as Error)?.message }, "Fila do Instagram: rede das retomadas do Direct falhou; tenta no próximo ciclo");
  }
  const dono = opts.dono ?? `ig-outbox:${randomUUID()}`;
  const lote = opts.lote ?? BATCH;
  const porConta = opts.porConta ?? PER_ACCOUNT_PER_CYCLE;
  const minGapMs = opts.minGapMs ?? MIN_GAP_MS;
  const idadeMaxMs = opts.idadeMaxMs === undefined ? Infinity : Math.min(opts.idadeMaxMs, IDADE_MAX_FILA_TETO_MIN * 60_000);
  const hourlyCap = opts.hourlyCap ?? HOURLY_CAP_DEFAULT;
  const publicHourlyCap = opts.publicHourlyCap ?? TETO_PUBLICA_HORA;
  const throttle = opts.throttle ?? defaultAccountThrottle;
  const tokenDeduper = opts.tokenAlertDeduper ?? defaultTokenAlertDeduper;
  const resolvePageToken = opts.getPageTokenFn ?? ((clientId: string, pageId: string) => getPageToken(clientId, pageId));
  const notifyTokenInvalid =
    opts.onTokenInvalidAlert ??
    ((clientId: string) => {
      void alertMetaTokenInvalid(clientId, "Instagram");
    });

  const rows = await alugarOutbox(db, agora, dono, lote, porConta, minGapMs);
  cont.alugadas = rows.length;

  // Relógio do ciclo: `opts.agora` mais o tempo real decorrido.
  const decorrido = () => (opts.relogioParado ? 0 : Date.now() - inicioRelogio);
  const relogio = () => new Date(agoraInicial.getTime() + decorrido());
  for (const [i, row] of rows.entries()) {
    const agora = relogio();
    if (stopClaiming()) {
      logger.info({ restantes: rows.length - i }, "Desligando: fila do Instagram parou no meio do lote");
      break;
    }

    // IG.poll (rev2 R2-P1-03): linha antiga (pausa do motor ou da fila) não sai: CANCELED "expirada", sem a Meta.
    if (agora.getTime() - row.created_at.getTime() > idadeMaxMs) {
      await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: MOTIVO_EXPIRADA }, opts.onComplete);
      cont.canceladas++;
      logger.info({ outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, idadeMin: Math.round((agora.getTime() - row.created_at.getTime()) / 60_000) }, "Instagram outbox: linha antiga cancelada (expirada)");
      continue;
    }

    // Reconfere automations.run antes de cada envio (sem gastar tentativa).
    let runOn = false;
    try {
      runOn = await automationsRunOn(db);
    } catch {
      runOn = false;
    }
    // Linha vencida não fica segurada para sempre: vira CANCELED "expirado" sem chamar a Meta.
    const vencida = row.expires_at.getTime() <= agora.getTime();
    if (!runOn) {
      if (vencida) {
        await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: "expirado" }, opts.onComplete);
        cont.canceladas++;
        continue;
      }
      await liberarLinha(db, row, dono, agora, new Date(agora.getTime() + HOLD_RECHECK_MS), "automations.run desligada");
      cont.seguradas++;
      continue;
    }

    // IG.6/c: linha pública com a chave desligada fica segurada, sem chamar a Meta (vencida: expirado).
    const alvo = alvoDaLinha(row.comment_id);
    if (alvo.tipo === "publica" && !respostaPublicaLigada()) {
      if (vencida) {
        await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: "expirado" }, opts.onComplete);
        cont.canceladas++;
        continue;
      }
      await liberarLinha(db, row, dono, agora, new Date(agora.getTime() + HOLD_RECHECK_MS), "resposta pública desligada");
      cont.seguradas++;
      continue;
    }
    const comentarioReal = alvo.tipo === "direct" ? null : alvo.commentId;


    // Aluguel venceu na última tentativa ou tentativas já esgotadas: encerra sem reenviar.
    if (row.attempts >= MAX_ATTEMPTS) {
      await concluirLinha(
        db,
        row,
        dono,
        agora,
        { status: "FAILED", lastError: "tentativas esgotadas", ambiguous: row.ambiguous },
        opts.onComplete,
      );
      cont.falhas++;
      logger.warn({ outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, attempts: row.attempts }, "Instagram outbox: tentativas esgotadas");
      continue;
    }

    // L904 (g): vencido (> 7 dias) vira CANCELED motivo expirado sem chamar a Meta. IG.poll (rev3 R3-P1-01): a linha
    // de execução de comentário já sai do motor agendado com validade até o prazo de frescor do comentário.
    if (row.expires_at.getTime() <= agora.getTime()) {
      await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: "expirado" }, opts.onComplete);
      cont.canceladas++;
      continue;
    }

    // Resultado ambíguo sem idempotência garantida na Meta: nunca reenvia às cegas.
    if (row.ambiguous && (!row.comment_id || !RETRY_AMBIGUOUS_COMMENT_ID)) {
      await concluirLinha(db, row, dono, agora, { status: "FAILED", lastError: "resultado ambíguo: reenvio exige verificação", ambiguous: true }, opts.onComplete);
      cont.falhas++;
      continue;
    }

    // L904 rodada 4 (a): confere freio (sends.all, instagram.send, pausa do cliente) depois do aluguel.
    // Falha ao ler a chave = não envia e a linha volta à fila.
    let freio: Awaited<ReturnType<typeof sendAllowed>>;
    try {
      freio = await sendAllowed({ channel: "instagram", clientId: row.client_id, channelAccountId: row.channel_account_id }, db);
    } catch {
      await liberarLinha(db, row, dono, agora, new Date(agora.getTime() + LOAD_ERROR_RETRY_MS), "erro ao ler chave de envio");
      cont.seguradas++;
      logger.warn({ outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id }, "Instagram outbox: falha ao ler freio, segurando envio");
      continue;
    }
    if (!freio.ok) {
      const why = switchHoldText(freio.motivo);
      await liberarLinha(db, row, dono, agora, new Date(agora.getTime() + HOLD_RECHECK_MS), why);
      cont.seguradas++;
      continue;
    }

    // IG.8/c: linha de fluxo que não está no ar (pausado, parado por falha) não sai.
    if (limitesIgLigados() && row.source_type === "AUTOMATION" && !(await fluxoDaLinhaNoAr(db, row.client_id, row.source_id))) {
      await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: MOTIVO_FLUXO_FORA }, opts.onComplete);
      cont.canceladas++;
      continue;
    }

    const [ctx] = await db.$queryRaw<AccountContactRow[]>`
      SELECT a.external_id AS account_external_id, a.status AS account_status, a.page_id, a.organization_id,
             ct.external_id AS contact_external_id, ct.human_takeover_until,
             CASE WHEN ${row.comment_id}::text IS NOT NULL THEN ct.last_inbound_at ELSE
               GREATEST(ct.last_inbound_at, (SELECT max(LEAST(i.provider_at, i.created_at)) FROM inbound_items i
                 WHERE i.channel = 'instagram' AND i.external_account_id = a.external_id AND i.sender_external_id = ct.external_id AND i.kind = 'message')) END AS last_inbound_at
      FROM channel_accounts a
      JOIN channel_contacts ct ON ct.id = ${row.channel_contact_id} AND ct.channel_account_id = a.id
      WHERE a.id = ${row.channel_account_id} AND a.client_id = ${row.client_id}`;

    if (!ctx || ctx.account_status !== "active") {
      await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: "conta desconectada" }, opts.onComplete);
      cont.canceladas++;
      continue;
    }

    if (canalInstagram(row.comment_id, ctx.last_inbound_at, agora) === "fechado") {
      await concluirLinha(db, row, dono, agora, { status: "NOT_SENT", lastError: "pulado, janela fechada" }, opts.onComplete);
      cont.puladas++;
      continue;
    }

    if (ctx.human_takeover_until && ctx.human_takeover_until.getTime() > agora.getTime()) {
      await liberarLinha(db, row, dono, agora, ctx.human_takeover_until, "segurada: pessoa com atendente");
      cont.seguradas++;
      continue;
    }

    // Descadastro conferido antes de enviar (fail-closed se APP_ENCRYPTION_KEY faltar).
    let saiu = false;
    try {
      saiu = await contatoDescadastrado(db, {
        channel: "instagram",
        clientId: row.client_id,
        organizationId: ctx.organization_id,
        contactKey: ctx.contact_external_id,
      });
    } catch {
      await liberarLinha(db, row, dono, agora, new Date(agora.getTime() + LOAD_ERROR_RETRY_MS), "erro ao conferir descadastro");
      cont.seguradas++;
      continue;
    }
    if (saiu) {
      await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: "descadastro" }, opts.onComplete);
      cont.canceladas++;
      continue;
    }

    // L904 rodada 4 (e): comentário apagado no Orgânico vira CANCELED motivo "comentário apagado" sem chamar a Meta.
    const [deletedComment] = row.comment_id ? await db.$queryRaw<Array<{ deleted_at: Date | null }>>`
      SELECT deleted_at FROM organic_comments
      WHERE client_id = ${row.client_id} AND ig_user_id = ${ctx.account_external_id} AND id = ${comentarioReal}
      LIMIT 1` : [];
    if (deletedComment?.deleted_at) {
      await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: "comentário apagado" }, opts.onComplete);
      cont.canceladas++;
      continue;
    }

    if (!ctx.page_id) {
      await concluirLinha(db, row, dono, agora, { status: "NOT_SENT", lastError: "página não vinculada à conta" }, opts.onComplete);
      cont.puladas++;
      continue;
    }

    // IG.7b/1: imagem, botões e respostas rápidas vêm do efeito gravado no passo (só Direct; a resposta ao comentário leva só texto).
    let mensagemV1: MensagemDirect | undefined;
    if (passosV1On() && alvo.tipo === "direct" && row.source_type === "AUTOMATION") {
      const [passo] = await db.$queryRaw<Array<{ effect: unknown }>>`
        SELECT effect FROM automation_run_steps WHERE idempotency_key = ${row.source_id} AND client_id = ${row.client_id}`;
      try {
        mensagemV1 = passo ? montarMensagemDirect(row.text, passo.effect, row.source_id) : undefined;
      } catch {
        await concluirLinha(db, row, dono, agora, { status: "FAILED", lastError: "passo fora do formato" }, opts.onComplete);
        cont.falhas++;
        continue;
      }
    } else if (alvo.tipo === "direct" && row.source_type === "AUTOMATION" && !row.text.trim()) {
      // IG.7b/2: linha de imagem (texto vazio) enfileirada com a chave ligada e enviada depois de desligá-la:
      // a Meta recusaria {text: ""}; fecha antes da vaga, sem chamar a Meta, com o motivo claro.
      await concluirLinha(db, row, dono, agora, { status: "FAILED", lastError: MOTIVO_TEXTO_VAZIO_CHAVE }, opts.onComplete);
      cont.falhas++;
      continue;
    }

    // Throttle por conta (cabeçalhos de uso da Meta desta conta; sem sleep).
    const pauseUntil = throttle.blockedUntil(row.channel_account_id, agora.getTime());
    if (pauseUntil) {
      await liberarLinha(db, row, dono, agora, pauseUntil, "uso alto da API na conta");
      cont.seguradas++;
      continue;
    }

    // Reserva de ritmo (1/s) e teto por hora (200/h) no banco com lock por conta.
    const vaga = await reservarVagaConta(db, row, dono, agora, minGapMs, hourlyCap, alvo.tipo === "publica" ? publicHourlyCap : null);
    if (!vaga.ok) {
      cont.seguradas++;
      continue;
    }
    const attempt = vaga.attempt;

    // 1. Token da Página (cache existente de traffic.graph.ts).
    let pageToken: string;
    try {
      pageToken = await resolvePageToken(row.client_id, ctx.page_id);
    } catch (err) {
      const f = extractIgErrorFields(err);
      const cls = classifyIgSendError(f.code, f.subcode, f.message, f.httpStatus, attempt);
      if (cls.acao === "TOKEN") {
        await handleTokenFailure(db, row, ctx.account_external_id, dono, agora, tokenDeduper, notifyTokenInvalid, opts.onComplete);
        cont.falhas++;
        cont.pausasToken++;
      } else if (cls.acao === "PERMISSAO") {
        await concluirLinha(db, row, dono, agora, { status: "FAILED", lastError: cls.motivo }, opts.onComplete);
        cont.falhas++;
      } else if (cls.acao === "ESPERA" || cls.acao === "AMBIGUO") {
        // Falha antes do POST: sabemos que nada foi enviado, não marca ambiguous.
        const waitMs = cls.acao === "ESPERA" ? (cls.esperaMin ?? 1) * 60_000 : LOAD_ERROR_RETRY_MS;
        const retryAt = new Date(agora.getTime() + waitMs);
        if (attempt < MAX_ATTEMPTS && retryAt.getTime() <= row.expires_at.getTime()) {
          await liberarLinha(db, { ...row, attempts: attempt }, dono, agora, retryAt, cls.motivo);
          cont.retentativas++;
        } else {
          await concluirLinha(db, row, dono, agora, { status: "FAILED", lastError: cls.motivo }, opts.onComplete);
          cont.falhas++;
        }
      } else {
        await concluirLinha(db, row, dono, agora, { status: "FAILED", lastError: cls.motivo }, opts.onComplete);
        cont.falhas++;
      }
      logger.warn(
        { outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, attempt, acao: cls.acao, code: f.code },
        "Instagram outbox: falha ao obter token da Página",
      );
      continue;
    }

    const antesPost = new Date(agoraInicial.getTime() + decorrido());
    if (!row.comment_id) {
      const [contato] = await db.$queryRaw<Array<{ last_inbound_at: Date | null }>>`SELECT GREATEST(c.last_inbound_at, (SELECT max(LEAST(i.provider_at, i.created_at)) FROM inbound_items i WHERE i.channel = 'instagram' AND i.external_account_id = a.external_id AND i.sender_external_id = c.external_id AND i.kind = 'message')) AS last_inbound_at FROM channel_contacts c JOIN channel_accounts a ON a.id = c.channel_account_id WHERE c.id = ${row.channel_contact_id} AND c.channel_account_id = ${row.channel_account_id}`;
      if (canalInstagram(null, contato?.last_inbound_at ?? null, antesPost) === "fechado") {
        await concluirLinha(db, row, dono, antesPost, { status: "NOT_SENT", lastError: "pulado, janela fechada" }, opts.onComplete);
        cont.puladas++;
        continue;
      }
    }
    const renovado = await db.$executeRaw`UPDATE instagram_outbox SET locked_until = ${new Date(antesPost.getTime() + LEASE_MS)} WHERE id = ${row.id} AND status = 'SENDING' AND lock_owner = ${dono} AND locked_until > ${antesPost}`;
    if (!renovado) {
      cont.alugueisPerdidos++;
      logger.warn(
        { outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id },
        "Instagram outbox: aluguel vencido antes do POST, pulando envio",
      );
      continue;
    }

    // 2. Chamada HTTP única à Graph API (POST /{page-id}/messages via graphWrite).
    let usageRegainMin = 0;
    let sent: PrivateReplyResult | null = null;
    let sendErr: unknown = null;
    try {
      const params = {
        pageId: ctx.page_id,
        pageToken,
        text: row.text,
        timeoutMs: opts.timeoutMs ?? SEND_TIMEOUT_MS,
        fetchFn: opts.fetchFn,
        onUsage: (u: { pct: number | null; regainMin: number }) => {
          usageRegainMin = Math.max(usageRegainMin, u.regainMin);
          throttle.recordUsage(row.channel_account_id, u, agora.getTime());
        },
      };
      sent = alvo.tipo === "publica"
        ? await sendPublicReply({ ...params, commentId: alvo.commentId })
        : alvo.tipo === "privada"
          ? await sendPrivateReply({ ...params, commentId: alvo.commentId })
          : await sendDirect({ ...params, recipientId: ctx.contact_external_id, message: mensagemV1 });
    } catch (err) {
      sendErr = err;
    }

    if (sent) {
      // IG.7b/2 rev3: sent_at = hora da confirmação da Meta, lida agora (depois do token e do POST), não a do começo
      // da iteração. Vai também para o completion e daí para o done_at do passo (ordem real dos envios entre workers).
      const confirmadaEm = relogio();
      try {
        const ok = await concluirLinha(
          db,
          row,
          dono,
          confirmadaEm,
          {
            status: "SENT",
            lastError: null,
            presumed: false,
            providerMessageId: sent.messageId,
            sentAt: confirmadaEm,
          },
          opts.onComplete,
        );
        if (ok) {
          cont.enviadas++;
          if (opts.wake) opts.wake();
          logger.info(
            { outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, attempt, status: "SENT", alvo: alvo.tipo },
            alvo.tipo === "publica" ? "Instagram outbox: resposta pública enviada" : "Instagram outbox: resposta privada enviada",
          );
        }
      } catch {
        // Transação desfeita (IG.0 q): a linha continua em SENDING até o aluguel vencer
        // e a recuperação marca ambiguous = true antes de qualquer nova tentativa.
        cont.falhas++;
        logger.error(
          { code: "IG_SENT_NAO_GRAVADO", outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, attempt },
          "Instagram outbox: envio aceito, mas conclusão transacional falhou",
        );
      }
      continue;
    }

    {
      const f = extractIgErrorFields(sendErr);
      const cls = classifyIgSendError(f.code, f.subcode, f.message, f.httpStatus, attempt);

      // D106: na resposta pública não há "enviado antes" presumido; cai em falha.
      if (cls.subtipo === "JA_RESPONDIDO" && alvo.tipo !== "publica") {
        const [jaEnviado] = await db.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM instagram_outbox WHERE channel_account_id = ${row.channel_account_id} AND comment_id = ${row.comment_id} AND id <> ${row.id} AND status = 'SENT'`;
        if (row.ambiguous && !jaEnviado.n) {
          // L904 (g) + seção 7: timeout/ambíguo seguido de "já respondido" = SENT presumido (ENVIADO_ANTES).
          // rev3: hora da resposta da Meta, como no SENT normal.
          const confirmadaEm = relogio();
          const ok = await concluirLinha(
            db,
            row,
            dono,
            confirmadaEm,
            {
              status: "SENT",
              presumed: true,
              ambiguous: true,
              retryReason: row.retry_reason ?? "ambiguous",
              lastError: "ENVIADO_ANTES",
              sentAt: confirmadaEm,
            },
            opts.onComplete,
          );
          if (ok) {
            cont.enviadas++;
            cont.presumidas++;
            if (opts.wake) opts.wake();
            logger.info(
              { outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, attempt, status: "SENT", presumed: true },
              "Instagram outbox: envio confirmado como presumido (ENVIADO_ANTES)",
            );
          }
        } else {
          await concluirLinha(
            db,
            row,
            dono,
            agora,
            { status: "SKIPPED", presumed: false, lastError: "já respondido por outro app" },
            opts.onComplete,
          );
          cont.puladas++;
        }
        continue;
      }

      if (cls.subtipo === "COMENTARIO_APAGADO") {
        await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: "comentário apagado" }, opts.onComplete);
        cont.canceladas++;
        continue;
      }

      if (cls.subtipo === "COMENTARIO_EXPIRADO") {
        await concluirLinha(db, row, dono, agora, { status: "CANCELED", lastError: "expirado" }, opts.onComplete);
        cont.canceladas++;
        continue;
      }

      if (cls.acao === "JANELA_FECHADA") {
        await concluirLinha(db, row, dono, agora, { status: "NOT_SENT", lastError: cls.motivo }, opts.onComplete);
        cont.puladas++;
        continue;
      }

      if (cls.acao === "PESSOA_INDISPONIVEL" || cls.acao === "PERMISSAO" || cls.acao === "OUTRO") {
        await concluirLinha(db, row, dono, agora, { status: "FAILED", lastError: cls.motivo }, opts.onComplete);
        cont.falhas++;
        logger.warn(
          { outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, attempt, acao: cls.acao, code: f.code, subcode: f.subcode, httpStatus: f.httpStatus },
          "Instagram outbox: falha definitiva no envio",
        );
        continue;
      }

      if (cls.acao === "TOKEN") {
        await handleTokenFailure(db, row, ctx.account_external_id, dono, agora, tokenDeduper, notifyTokenInvalid, opts.onComplete);
        cont.falhas++;
        cont.pausasToken++;
        logger.warn(
          { outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, attempt, acao: "TOKEN", code: f.code },
          "Instagram outbox: token inválido, conta pausada",
        );
        continue;
      }

      if (cls.acao === "ESPERA") {
        const waitMs = Math.max((cls.esperaMin ?? 1) * 60_000, usageRegainMin * 60_000);
        const retryAt = new Date(agora.getTime() + waitMs);
        if (attempt < MAX_ATTEMPTS && retryAt.getTime() <= row.expires_at.getTime()) {
          await liberarLinha(db, { ...row, attempts: attempt }, dono, agora, retryAt, cls.motivo);
          cont.retentativas++;
        } else {
          await concluirLinha(db, row, dono, agora, { status: "FAILED", lastError: cls.motivo }, opts.onComplete);
          cont.falhas++;
        }
        logger.warn(
          { outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, attempt, acao: "ESPERA", code: f.code, esperaMin: Math.round(waitMs / 60_000) },
          "Instagram outbox: limite da Meta, aguardando nova tentativa",
        );
        continue;
      }

      // AMBIGUO: persiste ambiguous = true e retry_reason = 'ambiguous'.
      // Reenvio por comentário fica desabilitado até confirmar a inferência na IG.0.
      const delayMs = AMBIGUOUS_RETRY_DELAYS_MS[Math.min(attempt, AMBIGUOUS_RETRY_DELAYS_MS.length) - 1];
      const retryAt = new Date(agora.getTime() + delayMs);
      if (RETRY_AMBIGUOUS_COMMENT_ID && alvo.tipo !== "publica" && attempt < MAX_ATTEMPTS && retryAt.getTime() <= row.expires_at.getTime()) {
        await liberarLinha(
          db,
          { ...row, attempts: attempt },
          dono,
          agora,
          retryAt,
          cls.motivo,
          { ambiguous: true, retryReason: "ambiguous" },
        );
        cont.retentativas++;
      } else {
        await concluirLinha(
          db,
          row,
          dono,
          agora,
          { status: "FAILED", lastError: cls.motivo, ambiguous: true, retryReason: "ambiguous" },
          opts.onComplete,
        );
        cont.falhas++;
      }
      logger.warn(
        { outboxId: row.id, clientId: row.client_id, channelAccountId: row.channel_account_id, attempt, acao: "AMBIGUO", httpStatus: f.httpStatus, ambiguous: true },
        "Instagram outbox: resultado ambíguo registrado",
      );
    }
  }

  if (cont.alugadas > 0) logger.info({ ...cont }, "Instagram outbox: ciclo terminou");
  // IG.8/c: parada automática do fluxo com mais de 20% de falha na última hora.
  if (limitesIgLigados() && cont.alugadas > 0) {
    try {
      await pararFluxosPorFalha(db, new Date(agoraInicial.getTime() + decorrido()));
    } catch (err) {
      logger.error({ code: "IG_PARADA_FALHOU", erro: (err as Error)?.name ?? "erro" }, "Instagram: conferência da parada por falha falhou");
    }
  }
  return cont;
}

/**
 * L904 (e) e (k): erro 190 marca só a conta do Instagram (não derruba Tráfego/WhatsApp),
 * pausa fluxos ativos da conta, cancela linhas abertas na mesma transação e avisa no máximo 1x/24h.
 */
async function handleTokenFailure(
  db: Db,
  row: OutboxDbRow,
  accountExternalId: string,
  dono: string,
  agora: Date,
  deduper: ReturnType<typeof createDeduper>,
  notify: (clientId: string, channelAccountId: string) => Promise<void> | void,
  onComplete?: InstagramOutboxCompletion,
): Promise<void> {
  await concluirLinha(
    db,
    row,
    dono,
    agora,
    { status: "FAILED", lastError: "token inválido" },
    onComplete,
    async (tx) => {
      await tx.$executeRaw`
        UPDATE organic_stores
        SET token_is_valid = false, token_error = 'Token da Meta inválido ou revogado', token_checked_at = ${agora}
        WHERE client_id = ${row.client_id} AND ig_user_id = ${accountExternalId}`;
      await tx.$executeRaw`
        UPDATE automation_flows
        SET status = 'pausada', updated_at = ${agora}
        WHERE client_id = ${row.client_id}
          AND channel_account_id = ${row.channel_account_id}
          AND status = 'no_ar'`;
      const canceled = await tx.$queryRaw<Array<{ id: string; source_type: string; source_id: string; channel_contact_id: string }>>`
        UPDATE instagram_outbox
        SET status = 'CANCELED', last_error = 'token inválido', locked_until = NULL, lock_owner = NULL, updated_at = ${agora}
        WHERE channel_account_id = ${row.channel_account_id}
          AND id <> ${row.id}
          AND status IN ('PENDING', 'RETRY')
        RETURNING id, source_type, source_id, channel_contact_id`;
      for (const c of canceled) {
        await runCompletionHandler(
          tx,
          {
            id: c.id,
            clientId: row.client_id,
            channelAccountId: row.channel_account_id,
            channelContactId: c.channel_contact_id,
            sourceType: c.source_type,
            sourceId: c.source_id,
            status: "CANCELED",
            presumed: false,
            ambiguous: false,
            lastError: "token inválido",
          },
          agora,
          onComplete,
        );
      }
    },
  );
  if (deduper.take(row.channel_account_id, agora.getTime())) {
    await notify(row.client_id, row.channel_account_id);
  }
}
