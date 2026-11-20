import { useCallback, useEffect, useState } from 'react';

export type PortfolioTokenState = 'ok' | 'expiring' | 'invalid' | 'missing';

export interface PortfolioRow {
  id: string;
  token: PortfolioTokenState;
  tokenDaysLeft: number | null;
  lastSyncAt: string | null;
  leads24h: number;
  leads7d: number;
  criticalAlerts: number;
  alerts: Array<{ code: string; message: string }>;
  overdueTasks: number;
}

export interface Portfolio {
  byClient: Record<string, PortfolioRow>;
  totalOverdueTasks: number;
  totalCriticalAlerts: number;
}

/**
 * Resumo da carteira (GET /api/agency/portfolio, só OWNER/ADMIN). Falha em silêncio:
 * quem não pode ver (equipe restrita) simplesmente não recebe os indicadores.
 */
export function usePortfolio(enabled: boolean): { portfolio: Portfolio | null; refresh: () => void } {
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetch('/api/agency/portfolio')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d || !Array.isArray(d.clients)) return;
        const byClient: Record<string, PortfolioRow> = {};
        for (const row of d.clients as PortfolioRow[]) byClient[row.id] = row;
        setPortfolio({
          byClient,
          totalOverdueTasks: Number(d.totals?.overdueTasks) || 0,
          totalCriticalAlerts: Number(d.totals?.criticalAlerts) || 0,
        });
      })
      .catch(() => { /* sem resumo */ });
    return () => { cancelled = true; };
  }, [enabled, tick]);

  return { portfolio, refresh };
}
