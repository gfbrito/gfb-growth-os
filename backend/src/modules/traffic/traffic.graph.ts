/**
 * Graph API client of the "Tráfego pago" (Meta Ads) module.
 * - token loaded from Client.metaToken (cached in memory 60 s), never logged/returned;
 *   page tokens (leads) live only in memory;
 * - every error message is redacted (no access_token) before it leaves this file;
 * - only https://graph.facebook.com is called (paging.next is host-checked);
 * - reads x-app-usage / x-ad-account-usage / x-business-use-case-usage on every response,
 *   pauses the account (or the whole app) when usage > 85 % or Meta asks to wait,
 *   exponential backoff on rate-limit codes (max 5 tries);
 * - one request at a time per ad account, max 2 concurrent overall;
 * - only two POSTs are allowed: the async insights report (`POST /act_<id>/insights`) and the
 *   pause/activate switch (`POST /<numeric id>` with exactly `status=ACTIVE|PAUSED`, see traffic.write.ts).
 */
import { createHash } from "node:crypto";
import { prisma } from "../../services/db.js";
import { logger } from "../../utils/logger.js";
import { env } from "../../config/env.js";
import { alertMetaTokenInvalid } from "../ops/alertOps.js";

/** Versão única da Graph API no sistema: META_GRAPH_API_VERSION (config/env.ts; a mesma do orgânico). */
export const ADS_GRAPH_VERSION: string = env.META_GRAPH_API_VERSION;
const GRAPH_HOST = "graph.facebook.com";
const GRAPH_BASE = `https://${GRAPH_HOST}/${ADS_GRAPH_VERSION}`;
const CALL_TIMEOUT_MS = 60_000;
const MAX_TRIES = 5;
const USAGE_PAUSE_PCT = 85;
const SLOW_PCT = 70;
const MIN_GAP_MS = 150;
const SLOW_GAP_MS = 2_500;
const MAX_PAUSE_MS = 10 * 60_000;
/**
 * Calls made while a screen waits (live today, breakdowns, reach, video source): they never wait
 * for a Meta pause longer than this, never retry a rate limit and use a shorter timeout, so the
 * HTTP request fails fast (and the caller shows the cached copy) instead of hitting the 60 s proxy timeout.
 */
const INTERACTIVE_MAX_WAIT_MS = 3_000;
const INTERACTIVE_QUEUE_WAIT_MS = 15_000;
const INTERACTIVE_TIMEOUT_MS = 20_000;

type Params = Record<string, string | number | boolean>;
/** interactive: see INTERACTIVE_MAX_WAIT_MS */
export interface CallOpts { interactive?: boolean }

export class AdsGraphError extends Error {
  status: number;
  code: number | null;
  subcode: number | null;
  isTokenError: boolean;
  isRateLimit: boolean;
  constructor(message: string, opts: { status?: number; code?: number | null; subcode?: number | null } = {}) {
    super(redactToken(message));
    this.name = "AdsGraphError";
    this.status = opts.status ?? 0;
    this.code = opts.code ?? null;
    this.subcode = opts.subcode ?? null;
    this.isTokenError = this.code === 190 || this.code === 102;
    this.isRateLimit = isRateLimitCode(this.code) || this.status === 429;
  }
}

