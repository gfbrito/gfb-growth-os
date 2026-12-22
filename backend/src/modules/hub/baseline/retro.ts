/**
 * HUB.6: retro da linha de base. Backfill dos Insights da Meta por HORA, nível conta, de cada conta de anúncio
 * ligada aos clientes, no período da Black Friday de 2025 (10/11/2025 a 10/01/2026). A HUB.21 reaproveita.
 *
 * Breakdown horário (documentação oficial, conferida em 21/12/2026):
 *   https://developers.facebook.com/docs/marketing-api/insights/breakdowns/
 *   - `hourly_stats_aggregated_by_advertiser_time_zone` (fuso da conta; o de público pode nem existir na conta);
 *   - "Data for this breakdown is available for the last 13 months";
 *     "Requests with start_dates more than 13 months ago return no data";
 *   - sem `reach`, `frequency`, `unique_*` (voltam 0) e sem `video_*`;
 *   - `actions` só on-Meta (o breakdown horário é "Type 1" para métricas off-Meta).
 *   Sem `time_increment=1` a Meta soma o período inteiro por hora do dia; com ele vem uma linha por dia × hora
 *   (date_start = date_stop, conferido linha a linha).
 * Versão: fixada em BACKFILL_META_GRAPH_API_VERSION (config/metaGraph.ts, a Marketing API em vigor em 12/2026;
 *   troca com --versao-api); grava a versão que a Meta diz ter usado (cabeçalho facebook-api-version).
 *
 * Regras (PLANO_HUB, HUB.6 e 11.1; revisão HUB.6-rev R1–R9):
 * - só GET, só https://graph.facebook.com (origem exata), sem seguir redirecionamento (redirect: manual; 3xx = erro);
 *   a página seguinte é remontada a partir do pedido original + cursor `after` (nenhum outro parâmetro do next passa);
 * - o token vai só no cabeçalho; todo texto que sai (log, erro, last_error, dry-run) passa pelo `Scrubber`, que apaga
 *   o VALOR de cada token usado em qualquer forma %XX, além dos formatos conhecidos (redactToken); resposta que ecoa
 *   o token (corpo ou cursor) é descartada: nada dela vai para a URL nem para o banco;
 * - uma conta por vez, uma chamada por vez. Sem exclusão mútua com o resto do app (a tela chama a Meta sem registro):
 *   a garantia é a cota, lida em toda resposta, inclusive no meio da paginação; resposta sem cabeçalho de uso
 *   (cota desconhecida) para a rodada. O `guard` (trava + sync rodando) é defesa a mais;
 * - X-App-Usage, X-Business-Use-Case-Usage e X-Ad-Account-Usage em toda resposta: ao ATINGIR 50% no app, para a
 *   rodada; ao atingir 50% na conta, para a conta (`parado_cota`) e segue para a próxima. A resposta que mostrou o
 *   limite é aproveitada; a chamada seguinte não sai;
 * - limite (4, 17, 32, 613, 80000–80014, HTTP 429): espera o que a Meta pede (estimated_time_to_regain_access,
 *   Retry-After em segundos ou data HTTP) ou 60 s × 2^n; se a Meta pedir mais que 15 min, a rodada para e informa quando retomar;
 * - sem permissão (10, 200–299, 190, 102, 100/33) tenta o próximo cliente da conta; sem nenhum, `sem_permissao`;
 * - resposta sem `data`, linha diária ou horária inválida (dia real, date_stop = date_start, números finitos) ou
 *   paginação além de `maxPages`: o trecho não é marcado e a conta fica
 *   `erro`/`parcial` (tentada de novo na próxima rodada);
 * - dia com gasto e sem horas: só vira "fora da janela" se for anterior a hoje − 13 meses − 2 dias; na fronteira
 *   e dentro da janela fica pendente (`parcial`) e é pedido de novo;
 * - idempotente: chave (conta, dia, hora) com upsert; retomável: `hub_backfill_progress` guarda os dias com gasto e
 *   os dias resolvidos; período ampliado coleta só os dias novos.
 */
import { BACKFILL_META_GRAPH_API_VERSION } from "../../../config/metaGraph.js";
import { isRateLimitCode, parseUsageHeaders, redactToken } from "../../traffic/graph.usage.js";

export const BF2025 = { job: "hub6_bf2025", since: "2025-11-10", until: "2026-01-10" } as const;
export const BACKFILL_API_VERSION = BACKFILL_META_GRAPH_API_VERSION;
export const HOURLY_BREAKDOWN = "hourly_stats_aggregated_by_advertiser_time_zone";
/** Janela explícita, gravada em cada linha. */
export const ATTRIBUTION_WINDOWS = '["7d_click","1d_view"]';
export const HOURLY_FIELDS = "date_start,date_stop,spend,impressions,clicks,inline_link_clicks,actions,action_values";
export const USAGE_STOP_PCT = 50;
const GRAPH_ORIGIN = "https://graph.facebook.com";
const CALL_TIMEOUT_MS = 60_000;
/** maior espera feita aqui dentro; se a Meta pedir mais, a rodada para (não encurta a espera pedida) */
export const MAX_WAIT_MS = 15 * 60_000;
/** dias de folga ANTES do limite dos 13 meses: perto da fronteira, vazio fica pendente (o corte exato não é publicado) */
const WINDOW_MARGIN_DAYS = 2;

