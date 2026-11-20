import { useState, useEffect } from 'react';
import { getJson } from './api';
import type { CrmDataScope } from './types';

/** Catálogo de produtos do cliente (sub-aba products). */
export function useProducts({ clientId, currentTab, reloadKey, setLoadError, onLoadError }: CrmDataScope) {
  const [products, setProducts] = useState<any[]>([]);

  useEffect(() => {
    if (!clientId || currentTab !== 'products') return;
    const ctrl = new AbortController();
    setLoadError(null);
    getJson(`/api/crm/products?clientId=${encodeURIComponent(clientId)}`, ctrl.signal).then((d) => setProducts(d.products || [])).catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, reloadKey]);

  return { products };
}
