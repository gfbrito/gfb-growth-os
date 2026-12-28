/**
 * Graph API client of the "Orgânico" module.
 * - every error message is redacted (no access tokens) before it leaves this file;
 * - only https://graph.facebook.com is ever called (paging.next is checked);
 * - global throttle (≥100 ms between calls, slows down / pauses from x-app-usage
 *   and x-business-use-case-usage) and backoff for rate-limit errors;
 * - token helpers (debug_token persisted in organic_stores, invalidation).
 * Must not import organic.sync.ts at runtime (import cycle).
 */
import { prisma } from "../../services/db.js";
import { env } from "../../config/env.js";
import { logger } from "../../utils/logger.js";
import type { TokenStatusRow } from "./organic.domain.js";
import { getTokenStatus } from "./organic.repo.js";
import { alertMetaTokenInvalid } from "../ops/alertOps.js";
import { pauseIgAutomationsForDisconnect, notifyOwnersDisconnect } from "../instagram/igConnection.js";

/** Configurable via META_GRAPH_API_VERSION (see config/env.ts). */
export const GRAPH_API_VERSION: string = env.META_GRAPH_API_VERSION;
const GRAPH_HOST = "graph.facebook.com";
const GRAPH_BASE = `https://${GRAPH_HOST}/${GRAPH_API_VERSION}`;
const CALL_TIMEOUT_MS = 30_000;

export type GraphErrorKind = "token" | "rate_limit" | "permission" | "not_found" | "transient" | "other";

export class GraphError extends Error {
  code?: number;
  subcode?: number;
  httpStatus?: number;
  timedOut?: boolean;
  networkError?: boolean;
  kind: GraphErrorKind;
  constructor(
    message: string,
    kind: GraphErrorKind,
    code?: number,
    subcode?: number,
    extra?: { httpStatus?: number; timedOut?: boolean; networkError?: boolean },
  ) {
    super(redact(message));
    this.name = "GraphError";
    this.kind = kind;
    this.code = code;
    this.subcode = subcode;
    this.httpStatus = extra?.httpStatus;
    this.timedOut = extra?.timedOut;
    this.networkError = extra?.networkError;
  }
}