/** O script só grava com HUB_BACKFILL_ENABLED=1 (chave nasce desligada). */
export function backfillHabilitado(e: Record<string, string | undefined> = process.env): boolean {
  return e.HUB_BACKFILL_ENABLED === "1";
}

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------
export interface FetchResponseLike {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}
export type FetchLike = (
  url: URL,
  init: { method: "GET"; redirect: "manual"; headers: Record<string, string>; signal?: AbortSignal }
) => Promise<FetchResponseLike>;

export type ProgressStatus = "pendente" | "rodando" | "ok" | "parcial" | "parado_cota" | "sem_permissao" | "erro";

export interface ProgressRow {
  job: string;
  adAccountId: string;
  clientId: string;
  status: ProgressStatus;
  since: string;
  until: string;
  timezoneName: string | null;
  spendDays: string[] | null;
  /** dias com gasto já resolvidos (gravados ou fora da janela), em trechos [desde, até] */
  covered: Array<[string, string]>;
  firstHourlyDay: string | null;
  daysOutOfWindow: string[];
  /** linhas gravadas (upserts) somadas ao longo das rodadas, inclusive refeitas */
  rows: number;
  calls: number;
  maxUsagePct: number | null;
  lastError: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export interface HourRow {
  adAccountId: string;
  date: string;
  hour: number;
  clientId: string;
  timezoneName: string | null;
  currency: string | null;
  spend: string;
  impressions: number;
  clicks: number;
  inlineLinkClicks: number;
  actions: unknown;
  actionValues: unknown;
  attributionWindows: string;
  apiVersion: string;
  job: string;
}

export interface RetroStore {
  getProgress(job: string, adAccountId: string): Promise<ProgressRow | null>;
  saveProgress(p: ProgressRow): Promise<void>;
  /** Upsert por (conta, dia, hora). Devolve quantas linhas gravou. */
  upsertHours(rows: HourRow[]): Promise<number>;
  /** Token do cliente, já decifrado. Nunca sai deste fluxo. */
  getToken(clientId: string): Promise<string | null>;
}

export interface BackfillAccount {
  adAccountId: string;
  /** clientes que têm a conta selecionada, em ordem de tentativa */
  clientIds: string[];
}

export interface BackfillDeps {
  fetch: FetchLike;
  store: RetroStore;
  sleep: (ms: number) => Promise<void>;
  log: (msg: string, data?: Record<string, unknown>) => void;
  now?: () => Date;
  /** chamado antes de cada pedido; texto = motivo para parar a rodada (ex.: sync do Meta Ads rodando) */
  guard?: () => Promise<string | null>;
}

export interface BackfillOptions {
  job: string;
  since: string;
  until: string;
  accounts: BackfillAccount[];
  chunkDays?: number;
  stopPct?: number;
  maxPages?: number;
  maxRateLimitTries?: number;
  maxTransientTries?: number;
  /** refaz contas já `ok` (o upsert sobrescreve as horas; as que a Meta não devolve mais ficam) */
  refazer?: boolean;
  apiVersion?: string;
}

export interface AccountResult {
  adAccountId: string;
  clientId: string | null;
  status: ProgressStatus | "ja_ok";
  rows: number;
  calls: number;
  spendDays: number | null;
  firstHourlyDay: string | null;
  daysOutOfWindow: number;
  error: string | null;
}

export type StopReason = "cota_app" | "limite_repetido" | "espera_longa" | "sync";
export interface BackfillResult {
  stoppedBy: null | StopReason;
  stopDetail: string | null;
  /** quando a Meta deixa voltar (espera_longa) */
  retomarApos: string | null;
  calls: number;
  maxUsagePct: number | null;
  /** versão que a Meta disse ter usado (cabeçalho facebook-api-version) */
  apiVersionEfetiva: string | null;
  accounts: AccountResult[];
}

// ---------------------------------------------------------------------------
// Erros, sinais e limpeza de segredos
// ---------------------------------------------------------------------------
export class RetroGraphError extends Error {
  regainMs = 0;
  constructor(message: string, readonly status: number, readonly code: number | null, readonly subcode: number | null) {
    super(message);
    this.name = "RetroGraphError";
  }
  get isRateLimit(): boolean {
    return isRateLimitCode(this.code) || this.status === 429;
  }
  get isPermission(): boolean {
    const c = this.code;
    if (c === null) return this.status === 403;
    return c === 10 || c === 190 || c === 102 || (c >= 200 && c <= 299) || (c === 100 && this.subcode === 33);
  }
  get isTransient(): boolean {
    if (this.status >= 500) return this.code === null || this.code === 1 || this.code === 2;
    return this.code === 2 || (this.code === 1 && this.subcode !== 99);
  }
}

/** Paginação passou de maxPages com página seguinte pendente: o trecho não está completo. */
export class IncompletePages extends Error {
  constructor(n: number) {
    super(`paginação incompleta: mais de ${n} páginas no trecho`);
    this.name = "IncompletePages";
  }
}

/** Parada: `conta` passa para a próxima conta; as outras param a rodada. */
export class QuotaStop extends Error {
  constructor(readonly scope: "conta" | "app" | "limite_repetido" | "espera_longa" | "sync", readonly pct: number | null, detail: string, readonly retomarApos: Date | null = null) {
    super(detail);
    this.name = "QuotaStop";
  }
}

/** Regex que acha o segredo cru ou com qualquer caractere em %XX (maiúsculas ou minúsculas, simples ou duplo). */
function secretPattern(secret: string): string {
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
  return [...secret]
    .map((ch) => {
      const bytes = [...Buffer.from(ch, "utf8")].map((b) => `%(?:25)?${b.toString(16).padStart(2, "0")}`).join("");
      return `(?:${esc(ch)}|${bytes}${ch === " " ? "|\\+" : ""})`;
    })
    .join("");
}

/**
 * Apaga de qualquer texto o valor de cada token usado, em qualquer representação por %XX (maiúsculas ou
 * minúsculas, simples ou dupla), e os formatos conhecidos (redactToken). `contains` diz se um texto traz um deles.
 */
export class Scrubber {
  private readonly secrets = new Set<string>();
  private readonly patterns: string[] = [];
  add(secret: string | null | undefined): void {
    const s = secret?.trim();
    if (!s || s.length < 6 || this.secrets.has(s)) return;
    this.secrets.add(s);
    this.patterns.push(secretPattern(s));
  }
  contains(text: unknown): boolean {
    const t = String(text ?? "");
    return this.patterns.some((p) => new RegExp(p, "i").test(t));
  }
  clean(text: unknown): string {
    let t = String(text ?? "");
    for (const p of this.patterns) t = t.replace(new RegExp(p, "gi"), "[redacted]");
    return redactToken(t);
  }
  /** Limpa um objeto de log (serializa, limpa, volta a objeto). */
  cleanData(d: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
    if (!d) return d;
    try {
      return JSON.parse(this.clean(JSON.stringify(d)));
    } catch {
      return { dados: "[ilegível]" };
    }
  }
}

/** Retry-After em segundos ou em data HTTP (RFC 9110, 10.2.3) → ms a partir de `now`. */
export function retryAfterMs(h: string | null, now: Date): number {
  const v = h?.trim();
  if (!v) return 0;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - now.getTime()) : 0;
}

