import { useState } from 'react';
import type { Lead } from '../../types/crm';

/** Ficha 360° do lead (drawer): lead aberto, timeline/pedidos carregados e fechar (limpa o lead inicial vindo do chat). */
export function useLeadProfile(onClearInitialLeadId?: () => void) {
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [leadProfileData, setLeadProfileData] = useState<any>(null);
  const [isProfileLoading, setIsProfileLoading] = useState<boolean>(false);

  const handleOpenLeadProfile = (lead: Lead) => {
    setSelectedLead(lead);
    setIsProfileLoading(true);
    fetch(`/api/crm/leads/${lead.id}/timeline`)
      .then((res) => res.json())
      .then((data) => setLeadProfileData(data && data.success ? data : null))
      .catch((err) => console.error(err))
      .finally(() => setIsProfileLoading(false));
  };

  const handleCloseLeadProfile = () => {
    setSelectedLead(null);
    setLeadProfileData(null);
    onClearInitialLeadId?.();
  };

  return { selectedLead, leadProfileData, isProfileLoading, handleOpenLeadProfile, handleCloseLeadProfile };
}

export type LeadProfileData = ReturnType<typeof useLeadProfile>;
