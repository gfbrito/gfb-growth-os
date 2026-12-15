import type { Request, RequestHandler } from "express";

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  key: (req: Request) => string;
  code?: string;
  message?: string;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const SWEEP_EVERY_MS = 60_000;

export interface FixedWindowCounter {
  /** Soma 1 na chave; `limited` quando passou de `max` dentro da janela. */
  hit(key: string, now?: number): { limited: boolean; retryAfterS: number; firstLimited: boolean };
}

/** Contador de janela fixa em memória (por processo). Não sobrevive a reinício nem vale entre réplicas. */
export function fixedWindowCounter(opts: { windowMs: number; max: number }): FixedWindowCounter {
  if (!(opts.windowMs > 0) || !(opts.max > 0)) {
    throw new Error("rateLimit: windowMs and max must be positive");
  }
  const buckets = new Map<string, Bucket>();
  let lastSweep = Date.now();

  return {
    hit(key, now = Date.now()) {
      if (now - lastSweep >= SWEEP_EVERY_MS) {
        lastSweep = now;
        for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
      }
      let bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + opts.windowMs };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      const retryAfterS = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      return { limited: bucket.count > opts.max, retryAfterS, firstLimited: bucket.count === opts.max + 1 };
    },
  };
}

/**
 * In-memory fixed-window rate limiter (per process).
 * On exceed: 429 + Retry-After header + { error, code, retryAfterS }.
 */
export function rateLimit(opts: RateLimitOptions): RequestHandler {
  const counter = fixedWindowCounter(opts);

  return (req, res, next) => {
    let key: string;
    try {
      key = opts.key(req);
    } catch {
      key = "";
    }
    if (!key) key = `ip:${req.ip ?? "unknown"}`;

    const { limited, retryAfterS } = counter.hit(key);
    if (limited) {
      res.setHeader("Retry-After", String(retryAfterS));
      res.status(429).json({
        error: opts.message ?? "Muitas requisições. Tente novamente em instantes.",
        code: opts.code ?? "RATE_LIMIT",
        retryAfterS,
      });
      return;
    }
    next();
  };
}
