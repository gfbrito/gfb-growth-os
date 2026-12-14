export type PoolOptions = { connectionLimit?: number; poolTimeout?: number };

/** Acrescenta connection_limit e pool_timeout à URL só quando o valor veio e a URL ainda não os traz. */
export function poolUrl(url: string, opts: PoolOptions = {}): string {
  const hashAt = url.indexOf("#");
  const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const qAt = base.indexOf("?");
  const head = qAt >= 0 ? base.slice(0, qAt) : base;
  const query = qAt >= 0 ? base.slice(qAt + 1) : "";
  const present = new Set(query.split("&").map((p) => p.split("=")[0]));
  const extra: string[] = [];
  if (opts.connectionLimit !== undefined && !present.has("connection_limit")) {
    extra.push(`connection_limit=${opts.connectionLimit}`);
  }
  if (opts.poolTimeout !== undefined && !present.has("pool_timeout")) {
    extra.push(`pool_timeout=${opts.poolTimeout}`);
  }
  if (extra.length === 0) return url;
  const joined = [query, ...extra].filter(Boolean).join("&");
  return `${head}?${joined}${hash}`;
}