// ---------------------------------------------------------------------------
// Leitor GET da Graph
// ---------------------------------------------------------------------------
type Params = Record<string, string | number>;

export class GraphReader {
  calls = 0;
  maxUsagePct: number | null = null;
  /** maior uso visto na conta atual (zera em nextAccount) */
  accountMaxPct: number | null = null;
  /** versão que a Meta disse ter usado na última resposta */
  apiVersionEfetiva: string | null = null;
  /** parada pendente: a resposta que atingiu o limite é aproveitada; a chamada seguinte não sai */
  pending: QuotaStop | null = null;
  constructor(
    private readonly deps: Pick<BackfillDeps, "fetch" | "sleep" | "guard"> & { log: BackfillDeps["log"]; now: () => Date },
    readonly scrub: Scrubber,
    private readonly o: { apiVersion: string; stopPct: number; maxRateLimitTries: number; maxTransientTries: number }
  ) {}

  /** Limpa a parada de conta ao trocar de conta (as de rodada continuam valendo). */
  nextAccount(): void {
    this.accountMaxPct = null;
    if (this.pending?.scope === "conta") this.pending = null;
  }

  /** URL do pedido: só `act_<id>` ou `act_<id>/insights`, na versão fixada. */
  url(path: string, params: Params): URL {
    if (!/^act_\d{1,30}(\/insights)?$/.test(path)) throw new RetroGraphError("Recurso não permitido no backfill", 0, null, null);
    const u = new URL(`${GRAPH_ORIGIN}/${this.o.apiVersion}/${path}`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
    return u;
  }

  /** Página seguinte: mesma origem e mesmo recurso; só o cursor `after` é aproveitado do next. */
  continuation(base: URL, next: unknown): URL {
    let n: URL;
    try {
      n = new URL(String(next));
    } catch {
      throw new RetroGraphError("Página seguinte com URL inválida", 0, null, null);
    }
    if (n.origin !== GRAPH_ORIGIN) throw new RetroGraphError(`Host não permitido na página seguinte: ${n.host}`, 0, null, null);
    if (n.pathname !== base.pathname) throw new RetroGraphError("Página seguinte aponta para outro recurso", 0, null, null);
    const after = n.searchParams.get("after");
    if (!after) throw new RetroGraphError("Página seguinte sem cursor", 0, null, null);
    if (this.scrub.contains(after) || this.scrub.contains(n.searchParams.toString().replace(/(^|&)access_token=[^&]*/g, ""))) throw new RetroGraphError("Página seguinte traz segredo no cursor; recusada", 0, null, null);
    const u = new URL(base.toString());
    u.searchParams.set("after", after);
    return u;
  }

  private async once(url: URL, token: string): Promise<any> {
    if (this.pending) throw this.pending;
    const motivo = this.deps.guard ? await this.deps.guard() : null;
    if (motivo) throw (this.pending = new QuotaStop("sync", null, motivo));
    this.calls++;
    let res: FetchResponseLike;
    try {
      res = await this.deps.fetch(url, { method: "GET", redirect: "manual", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    } catch (err) {
      const e = err as Error;
      throw new RetroGraphError(this.scrub.clean(e?.name === "TimeoutError" ? "Tempo esgotado ao chamar a Meta" : `Falha de rede: ${e?.message || String(err)}`), 599, 2, null);
    }
    if ((res.status >= 300 && res.status < 400) || res.status === 0) throw new RetroGraphError(`Redirecionamento recusado (HTTP ${res.status})`, res.status, null, null);
    const ver = res.headers.get("facebook-api-version");
    if (ver && /^v\d+\.\d+$/.test(ver)) this.apiVersionEfetiva = ver;
    const u = parseUsageHeaders({
      app: res.headers.get("x-app-usage"),
      account: res.headers.get("x-ad-account-usage"),
      buc: res.headers.get("x-business-use-case-usage"),
    });
    if (u.maxPct !== null) {
      this.maxUsagePct = Math.max(this.maxUsagePct ?? 0, u.maxPct);
      this.accountMaxPct = Math.max(this.accountMaxPct ?? 0, u.maxPct);
    }
    const unknown = res.ok && u.appPct === null && u.accountPct === null;
    if (unknown) this.pending = new QuotaStop("app", null, "cota desconhecida: resposta sem cabeçalhos de uso (X-App-Usage/X-Business-Use-Case-Usage); parada conservadora");
    else if ((u.appPct ?? 0) >= this.o.stopPct) this.pending = new QuotaStop("app", u.appPct, `uso do app em ${u.appPct}% (limite ${this.o.stopPct}%)`);
    else if ((u.accountPct ?? 0) >= this.o.stopPct) this.pending = new QuotaStop("conta", u.accountPct, `uso da conta em ${u.accountPct}% (limite ${this.o.stopPct}%)`);
    const text = await res.text().catch(() => "");
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok || json === null || typeof json !== "object" || json.error) {
      const e = json?.error ?? {};
      const err = new RetroGraphError(this.scrub.clean(String(e.message || `HTTP ${res.status}`)), res.status, typeof e.code === "number" ? e.code : null, typeof e.error_subcode === "number" ? e.error_subcode : null);
      err.regainMs = Math.max(u.regainS * 1000, retryAfterMs(res.headers.get("retry-after"), this.deps.now()));
      throw err;
    }
    // a Meta não devolve o token no corpo; se devolver (eco), nada desta resposta é gravado (o next é tratado à parte)
    const probe = json.paging ? { ...json, paging: { ...json.paging, next: undefined, previous: undefined } } : json;
    if (this.scrub.contains(JSON.stringify(probe))) throw new RetroGraphError("Resposta da Meta ecoa o token; descartada", 200, null, null);
    return json;
  }

  /** GET com espera em limite e repetição em erro temporário. */
  async getUrl(url: URL, token: string): Promise<any> {
    let rl = 0;
    let tr = 0;
    for (;;) {
      try {
        return await this.once(url, token);
      } catch (err) {
        if (!(err instanceof RetroGraphError)) throw err;
        if (err.isRateLimit) {
          rl++;
          if (err.regainMs > MAX_WAIT_MS) {
            const at = new Date(this.deps.now().getTime() + err.regainMs);
            throw new QuotaStop("espera_longa", this.maxUsagePct, `a Meta pediu ${Math.ceil(err.regainMs / 60_000)} min de espera (código ${err.code ?? err.status}); retomar depois de ${at.toISOString()}`, at);
          }
          if (rl >= this.o.maxRateLimitTries) throw new QuotaStop("limite_repetido", this.maxUsagePct, `limite da Meta (código ${err.code ?? err.status}) ${rl} vezes seguidas`);
          const ms = Math.max(err.regainMs, Math.min(60_000 * 2 ** (rl - 1), MAX_WAIT_MS));
          this.deps.log("limite da Meta, esperando", { code: err.code, subcode: err.subcode, esperaS: Math.round(ms / 1000), tentativa: rl });
          await this.deps.sleep(ms);
          continue;
        }
        if (err.isTransient && ++tr < this.o.maxTransientTries) {
          const ms = 5_000 * 2 ** (tr - 1);
          this.deps.log("erro temporário da Meta, tentando de novo", { code: err.code, status: err.status, esperaS: ms / 1000 });
          await this.deps.sleep(ms);
          continue;
        }
        throw err;
      }
    }
  }

  async get(path: string, params: Params, token: string): Promise<any> {
    return this.getUrl(this.url(path, params), token);
  }

  /** Lista: exige `data` em toda página; segue o cursor; passar de `maxPages` com página pendente é erro. */
  async getAll(path: string, params: Params, token: string, maxPages: number): Promise<any[]> {
    const base = this.url(path, params);
    const out: any[] = [];
    let url = base;
    for (let n = 1; ; n++) {
      const page = await this.getUrl(url, token);
      if (!Array.isArray(page?.data)) throw new RetroGraphError("Resposta da Meta sem a lista `data`", 200, null, null);
      out.push(...page.data);
      const next = page.paging?.next;
      if (!next) return out;
      if (n >= maxPages) throw new IncompletePages(maxPages);
      url = this.continuation(base, next);
    }
  }
}

// ---------------------------------------------------------------------------
// Datas e trechos
// ---------------------------------------------------------------------------
const DAY_MS = 86_400_000;
const isDay = (s: unknown): s is string => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};
/** número finito (número ou texto numérico não vazio) */
const isNum = (v: unknown): boolean => (typeof v === "number" ? Number.isFinite(v) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)));
const optNum = (v: unknown): boolean => v === undefined || v === null || isNum(v);
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}
const diffDays = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** Mesmo dia `months` meses antes/depois (fim do mês quando o dia não existe). */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

