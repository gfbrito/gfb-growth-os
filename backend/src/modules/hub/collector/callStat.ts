/**
 * HUB.7: medição das chamadas à Graph API (MetaCallStat) e da duração do sync, por minuto.
 * Só com META_CALL_STAT_ENABLED=1; desligada, nada é lido, guardado, agendado ou gravado.
 *
 * Quem chama (traffic.graph.ts, traffic.sync.ts) nunca espera o banco: aqui só se soma em memória.
 * Não há timer: a primeira chamada contada 30 s ou mais depois da última gravação dispara, sem
 * espera, o INSERT em lote dos minutos fechados. Falha de coleta ou de gravação vira log e o lote é
 * descartado (é medição, não contabilidade). No desligamento perde-se o que ainda está em memória
 * (o que veio depois do último lote).
 *
 * A coleta nunca segura mais de 1 conexão do pool: há no máximo uma gravação (lote ou retenção) em
 * andamento por processo, cada uma numa transação com lock_timeout e statement_timeout. Enquanto ela
 * não termina, o resto espera em memória, até MAX_KEYS chaves; o excedente é descartado e contado no log.
 *
 * Retenção (PLANO_HUB 3.4): 14 dias por minuto; depois, uma linha por hora (window_s = 3600),
 * com p50 ponderado pelas chamadas e p95 = maior p95 dos minutos (teto, não o percentil exato).
 * Nada aqui guarda cliente, conta, id de objeto, URL ou token.
 */
import { Prisma } from "@prisma/client";
import type { prisma } from "../../../services/db.js";

/**
 * Banco e log são entregues por quem chama a Meta (traffic.graph.ts, ao carregar): este módulo não
 * importa services nem config/env, então carrega sem variável de ambiente nenhuma.
 */
export interface CallStatDeps {
  db: Pick<typeof prisma, "$transaction">;
  log: { warn(details: object, message: string): void };
}
let deps: CallStatDeps | null = null;

export function configureCallStat(d: CallStatDeps): void {
  deps = d;
}

const warn = (details: object, message: string): void => deps?.log.warn(details, message);

export function callStatEnabled(): boolean {
  return process.env.META_CALL_STAT_ENABLED === "1";
}

/** Só existe um processo que chama a Meta hoje; o hub (HUB.34+) usa outros nomes. */
const PROCESS = "api";
export const RETENTION_DAYS = 14;
const FLUSH_EVERY_MS = 30_000;
const ROLLUP_EVERY_MS = 3_600_000;
/** amostras de latência por chave e minuto; acima disso só os contadores e o máximo seguem */
const MAX_SAMPLES = 5_000;
/** chaves (minuto, faixa, classe) em memória; umas dezenas por minuto em uso normal */
export const MAX_KEYS = 1_000;
/** a retenção compacta no máximo esta janela por vez, para caber no statement_timeout mesmo com atraso */
const ROLLUP_WINDOW_HOURS = 24;

// ---------------------------------------------------------------------------
// Puras
// ---------------------------------------------------------------------------
/**
 * Classe do endpoint, de um conjunto fechado: nunca leva id, conta ou texto da URL.
 * `params` é a query (GET, já com a de paging.next) ou o corpo (POST).
 */
export function classifyEndpoint(method: "GET" | "POST", pathname: string, params: URLSearchParams): string {
  const seg = pathname.split("/").filter(Boolean);
  if (/^v\d+\.\d+$/.test(seg[0] ?? "")) seg.shift();
  const [first = "", edge = ""] = seg;
  if (!first) return params.has("ids") ? "batch_ids" : "other";
  if (method === "POST") return edge === "insights" ? "insights_async_start" : /^\d+$/.test(first) && !edge ? "post_status" : "other";
  if (first === "me") return edge === "accounts" ? "me_pages" : edge === "adaccounts" ? "me_adaccounts" : "me";
  if (/^act_\d+$/.test(first)) {
    switch (edge) {
      case "":
        return "account";
      case "insights": {
        const breakdowns = params.get("breakdowns") ?? "";
        if (/hourly_stats/.test(breakdowns)) return "insights_hour";
        if (/region|country/.test(breakdowns)) return "insights_region";
        return params.get("level") === "ad" ? "insights_ad" : "insights_other";
      }
      case "campaigns":
      case "adsets":
      case "ads":
      case "activities":
        return edge;
      case "adcreatives":
      case "advideos":
      case "adimages":
        return "creatives";
      case "customaudiences":
        return "audiences";
      default:
        return "account_edge";
    }
  }
  switch (edge) {
    case "insights":
      // {report_run_id}/insights é o resultado do relatório assíncrono
      return "insights_async_result";
    case "leadgen_forms":
      return "lead_forms";
    case "leads":
      return "leads";
    case "":
      return (params.get("fields") ?? "").includes("async_status") ? "insights_async_poll" : "object";
    default:
      return "object_edge";
  }
}