/** Removes access tokens from any text (URLs, JSON bodies, Meta messages, stack traces). */
export function redactToken(s: string): string {
  if (typeof s !== "string") return s;
  return s
    .replace(/(access_token|input_token|appsecret_proof|client_secret)=[^&\s"'<>]+/gi, "$1=[redacted]")
    .replace(/("?(?:access_token|input_token)"?\s*:\s*")[^"]+"/gi, '$1[redacted]"')
    .replace(/EAA[A-Za-z0-9]{20,}/g, "EAA[redacted]");
}

/** Codes Meta uses for throttling (app, user, account, BUC, ads-management tiers). */
export function isRateLimitCode(code: number | null | undefined): boolean {
  if (code === null || code === undefined) return false;
  return code === 4 || code === 17 || code === 32 || code === 613 || (code >= 80000 && code <= 80014);
}

/** Transient errors worth retrying (unknown/temporary/service). */
function isTransient(e: AdsGraphError): boolean {
  if (e.status >= 500) return e.code === null || e.code === 1 || e.code === 2;
  return e.code === 2 || (e.code === 1 && e.subcode !== 99);
}

export interface UsageInfo {
  /** highest call_count/total_time/total_cputime/acc_id_util_pct seen in the headers (0..100+) */
  maxPct: number | null;
  appPct: number | null;
  accountPct: number | null;
  /** seconds Meta asks to wait (estimated_time_to_regain_access is in minutes; reset_time_duration in seconds) */
  regainS: number;
  app: any;
  account: any;
  buc: any;
}

const safeJson = (s: string | null | undefined): any => {
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

/** Parses the three usage headers. Malformed headers are ignored. */
export function parseUsageHeaders(h: { app?: string | null; account?: string | null; buc?: string | null }): UsageInfo {
  const app = safeJson(h.app);
  const account = safeJson(h.account);
  const buc = safeJson(h.buc);
  let appPct: number | null = null;
  let accountPct: number | null = null;
  let regainS = 0;
  const pctOf = (o: any, keys: string[]): number | null => {
    let m: number | null = null;
    if (!o || typeof o !== "object") return m;
    for (const k of keys) {
      const v = Number(o[k]);
      if (o[k] !== undefined && o[k] !== null && Number.isFinite(v)) m = Math.max(m ?? 0, v);
    }
    return m;
  };
  appPct = pctOf(app, ["call_count", "total_time", "total_cputime"]);
  const accP = pctOf(account, ["acc_id_util_pct"]);
  if (accP !== null) accountPct = accP;
  if (account && typeof account === "object") {
    const r = Number(account.reset_time_duration);
    // reset_time_duration is only a "pause" signal when the account is actually throttled
    if (Number.isFinite(r) && r > 0 && (accP ?? 0) >= 100) regainS = Math.max(regainS, r);
  }
  if (buc && typeof buc === "object") {
    for (const v of Object.values(buc)) {
      for (const it of Array.isArray(v) ? v : [v]) {
        const p = pctOf(it, ["call_count", "total_time", "total_cputime"]);
        if (p !== null) accountPct = Math.max(accountPct ?? 0, p);
        const r = Number((it as any)?.estimated_time_to_regain_access);
        if (Number.isFinite(r) && r > 0) regainS = Math.max(regainS, r * 60);
      }
    }
  }
  const all = [appPct, accountPct].filter((x): x is number => x !== null);
  return { maxPct: all.length ? Math.max(...all) : null, appPct, accountPct, regainS, app, account, buc };
}

// ---------------------------------------------------------------------------
// Usage state + pauses
// ---------------------------------------------------------------------------
const usageByClient = new Map<string, { app?: any; account?: any; buc?: any; at: string }>();
const peakByClient = new Map<string, { appPct: number; accountPct: number }>();
const accountPauseUntil = new Map<string, number>();
let appPauseUntil = 0;
let lastAppPct = 0;
const lastCallAt = new Map<string, number>();

export function lastUsage(clientId: string): { app?: any; account?: any; buc?: any; at: string } | null {
  return usageByClient.get(clientId) ?? null;
}

/** Highest usage % seen since the process started (diagnostics / tests). */
export function peakUsage(clientId: string): { appPct: number; accountPct: number } | null {
  return peakByClient.get(clientId) ?? null;
}

/** ms until the account/app may be called again (0 = free). */
export function pauseRemainingMs(adAccountId?: string): number {
  const now = Date.now();
  return Math.max(0, appPauseUntil - now, adAccountId ? (accountPauseUntil.get(adAccountId) ?? 0) - now : 0);
}

function applyUsage(clientId: string, queueKey: string, headers: Headers) {
  const u = parseUsageHeaders({
    app: headers.get("x-app-usage"),
    account: headers.get("x-ad-account-usage"),
    buc: headers.get("x-business-use-case-usage"),
  });
  if (u.app === undefined && u.account === undefined && u.buc === undefined) return;
  const prev = usageByClient.get(clientId);
  usageByClient.set(clientId, {
    app: u.app ?? prev?.app,
    account: u.account ?? prev?.account,
    buc: u.buc ?? prev?.buc,
    at: new Date().toISOString(),
  });
  const peak = peakByClient.get(clientId) ?? { appPct: 0, accountPct: 0 };
  peak.appPct = Math.max(peak.appPct, u.appPct ?? 0);
  peak.accountPct = Math.max(peak.accountPct, u.accountPct ?? 0);
  peakByClient.set(clientId, peak);
  if (u.appPct !== null) lastAppPct = u.appPct;
  const now = Date.now();
  if ((u.appPct ?? 0) > USAGE_PAUSE_PCT) {
    const ms = Math.min(Math.max(60_000, u.regainS * 1000), MAX_PAUSE_MS);
    appPauseUntil = Math.max(appPauseUntil, now + ms);
    logger.warn({ appPct: u.appPct, pauseS: Math.round(ms / 1000) }, "Meta Ads: uso do app alto, pausando todas as chamadas");
  }
  if ((u.accountPct ?? 0) > USAGE_PAUSE_PCT || u.regainS > 0) {
    const ms = Math.min(Math.max(60_000, u.regainS * 1000), MAX_PAUSE_MS);
    accountPauseUntil.set(queueKey, Math.max(accountPauseUntil.get(queueKey) ?? 0, now + ms));
    logger.warn({ clientId, conta: queueKey, accountPct: u.accountPct, pauseS: Math.round(ms / 1000) }, "Meta Ads: uso da conta alto, pausando a conta");
  }
}

// ---------------------------------------------------------------------------
// Concurrency: 1 per ad account, 2 overall
// ---------------------------------------------------------------------------
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const GLOBAL_MAX = 2;
let globalActive = 0;
const globalWaiters: Array<() => void> = [];
const keyBusy = new Set<string>();
const keyWaiters = new Map<string, Array<() => void>>();

/** Waits for a wake-up from `list` (resolves true) or for `ms` (removes itself, resolves false). */
function waitTurn(list: () => Array<() => void>, ms: number, onGiveUp?: () => void): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    const wake = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(true);
    };
    list().push(wake);
    if (Number.isFinite(ms)) {
      timer = setTimeout(() => {
        if (done) return;
        done = true;
        const arr = list();
        const i = arr.indexOf(wake);
        if (i >= 0) arr.splice(i, 1);
        onGiveUp?.();
        resolve(false);
      }, Math.max(0, ms));
    }
  });
}