/** Removes access tokens from any text (URLs, Meta messages, stack traces). */
export function redact(s: string): string {
  if (typeof s !== "string") return s;
  return s
    .replace(/(access_token|input_token|appsecret_proof|client_secret)=[^&\s"'<>]+/gi, "$1=[redacted]")
    .replace(/("?(?:access_token|input_token)"?\s*:\s*")[^"]+"/gi, '$1[redacted]"')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[redacted]")
    .replace(/EAA[A-Za-z0-9]{20,}/g, "EAA[redacted]")
    .replace(/IGQV[A-Za-z0-9_-]{20,}/g, "IGQV[redacted]");
}

export function classifyGraphError(code: number | undefined, subcode: number | undefined, message: string, httpStatus?: number): GraphErrorKind {
  if (code === 190 || code === 102) return "token";
  if (code === 4 || code === 17 || code === 32 || code === 613 || (code !== undefined && code >= 80001 && code <= 80006)) return "rate_limit";
  if (code === 10 || (code !== undefined && code >= 200 && code <= 299)) return "permission";
  if (code === 100 && /does not exist/i.test(message)) return "not_found";
  if (httpStatus === 429) return "rate_limit";
  // Temporary failures on Meta's side: "An unknown error occurred" (code 1), "service temporarily unavailable" (code 2), HTTP 5xx.
  if (code === 1 || code === 2 || (httpStatus !== undefined && httpStatus >= 500)) return "transient";
  void subcode;
  return "other";
}

// ---------------------------------------------------------------------------
// Throttle (process-wide)
// ---------------------------------------------------------------------------
const MIN_GAP_MS = 100;
const SLOW_GAP_MS = 2_000;
const MAX_PAUSE_MS = 5 * 60_000;
const USAGE_STALE_MS = 5 * 60_000;
const RATE_LIMIT_BACKOFF_MS = [5_000, 20_000, 60_000];
/** Transient errors (5xx, code 1/2, network, timeout): 2 retries, 2 s and 6 s. Only for GET (a repeated POST could duplicate). */
export const TRANSIENT_BACKOFF_MS = [2_000, 6_000];

/** Delay before the next attempt (0-based `attempt` = retries already done), or null to give up. Pure. */
export function retryDelayMs(err: unknown, method: "GET" | "POST", attempt: number): number | null {
  if (!(err instanceof GraphError)) return null;
  if (err.kind === "rate_limit") return RATE_LIMIT_BACKOFF_MS[attempt] ?? null;
  if (err.kind === "transient" && method === "GET") return TRANSIENT_BACKOFF_MS[attempt] ?? null;
  return null;
}

const throttle = { lastCallAt: 0, usagePct: 0, usageAt: 0, pauseUntil: 0 };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Parses x-app-usage ({"call_count":n,"total_time":n,"total_cputime":n}) and
 * x-business-use-case-usage ({"<id>":[{"call_count":n,...,"estimated_time_to_regain_access":min}]}).
 * Returns the highest percentage found and the highest regain estimate (minutes).
 */
export function parseUsageHeaders(appUsage: string | null | undefined, bucUsage: string | null | undefined): { pct: number | null; regainMin: number } {
  let pct: number | null = null;
  let regainMin = 0;
  const take = (o: any) => {
    if (!o || typeof o !== "object") return;
    for (const k of ["call_count", "total_time", "total_cputime", "acc_id_util_pct"]) {
      const v = Number(o[k]);
      if (Number.isFinite(v)) pct = Math.max(pct ?? 0, v);
    }
    const r = Number(o.estimated_time_to_regain_access);
    if (Number.isFinite(r)) regainMin = Math.max(regainMin, r);
  };
  try {
    if (appUsage) take(JSON.parse(appUsage));
  } catch {
    /* malformed header: ignore */
  }
  try {
    if (bucUsage) {
      const o = JSON.parse(bucUsage);
      for (const v of Object.values(o || {})) for (const it of Array.isArray(v) ? v : [v]) take(it);
    }
  } catch {
    /* malformed header: ignore */
  }
  return { pct, regainMin };
}

function applyUsage(headers: Headers) {
  const { pct, regainMin } = parseUsageHeaders(headers.get("x-app-usage"), headers.get("x-business-use-case-usage"));
  if (pct === null) return;
  throttle.usagePct = pct;
  throttle.usageAt = Date.now();
  if (pct >= 90) {
    const pauseMs = Math.min(Math.max(60_000, regainMin * 60_000), MAX_PAUSE_MS);
    throttle.pauseUntil = Math.max(throttle.pauseUntil, Date.now() + pauseMs);
    logger.warn({ usagePct: pct, pauseS: Math.round(pauseMs / 1000) }, "Graph API: uso alto, pausando chamadas");
  }
}

/** Last reported API usage (0–100), 0 when the reading is stale. Used by the scheduler to defer heavy tasks. */
export function currentUsagePct(): number {
  return Date.now() - throttle.usageAt > USAGE_STALE_MS ? 0 : throttle.usagePct;
}

async function waitTurn() {
  const now = Date.now();
  if (throttle.pauseUntil > now) await sleep(throttle.pauseUntil - now);
  if (Date.now() - throttle.usageAt > USAGE_STALE_MS) throttle.usagePct = 0;
  const gap = throttle.usagePct >= 75 ? SLOW_GAP_MS : MIN_GAP_MS;
  const wait = throttle.lastCallAt + gap - Date.now();
  throttle.lastCallAt = Math.max(Date.now(), throttle.lastCallAt + gap);
  if (wait > 0) await sleep(wait);
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
function buildUrl(path: string): URL {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(path) ? path : `${GRAPH_BASE}/${path.replace(/^\/+/, "")}`);
  } catch {
    throw new GraphError("URL inválida para a Graph API", "other");
  }
  if (url.protocol !== "https:" || url.hostname !== GRAPH_HOST) {
    throw new GraphError(`Host não permitido para a Graph API: ${url.hostname}`, "other");
  }
  return url;
}

export interface GraphWriteOpts {
  /** 1 tentativa por chamada, sem espera interna (a fila é dona do retry). */
  singleAttempt?: boolean;
  /** Não divide o throttle global do Orgânico (o envio do Instagram tem throttle por conta). */
  skipGlobalThrottle?: boolean;
  /** Envia JSON com Authorization: Bearer (ex.: POST /{page-id}/messages). */
  jsonBody?: boolean;
  /** Timeout em ms (padrão 30 s). */
  timeoutMs?: number;
  /** Fetch injetável para testes (sem rede real). */
  fetchFn?: typeof fetch;
  /** Recebe a leitura de uso desta chamada sem alterar o throttle global do Orgânico. */
  onUsage?: (usage: { pct: number | null; regainMin: number }) => void;
  /** Roda depois da espera do limite de chamadas, colado no fetch; se lançar, nada é enviado. */
  antesDoEnvio?: () => Promise<void>;
}

async function requestOnce<T>(
  method: "GET" | "POST",
  path: string,
  token: string,
  params: Record<string, unknown>,
  opts?: GraphWriteOpts,
): Promise<T> {
  const url = buildUrl(path);
  let body: URLSearchParams | string | undefined;
  let headers: Record<string, string> | undefined;
  if (method === "GET") {
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    if (!url.searchParams.has("access_token")) url.searchParams.set("access_token", token);
  } else if (opts?.jsonBody) {
    url.searchParams.delete("access_token");
    body = JSON.stringify(params);
    headers = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    };
  } else {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      form.set(k, typeof v === "object" && v !== null ? JSON.stringify(v) : String(v));
    }
    if (!url.searchParams.has("access_token")) form.set("access_token", token);
    body = form;
    headers = { "content-type": "application/x-www-form-urlencoded" };
  }
  if (!opts?.skipGlobalThrottle) await waitTurn();
  if (opts?.antesDoEnvio) await opts.antesDoEnvio();
  let res: Response;
  try {
    const fn = opts?.fetchFn ?? fetch;
    res = await fn(url, {
      method,
      body,
      headers,
      signal: AbortSignal.timeout(opts?.timeoutMs ?? CALL_TIMEOUT_MS),
    });
  } catch (err) {
    const e = err as Error;
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    const msg = timedOut ? "Tempo esgotado ao chamar a Meta (30 s)" : `Falha de rede ao chamar a Meta: ${e?.message || String(err)}`;
    throw new GraphError(msg, "transient", undefined, undefined, { timedOut, networkError: !timedOut });
  }
  if (opts?.onUsage) {
    opts.onUsage(parseUsageHeaders(res.headers.get("x-app-usage"), res.headers.get("x-business-use-case-usage")));
  }
  if (!opts?.skipGlobalThrottle) applyUsage(res.headers);
  const text = await res.text().catch(() => "");
  let json: any;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (res.ok && (json === null || typeof json !== "object")) {
    throw new GraphError(`Resposta inválida da Meta (HTTP ${res.status}, corpo não é JSON)`, "other", undefined, undefined, {
      httpStatus: res.status,
    });
  }
  json = json || {};
  if (!res.ok || json?.error) {
    const e = json?.error || {};
    const message = String(e.error_user_msg || e.message || `HTTP ${res.status}`);
    const code = typeof e.code === "number" ? e.code : undefined;
    const subcode = typeof e.error_subcode === "number" ? e.error_subcode : undefined;
    throw new GraphError(message, classifyGraphError(code, subcode, message, res.status), code, subcode, {
      httpStatus: res.status,
    });
  }
  return json as T;
}