/** Faixa de hoje (as vagas por faixa chegam na HUB.34). */
export function laneFor(method: "GET" | "POST", endpoint: string, interactive: boolean): string {
  if (interactive) return "INTERACTIVE";
  if (endpoint === "leads" || endpoint === "lead_forms") return "LEADS";
  return method === "POST" && endpoint === "post_status" ? "EXEC" : "SYNC";
}

export type UsageByType = Record<string, number>;

function json(s: string | null): any {
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/**
 * maxPct por tipo de balde, dos cabeçalhos de uso: APP (x-app-usage), ACC (x-ad-account-usage),
 * um por `type` do x-business-use-case-usage (ads_management, ads_insights, leadgen, pages...) e
 * APP_INSIGHTS / ACC do x-fb-ads-insights-throttle. Cabeçalho ausente ou torto é ignorado.
 */
export function usageByType(headers: { get(name: string): string | null }): UsageByType | null {
  const out: UsageByType = {};
  const put = (type: string, o: any, keys: string[]) => {
    if (!o || typeof o !== "object") return;
    for (const k of keys) {
      if (o[k] === undefined || o[k] === null) continue;
      const v = Number(o[k]);
      if (Number.isFinite(v)) out[type] = Math.max(out[type] ?? 0, v);
    }
  };
  const pcts = ["call_count", "total_time", "total_cputime"];
  put("APP", json(headers.get("x-app-usage")), pcts);
  put("ACC", json(headers.get("x-ad-account-usage")), ["acc_id_util_pct"]);
  const buc = json(headers.get("x-business-use-case-usage"));
  if (buc && typeof buc === "object") {
    for (const v of Object.values(buc)) {
      for (const it of Array.isArray(v) ? v : [v]) {
        const type = String((it as any)?.type ?? "");
        put(/^[a-z_]{1,40}$/.test(type) ? type : "buc_other", it, pcts);
      }
    }
  }
  const insights = json(headers.get("x-fb-ads-insights-throttle"));
  put("APP_INSIGHTS", insights, ["app_id_util_pct"]);
  put("ACC", insights, ["acc_id_util_pct"]);
  return Object.keys(out).length ? out : null;
}

/** Percentil pelo posto mais próximo; `sorted` em ordem crescente. */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

// ---------------------------------------------------------------------------
// Memória
// ---------------------------------------------------------------------------
interface Bucket {
  minute: number;
  lane: string;
  endpoint: string;
  calls: number;
  errors: number;
  throttled: number;
  maxMs: number;
  ms: number[];
  usage: UsageByType;
}

export interface CallSample {
  lane: string;
  endpoint: string;
  ms: number;
  error?: boolean;
  throttled?: boolean;
  usage?: UsageByType | null;
}

const buckets = new Map<string, Bucket>();
let lastFlushAt = 0;
let lastRollupAt = 0;
let writing = false;
let dropped = 0;

/** Soma uma chamada no minuto em que ela terminou. Síncrona e nunca lança. */
export function recordCall(s: CallSample, now = Date.now()): void {
  if (!callStatEnabled()) return;
  try {
    const minute = Math.floor(now / 60_000) * 60_000;
    const key = `${minute}|${s.lane}|${s.endpoint}`;
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= MAX_KEYS) {
        if (dropped++ % 1_000 === 0) warn({ descartadas: dropped, teto: MAX_KEYS }, "MetaCallStat: memória cheia, descartando medição");
        flushIfDue();
        return;
      }
      buckets.set(key, (b = { minute, lane: s.lane, endpoint: s.endpoint, calls: 0, errors: 0, throttled: 0, maxMs: 0, ms: [], usage: {} }));
    }
    const ms = Math.max(0, Math.round(s.ms));
    b.calls++;
    if (s.error) b.errors++;
    if (s.throttled) b.throttled++;
    b.maxMs = Math.max(b.maxMs, ms);
    if (b.ms.length < MAX_SAMPLES) b.ms.push(ms);
    for (const [type, pct] of Object.entries(s.usage ?? {})) b.usage[type] = Math.max(b.usage[type] ?? 0, pct);
    flushIfDue();
  } catch (err) {
    warn({ err: String((err as Error)?.message || err) }, "MetaCallStat: falha ao contar chamada");
  }
}

