import { useState, useEffect } from 'react';
import type { SubscriptionItem } from '../../types/crm';
import { getJson } from './api';
import type { CrmDataScope } from './types';

/** Assinaturas e métricas de recorrência (sub-aba subscriptions). */
export function useCrmSubscriptions({ clientId, currentTab, reloadKey, setLoadError, onLoadError }: CrmDataScope) {
  const [subscriptionsList, setSubscriptionsList] = useState<SubscriptionItem[]>([]);
  const [subMetrics, setSubMetrics] = useState({ totalActive: 0, mrr: 0, renewalDueCount: 0, expiredCount: 0 });

  useEffect(() => {
    if (!clientId || currentTab !== 'subscriptions') return;
    const ctrl = new AbortController();
    setLoadError(null);
    getJson(`/api/crm/subscriptions?clientId=${encodeURIComponent(clientId)}`, ctrl.signal)
      .then((d) => {
        setSubscriptionsList(d.subscriptions || []);
        if (d.metrics) setSubMetrics(d.metrics);
      })
      .catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, reloadKey]);

  return { subscriptionsList, subMetrics };
}

export type CrmSubscriptionsData = ReturnType<typeof useCrmSubscriptions>;