async function request<T>(
  method: "GET" | "POST",
  path: string,
  token: string,
  params: Record<string, unknown>,
  opts?: GraphWriteOpts,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestOnce<T>(method, path, token, params, opts);
    } catch (err) {
      const ms = retryDelayMs(err, method, attempt);
      if (ms !== null && err instanceof GraphError) {
        logger.warn(
          { code: err.code, kind: err.kind, retryInS: ms / 1000, err: err.message },
          err.kind === "rate_limit" ? "Graph API: limite de chamadas, tentando de novo" : "Graph API: erro temporário, tentando de novo"
        );
        await sleep(ms);
        continue;
      }
      throw err;
    }
  }
}

export async function graphGet<T = any>(path: string, token: string, params: Record<string, string | number> = {}): Promise<T> {
  return request<T>("GET", path, token, params);
}

/**
 * GET com 1 tentativa, sem espera interna: quem chama é dono do recuo (IG.poll). Mesmo host,
 * redação e throttle global do Orgânico que o graphGet.
 */
export async function graphGetOnce<T = any>(path: string, token: string, params: Record<string, string | number> = {}): Promise<T> {
  return requestOnce<T>("GET", path, token, params);
}

/** Tipo de toda escrita na Graph que fala com pessoa; ainda não muda o comportamento. */
export type GraphWriteKind = "dm" | "reply_public" | "reply_human" | "setup";