/**
 * Duração de uma rodada de sync de uma conta: linha com lane SYNC e endpoint sync_full | sync_leads
 * (calls = rodadas, errors = rodadas com job em erro, p50/p95/max = duração). Desligada, só chama `run`.
 */
export function timeSync<T extends { ok: boolean }>(leadsOnly: boolean, run: () => Promise<T>): Promise<T> {
  if (!callStatEnabled()) return run();
  const t0 = Date.now();
  const done = (error: boolean) => recordCall({ lane: "SYNC", endpoint: leadsOnly ? "sync_leads" : "sync_full", ms: Date.now() - t0, error });
  return run().then(
    (r) => {
      done(!r.ok);
      return r;
    },
    (err) => {
      done(true);
      throw err;
    }
  );
}

// ---------------------------------------------------------------------------
// Gravação e retenção
// ---------------------------------------------------------------------------
/** jsonb {tipo: pct} de duas linhas: o maior por tipo. */
const MERGE_USAGE = Prisma.raw(`(SELECT jsonb_object_agg(t.key, t.pct) FROM (
    SELECT u.key, max(u.value::numeric) AS pct FROM (
      SELECT * FROM jsonb_each_text(COALESCE(meta_call_stat.usage_pct, '{}'::jsonb))
      UNION ALL SELECT * FROM jsonb_each_text(COALESCE(EXCLUDED.usage_pct, '{}'::jsonb))
    ) u GROUP BY u.key) t)`);

/** Mesma chave já gravada (outra réplica, reinício no mesmo minuto): soma; percentis ficam aproximados. */
const ON_CONFLICT = Prisma.sql`ON CONFLICT (minute, process, lane, endpoint) DO UPDATE SET
    calls = meta_call_stat.calls + EXCLUDED.calls,
    errors = meta_call_stat.errors + EXCLUDED.errors,
    throttled = meta_call_stat.throttled + EXCLUDED.throttled,
    p50_ms = round((meta_call_stat.p50_ms::numeric * meta_call_stat.calls + EXCLUDED.p50_ms::numeric * EXCLUDED.calls) / greatest(meta_call_stat.calls + EXCLUDED.calls, 1))::int,
    p95_ms = greatest(meta_call_stat.p95_ms, EXCLUDED.p95_ms),
    max_ms = greatest(meta_call_stat.max_ms, EXCLUDED.max_ms),
    usage_pct = ${MERGE_USAGE}`;

/** Transação curta: o servidor cancela o que passar do prazo, e a espera por conexão do pool também tem teto. */
function withDeadline<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  if (!deps) return Promise.reject(new Error("banco não configurado"));
  return deps.db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
      await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
      return run(tx);
    },
    { maxWait: 2_000, timeout: 12_000 }
  );
}

/** Uma gravação por vez no processo: com outra em andamento não começa (devolve 0) e nada sai da memória. */
async function exclusive(run: () => Promise<number>): Promise<number> {
  if (writing) return 0;
  writing = true;
  try {
    return await run();
  } finally {
    writing = false;
  }
}

/** Grava em um INSERT os minutos já fechados (`all`: também o atual). Devolve quantas linhas saíram da memória. */
export async function flushCallStats(o: { now?: number; all?: boolean } = {}): Promise<number> {
  if (!callStatEnabled()) return 0;
  return exclusive(() => writeBatch(o));
}

/** Nunca rejeita: em erro o lote é descartado. */
async function writeBatch(o: { now?: number; all?: boolean }): Promise<number> {
  try {
    if (dropped) {
      warn({ descartadas: dropped }, "MetaCallStat: medições descartadas por memória cheia");
      dropped = 0;
    }
    const current = Math.floor((o.now ?? Date.now()) / 60_000) * 60_000;
    const rows: Prisma.Sql[] = [];
    for (const [key, b] of buckets) {
      if (!o.all && b.minute >= current) continue;
      buckets.delete(key);
      const sorted = b.ms.sort((x, y) => x - y);
      const usage = Object.keys(b.usage).length ? JSON.stringify(b.usage) : null;
      rows.push(Prisma.sql`(${new Date(b.minute)}, ${PROCESS}, ${b.lane}, ${b.endpoint}, ${b.calls}, ${b.errors}, ${b.throttled}, ${percentile(sorted, 50)}, ${percentile(sorted, 95)}, ${b.maxMs}, ${usage}::jsonb, 60)`);
    }
    if (rows.length) {
      await withDeadline((tx) => tx.$executeRaw`INSERT INTO meta_call_stat (minute, process, lane, endpoint, calls, errors, throttled, p50_ms, p95_ms, max_ms, usage_pct, window_s)
        VALUES ${Prisma.join(rows)} ${ON_CONFLICT}`);
    }
    return rows.length;
  } catch (err) {
    warn({ err: String((err as Error)?.message || err).slice(0, 300) }, "MetaCallStat: falha ao gravar, lote descartado");
    return 0;
  }
}