const keyList = (key: string) => () => {
  let w = keyWaiters.get(key);
  if (!w) keyWaiters.set(key, (w = []));
  return w;
};

/** Takes the account slot and a global slot. With `maxWaitMs`, gives up (false) after that long. */
async function acquire(key: string, maxWaitMs = Infinity): Promise<boolean> {
  const until = Date.now() + maxWaitMs;
  const dropEmpty = () => {
    if (!keyWaiters.get(key)?.length) keyWaiters.delete(key);
  };
  while (keyBusy.has(key)) {
    if (!(await waitTurn(keyList(key), until - Date.now(), dropEmpty))) return false;
  }
  keyBusy.add(key);
  while (globalActive >= GLOBAL_MAX) {
    if (!(await waitTurn(() => globalWaiters, until - Date.now()))) {
      releaseKey(key);
      return false;
    }
  }
  globalActive++;
  return true;
}

function releaseKey(key: string): void {
  keyBusy.delete(key);
  const w = keyWaiters.get(key);
  if (w?.length) {
    const next = w.shift()!;
    if (!w.length) keyWaiters.delete(key);
    next();
  } else keyWaiters.delete(key);
}

function release(key: string): void {
  globalActive--;
  globalWaiters.shift()?.();
  releaseKey(key);
}

function queueKeyFor(clientId: string, path: string): string {
  const m = /(?:^|\/)(act_\d+)(?:\/|\?|$)/.exec(path);
  return m ? m[1] : `client:${clientId}`;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------
const tokenCache = new Map<string, { token: string; at: number }>();
const TOKEN_TTL_MS = 60_000;

async function userToken(clientId: string): Promise<string> {
  const c = tokenCache.get(clientId);
  if (c && Date.now() - c.at < TOKEN_TTL_MS) return c.token;
  const row = await prisma.client.findUnique({ where: { id: clientId }, select: { metaToken: true } });
  const token = row?.metaToken?.trim();
  if (!token) throw new AdsGraphError("Cliente sem token da Meta cadastrado", { code: 190 });
  tokenCache.set(clientId, { token, at: Date.now() });
  return token;
}

async function markTokenInvalid(clientId: string): Promise<void> {
  tokenCache.delete(clientId);
  void alertMetaTokenInvalid(clientId, "tráfego");
  await prisma.client
    .update({ where: { id: clientId }, data: { metaTokenValid: false } })
    .catch((err) => logger.warn({ clientId, err: redactToken(String(err?.message || err)) }, "Falha ao marcar metaTokenValid=false"));
}

/** page id -> page token (memory only, 50 min) */
const pageTokens = new Map<string, { tokens: Map<string, { token: string; name: string | null }>; at: number }>();
const PAGE_TOKEN_TTL_MS = 50 * 60_000;

/** Pages the user token can manage (me/accounts). Tokens stay in memory, never returned. */
export async function listManagedPages(clientId: string, opts: CallOpts = {}): Promise<Array<{ id: string; name: string | null }>> {
  const cached = pageTokens.get(clientId);
  let map = cached && Date.now() - cached.at < PAGE_TOKEN_TTL_MS ? cached.tokens : null;
  if (!map) {
    const rows = await adsGetAll<{ id: string; name?: string; access_token?: string }>(clientId, "me/accounts", { fields: "id,name,access_token", limit: 100 }, 20, opts);
    map = new Map();
    for (const r of rows) if (r?.id && r.access_token) map.set(String(r.id), { token: r.access_token, name: r.name ?? null });
    pageTokens.set(clientId, { tokens: map, at: Date.now() });
  }
  return [...map.entries()].map(([id, v]) => ({ id, name: v.name }));
}

/** Token da Página gerenciada pelo cliente; mantém a mesma consulta e cache dos GETs. */
export async function getPageToken(clientId: string, pageId: string, opts: CallOpts = {}): Promise<string> {
  await listManagedPages(clientId, opts);
  const token = pageTokens.get(clientId)?.tokens.get(pageId)?.token;
  if (!token) throw new AdsGraphError(`Página ${pageId} não está acessível com o token do cliente`, { code: 10 });
  return token;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
function buildUrl(path: string): URL {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(path) ? path : `${GRAPH_BASE}/${path.replace(/^\/+/, "")}`);
  } catch {
    throw new AdsGraphError("URL inválida para a Graph API");
  }
  if (url.protocol !== "https:" || url.hostname !== GRAPH_HOST) throw new AdsGraphError(`Host não permitido para a Graph API: ${url.hostname}`);
  return url;
}

