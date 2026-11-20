import { useState, useEffect } from 'react';
import type { SaleOrder } from '../../types/crm';
import { getJson } from './api';
import type { CrmDataScope } from './types';

export interface SalesMetrics {
  totalRevenue: number;
  totalCount: number;
  averageTicket: number;
  approvalRatePct: number | null;
  ordersInPeriod?: number;
}

/** Pedidos, métricas, filtros de período/status e registro manual de venda (sub-aba sales). */
export function useSales({ clientId, currentTab, reloadKey, setLoadError, onLoadError }: CrmDataScope, reloadCrmData: () => void) {
  const [salesList, setSalesList] = useState<SaleOrder[]>([]);
  const [salesMetrics, setSalesMetrics] = useState<SalesMetrics>({ totalRevenue: 0, totalCount: 0, averageTicket: 0, approvalRatePct: null });
  const [salePeriod, setSalePeriod] = useState<string>('ALL');
  const [saleStatusFilter, setSaleStatusFilter] = useState<string>('ALL');
  const [isSaleModalOpen, setIsSaleModalOpen] = useState(false);

  useEffect(() => {
    if (!clientId || currentTab !== 'sales') return;
    const ctrl = new AbortController();
    setLoadError(null);
    getJson(`/api/crm/sales?clientId=${encodeURIComponent(clientId)}&status=${saleStatusFilter}&period=${salePeriod}`, ctrl.signal)
      .then((data) => {
        setSalesList(data.sales || []);
        if (data.metrics) setSalesMetrics(data.metrics);
      })
      .catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, salePeriod, saleStatusFilter, reloadKey]);

  const handleSaveSale = async (saleData: any) => {
    const res = await fetch('/api/crm/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(saleData),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Erro ao registrar venda');
    }
    reloadCrmData();
  };

  return { salesList, salesMetrics, salePeriod, setSalePeriod, saleStatusFilter, setSaleStatusFilter, isSaleModalOpen, setIsSaleModalOpen, handleSaveSale };
}

export type SalesData = ReturnType<typeof useSales>;