/**
 * Troca as linhas por minuto com mais de 14 dias por uma por hora, no máximo ROLLUP_WINDOW_HOURS por
 * chamada (as mais antigas primeiro). Entre réplicas só compacta quem pega a trava consultiva da
 * transação; as outras saem sem fazer nada. Devolve quantas linhas por hora gravou.
 */
export async function rollupCallStats(now = Date.now()): Promise<number> {
  if (!callStatEnabled()) return 0;
  return exclusive(() => compact(now));
}

async function compact(now: number): Promise<number> {
  // corte em hora cheia: uma hora é resumida inteira de uma vez
  const cutoff = new Date(Math.floor((now - RETENTION_DAYS * 86_400_000) / 3_600_000) * 3_600_000);
  return withDeadline(async (tx) => {
    const [lock] = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext('meta_call_stat'), 1) AS locked`;
    if (!lock?.locked) return 0;
    return tx.$executeRaw`
    WITH old AS (
      DELETE FROM meta_call_stat WHERE window_s = 60 AND minute < LEAST(
        ${cutoff}::timestamptz,
        (SELECT date_trunc('hour', min(minute)) FROM meta_call_stat WHERE window_s = 60) + make_interval(hours => ${ROLLUP_WINDOW_HOURS}::int)
      ) RETURNING *
    ), usage AS (
      SELECT x.hour, x.process, x.lane, x.endpoint, jsonb_object_agg(x.key, x.pct) AS usage_pct
      FROM (
        SELECT date_trunc('hour', o.minute) AS hour, o.process, o.lane, o.endpoint, e.key, max(e.value::numeric) AS pct
        FROM old o, jsonb_each_text(o.usage_pct) e
        GROUP BY 1, 2, 3, 4, 5
      ) x GROUP BY 1, 2, 3, 4
    ), total AS (
      SELECT date_trunc('hour', minute) AS hour, process, lane, endpoint,
        sum(calls)::int AS calls, sum(errors)::int AS errors, sum(throttled)::int AS throttled,
        round(sum(p50_ms::numeric * calls) / greatest(sum(calls), 1))::int AS p50_ms,
        max(p95_ms) AS p95_ms, max(max_ms) AS max_ms
      FROM old GROUP BY 1, 2, 3, 4
    )
    INSERT INTO meta_call_stat (minute, process, lane, endpoint, calls, errors, throttled, p50_ms, p95_ms, max_ms, usage_pct, window_s)
    SELECT t.hour, t.process, t.lane, t.endpoint, t.calls, t.errors, t.throttled, t.p50_ms, t.p95_ms, t.max_ms, u.usage_pct, 3600
    FROM total t LEFT JOIN usage u USING (hour, process, lane, endpoint)
    ${ON_CONFLICT}`;
  });
}

/** Lote e, no máximo 1 vez por hora, retenção: a mesma vaga do começo ao fim. Nunca rejeita. */
async function saveAndRollup(): Promise<number> {
  return exclusive(async () => {
    await writeBatch({});
    if (Date.now() - lastRollupAt < ROLLUP_EVERY_MS) return 0;
    lastRollupAt = Date.now();
    return compact(Date.now()).catch((err) => {
      warn({ err: String((err as Error)?.message || err).slice(0, 300) }, "MetaCallStat: falha na retenção");
      return 0;
    });
  });
}

/** Relógio real (não o `now` do minuto): no máximo um lote a cada 30 s, sem ninguém esperar por ele. */
function flushIfDue(): void {
  const now = Date.now();
  if (!lastFlushAt) lastFlushAt = now;
  if (now - lastFlushAt < FLUSH_EVERY_MS) return;
  lastFlushAt = now;
  void saveAndRollup();
}

/** Só para teste: esvazia a memória. */
export function resetCallStatsForTest(): void {
  buckets.clear();
  lastFlushAt = 0;
  lastRollupAt = 0;
  writing = false;
  dropped = 0;
}

export function pendingCallStatsForTest(): number {
  return buckets.size;
}
