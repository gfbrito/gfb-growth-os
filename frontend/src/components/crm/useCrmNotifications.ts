import { useState, useEffect } from 'react';
import type { OperationalNotification } from '../../types/crm';
import { toast } from '../ui/Toast';
import { getJson } from './api';
import type { CrmDataScope } from './types';

/** Notificações operacionais do CRM (sub-aba notifications). */
export function useCrmNotifications({ clientId, currentTab, reloadKey, setLoadError, onLoadError }: CrmDataScope) {
  const [notificationsList, setNotificationsList] = useState<OperationalNotification[]>([]);
  const [notifFilter, setNotifFilter] = useState<'ALL' | 'UNREAD' | 'CRITICAL'>('ALL');

  useEffect(() => {
    if (!clientId || currentTab !== 'notifications') return;
    const ctrl = new AbortController();
    setLoadError(null);
    getJson(`/api/crm/notifications?clientId=${encodeURIComponent(clientId)}`, ctrl.signal).then((d) => setNotificationsList(d.notifications || [])).catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, reloadKey]);

  const handleMarkNotificationRead = async (id: string) => {
    try {
      const res = await fetch(`/api/crm/notifications/${id}/read`, { method: 'PATCH' });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || 'Não foi possível marcar a notificação como lida.');
        return;
      }
      setNotificationsList((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    } catch (err) {
      console.error(err);
      toast.error('Não foi possível marcar a notificação como lida.');
    }
  };

  return { notificationsList, notifFilter, setNotifFilter, handleMarkNotificationRead };
}

export type CrmNotificationsData = ReturnType<typeof useCrmNotifications>;