/** Único ponto de escrita (POST) na Graph. O tipo é obrigatório. */
export async function graphWrite<T = any>(
  _tipo: GraphWriteKind,
  path: string,
  token: string,
  params: Record<string, unknown> = {},
  opts?: GraphWriteOpts,
): Promise<T> {
  if (opts?.singleAttempt) return requestOnce<T>("POST", path, token, params, opts);
  return request<T>("POST", path, token, params, opts);
}

/** Follows paging.next (host-checked) until `limit` items. */
export async function graphGetAll<T = any>(path: string, token: string, params: Record<string, string | number>, limit: number): Promise<T[]> {
  const out: T[] = [];
  let page: any = await graphGet(path, token, params);
  while (page) {
    out.push(...(Array.isArray(page.data) ? page.data : []));
    if (out.length >= limit || !page.paging?.next) break;
    page = await graphGet(page.paging.next, token);
  }
  return out.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Token helpers
// ---------------------------------------------------------------------------
export const TOKEN_INVALID_MESSAGE = "Token da Meta inválido ou revogado";

/** Records an invalid token for every IG account of the client and flags Client.metaTokenValid=false. */
export async function markTokenInvalid(
  clientId: string,
  reason: string,
  hooks: { notify?: typeof notifyOwnersDisconnect } = {},
): Promise<void> {
  const error = redact(reason).slice(0, 500);
  void alertMetaTokenInvalid(clientId, "orgânico");
  await prisma.organicStore
    .updateMany({ where: { clientId }, data: { tokenIsValid: false, tokenError: error, tokenCheckedAt: new Date() } })
    .catch((err) => logger.warn({ clientId, err: redact(String(err?.message || err)) }, "Falha ao gravar token inválido"));
  await prisma.client
    .update({ where: { id: clientId }, data: { metaTokenValid: false } })
    .catch((err) => logger.warn({ clientId, err: redact(String(err?.message || err)) }, "Falha ao marcar metaTokenValid=false"));
  // IG.6b-a: atrás de IG_CONNECTION_PAUSE_ENABLED; falha vira log e não derruba a sincronização
  try {
    const n = await pauseIgAutomationsForDisconnect(prisma, { clientId, motivo: TOKEN_INVALID_MESSAGE, agora: new Date() });
    if (n > 0) await (hooks.notify ?? notifyOwnersDisconnect)(clientId, n);
  } catch (err) {
    logger.warn({ clientId, err: redact(String((err as Error)?.message || err)) }, "Falha ao pausar automações do Instagram");
  }
}

/**
 * Reads Client.metaToken, POST /{commentId}/replies?message=. Throws GraphError.
 * 6.7: `singleAttempt` faz uma tentativa só, sem nova tentativa nem no limite de chamadas (resposta aprovada por IA).
 */
export async function replyToComment(
  clientId: string, commentId: string, message: string, opts?: { singleAttempt?: boolean; antesDoEnvio?: () => Promise<void> },
): Promise<{ id: string }> {
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { metaToken: true } });
  const token = client?.metaToken?.trim();
  if (!token) throw new GraphError("Cliente sem token da Meta cadastrado", "token");
  if (!/^\d{5,30}$/.test(commentId)) throw new GraphError("Comentário inválido", "not_found");
  try {
    const r = await graphWrite<{ id?: string }>("reply_human", `${commentId}/replies`, token, { message },
      opts?.singleAttempt ? { singleAttempt: true, ...(opts.antesDoEnvio ? { antesDoEnvio: opts.antesDoEnvio } : {}) } : undefined);
    if (!r?.id) throw new GraphError("A Meta não confirmou a resposta", "other");
    return { id: String(r.id) };
  } catch (err) {
    if (err instanceof GraphError && err.kind === "token") await markTokenInvalid(clientId, err.message);
    throw err;
  }
}

/**
 * FIX-sending-incerto: todas as respostas de um comentário (GET /{commentId}/replies), para saber se uma resposta já
 * saiu. Uma tentativa por página, sem espera: uso alto, erro ou lista cortada lançam (quem chama trata como "não sei").
 */