const ALLOWED_POST = /^\/v\d+\.\d+\/act_\d+\/insights$/;
const STATUS_POST = /^\/v\d+\.\d+\/\d{1,30}$/;

/** POST /<id> só para ligar/desligar: o único parâmetro é status=ACTIVE|PAUSED. */
function isStatusWrite(pathname: string, params: Params): boolean {
  const keys = Object.keys(params);
  return STATUS_POST.test(pathname) && keys.length === 1 && keys[0] === "status" && (params.status === "ACTIVE" || params.status === "PAUSED");
}

async function requestOnce<T>(clientId: string, method: "GET" | "POST", path: string, token: string, params: Params, queueKey: string, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
  const url = buildUrl(path);
  if (method === "POST" && !ALLOWED_POST.test(url.pathname) && !isStatusWrite(url.pathname, params)) throw new AdsGraphError("POST não permitido para a Meta (só relatório assíncrono de insights e ligar/desligar)");
  let body: URLSearchParams | undefined;
  // the token goes in the Authorization header, never in the URL (paging.next URLs carry one: drop it)
  url.searchParams.delete("access_token");
  if (method === "GET") {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  } else {
    body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) body.set(k, String(v));
  }
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (body) headers["content-type"] = "application/x-www-form-urlencoded";
  const gap = lastAppPct >= SLOW_PCT ? SLOW_GAP_MS : MIN_GAP_MS;
  const wait = (lastCallAt.get(queueKey) ?? 0) + gap - Date.now();
  if (wait > 0) await sleep(wait);
  lastCallAt.set(queueKey, Date.now());
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      body,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const e = err as Error;
    const msg = e?.name === "TimeoutError" ? "Tempo esgotado ao chamar a Meta" : `Falha de rede ao chamar a Meta: ${e?.message || String(err)}`;
    throw new AdsGraphError(msg, { status: 599, code: 2 });
  }
  applyUsage(clientId, queueKey, res.headers);
  const text = await res.text().catch(() => "");
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok || json?.error || json === null || typeof json !== "object") {
    const e = json?.error || {};
    const message = String(e.error_user_msg || e.message || `HTTP ${res.status}${json === null ? " (resposta não é JSON)" : ""}`);
    throw new AdsGraphError(message, {
      status: res.status,
      code: typeof e.code === "number" ? e.code : null,
      subcode: typeof e.error_subcode === "number" ? e.error_subcode : null,
    });
  }
  return json as T;
}

