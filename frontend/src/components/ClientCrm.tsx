import React, { useState, useEffect } from 'react';
import {
  Users,
  ShoppingBag,
  RotateCcw,
  Upload,
  Search,
  Filter,
  CheckCircle,
  ExternalLink,
  MessageCircle,
  FileSpreadsheet,
  ArrowRight,
  ChevronRight,
  AlertCircle,
  ShieldCheck,
  Zap,
  Activity,
  Clock,
  Database,
  Globe,
  Smartphone,
  Tag,
  RefreshCw,
  Plus,
  Edit3,
  Download,
  Trash2,
  DollarSign,
  Flame,
  Sliders,
  Bell,
  Send,
  Copy,
  Check,
  Gift,
  Layers,
  ChevronLeft,
  Eye,
  X,
  Calendar,
  CheckCheck,
  Play,
  Pause,
  HelpCircle,
  Smile,
  Paperclip,
  Mic,
  TrendingUp,
} from 'lucide-react';
import type { CrmSubTab, Lead, SaleOrder, AutomationRule, SubscriptionItem, OperationalNotification } from '../types/crm';
import { useCapabilities, ATTENDANT_HINT } from '../auth';
import { LeadFormModal } from './LeadFormModal';
import { SaleModal } from './SaleModal';
import { ClientWhatsApp } from './ClientWhatsApp';
import { ConversionRulesView } from './ConversionRulesView';
import { toast } from './ui/Toast';
import { confirmDialog } from './ui/ConfirmDialog';
import { activateOnKey } from './ui/clickable';
import { DialogBehavior } from './ui/DialogBehavior';
import { CrmBroadcasts } from './crm/CrmBroadcasts';
import { CrmSettingsTab } from './crm/CrmSettingsTab';
import { CrmSubscriptionsTab } from './crm/CrmSubscriptionsTab';
import { useCrmSubscriptions } from './crm/useCrmSubscriptions';
import { CrmNotificationsTab } from './crm/CrmNotificationsTab';
import { CrmImportTab } from './crm/CrmImportTab';
import { CrmProductsTab } from './crm/CrmProductsTab';
import { useProducts } from './crm/useProducts';
import { CrmSalesTab } from './crm/CrmSalesTab';
import { useSales } from './crm/useSales';
import { CrmRecoveryTab } from './crm/CrmRecoveryTab';
import { useRecovery } from './crm/useRecovery';
import { CrmAutomationsTab } from './crm/CrmAutomationsTab';
import { useAutomations } from './crm/useAutomations';
import { useCsvImport } from './crm/useCsvImport';
import { useCrmNotifications } from './crm/useCrmNotifications';
import { useCrmSettings } from './crm/useCrmSettings';
import { LeadProfileDrawer } from './crm/LeadProfileDrawer';
import { CrmLeadsTab } from './crm/CrmLeadsTab';
import { useLeads } from './crm/useLeads';
import { useWebhookSimulator } from './crm/useWebhookSimulator';
import { useLeadProfile } from './crm/useLeadProfile';
import type { ClientCrmProps, CrmDataScope } from './crm/types';
import { subTabTitles } from './crm/subTabTitles';
import { getJson } from './crm/api';

/**
 * Troca de cliente remonta o CRM inteiro (zera listas, ficha aberta e formulários do cliente anterior; FE-2).
 */
export function ClientCrm(props: ClientCrmProps) {
  return <ClientCrmInner key={props.clientId || 'none'} {...props} />;
}