/**
 * Só dias ANTERIORES a este são dados como "fora da janela" quando voltam vazios: hoje − 13 meses − 2 dias.
 * Na fronteira (entre ele e hoje − 13 meses) há dúvida: o dia vazio fica `parcial` e é pedido de novo.
 */
export function windowFloor(now: Date): string {
  return addDays(addMonths(now.toISOString().slice(0, 10), -13), -WINDOW_MARGIN_DAYS);
}

export function isCovered(day: string, covered: Array<[string, string]>): boolean {
  return covered.some(([a, b]) => day >= a && day <= b);
}

/** Junta trechos [a, b] que se tocam ou se sobrepõem. */
export function mergeRanges(ranges: Array<[string, string]>): Array<[string, string]> {
  const s = [...ranges].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  const out: Array<[string, string]> = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= addDays(last[1], 1)) {
      if (b > last[1]) last[1] = b;
    } else out.push([a, b]);
  }
  return out;
}

/** Dias com gasto ainda não resolvidos, agrupados em trechos de no máximo `chunkDays` dias corridos. */
export function planWindows(spendDays: string[], covered: Array<[string, string]>, chunkDays: number): Array<[string, string]> {
  const days = [...new Set(spendDays)].filter((d) => !isCovered(d, covered)).sort();
  const out: Array<[string, string]> = [];
  let cur: [string, string] | null = null;
  for (const d of days) {
    if (cur && diffDays(cur[0], d) < chunkDays) cur[1] = d;
    else {
      if (cur) out.push(cur);
      cur = [d, d];
    }
  }
  if (cur) out.push(cur);
  return out;
}

