import { useState, useRef, useEffect } from 'react';
import type { Lead } from '../../types/crm';
import { toast } from '../ui/Toast';
import { getJson } from './api';

/** Ficha 360° do lead (drawer): lead aberto, timeline/pedidos carregados e fechar (limpa o lead inicial vindo do chat). */
export function useLeadProfile(onClearInitialLeadId?: () => void) {
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [leadProfileData, setLeadProfileData] = useState<any>(null);
  const [isProfileLoading, setIsProfileLoading] = useState<boolean>(false);
  // Busca em andamento da ficha: abrir outro lead (ou fechar) cancela a anterior e descarta resposta atrasada
  const ctrlRef = useRef<AbortController | null>(null);

  useEffect(() => () => ctrlRef.current?.abort(), []);

  const loadProfile = (id: string, onLead?: (lead: Lead) => void) => {
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    setLeadProfileData(null);
    setIsProfileLoading(true);
    getJson(`/api/crm/leads/${encodeURIComponent(id)}/timeline`, ctrl.signal)
      .then((data) => {
        if (ctrl.signal.aborted) return;
        if (data && data.success) {
          setLeadProfileData(data);
          if (onLead && data.lead) onLead(data.lead);
        } else {
          setLeadProfileData(null);
        }
      })
      .catch((err) => {
        if (ctrl.signal.aborted || err?.name === 'AbortError') return;
        console.error(err);
        setLeadProfileData(null);
        toast.error(err?.message || 'Não foi possível carregar a ficha do lead.');
      })
      .finally(() => {
        if (ctrlRef.current === ctrl) setIsProfileLoading(false);
      });
  };

  const handleOpenLeadProfile = (lead: Lead) => {
    setSelectedLead(lead);
    loadProfile(lead.id);
  };

  /** Abre a ficha só com o id (lead fora da página carregada): a própria busca traz o lead. */
  const handleOpenLeadById = (id: string) => loadProfile(id, setSelectedLead);

  const handleCloseLeadProfile = () => {
    ctrlRef.current?.abort();
    ctrlRef.current = null;
    setIsProfileLoading(false);
    setSelectedLead(null);
    setLeadProfileData(null);
    onClearInitialLeadId?.();
  };

  return { selectedLead, leadProfileData, isProfileLoading, handleOpenLeadProfile, handleOpenLeadById, handleCloseLeadProfile };
}

export type LeadProfileData = ReturnType<typeof useLeadProfile>;
