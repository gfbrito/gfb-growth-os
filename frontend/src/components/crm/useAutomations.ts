import { useState, useEffect } from 'react';
import type { AutomationRule } from '../../types/crm';
import { toast } from '../ui/Toast';
import { getJson } from './api';
import type { CrmDataScope } from './types';

/** Réguas de automação, checagem de aniversário e edição no modal de detalhes (sub-aba automations). */
export function useAutomations({ clientId, currentTab, reloadKey, setLoadError, onLoadError }: CrmDataScope, reloadCrmData: () => void) {
  const [automationsList, setAutomationsList] = useState<AutomationRule[]>([]);
  const [isWhatsAppConnected, setIsWhatsAppConnected] = useState<boolean>(true);
  const [connectedChip, setConnectedChip] = useState<any>(null);
  const [birthdayResult, setBirthdayResult] = useState<any>(null);
  const [isCheckingBirthday, setIsCheckingBirthday] = useState(false);
  const [selectedAutomation, setSelectedAutomation] = useState<AutomationRule | null>(null);
  const [editDelay, setEditDelay] = useState<number>(0);
  const [editTemplate, setEditTemplate] = useState<string>('');
  const [editIsActive, setEditIsActive] = useState<boolean>(true);
  const [automationSaveFeedback, setAutomationSaveFeedback] = useState<string | null>(null);
  const [isSavingAutomation, setIsSavingAutomation] = useState(false);

  useEffect(() => {
    if (!clientId || currentTab !== 'automations') return;
    const ctrl = new AbortController();
    setLoadError(null);
    getJson(`/api/crm/automations?clientId=${encodeURIComponent(clientId)}`, ctrl.signal)
      .then((d) => {
        setAutomationsList(d.automations || []);
        setIsWhatsAppConnected(Boolean(d.isWhatsAppConnected));
        setConnectedChip(d.connectedChip || null);
      })
      .catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, reloadKey]);

  const handleToggleAutomation = async (id: string, currentVal: boolean) => {
    try {
      const res = await fetch(`/api/crm/automations/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !currentVal }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || 'Não foi possível alterar a automação.');
        return;
      }
      setAutomationsList(
        automationsList.map((a) => (a.id === id ? { ...a, isActive: !currentVal } : a))
      );
    } catch (err) {
      console.error(err);
      toast.error('Não foi possível alterar a automação.');
    }
  };

  const handleCheckBirthdays = async () => {
    setIsCheckingBirthday(true);
    try {
      const res = await fetch(`/api/crm/automations/birthday-check?clientId=${encodeURIComponent(clientId)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'Não foi possível verificar os aniversariantes.');
        return;
      }
      setBirthdayResult(data);
    } catch (err) {
      console.error(err);
      toast.error('Não foi possível verificar os aniversariantes.');
    } finally {
      setIsCheckingBirthday(false);
    }
  };

  const handleOpenAutomationDetail = (auto: AutomationRule) => {
    setSelectedAutomation(auto);
    setEditDelay(auto.delayMinutes);
    setEditTemplate(auto.templateMessage);
    setEditIsActive(auto.isActive);
    setAutomationSaveFeedback(null);
  };

  const handleSaveAutomationDetail = async () => {
    if (!selectedAutomation) return;
    setIsSavingAutomation(true);
    try {
      const res = await fetch(`/api/crm/automations/${selectedAutomation.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          delayMinutes: editDelay,
          templateMessage: editTemplate,
          isActive: editIsActive,
        }),
      });
      if (res.ok) {
        setAutomationsList((prev) =>
          prev.map((a) =>
            a.id === selectedAutomation.id
              ? { ...a, delayMinutes: editDelay, templateMessage: editTemplate, isActive: editIsActive }
              : a
          )
        );
        setSelectedAutomation((prev) =>
          prev ? { ...prev, delayMinutes: editDelay, templateMessage: editTemplate, isActive: editIsActive } : null
        );
        setAutomationSaveFeedback('Alterações salvas com sucesso no motor de disparos!');
        setTimeout(() => setAutomationSaveFeedback(null), 3500);
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || 'Não foi possível salvar a automação.');
      }
    } catch (err) {
      console.error(err);
      toast.error('Não foi possível salvar a automação.');
    } finally {
      setIsSavingAutomation(false);
    }
  };

  return {
    automationsList, setAutomationsList, isWhatsAppConnected, setIsWhatsAppConnected, connectedChip, setConnectedChip, birthdayResult, setBirthdayResult, isCheckingBirthday, setIsCheckingBirthday, selectedAutomation, setSelectedAutomation, editDelay, setEditDelay, editTemplate, setEditTemplate, editIsActive, setEditIsActive, automationSaveFeedback, setAutomationSaveFeedback, isSavingAutomation, setIsSavingAutomation,
    handleToggleAutomation, handleCheckBirthdays, handleOpenAutomationDetail, handleSaveAutomationDetail,
  };
}

export type AutomationsData = ReturnType<typeof useAutomations>;