const toInt = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
};
const money = (v: unknown): string => {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(2) : "0.00";
};

/** "13:00:00 - 13:59:59" → 13. Estrito: só o formato exato da Meta, mesma hora nas duas pontas; o resto é null. */
export function parseHour(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{2}):00:00 - (\d{2}):59:59$/.exec(v);
  if (!m || m[1] !== m[2]) return null;
  const h = Number(m[1]);
  return h >= 0 && h <= 23 ? h : null;
}

// ---------------------------------------------------------------------------
// Rodada
// ---------------------------------------------------------------------------
function freshProgress(job: string, acc: BackfillAccount, o: { since: string; until: string }): ProgressRow {
  return {
    job,
    adAccountId: acc.adAccountId,
    clientId: acc.clientIds[0],
    status: "pendente",
    since: o.since,
    until: o.until,
    timezoneName: null,
    spendDays: null,
    covered: [],
    firstHourlyDay: null,
    daysOutOfWindow: [],
    rows: 0,
    calls: 0,
    maxUsagePct: null,
    lastError: null,
    startedAt: null,
    finishedAt: null,
  };
}

export async function runBackfill(deps: BackfillDeps, opts: BackfillOptions): Promise<BackfillResult> {
  if (!isDay(opts.since) || !isDay(opts.until) || opts.since > opts.until) throw new Error("Período inválido");
  const apiVersion = opts.apiVersion ?? BACKFILL_API_VERSION;
  if (!/^v\d+\.\d+$/.test(apiVersion)) throw new Error("Versão da API inválida");
  const o = {
    chunkDays: Math.max(1, Math.min(opts.chunkDays ?? 7, 31)),
    stopPct: Math.min(opts.stopPct ?? USAGE_STOP_PCT, USAGE_STOP_PCT),
    maxPages: opts.maxPages ?? 200,
  };
  const now = deps.now ?? (() => new Date());
  const scrub = new Scrubber();
  const log = (m: string, d?: Record<string, unknown>) => deps.log(scrub.clean(m), scrub.cleanData(d));
  const errText = (err: unknown) => scrub.clean((err as Error)?.message || err).slice(0, 500);
  const reader = new GraphReader({ fetch: deps.fetch, sleep: deps.sleep, guard: deps.guard, log, now }, scrub, {
    apiVersion,
    stopPct: o.stopPct,
    maxRateLimitTries: opts.maxRateLimitTries ?? 5,
    maxTransientTries: opts.maxTransientTries ?? 3,
  });
  const floor = windowFloor(now());
  const result: BackfillResult = { stoppedBy: null, stopDetail: null, retomarApos: null, calls: 0, maxUsagePct: null, apiVersionEfetiva: null, accounts: [] };

  try {
    for (const acc of opts.accounts) {
      if (!/^act_\d+$/.test(acc.adAccountId) || !acc.clientIds.length) continue;
      reader.nextAccount();
      let prog = await deps.store.getProgress(opts.job, acc.adAccountId);
      const samePeriod = !!prog && prog.since === opts.since && prog.until === opts.until;
      if (prog && prog.status === "ok" && samePeriod && !opts.refazer) {
        result.accounts.push({ adAccountId: acc.adAccountId, clientId: prog.clientId, status: "ja_ok", rows: 0, calls: 0, spendDays: prog.spendDays?.length ?? null, firstHourlyDay: prog.firstHourlyDay, daysOutOfWindow: prog.daysOutOfWindow.length, error: null });
        continue;
      }
      if (!prog) prog = freshProgress(opts.job, acc, opts);
      else if (opts.refazer) prog = { ...freshProgress(opts.job, acc, opts), rows: prog.rows, calls: prog.calls };
      else if (!samePeriod) {
        // período mudou: relê os dias com gasto do período novo; dias já resolvidos continuam resolvidos
        prog = { ...prog, since: opts.since, until: opts.until, spendDays: null, status: "pendente", finishedAt: null };
      }
      const p: ProgressRow = prog;
      const callsBefore = reader.calls;
      const rowsBefore = p.rows;
      let callsMark = reader.calls;
      const save = async () => {
        p.calls += reader.calls - callsMark;
        callsMark = reader.calls;
        if (reader.accountMaxPct !== null) p.maxUsagePct = Math.max(p.maxUsagePct ?? 0, reader.accountMaxPct);
        if (p.lastError) p.lastError = scrub.clean(p.lastError).slice(0, 500);
        await deps.store.saveProgress({ ...p, covered: [...p.covered], daysOutOfWindow: [...p.daysOutOfWindow], spendDays: p.spendDays ? [...p.spendDays] : null });
      };
      let stopRun: QuotaStop | null = null;

      try {
        // 1) token e fuso: o primeiro cliente com permissão na conta (o do progresso primeiro)
        const order = [...new Set([p.clientId, ...acc.clientIds].filter((c) => acc.clientIds.includes(c)))];
        let token: string | null = null;
        let info: any = null;
        let lastPermErr: string | null = null;
        for (const clientId of order) {
          const t = await deps.store.getToken(clientId);
          scrub.add(t);
          if (!t) {
            lastPermErr = `cliente ${clientId} sem token`;
            continue;
          }
          try {
            info = await reader.get(acc.adAccountId, { fields: "timezone_name,currency,account_status" }, t);
            token = t;
            p.clientId = clientId;
            break;
          } catch (err) {
            if (err instanceof RetroGraphError && err.isPermission) {
              lastPermErr = `cliente ${clientId}: ${errText(err)} (código ${err.code})`;
              log("sem permissão com o token deste cliente, tentando o próximo", { conta: acc.adAccountId, clientId, code: err.code });
              continue;
            }
            throw err;
          }
        }
        if (!token) {
          p.status = "sem_permissao";
          p.lastError = lastPermErr ?? "sem token";
          p.finishedAt = now();
          await save();
          log("conta pulada: sem permissão", { conta: acc.adAccountId, motivo: p.lastError });
          result.accounts.push(summary(p, reader.calls - callsBefore, p.rows - rowsBefore));
          continue;
        }
        p.timezoneName = typeof info?.timezone_name === "string" ? info.timezone_name : p.timezoneName;
        const currency = typeof info?.currency === "string" ? info.currency : null;
        p.status = "rodando";
        p.startedAt ??= now();
        p.lastError = null;
        await save();

        // 2) dias com gasto no período (leitura diária; guardada para a retomada)
        if (p.spendDays === null) {
          const daily = await reader.getAll(
            `${acc.adAccountId}/insights`,
            { level: "account", time_range: JSON.stringify({ since: opts.since, until: opts.until }), time_increment: 1, fields: "spend", limit: 100 },
            token,
            o.maxPages
          );
          // linha inválida é erro (nunca "sem gasto"): dia real, date_stop = date_start, dentro do período, spend numérico
          for (const r of daily) {
            if (!isDay(r?.date_start) || r.date_stop !== r.date_start || r.date_start < opts.since || r.date_start > opts.until || !isNum(r.spend)) throw new RetroGraphError("Linha diária inválida na resposta da Meta", 200, null, null);
          }
          p.spendDays = [...new Set(daily.filter((r) => Number(r.spend) > 0).map((r) => String(r.date_start)))].sort();
          await save();
          log("dias com gasto lidos", { conta: acc.adAccountId, dias: p.spendDays.length });
        }

        // 3) horas, trecho a trecho
        const hourly = (since: string, until: string) =>
          reader.getAll(
            `${acc.adAccountId}/insights`,
            {
              level: "account",
              time_range: JSON.stringify({ since, until }),
              time_increment: 1,
              breakdowns: HOURLY_BREAKDOWN,
              fields: HOURLY_FIELDS,
              action_attribution_windows: ATTRIBUTION_WINDOWS,
              limit: 500,
            },
            token!,
            o.maxPages
          );
        const toRows = (raw: any[], since: string, until: string): HourRow[] => {
          const out: HourRow[] = [];
          for (const r of raw) {
            const day = r?.date_start;
            const hour = parseHour(r?.[HOURLY_BREAKDOWN]);
            if (!isDay(day) || hour === null || r.date_stop !== day || day < since || day > until || !isNum(r.spend) || !optNum(r.impressions) || !optNum(r.clicks) || !optNum(r.inline_link_clicks))
              throw new RetroGraphError("Linha horária inválida na resposta da Meta", 200, null, null);
            out.push({
              adAccountId: acc.adAccountId,
              date: day,
              hour,
              clientId: p.clientId,
              timezoneName: p.timezoneName,
              currency,
              spend: money(r.spend),
              impressions: toInt(r.impressions),
              clicks: toInt(r.clicks),
              inlineLinkClicks: toInt(r.inline_link_clicks),
              actions: r.actions ?? null,
              actionValues: r.action_values ?? null,
              attributionWindows: ATTRIBUTION_WINDOWS,
              apiVersion: reader.apiVersionEfetiva ?? apiVersion,
              job: opts.job,
            });
          }
          return out;
        };

        const unexplained: string[] = [];
        for (const [since, until] of planWindows(p.spendDays, p.covered, o.chunkDays)) {
          const want = p.spendDays.filter((d) => d >= since && d <= until && !isCovered(d, p.covered));
          const rows = toRows(await hourly(since, until), since, until);
          const outNow: string[] = [];
          if (!rows.length) {
            // início fora da janela devolve vazio: refaz dia a dia para achar o corte
            for (const d of want) {
              const r = toRows(await hourly(d, d), d, d);
              if (r.length) rows.push(...r);
              else if (d < floor) outNow.push(d);
              else unexplained.push(d);
            }
          } else {
            const got = new Set(rows.map((r) => r.date));
            for (const d of want) if (!got.has(d)) unexplained.push(d);
          }
          if (rows.length) p.rows += await deps.store.upsertHours(rows);
          const done = [...new Set([...rows.map((r) => r.date), ...outNow])];
          for (const d of rows.map((r) => r.date)) if (!p.firstHourlyDay || d < p.firstHourlyDay) p.firstHourlyDay = d;
          p.daysOutOfWindow = [...new Set([...p.daysOutOfWindow, ...outNow])].sort();
          p.covered = mergeRanges([...p.covered, ...done.map((d) => [d, d] as [string, string])]);
          await save();
          log("trecho gravado", { conta: acc.adAccountId, desde: since, ate: until, horas: rows.length, foraDaJanela: outNow.length, usoMax: reader.accountMaxPct });
        }

        if (unexplained.length) {
          p.status = "parcial";
          p.lastError = `dias com gasto sem dado por hora dentro da janela (tentar de novo): ${unexplained.sort().join(", ")}`;
        } else {
          p.status = "ok";
          p.lastError = null;
        }
        p.finishedAt = now();
        await save();
        log(p.status === "ok" ? "conta concluída" : "conta parcial", { conta: acc.adAccountId, linhas: p.rows - rowsBefore, foraDaJanela: p.daysOutOfWindow.length, primeiroDiaComHora: p.firstHourlyDay, pendentes: unexplained.length });
      } catch (err) {
        if (err instanceof QuotaStop) {
          p.status = "parado_cota";
          p.lastError = err.message;
          if (err.scope !== "conta") stopRun = err;
          log(err.scope === "conta" ? "conta parada por cota; seguindo para a próxima" : "rodada parada", { conta: acc.adAccountId, motivo: err.message });
        } else if (err instanceof IncompletePages) {
          p.status = "parcial";
          p.lastError = err.message;
          log("conta parcial: paginação incompleta; seguindo", { conta: acc.adAccountId });
        } else if (err instanceof RetroGraphError && err.isPermission) {
          p.status = "sem_permissao";
          p.lastError = `${errText(err)} (código ${err.code})`;
          log("conta pulada: sem permissão", { conta: acc.adAccountId, code: err.code });
        } else {
          p.status = "erro";
          p.lastError = errText(err);
          log("erro na conta; seguindo para a próxima", { conta: acc.adAccountId, err: p.lastError });
        }
        p.finishedAt = now();
        await save();
      }
      result.accounts.push(summary(p, reader.calls - callsBefore, p.rows - rowsBefore));
      if (stopRun) {
        result.stoppedBy = stopRun.scope === "app" ? "cota_app" : (stopRun.scope as StopReason);
        result.stopDetail = stopRun.message;
        result.retomarApos = stopRun.retomarApos?.toISOString() ?? null;
        break;
      }
    }
  } catch (err) {
    // erro fora de uma conta (banco, por exemplo): sai sem segredo
    throw new Error(scrub.clean((err as Error)?.message || err));
  }
  result.calls = reader.calls;
  result.maxUsagePct = reader.maxUsagePct;
  result.apiVersionEfetiva = reader.apiVersionEfetiva;
  return result;
}

