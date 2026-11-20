import React, { useState, useEffect } from 'react';
import { toast } from '../ui/Toast';
import { getJson } from './api';
import type { CrmDataScope } from './types';

/** Configurações do CRM (sub-aba settings). O atendente não carrega: a tela dele só mostra o aviso. */
export function useCrmSettings({ clientId, currentTab, reloadKey, setLoadError, onLoadError }: CrmDataScope, isAttendant: boolean) {
  const [crmSettings, setCrmSettings] = useState<any>(null);
  const [settingsFeedback, setSettingsFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!clientId || currentTab !== 'settings' || isAttendant) return;
    const ctrl = new AbortController();
    setLoadError(null);
    getJson(`/api/crm/settings?clientId=${encodeURIComponent(clientId)}`, ctrl.signal).then((d) => setCrmSettings(d.settings || null)).catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, reloadKey]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!crmSettings) return;
    try {
      const res = await fetch('/api/crm/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(crmSettings),
      });
      if (res.ok) {
        setSettingsFeedback('Configurações do CRM salvas com sucesso!');
        setTimeout(() => setSettingsFeedback(null), 3000);
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || 'Não foi possível salvar as configurações.');
      }
    } catch (err) {
      console.error(err);
      toast.error('Não foi possível salvar as configurações.');
    }
  };

  return { crmSettings, settingsFeedback, handleSaveSettings };
}

export type CrmSettingsData = ReturnType<typeof useCrmSettings>;