function ClientCrmInner({
  subTab = 'leads',
  onChangeSubTab,
  userRole = 'MASTER_AGENCY',
  clientId = '',
  clientName = 'Cliente',
  onOpenChat,
  initialSelectedLeadId,
  onClearInitialLeadId,
}: ClientCrmProps) {
  const currentTab = subTab;
  // Atendente opera leads e vendas, mas não exclui, exporta, importa nem configura (IAM-2)
  const isAttendant = userRole === 'CLIENT_ATTENDANT';
  const { isFullAccess } = useCapabilities();

  // Erro de carregamento visível (em vez de lista vazia) e gatilho de recarga
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // Cada subaba carrega só os próprios dados (FE-3); troca rápida de filtro cancela a busca anterior.
  const reloadCrmData = () => setReloadKey((k) => k + 1);
  const enc = encodeURIComponent(clientId);
  const onLoadError = (err: any) => {
    if (err?.name === 'AbortError') return;
    setLoadError(err?.message || 'Não foi possível carregar os dados.');
  };
  const scope: CrmDataScope = { clientId, currentTab, reloadKey, setLoadError, onLoadError };

  const productsData = useProducts(scope);
  const salesData = useSales(scope, reloadCrmData);
  const recoveryData = useRecovery(scope);
  const automationsData = useAutomations(scope, reloadCrmData);
  const subscriptionsData = useCrmSubscriptions(scope);
  const notificationsData = useCrmNotifications(scope);
  const settingsData = useCrmSettings(scope, isAttendant);
  const importData = useCsvImport(clientId, reloadCrmData);
  const profile = useLeadProfile(onClearInitialLeadId);
  const { handleOpenLeadProfile } = profile;
  const leadsData = useLeads(scope, reloadCrmData, profile);
  const { leads, isLeadModalOpen, setIsLeadModalOpen, editingLead, setEditingLead, handleSaveLead } = leadsData;
  const simulator = useWebhookSimulator(clientId, reloadCrmData, profile);
  const { handleRunSimulation } = simulator;

  // -------------------------------------------------------------
  // LOAD DATA
  // -------------------------------------------------------------
  // Toda troca de sub-aba (ou recarga) limpa o erro anterior, inclusive nas sub-abas sem carga própria.
  useEffect(() => {
    if (!clientId) return;
    setLoadError(null);
  }, [clientId, currentTab, reloadKey]);

  useEffect(() => {
    if (!initialSelectedLeadId) return;
    const found = leads.find((l) => l.id === initialSelectedLeadId);
    if (found) {
      handleOpenLeadProfile(found);
      return;
    }
    // Lead fora da página atual: busca a ficha direto
    const ctrl = new AbortController();
    getJson(`/api/crm/leads/${encodeURIComponent(initialSelectedLeadId)}/timeline`, ctrl.signal)
      .then((d) => d.lead && handleOpenLeadProfile(d.lead))
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [initialSelectedLeadId]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {loadError && (
        <div role="alert" style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#F87171', padding: '10px 14px', borderRadius: '8px', fontSize: '0.82rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span>Não foi possível carregar os dados: {loadError}</span>
          <button type="button" className="btn btn-secondary" style={{ padding: '4px 10px', fontSize: '0.75rem' }} onClick={() => { setLoadError(null); reloadCrmData(); }}>
            Tentar de novo
          </button>
        </div>
      )}

      {/* Sub-Screen Header */}
      <div
        className="glass-panel"
        style={{
          padding: '18px 24px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h2 style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--white)', margin: 0 }}>
              {subTabTitles[currentTab]?.title || 'CRM'}
            </h2>
            <span className="badge badge-cyan" style={{ fontSize: '0.68rem', fontWeight: 700 }}>
              {subTabTitles[currentTab]?.tag || 'CRM'}
            </span>
          </div>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', margin: '4px 0 0 0' }}>
            {subTabTitles[currentTab]?.desc || ''}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            onClick={reloadCrmData}
            className="btn btn-secondary"
            style={{ padding: '6px 12px', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            <RefreshCw size={13} />
            Atualizar Dados
          </button>
        </div>
      </div>

      {/* ======================================================== */}
      {/* SUB-TAB 1: BASE DE LEADS & RFM */}
      {/* ======================================================== */}
      {currentTab === 'leads' && (
        <CrmLeadsTab leadsData={leadsData} simulator={simulator} profile={profile} userRole={userRole} isAttendant={isAttendant} onOpenChat={onOpenChat} />
      )}

      {/* ======================================================== */}
      {/* SUB-TAB 2: PRODUTOS & CATÁLOGO */}
      {/* ======================================================== */}
      {currentTab === 'products' && <CrmProductsTab products={productsData.products} />}

      {/* ======================================================== */}
      {/* SUB-TAB 3: GESTÃO DE VENDAS & PEDIDOS */}
      {/* ======================================================== */}
      {currentTab === 'sales' && <CrmSalesTab sales={salesData} />}

      {/* ======================================================== */}
      {/* SUB-TAB 4: RECUPERAÇÃO DE VENDAS */}
      {/* ======================================================== */}
      {currentTab === 'recovery' && <CrmRecoveryTab recovery={recoveryData} onOpenChat={onOpenChat} />}

      {/* ======================================================== */}
      {/* SUB-TAB 5: AUTOMAÇÕES & RÉGUAS DE DISPARO */}
      {/* ======================================================== */}
      {/* ======================================================== */}
      {/* SUB-TAB 5: AUTOMAÇÕES & RÉGUAS DE DISPARO */}
      {/* ======================================================== */}
      {currentTab === 'automations' && <CrmAutomationsTab automations={automationsData} clientName={clientName} isAttendant={isAttendant} />}

      {/* ======================================================== */}
      {/* SUB-TAB 5B: EVENTOS E GATILHOS (NEGÓCIOS LOCAIS & CAPI) */}
      {/* ======================================================== */}
      {currentTab === 'conversionRules' && (
        <ConversionRulesView clientId={clientId} userRole={userRole} />
      )}

      {/* ======================================================== */}
      {/* SUB-TAB 6: INBOX WHATSAPP (DIRETO, ZERO CLIQUES) */}
      {/* ======================================================== */}
      {currentTab === 'chat' && (
        <ClientWhatsApp
          subTab="chat"
          clientId={clientId}
          onNavigateToCrmLead={(leadId, targetSub) => onChangeSubTab?.(targetSub as any)}
        />
      )}

      {/* ======================================================== */}
      {/* SUB-TAB 7: MENSAGENS EM MASSA (BROADCASTS) */}
      {/* ======================================================== */}
      {currentTab === 'broadcasts' && <CrmBroadcasts clientId={clientId} />}

      {/* ======================================================== */}
      {/* SUB-TAB 8: IMPORTADOR CSV INTELIGENTE */}
      {/* ======================================================== */}
      {currentTab === 'import' && <CrmImportTab isAttendant={isAttendant} csvImport={importData} onChangeSubTab={onChangeSubTab} />}

      {/* ======================================================== */}
      {/* SUB-TAB 9: ASSINATURAS & RECORRÊNCIA */}
      {/* ======================================================== */}
      {currentTab === 'subscriptions' && <CrmSubscriptionsTab subscriptions={subscriptionsData} onOpenChat={onOpenChat} />}

      {/* ======================================================== */}
      {/* SUB-TAB 10: NOTIFICAÇÕES & PENDÊNCIAS */}
      {/* ======================================================== */}
      {currentTab === 'notifications' && <CrmNotificationsTab notifications={notificationsData} />}

      {/* ======================================================== */}
      {/* SUB-TAB 11: CONFIGURAÇÕES DO CRM */}
      {/* ======================================================== */}
      {currentTab === 'settings' && <CrmSettingsTab clientId={clientId} isAttendant={isAttendant} settings={settingsData} />}

      {/* Drawer: Ficha 360° do Lead (Identity Graph) */}
      {profile.selectedLead && (
        <LeadProfileDrawer
          profile={profile}
          userRole={userRole}
          currentTab={currentTab}
          onOpenChat={onOpenChat}
          setEditingLead={setEditingLead}
          setIsLeadModalOpen={setIsLeadModalOpen}
          handleRunSimulation={handleRunSimulation}
        />
      )}

      {/* Shared Modals */}
      <LeadFormModal
        isOpen={isLeadModalOpen}
        onClose={() => setIsLeadModalOpen(false)}
        onSave={handleSaveLead}
        lead={editingLead}
        clientId={clientId}
      />

      <SaleModal
        isOpen={salesData.isSaleModalOpen}
        onClose={() => salesData.setIsSaleModalOpen(false)}
        onSave={salesData.handleSaveSale}
        clientId={clientId}
      />
    </div>
  );
}
