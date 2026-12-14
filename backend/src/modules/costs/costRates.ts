/** Escolha da tarifa vigente (V3.10). Puro: sem banco e sem fuso; datas são texto AAAA-MM-DD. */
export type CostRate = {
  provider: string;
  category: string;
  country: string;
  currency: string;
  amount: string;
  validFrom: string;
  readAt: string;
  sourceUrl: string;
};

export type RateQuery = {
  provider: string;
  category: string;
  country: string;
  currency: string;
  at: string;
};

/** Linha de maior validFrom que seja <= at. Sem linha vigente, null (nunca inventa valor). */
export function rateAt<T extends Pick<CostRate, "provider" | "category" | "country" | "currency" | "validFrom">>(
  rates: readonly T[],
  q: RateQuery,
): T | null {
  let best: T | null = null;
  for (const r of rates) {
    if (r.provider !== q.provider || r.category !== q.category) continue;
    if (r.country !== q.country || r.currency !== q.currency) continue;
    if (r.validFrom > q.at) continue;
    if (best === null || r.validFrom > best.validFrom) best = r;
  }
  return best;
}
