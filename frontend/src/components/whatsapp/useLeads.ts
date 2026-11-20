import { useEffect, useState } from 'react';
import type { CrmLead } from './types';

// Leads do CRM do cliente, para a ficha 360° e o "Vincular a um Lead" do inbox.
export function useLeads(clientId: string) {
  const [allLeads, setAllLeads] = useState<CrmLead[]>([]);

  useEffect(() => {
    fetch(`/api/crm/leads?clientId=${encodeURIComponent(clientId)}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.leads) setAllLeads(data.leads);
      })
      .catch(console.error);
  }, [clientId]);

  return allLeads;
}