function summary(p: ProgressRow, calls: number, rows: number): AccountResult {
  return {
    adAccountId: p.adAccountId,
    clientId: p.clientId,
    status: p.status,
    rows,
    calls,
    spendDays: p.spendDays?.length ?? null,
    firstHourlyDay: p.firstHourlyDay,
    daysOutOfWindow: p.daysOutOfWindow.length,
    error: p.lastError,
  };
}

const RETOMAVEL = new Set(["pendente", "rodando", "parcial", "parado_cota", "erro"]);
/**
 * Código de saída do script: 0 = terminou (todas as contas ok); 2 = pendente (rodada parada, conta não alcançada,
 * parada por cota, parcial ou erro: rodar de novo depois de `retomarApos` ou da janela de cota);
 * 3 = terminou, mas há contas sem permissão (precisa de ação humana).
 */
export function exitCodeFor(res: Pick<BackfillResult, "stoppedBy"> & { accounts: Array<{ status: string }> }, totalAccounts: number, naoElegiveis: string[] = []): 0 | 2 | 3 {
  if (res.stoppedBy || res.accounts.length < totalAccounts || res.accounts.some((a) => RETOMAVEL.has(a.status))) return 2;
  if (naoElegiveis.length || res.accounts.some((a) => a.status === "sem_permissao")) return 3;
  return 0;
}

