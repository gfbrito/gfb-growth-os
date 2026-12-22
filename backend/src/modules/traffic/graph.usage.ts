/**
 * Funções puras do Graph (sem env, prisma ou logger): podem ser importadas por scripts e testes que
 * rodam sem variáveis de ambiente (ex.: HUB.6 retro.ts). traffic.graph.ts as reexporta.
 */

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
