import { useCallback, useEffect, useState } from 'react';

export type PortfolioTokenState = 'ok' | 'expiring' | 'invalid' | 'missing';

export type MetricStatus = 'bom' | 'atencao' | 'ruim' | 'sem_meta' | 'sem_dados';
export type MainMetricType = 'leads' | 'mensagens' | 'compras' | 'cadastros' | 'cliques' | 'alcance';
/** Objetivo do cliente: um tipo de resultado de anúncio, faturamento (ROAS) ou seguidores. */
export type MainObjective = MainMetricType | 'faturamento' | 'seguidores';

/** Um período da métrica principal. Datas YYYY-MM-DD; dinheiro em reais. */
export interface MetricWindow {
  inicio: string;
  fim: string;
  investimento: number;
  /** Para 'alcance': pessoas alcançadas. */
  resultados: number;
  /** Custo por resultado; para 'alcance', custo por mil pessoas alcançadas. */
  custo: number | null;
  status: MetricStatus;
  /** Valor de conversão das compras (reais); null quando a conta não informa. */
  faturamento: number | null;
  roas: number | null;
}

export interface MainMetricProduct {
  id: string;
  name: string;
  targetCost: number | null;
  semana: MetricWindow;
  mes: MetricWindow | null;
}

export interface MainMetric {
  objetivo: MainObjective;
  /** Rótulo curto: Leads, Conversas, Vendas, Cadastros, Tráfego, Alcance, Faturamento (ROAS), Seguidores. */
  objetivoLabel: string;
  /** null só para 'seguidores'. */
  tipo: MainMetricType | null;
  label: string;
  labelSingular: string;
  custoLabel: string;
  /** true = tipo escolhido automaticamente (campanha com mais investimento). */
  auto: boolean;
  targetCost: number | null;
  targetRoas: number | null;
  metaSeguidoresMes: number | null;
  /** Últimos 7 dias até ontem. */
  semana: MetricWindow;
  /** Do dia 1 até ontem; null no dia 1. */
  mes: MetricWindow | null;
  /** [] quando o cliente não tem produtos cadastrados. */
  produtos: MainMetricProduct[];
  /** Investimento fora dos produtos; null quando não há produtos. */
  outros: { semana: number; mes: number | null } | null;
}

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
  /** null = sem conta de anúncios sincronizada. Opcional para tolerar backend antigo. */
  mainMetric?: MainMetric | null;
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