/** Linha final do script para o código de saída. Só o 0 diz TERMINOU. */
export function situacao(code: number, retomarApos: string | null): string {
  if (code === 0) return "SITUAÇÃO: TERMINOU (todas as contas pedidas estão ok).";
  if (code === 3) return "SITUAÇÃO: AÇÃO HUMANA (não terminou): há contas sem permissão ou pedidas e não elegíveis; ver motivo e a lista acima.";
  return `SITUAÇÃO: PENDENTE. Rodar o mesmo comando de novo${retomarApos ? ` depois de ${retomarApos}` : " depois de 1 h (cota) ou quando o sync terminar"}.`;
}

export interface BackfillArgs {
  dry: boolean;
  refazer: boolean;
  contas: string[] | null;
  job: string;
  since: string;
  until: string;
  apiVersion: string;
  chunkDays: number;
  error?: string;
}

/** Argumentos do script. Opção sem valor, valor vazio ou conta inválida é recusa (nunca vira "todas as contas"). */
export function parseBackfillArgs(argv: string[]): BackfillArgs {
  const out: BackfillArgs = { dry: false, refazer: false, contas: null, job: BF2025.job, since: BF2025.since, until: BF2025.until, apiVersion: BACKFILL_API_VERSION, chunkDays: 7 };
  const fail = (error: string): BackfillArgs => ({ ...out, error });
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dry = true;
    else if (a === "--refazer") out.refazer = true;
    else if (["--contas", "--dias-por-pedido", "--desde", "--ate", "--job", "--versao-api"].includes(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--") || v.trim() === "") return fail(`${a} precisa de um valor`);
      i++;
      if (a === "--contas") {
        const ids = v.split(",").map((x) => x.trim()).filter(Boolean);
        if (!ids.length) return fail("--contas sem conta");
        const bad = ids.filter((x) => !/^(act_)?\d{1,30}$/.test(x));
        if (bad.length) return fail(`--contas com conta inválida: ${bad.join(", ")}`);
        out.contas = [...new Set(ids.map((x) => (x.startsWith("act_") ? x : `act_${x}`)))];
      } else if (a === "--dias-por-pedido") out.chunkDays = Number(v);
      else if (a === "--desde") out.since = v;
      else if (a === "--ate") out.until = v;
      else if (a === "--job") out.job = v;
      else out.apiVersion = v;
    } else return fail(`Opção desconhecida: ${a}`);
  }
  if (!isDay(out.since) || !isDay(out.until) || out.since > out.until) return fail("Período inválido (--desde/--ate em AAAA-MM-DD)");
  if (!Number.isInteger(out.chunkDays) || out.chunkDays < 1 || out.chunkDays > 31) return fail("--dias-por-pedido entre 1 e 31");
  if (!/^[a-z0-9_]{1,40}$/.test(out.job)) return fail("--job só com minúsculas, dígitos e _");
  if (!/^v\d+\.\d+$/.test(out.apiVersion)) return fail("--versao-api no formato vNN.N");
  return out;
}