/** Error thrown by interactive calls instead of waiting for a Meta pause (counts as rate limit). */
function busyError(): AdsGraphError {
  return new AdsGraphError("A Meta pediu uma pausa nas consultas desta conta; tente de novo em alguns minutos", { status: 429 });
}

async function request<T>(clientId: string, method: "GET" | "POST", path: string, params: Params, tokenOverride?: string, opts: CallOpts = {}): Promise<T> {
  const queueKey = queueKeyFor(clientId, path);
  const interactive = !!opts.interactive;
  for (let attempt = 1; ; attempt++) {
    const token = tokenOverride ?? (await userToken(clientId));
    const pause = pauseRemainingMs(queueKey);
    if (pause > 0) {
      if (interactive && pause > INTERACTIVE_MAX_WAIT_MS) throw busyError();
      await sleep(pause);
    }
    if (!(await acquire(queueKey, interactive ? INTERACTIVE_QUEUE_WAIT_MS : Infinity))) throw busyError();
    try {
      return await requestOnce<T>(clientId, method, path, token, params, queueKey, interactive ? INTERACTIVE_TIMEOUT_MS : CALL_TIMEOUT_MS);
    } catch (err) {
      const e = err instanceof AdsGraphError ? err : new AdsGraphError(String((err as Error)?.message || err));
      if (e.isTokenError && !tokenOverride) {
        await markTokenInvalid(clientId);
        throw e;
      }
      // interactive: the rate limit still pauses the account for the scheduler, but the screen does not wait
      if (interactive && e.isRateLimit) accountPauseUntil.set(queueKey, Math.max(accountPauseUntil.get(queueKey) ?? 0, Date.now() + 15_000));
      if ((e.isRateLimit || isTransient(e)) && attempt < (interactive ? 1 : MAX_TRIES)) {
        const ms = e.isRateLimit ? Math.min(15_000 * 2 ** (attempt - 1), MAX_PAUSE_MS) : 2_000 * 2 ** (attempt - 1);
        if (e.isRateLimit) accountPauseUntil.set(queueKey, Math.max(accountPauseUntil.get(queueKey) ?? 0, Date.now() + ms));
        logger.warn({ clientId, conta: queueKey, code: e.code, attempt, retryInS: ms / 1000, err: e.message }, "Meta Ads: erro temporário, tentando de novo");
        if (!e.isRateLimit) await sleep(ms);
        continue;
      }
      throw e;
    } finally {
      release(queueKey);
    }
  }
}

export async function adsGet<T = any>(clientId: string, path: string, params: Params = {}, opts: CallOpts = {}): Promise<T> {
  return request<T>(clientId, "GET", path, params, undefined, opts);
}

/**
 * Ligar/desligar campanha, conjunto ou anúncio: POST /<id> status=ACTIVE|PAUSED (requestOnce recusa qualquer
 * outro POST). Interativo: uma tentativa só, sem esperar pausa longa da Meta. Uso: traffic.write.ts.
 */
export async function adsPostStatus(clientId: string, objectId: string, status: "ACTIVE" | "PAUSED"): Promise<{ success?: boolean }> {
  if (!/^\d{1,30}$/.test(objectId)) throw new AdsGraphError("Id inválido para a Meta");
  return request<{ success?: boolean }>(clientId, "POST", objectId, { status }, undefined, { interactive: true });
}

/** Follows paging.next (host-checked) for at most `maxPages` pages (default 100). */
export async function adsGetAll<T = any>(clientId: string, path: string, params: Params = {}, maxPages = 100, opts: CallOpts = {}): Promise<T[]> {
  const out: T[] = [];
  let page: any = await adsGet(clientId, path, params, opts);
  for (let n = 1; page; n++) {
    if (Array.isArray(page.data)) out.push(...page.data);
    if (!page.paging?.next || n >= maxPages) break;
    page = await adsGet(clientId, page.paging.next, {}, opts);
  }
  return out;
}

