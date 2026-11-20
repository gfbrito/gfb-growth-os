import type { CrmSubTab } from '../../types/crm';

export type CrmUserRole = 'MASTER_AGENCY' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT';

export interface ClientCrmProps {
  subTab?: CrmSubTab;
  onChangeSubTab?: (tab: CrmSubTab) => void;
  userRole?: CrmUserRole;
  clientId?: string;
  clientName?: string;
  onOpenChat?: (params: {
    leadId?: string;
    name: string;
    phone: string;
    prefillText?: string;
    returnTo?: { crmSubTab: CrmSubTab; leadId?: string };
  }) => void;
  initialSelectedLeadId?: string | null;
  onClearInitialLeadId?: () => void;
}

/**
 * O que todo hook de dados de sub-aba recebe do contêiner: a sub-aba atual (cada uma carrega só os
 * próprios dados; FE-3), o gatilho de recarga e o erro de carregamento visível compartilhado.
 */
export interface CrmDataScope {
  clientId: string;
  currentTab: CrmSubTab;
  reloadKey: number;
  setLoadError: (msg: string | null) => void;
  onLoadError: (err: any) => void;
}