export async function listCommentReplies(
  clientId: string,
  commentId: string,
  maxPaginas = 10,
): Promise<Array<{ id: string; texto: string; autorId: string | null; autorNome: string | null; em: Date | null }>> {
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { metaToken: true } });
  const token = client?.metaToken?.trim();
  if (!token) throw new GraphError("Cliente sem token da Meta cadastrado", "token");
  if (!/^\d{5,30}$/.test(commentId)) throw new GraphError("Comentário inválido", "not_found");
  if (currentUsagePct() >= 90) throw new GraphError("Uso alto da API da Meta", "rate_limit");
  const out: Array<{ id: string; texto: string; autorId: string | null; autorNome: string | null; em: Date | null }> = [];
  try {
    let caminho: string | undefined = `${commentId}/replies`;
    let params: Record<string, string | number> = { fields: "id,text,username,timestamp,from{id,username}", limit: 50 };
    for (let pagina = 0; caminho; pagina++) {
      if (pagina >= maxPaginas) throw new GraphError("Lista de respostas grande demais para conferir", "other");
      const r: any = await graphGetOnce(caminho, token, params);
      if (!Array.isArray(r?.data)) throw new GraphError("Resposta inválida da Meta (sem a lista)", "other");
      for (const x of r.data) {
        if (!x?.id) throw new GraphError("Resposta inválida da Meta (item sem id)", "other");
        const em = x.timestamp ? new Date(x.timestamp) : null;
        out.push({
          id: String(x.id),
          texto: String(x.text ?? ""),
          autorId: x.from?.id ? String(x.from.id) : null,
          autorNome: String(x.username || x.from?.username || "") || null,
          em: em && !Number.isNaN(em.getTime()) ? em : null,
        });
      }
      caminho = r.paging?.next;
      params = {};
    }
    return out;
  } catch (err) {
    if (err instanceof GraphError && err.kind === "token") await markTokenInvalid(clientId, err.message);
    throw err;
  }
}

const tsToDate = (v: unknown): Date | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : null;
};

/**
 * GET /debug_token?input_token=T&access_token=T, then persists into the organic_stores
 * token_* columns for (clientId, igUserId). expires_at = 0 means the token never expires.
 * When the check itself fails for a non-token reason, only token_error is updated.
 */
export async function checkAndStoreTokenStatus(clientId: string, igUserId: string, token: string): Promise<TokenStatusRow> {
  const where = { clientId_igUserId: { clientId, igUserId } };
  const now = new Date();
  try {
    const r = await graphGet<{ data?: any }>("debug_token", token, { input_token: token });
    const d = r?.data || {};
    // Only an explicit boolean decides; anything else is a failed check, not an invalid token.
    if (typeof d.is_valid !== "boolean") throw new GraphError("debug_token sem o campo is_valid", "other");
    const isValid = d.is_valid === true;
    const neverExpires = Number(d.expires_at) === 0;
    const scopes: string[] = Array.isArray(d.scopes) ? d.scopes.filter((s: unknown) => typeof s === "string") : [];
    const error = isValid ? null : redact(String(d.error?.message || TOKEN_INVALID_MESSAGE)).slice(0, 500);
    const row: TokenStatusRow = {
      checkedAt: now.toISOString(),
      isValid,
      type: typeof d.type === "string" ? d.type : null,
      neverExpires,
      expiresAt: neverExpires ? null : tsToDate(d.expires_at)?.toISOString() ?? null,
      dataAccessExpiresAt: tsToDate(d.data_access_expires_at)?.toISOString() ?? null,
      scopes,
      error,
    };
    await prisma.organicStore.update({
      where,
      data: {
        tokenCheckedAt: now,
        tokenIsValid: row.isValid,
        tokenType: row.type,
        tokenNeverExpires: row.neverExpires,
        tokenExpiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
        tokenDataAccessExpiresAt: row.dataAccessExpiresAt ? new Date(row.dataAccessExpiresAt) : null,
        tokenScopes: row.scopes,
        tokenError: row.error,
      },
    });
    if (!isValid) await markTokenInvalid(clientId, error || TOKEN_INVALID_MESSAGE);
    else await prisma.client.update({ where: { id: clientId }, data: { metaTokenValid: true } }).catch(() => {});
    return row;
  } catch (err) {
    const ge = err instanceof GraphError ? err : new GraphError(String((err as Error)?.message || err), "other");
    if (ge.kind === "token") {
      await markTokenInvalid(clientId, ge.message);
    } else {
      await prisma.organicStore.update({ where, data: { tokenError: ge.message.slice(0, 500) } }).catch(() => {});
    }
    logger.warn({ clientId, igUserId, kind: ge.kind, err: ge.message }, "Falha ao verificar o token da Meta");
    return getTokenStatus(clientId, igUserId);
  }
}