/**
 * Linhas do --dry-run (não chama a Meta nem grava). O last_error antigo é limpo pelo valor dos tokens das contas
 * listadas (lidos só em memória), não só pelos formatos conhecidos.
 */
export async function dryRunLines(store: RetroStore, accounts: BackfillAccount[], o: { job: string; since: string; until: string; chunkDays?: number; refazer?: boolean; now?: Date }): Promise<string[]> {
  const scrub = new Scrubber();
  for (const c of new Set(accounts.flatMap((a) => a.clientIds))) scrub.add(await store.getToken(c));
  const est = estimateCalls(o.since, o.until, o.chunkDays ?? 7, o.now ?? new Date());
  const lines: string[] = [];
  let pend = 0;
  for (const a of accounts) {
    const p = await store.getProgress(o.job, a.adAccountId);
    const st = p?.status ?? "pendente";
    const fazer = !p || st !== "ok" || !!o.refazer || p.since !== o.since || p.until !== o.until;
    if (fazer) pend++;
    lines.push(
      scrub.clean(
        `  ${a.adAccountId}  clientes=${a.clientIds.length}  status=${st}${fazer ? "  (a fazer)" : ""}${p ? `  linhas=${p.rows} chamadas=${p.calls} primeiroDiaComHora=${p.firstHourlyDay ?? "-"} foraDaJanela=${p.daysOutOfWindow.length}${p.lastError ? `  motivo=${p.lastError}` : ""}` : ""}`
      )
    );
  }
  lines.push(
    `  contasAFazer=${pend} estimativaGetsPorConta=${est.base} estimativaComMargemPorConta=${est.comMargem} estimativaComMargemTotal=${pend * est.comMargem} diasForaDaJanelaPrevistos=${est.diasForaDaJanela} (estimativa, não é teto)`
  );
  return lines;
}

/**
 * Estimativa de GETs por conta com gasto todo dia (NÃO é teto): conta + diário + um por trecho + um por dia do
 * período anterior ao limite dos 13 meses (refeitos dia a dia). `comMargem` soma 50% para páginas, repetições e
 * troca de cliente.
 */
export function estimateCalls(since: string, until: string, chunkDays = 7, now: Date = new Date()): { base: number; comMargem: number; diasForaDaJanela: number } {
  const floor = windowFloor(now);
  const total = diffDays(since, until) + 1;
  const fora = since < floor ? Math.min(total, diffDays(since, floor < until ? floor : addDays(until, 1))) : 0;
  const base = 2 + Math.ceil(total / chunkDays) + fora;
  return { base, comMargem: Math.ceil(base * 1.5) + 2, diasForaDaJanela: fora };
}
