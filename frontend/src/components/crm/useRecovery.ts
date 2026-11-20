import { useState, useEffect } from 'react';
import { toast } from '../ui/Toast';
import { getJson } from './api';
import type { CrmDataScope } from './types';

export type RecoveryFilter = 'ALL' | 'ABANDONED_CART' | 'PAYMENT_REFUSED' | 'PENDING_PIX_BOLETO' | 'REFUND';

/** Itens de recuperação de vendas, filtro por tipo e troca de status (sub-aba recovery). */
export function useRecovery({ clientId, currentTab, reloadKey, setLoadError, onLoadError }: CrmDataScope) {
  const [recoveryItems, setRecoveryItems] = useState<any[]>([]);
  const [recoveryFilter, setRecoveryFilter] = useState<RecoveryFilter>('ALL');

  useEffect(() => {
    if (!clientId || currentTab !== 'recovery') return;
    const ctrl = new AbortController();
    setLoadError(null);
    getJson(`/api/crm/recovery?clientId=${encodeURIComponent(clientId)}`, ctrl.signal).then((d) => setRecoveryItems(d.recoveryItems || [])).catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, reloadKey]);

  const handleUpdateRecovery = (id: string, newStatus: string) => {
    fetch(`/api/crm/recovery/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: newStatus }),
    })
      .then(async (res) => {
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.error || 'Não foi possível atualizar o item.');
        }
        setRecoveryItems(
          recoveryItems.map((item) => (item.id === id ? { ...item, status: newStatus } : item))
        );
      })
      .catch((err) => toast.error(err.message));
  };

  const filteredRecovery = recoveryItems.filter((i) => {
    if (recoveryFilter === 'ALL') return true;
    return i.type === recoveryFilter;
  });

  return { recoveryItems, recoveryFilter, setRecoveryFilter, filteredRecovery, handleUpdateRecovery };
}

export type RecoveryData = ReturnType<typeof useRecovery>;