/**
 * GET with an explicit user token that is not (yet) stored for a client, e.g. validating a token
 * typed in the client form. Same host check, timeout, header auth and token redaction; never marks
 * a stored token invalid. Interactive (fails fast on Meta pauses).
 */
export async function graphGetWithToken<T = any>(token: string, path: string, params: Params = {}): Promise<T> {
  if (!token?.trim()) throw new AdsGraphError("Token da Meta vazio", { code: 190 });
  // queue/usage key per token (hash, never the token itself)
  const key = `token:${createHash("sha256").update(token.trim()).digest("hex").slice(0, 16)}`;
  return request<T>(key, "GET", path, params, token.trim(), { interactive: true });
}

/** Same as graphGetWithToken following paging.next (at most `maxPages`). */
export async function graphGetAllWithToken<T = any>(token: string, path: string, params: Params = {}, maxPages = 10): Promise<T[]> {
  const out: T[] = [];
  let page: any = await graphGetWithToken(token, path, params);
  for (let n = 1; page; n++) {
    if (Array.isArray(page.data)) out.push(...page.data);
    if (!page.paging?.next || n >= maxPages) break;
    page = await graphGetWithToken(token, page.paging.next);
  }
  return out;
}

/** GET with a page access token (leadgen_forms, leads). Throws when the page is not managed by the token. */
export async function pageGetAll<T = any>(clientId: string, pageId: string, path: string, params: Params = {}, maxPages = 200): Promise<T[]> {
  await listManagedPages(clientId);
  const t = pageTokens.get(clientId)?.tokens.get(pageId)?.token;
  if (!t) throw new AdsGraphError(`Página ${pageId} não está acessível com o token do cliente`, { code: 10 });
  const out: T[] = [];
  let page: any = await request(clientId, "GET", path, params, t);
  for (let n = 1; page; n++) {
    if (Array.isArray(page.data)) out.push(...page.data);
    if (!page.paging?.next || n >= maxPages) break;
    page = await request(clientId, "GET", page.paging.next, {}, t);
  }
  return out;
}

/** Single-object GET with a page access token (e.g. page-owned video `source`). */
export async function pageGet<T = any>(clientId: string, pageId: string, path: string, params: Params = {}, opts: CallOpts = {}): Promise<T> {
  await listManagedPages(clientId, opts);
  const t = pageTokens.get(clientId)?.tokens.get(pageId)?.token;
  if (!t) throw new AdsGraphError(`Página ${pageId} não está acessível com o token do cliente`, { code: 10 });
  return request<T>(clientId, "GET", path, params, t, opts);
}

/**
 * Async insights report: POST /{act}/insights → report_run_id, poll GET /{id}
 * until "Job Completed", then GET /{id}/insights (all pages).
 */
export async function adsInsightsAsync(clientId: string, adAccountId: string, params: Record<string, string>): Promise<any[]> {
  if (!/^act_\d+$/.test(adAccountId)) throw new AdsGraphError("Conta de anúncios inválida");
  const run = await request<{ report_run_id?: string }>(clientId, "POST", `${adAccountId}/insights`, params);
  const id = run?.report_run_id;
  if (!id || !/^\d+$/.test(String(id))) throw new AdsGraphError("A Meta não devolveu o relatório assíncrono");
  const started = Date.now();
  let delay = 2_000;
  for (;;) {
    await sleep(delay);
    // the report run lives under the account's queue (it counts against the same limits)
    const st = await request<{ async_status?: string; async_percent_completion?: number }>(clientId, "GET", `${id}`, { fields: "async_status,async_percent_completion" });
    const s = String(st?.async_status ?? "");
    if (s === "Job Completed") break;
    if (s === "Job Failed" || s === "Job Skipped") throw new AdsGraphError(`Relatório assíncrono da Meta falhou (${s})`);
    if (Date.now() - started > 15 * 60_000) throw new AdsGraphError("Relatório assíncrono da Meta demorou mais de 15 min");
    delay = Math.min(delay * 1.5, 15_000);
  }
  return adsGetAll(clientId, `${id}/insights`, { limit: 500 }, 1000);
}
