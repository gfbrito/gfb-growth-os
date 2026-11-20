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
import { CrmAutomationsTab } from './crm/CrmAutomationsTab';
import { useAutomations } from './crm/useAutomations';
import { useCsvImport } from './crm/useCsvImport';
import { useCrmNotifications } from './crm/useCrmNotifications';
import { useCrmSettings } from './crm/useCrmSettings';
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

  const automationsData = useAutomations(scope, reloadCrmData);
  const subscriptionsData = useCrmSubscriptions(scope);
  const notificationsData = useCrmNotifications(scope);
  const settingsData = useCrmSettings(scope, isAttendant);
  const importData = useCsvImport(clientId, reloadCrmData);

  // -------------------------------------------------------------
  // STATE: LEADS
  // -------------------------------------------------------------
  const [leads, setLeads] = useState<Lead[]>([]);
  const [searchLead, setSearchLead] = useState('');
  const [filterTemp, setFilterTemp] = useState<string>('ALL');
  const [filterStage, setFilterStage] = useState<string>('ALL');
  const [filterOrigin, setFilterOrigin] = useState<string>('ALL');
  const [leadPage, setLeadPage] = useState(1);
  const leadsPerPage = 25;
  const [leadsTotal, setLeadsTotal] = useState(0);
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [leadProfileData, setLeadProfileData] = useState<any>(null);
  const [isProfileLoading, setIsProfileLoading] = useState<boolean>(false);

  const [isLeadModalOpen, setIsLeadModalOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);

  // -------------------------------------------------------------
  // STATE: SIMULADOR WEBHOOK
  // -------------------------------------------------------------
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simulationStatus, setSimulationStatus] = useState<string | null>(null);

  // -------------------------------------------------------------
  // STATE: PRODUCTS
  // -------------------------------------------------------------
  const [products, setProducts] = useState<any[]>([]);

  // -------------------------------------------------------------
  // STATE: SALES
  // -------------------------------------------------------------
  const [salesList, setSalesList] = useState<SaleOrder[]>([]);
  const [salesMetrics, setSalesMetrics] = useState<{ totalRevenue: number; totalCount: number; averageTicket: number; approvalRatePct: number | null; ordersInPeriod?: number }>({ totalRevenue: 0, totalCount: 0, averageTicket: 0, approvalRatePct: null });
  const [salePeriod, setSalePeriod] = useState<string>('ALL');
  const [saleStatusFilter, setSaleStatusFilter] = useState<string>('ALL');
  const [isSaleModalOpen, setIsSaleModalOpen] = useState(false);

  // -------------------------------------------------------------
  // STATE: RECOVERY
  // -------------------------------------------------------------
  const [recoveryItems, setRecoveryItems] = useState<any[]>([]);
  const [recoveryFilter, setRecoveryFilter] = useState<'ALL' | 'ABANDONED_CART' | 'PAYMENT_REFUSED' | 'PENDING_PIX_BOLETO' | 'REFUND'>('ALL');

  // -------------------------------------------------------------
  // LOAD DATA
  // -------------------------------------------------------------
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchLead.trim()), 300);
    return () => clearTimeout(t);
  }, [searchLead]);

  useEffect(() => {
    // A sub-aba de massa monta a audiência no servidor (CrmBroadcasts); aqui só a base de leads
    if (!clientId || currentTab !== 'leads') return;
    const ctrl = new AbortController();
    const params = new URLSearchParams({ clientId });
    if (filterTemp !== 'ALL') params.set('temperature', filterTemp);
    if (filterStage !== 'ALL') params.set('stage', filterStage);
    if (filterOrigin !== 'ALL') params.set('origin', filterOrigin);
    if (debouncedSearch) params.set('search', debouncedSearch);
    params.set('limit', String(leadsPerPage));
    params.set('offset', String((leadPage - 1) * leadsPerPage));
    setLoadError(null);
    getJson(`/api/crm/leads?${params.toString()}`, ctrl.signal)
      .then((data) => {
        setLeads(data.leads || []);
        setLeadsTotal(Number(data.total) || 0);
      })
      .catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, filterTemp, filterStage, filterOrigin, debouncedSearch, leadPage, reloadKey]);

  useEffect(() => {
    if (!clientId || currentTab !== 'sales') return;
    const ctrl = new AbortController();
    setLoadError(null);
    getJson(`/api/crm/sales?clientId=${enc}&status=${saleStatusFilter}&period=${salePeriod}`, ctrl.signal)
      .then((data) => {
        setSalesList(data.sales || []);
        if (data.metrics) setSalesMetrics(data.metrics);
      })
      .catch(onLoadError);
    return () => ctrl.abort();
  }, [clientId, currentTab, salePeriod, saleStatusFilter, reloadKey]);

  useEffect(() => {
    if (!clientId) return;
    const ctrl = new AbortController();
    const sig = ctrl.signal;
    setLoadError(null);
    if (currentTab === 'products') getJson(`/api/crm/products?clientId=${enc}`, sig).then((d) => setProducts(d.products || [])).catch(onLoadError);
    if (currentTab === 'recovery') getJson(`/api/crm/recovery?clientId=${enc}`, sig).then((d) => setRecoveryItems(d.recoveryItems || [])).catch(onLoadError);
    return () => ctrl.abort();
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

  // -------------------------------------------------------------
  // HANDLERS: LEADS & FICHA 360°
  // -------------------------------------------------------------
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

  const handleSaveLead = async (leadData: Partial<Lead>) => {
    if (editingLead) {
      const res = await fetch(`/api/crm/leads/${editingLead.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(leadData),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Erro ao atualizar lead');
      }
    } else {
      const res = await fetch(`/api/crm/leads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(leadData),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Erro ao cadastrar lead');
      }
    }
    reloadCrmData();
  };

  const handleDeleteLead = async (id: string) => {
    const lead = leads.find((l) => l.id === id);
    const label = lead ? `${lead.name} (${lead.email || lead.phone})` : 'este lead';
    if (!(await confirmDialog({ title: `Excluir ${label}?`, message: 'Isso apaga o contato, conversas, recuperação e anonimiza os pedidos dele. Não dá para desfazer.', confirmLabel: 'Excluir lead', tone: 'danger' }))) return;
    try {
      const res = await fetch(`/api/crm/leads/${id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Não foi possível excluir o lead.');
      if (selectedLead?.id === id) handleCloseLeadProfile();
      reloadCrmData();
    } catch (err: any) {
      toast.error(err.message || 'Não foi possível excluir o lead.');
    }
  };

  /** Export dos dados do titular (LGPD), só para a agência. */
  const handleExportSubject = async (id: string) => {
    try {
      const res = await fetch(`/api/crm/leads/${id}/export`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Não foi possível exportar os dados.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `titular_${id}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  /** Exporta todos os leads do filtro atual (busca as páginas no servidor). Célula com fórmula vira texto. */
  const handleExportLeadsCsv = async () => {
    const cell = (v: unknown) => {
      let t = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
      return `"${t.replace(/"/g, '""')}"`;
    };
    try {
      const all: Lead[] = [];
      const params = new URLSearchParams({ clientId, limit: '200' });
      if (filterTemp !== 'ALL') params.set('temperature', filterTemp);
      if (filterStage !== 'ALL') params.set('stage', filterStage);
      if (filterOrigin !== 'ALL') params.set('origin', filterOrigin);
      if (debouncedSearch) params.set('search', debouncedSearch);
      for (let offset = 0; offset < 50000; offset += 200) {
        params.set('offset', String(offset));
        const d = await getJson(`/api/crm/leads?${params.toString()}`);
        all.push(...(d.leads || []));
        if (!d.leads || d.leads.length < 200) break;
      }
      const headers = ['ID', 'Nome', 'Email', 'Telefone', 'CPF', 'Nascimento', 'Temperatura', 'Estágio', 'Pontos de engajamento', 'Gasto Total (R$)', 'Origem', 'Tags'];
      const rows = all.map((l) => [
        l.id,
        l.name,
        l.email,
        l.phone,
        l.cpf || '',
        l.birthDate || '',
        l.temperature,
        l.stage,
        l.rfmPoints,
        (Number(l.totalSpentCents) / 100).toFixed(2),
        l.origin || 'MANUAL',
        (l.tags || []).join(', '),
      ].map(cell).join(','));
      const blob = new Blob(['\ufeff' + [headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `leads_export_${clientId}_${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error(err.message || 'Não foi possível exportar os leads.');
    }
  };


  // -------------------------------------------------------------
  // HANDLERS: VENDAS
  // -------------------------------------------------------------
  const handleSaveSale = async (saleData: any) => {
    const res = await fetch('/api/crm/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(saleData),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Erro ao registrar venda');
    }
    reloadCrmData();
  };

  // -------------------------------------------------------------
  // HANDLERS: RECOVERY
  // -------------------------------------------------------------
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

  // -------------------------------------------------------------
  // HANDLERS: WEBHOOK SIMULATOR
  // -------------------------------------------------------------
  const handleRunSimulation = (eventType: 'PURCHASE' | 'CART_ABANDON') => {
    if (!clientId) return;
    setIsSimulating(true);
    setSimulationStatus('Gravando venda de teste...');
    fetch(`/api/webhooks/simulate?clientId=${encodeURIComponent(clientId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: eventType === 'PURCHASE' ? 'PURCHASE' : 'CART_ABANDONED',
        customerEmail: selectedLead?.email || 'teste@exemplo.com',
        customerPhone: selectedLead?.phone || '',
        customerName: selectedLead?.name || 'Contato de teste',
        productName: 'Produto de teste',
        amountCents: 100,
      }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha na simulação');
        setSimulationStatus(
          eventType === 'PURCHASE'
            ? '✅ Venda de teste gravada (status TESTE: fora da receita e da Meta).'
            : '✅ Carrinho abandonado de teste gravado na recuperação.'
        );
        reloadCrmData();
        if (selectedLead) handleOpenLeadProfile(selectedLead);
      })
      .catch((err) => {
        setSimulationStatus(`❌ Falha na simulação: ${err.message}`);
      })
      .finally(() => {
        setTimeout(() => {
          setIsSimulating(false);
          setSimulationStatus(null);
        }, 5000);
      });
  };

  // -------------------------------------------------------------
  // COMPUTED: LEADS FILTERING & PAGINATION
  // -------------------------------------------------------------
  // Filtros, busca e paginação no servidor (DB-2, PERF-3)
  const filteredLeads = leads;
  const totalPages = Math.ceil(leadsTotal / leadsPerPage) || 1;
  const paginatedLeads = leads;

  const filteredRecovery = recoveryItems.filter((i) => {
    if (recoveryFilter === 'ALL') return true;
    return i.type === recoveryFilter;
  });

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
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Real-Time Webhook Simulator Banner (Apenas MASTER_AGENCY) */}
          {userRole === 'MASTER_AGENCY' && (
            <>
              <div
                className="glass-panel"
                style={{
                  padding: '14px 20px',
                  background: 'linear-gradient(90deg, rgba(6, 182, 212, 0.08) 0%, rgba(16, 185, 129, 0.08) 100%)',
                  border: '1px solid rgba(6, 182, 212, 0.3)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '8px',
                      background: 'rgba(6, 182, 212, 0.2)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--accent-cyan)',
                    }}
                  >
                    <Zap size={20} />
                  </div>
                  <div>
                    <div style={{ fontSize: '0.85rem', fontWeight: 800, color: 'var(--white)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      Simulador de Webhooks & Cruzamento de Leads em Tempo Real
                      <span className="badge badge-cyan" style={{ fontSize: '0.62rem' }}>Identity Graph Ativo</span>
                    </div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>
                      Teste em 1 clique: a venda simulada entra como TESTE (não soma em receita nem no LTV e não vai para a Meta).
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    onClick={() => handleRunSimulation('PURCHASE')}
                    disabled={isSimulating}
                    className="btn btn-primary"
                    style={{ fontSize: '0.75rem', padding: '6px 14px' }}
                  >
                    ⚡ Simular Compra Aprovada
                  </button>
                  <button
                    onClick={() => handleRunSimulation('CART_ABANDON')}
                    disabled={isSimulating}
                    className="btn btn-secondary"
                    style={{ fontSize: '0.75rem', padding: '6px 14px' }}
                  >
                    🛒 Simular Carrinho Abandonado
                  </button>
                </div>
              </div>

              {simulationStatus && (
                <div
                  style={{
                    background: 'rgba(6, 182, 212, 0.1)',
                    border: '1px solid rgba(6, 182, 212, 0.3)',
                    color: 'var(--white)',
                    padding: '8px 14px',
                    borderRadius: '8px',
                    fontSize: '0.78rem',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <Activity size={14} color="var(--accent-cyan)" />
                  {simulationStatus}
                </div>
              )}
            </>
          )}

          {/* Action & Filter Bar */}
          <div className="glass-panel" style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              {/* Search */}
              <div style={{ position: 'relative', flex: 1, minWidth: '240px', maxWidth: '420px' }}>
                <Search size={15} style={{ position: 'absolute', left: '12px', top: '11px', color: 'var(--text-dim)' }} />
                <input
                  type="text"
                  placeholder="Buscar por nome, e-mail, telefone ou CPF..."
                  value={searchLead}
                  onChange={(e) => {
                    setSearchLead(e.target.value);
                    setLeadPage(1);
                  }}
                  style={{
                    width: '100%',
                    background: 'rgba(255, 255, 255, 0.04)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 12px 8px 36px',
                    color: 'var(--white)',
                    fontSize: '0.82rem',
                  }}
                />
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', gap: '8px' }}>
                {!isAttendant && (
                <button
                  onClick={handleExportLeadsCsv}
                  className="btn btn-secondary"
                  style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', padding: '7px 14px' }}
                >
                  <Download size={14} /> Exportar CSV ({leadsTotal})
                </button>
                )}
                <button
                  onClick={() => {
                    setEditingLead(null);
                    setIsLeadModalOpen(true);
                  }}
                  className="btn btn-primary"
                  style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', padding: '7px 16px' }}
                >
                  <Plus size={15} /> Novo Lead
                </button>
              </div>
            </div>

            {/* Filter Pills */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', paddingTop: '6px', borderTop: '1px solid rgba(255,255,255,0.04)' }}>
              {/* Temperatura */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Temperatura:</span>
                {['ALL', 'HOT', 'WARM', 'COLD'].map((temp) => (
                  <button
                    key={temp}
                    onClick={() => {
                      setFilterTemp(temp);
                      setLeadPage(1);
                    }}
                    style={{
                      background: filterTemp === temp ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                      border: filterTemp === temp ? '1px solid var(--border-highlight)' : '1px solid transparent',
                      color: filterTemp === temp ? 'var(--white)' : 'var(--text-dim)',
                      borderRadius: '6px',
                      padding: '3px 8px',
                      fontSize: '0.72rem',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    {temp === 'ALL' && 'Todos'}
                    {temp === 'HOT' && '🔥 Quentes'}
                    {temp === 'WARM' && '⚡ Mornos'}
                    {temp === 'COLD' && '❄️ Frios'}
                  </button>
                ))}
              </div>

              {/* Estágio */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Estágio:</span>
                {['ALL', 'LEAD', 'BUYER', 'VIP'].map((stg) => (
                  <button
                    key={stg}
                    onClick={() => {
                      setFilterStage(stg);
                      setLeadPage(1);
                    }}
                    style={{
                      background: filterStage === stg ? 'rgba(6, 182, 212, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                      border: filterStage === stg ? '1px solid var(--accent-cyan)' : '1px solid transparent',
                      color: filterStage === stg ? 'var(--accent-cyan)' : 'var(--text-dim)',
                      borderRadius: '6px',
                      padding: '3px 8px',
                      fontSize: '0.72rem',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    {stg === 'ALL' && 'Todos'}
                    {stg === 'LEAD' && 'Lead'}
                    {stg === 'BUYER' && 'Comprador'}
                    {stg === 'VIP' && 'VIP'}
                  </button>
                ))}
              </div>

              {/* Origem */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Origem:</span>
                {['ALL', 'ADS', 'ORGANIC', 'INDICATION', 'MANUAL'].map((orig) => (
                  <button
                    key={orig}
                    onClick={() => {
                      setFilterOrigin(orig);
                      setLeadPage(1);
                    }}
                    style={{
                      background: filterOrigin === orig ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                      border: filterOrigin === orig ? '1px solid var(--accent-green)' : '1px solid transparent',
                      color: filterOrigin === orig ? 'var(--accent-green)' : 'var(--text-dim)',
                      borderRadius: '6px',
                      padding: '3px 8px',
                      fontSize: '0.72rem',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    {orig === 'ALL' && 'Todas'}
                    {orig === 'ADS' && 'Anúncios'}
                    {orig === 'ORGANIC' && 'Orgânico'}
                    {orig === 'INDICATION' && 'Indicação'}
                    {orig === 'MANUAL' && 'Manual'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Leads Table */}
          <div className="glass-panel" style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
<caption className="sr-only">Base de leads</caption>
              <thead>
                <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', fontSize: '0.75rem' }}>
                  <th scope="col" style={{ padding: '12px 16px' }}>CLIENTE</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>WHATSAPP</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>TEMPERATURA</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>ESTÁGIO</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>ORIGEM</th>
                  <th scope="col" style={{ padding: '12px 16px' }} title="Soma de pontos por evento (compra, cadastro). Não é um score RFM calculado.">PONTOS DE ENGAJAMENTO</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>TOTAL GASTO</th>
                  <th scope="col" style={{ padding: '12px 16px', textAlign: 'right' }}>AÇÕES</th>
                </tr>
              </thead>
              <tbody>
                {paginatedLeads.map((lead) => (
                  <tr tabIndex={0} onKeyDown={activateOnKey}
                    key={lead.id}
                    onClick={() => handleOpenLeadProfile(lead)}
                    style={{
                      borderBottom: '1px solid rgba(255, 255, 255, 0.04)',
                      cursor: 'pointer',
                      transition: 'background 0.15s',
                    }}
                  >
                    <td style={{ padding: '14px 16px' }}>
                      <div style={{ fontWeight: 700, color: 'var(--white)' }}>{lead.name}</div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{lead.email}</div>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      {lead.phone ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenChat?.({
                              leadId: lead.id,
                              name: lead.name,
                              phone: lead.phone,
                              returnTo: { crmSubTab: 'leads', leadId: lead.id },
                            });
                          }}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            color: 'var(--accent-cyan)',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            fontSize: '0.82rem',
                          }}
                        >
                          <MessageCircle size={13} />
                          {lead.phone}
                        </button>
                      ) : (
                        <span
                          title="Lead sem WhatsApp cadastrado"
                          style={{ color: 'var(--text-dim)', opacity: 0.6, display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', cursor: 'not-allowed' }}
                        >
                          <MessageCircle size={13} /> Sem telefone
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      {lead.temperature === 'HOT' && <span className="badge badge-rose">🔥 Quente</span>}
                      {lead.temperature === 'WARM' && <span className="badge badge-amber">⚡ Morno</span>}
                      {lead.temperature === 'COLD' && <span className="badge badge-cyan">❄️ Frio</span>}
                      {lead.temperature === 'INACTIVE' && <span className="badge" style={{ background: 'rgba(255,255,255,0.06)' }}>Inativo</span>}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span className="badge badge-green">{lead.stage}</span>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span className="badge badge-purple" style={{ fontSize: '0.7rem' }}>
                        {lead.origin || 'MANUAL'}
                      </span>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span style={{ fontWeight: 800, color: 'var(--accent-green)' }}>{lead.rfmPoints} pts</span>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span style={{ fontWeight: 700, color: 'var(--white)' }}>
                        R$ {Number(Number(lead.totalSpentCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                      </span>
                    </td>
                    <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingLead(lead);
                            setIsLeadModalOpen(true);
                          }}
                          className="btn btn-secondary"
                          style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                          title="Editar Lead"
                        >
                          <Edit3 size={13} />
                        </button>
                        {!isAttendant && <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteLead(lead.id);
                          }}
                          className="btn btn-secondary"
                          style={{ padding: '4px 8px', fontSize: '0.72rem', color: '#f87171' }}
                          title="Remover Lead"
                        >
                          <Trash2 size={13} />
                        </button>}
                      </div>
                    </td>
                  </tr>
                ))}
                {paginatedLeads.length === 0 && (
                  <tr>
                    <td colSpan={8} style={{ padding: '36px', textAlign: 'center', color: 'var(--text-dim)' }}>
                      Nenhum lead encontrado com os filtros selecionados.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

            {/* Pagination Controls */}
            {totalPages > 1 && (
              <div
                style={{
                  padding: '12px 18px',
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: '0.8rem',
                  color: 'var(--text-dim)',
                }}
              >
                <span>
                  Mostrando {(leadPage - 1) * leadsPerPage + 1} a {Math.min(leadPage * leadsPerPage, leadsTotal)} de {leadsTotal} leads
                </span>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <button
                    disabled={leadPage <= 1}
                    onClick={() => setLeadPage((p) => Math.max(1, p - 1))}
                    className="btn btn-secondary"
                    style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                  >
                    <ChevronLeft size={14} /> Anterior
                  </button>
                  <span style={{ padding: '0 8px', color: 'var(--white)', fontWeight: 600 }}>
                    {leadPage} / {totalPages}
                  </span>
                  <button
                    disabled={leadPage >= totalPages}
                    onClick={() => setLeadPage((p) => Math.min(totalPages, p + 1))}
                    className="btn btn-secondary"
                    style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                  >
                    Próxima <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* SUB-TAB 2: PRODUTOS & CATÁLOGO */}
      {/* ======================================================== */}
      {currentTab === 'products' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '16px' }}>
            {products.map((prod) => (
              <div key={prod.id} className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <span className="badge badge-purple" style={{ marginBottom: '6px' }}>{prod.type}</span>
                    <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--white)' }}>{prod.name}</h3>
                  </div>
                  <span className={prod.status === 'ACTIVE' ? 'badge badge-green' : 'badge badge-amber'}>
                    {prod.status === 'ACTIVE' ? 'Ativo' : 'Inativo'}
                  </span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(255,255,255,0.02)', padding: '10px 14px', borderRadius: '8px' }}>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Preço Final</div>
                    <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-green)' }}>
                      R$ {prod.price.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Vendas Registradas</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--white)' }}>{prod.salesCount} un</div>
                  </div>
                </div>

                {prod.externalPlatform && (
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    Plataforma Checkout: <span className="badge badge-cyan">{prod.externalPlatform}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* SUB-TAB 3: GESTÃO DE VENDAS & PEDIDOS */}
      {/* ======================================================== */}
      {currentTab === 'sales' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Sales KPIs */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
            <div className="glass-panel" style={{ padding: '18px' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Faturamento Aprovado</div>
              <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--accent-green)' }}>
                R$ {salesMetrics.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                {salesMetrics.totalCount} pedidos aprovados
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '18px' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Ticket Médio</div>
              <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                R$ {salesMetrics.averageTicket.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                Média por compra
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '18px' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Pedidos no período</div>
              <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--white)' }}>
                {(salesMetrics as any).ordersInPeriod ?? salesList.length}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                Aprovados, pendentes, reembolsados e cancelados
              </div>
            </div>

            <div className="glass-panel" style={{ padding: '18px' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: '4px' }}>Taxa de Aprovação</div>
              <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--accent-amber)' }}>
                {salesMetrics.approvalRatePct === null ? '—' : `${salesMetrics.approvalRatePct}%`}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                Pedidos aprovados ÷ pedidos criados no período (não muda com o filtro de status)
              </div>
            </div>
          </div>

          {/* Filters & Action Bar */}
          <div className="glass-panel" style={{ padding: '14px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              {/* Period */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Período:</span>
                {[
                  { id: 'ALL', label: 'Todos' },
                  { id: 'TODAY', label: 'Hoje' },
                  { id: '7D', label: '7 Dias' },
                  { id: '30D', label: '30 Dias' },
                  { id: 'THIS_MONTH', label: 'Este Mês' },
                ].map((p) => (
                  <button
                    key={p.id}
                    onClick={() => setSalePeriod(p.id)}
                    style={{
                      background: salePeriod === p.id ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                      border: salePeriod === p.id ? '1px solid var(--border-highlight)' : '1px solid transparent',
                      color: salePeriod === p.id ? 'var(--white)' : 'var(--text-dim)',
                      borderRadius: '6px',
                      padding: '4px 10px',
                      fontSize: '0.72rem',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {/* Status */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Status:</span>
                {[
                  { id: 'ALL', label: 'Todos' },
                  { id: 'CONFIRMED', label: 'Aprovados' },
                  { id: 'PENDING', label: 'Pendentes' },
                  { id: 'REFUNDED', label: 'Reembolsados' },
                ].map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setSaleStatusFilter(s.id)}
                    style={{
                      background: saleStatusFilter === s.id ? 'rgba(6, 182, 212, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                      border: saleStatusFilter === s.id ? '1px solid var(--accent-cyan)' : '1px solid transparent',
                      color: saleStatusFilter === s.id ? 'var(--accent-cyan)' : 'var(--text-dim)',
                      borderRadius: '6px',
                      padding: '4px 10px',
                      fontSize: '0.72rem',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              onClick={() => setIsSaleModalOpen(true)}
              className="btn btn-primary"
              style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', padding: '7px 16px' }}
            >
              <Plus size={15} /> Nova Venda Manual / Balcão
            </button>
          </div>

          {/* Sales Table */}
          <div className="glass-panel" style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
<caption className="sr-only">Vendas</caption>
              <thead>
                <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', fontSize: '0.75rem' }}>
                  <th scope="col" style={{ padding: '12px 16px' }}>DATA</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>CLIENTE</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>PRODUTO</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>VALOR</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>PLATAFORMA</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>ATRIBUIÇÃO</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>STATUS</th>
                </tr>
              </thead>
              <tbody>
                {salesList.map((order) => (
                  <tr key={order.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.04)' }}>
                    <td style={{ padding: '14px 16px', fontSize: '0.78rem', color: 'var(--text-dim)' }}>
                      {new Date(order.createdAt).toLocaleDateString('pt-BR')} {new Date(order.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <div style={{ fontWeight: 700, color: 'var(--white)' }}>{order.leadName}</div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{order.leadEmail}</div>
                    </td>
                    <td style={{ padding: '14px 16px', fontWeight: 600 }}>{order.productName}</td>
                    <td style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--accent-green)' }}>
                      R$ {Number(Number(order.grossAmountCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span className="badge badge-purple">{order.platform}</span>
                    </td>
                    <td style={{ padding: '14px 16px', fontSize: '0.75rem' }}>
                      {order.isAttributedToAds ? (
                        <span className="badge badge-cyan">Meta CAPI ({order.adCampaignName || 'Ads'})</span>
                      ) : (
                        <span style={{ color: 'var(--text-dim)' }}>Orgânico / Balcão</span>
                      )}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      {order.status === 'CONFIRMED' && <span className="badge badge-green">🟢 Aprovada</span>}
                      {order.status === 'PENDING' && <span className="badge badge-amber">🟡 Pendente</span>}
                      {order.status === 'REFUNDED' && <span className="badge badge-rose">🔴 Reembolsada</span>}
                      {order.status === 'CHARGEBACK' && <span className="badge badge-rose">⚠️ Chargeback</span>}
                    </td>
                  </tr>
                ))}
                {salesList.length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ padding: '36px', textAlign: 'center', color: 'var(--text-dim)' }}>
                      Nenhuma venda registrada com os filtros selecionados.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* SUB-TAB 4: RECUPERAÇÃO DE VENDAS */}
      {/* ======================================================== */}
      {currentTab === 'recovery' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div style={{ display: 'flex', gap: '8px' }}>
              {[
                { id: 'ALL', label: 'Todos' },
                { id: 'ABANDONED_CART', label: '🛒 Carrinhos' },
                { id: 'PENDING_PIX_BOLETO', label: '⚡ PIX Pendente' },
                { id: 'PAYMENT_REFUSED', label: '💳 Recusados' },
                { id: 'REFUND', label: '🔄 Reembolsos' },
              ].map((f) => (
                <button
                  key={f.id}
                  onClick={() => setRecoveryFilter(f.id as any)}
                  className={recoveryFilter === f.id ? 'btn btn-primary' : 'btn btn-secondary'}
                  style={{ padding: '6px 12px', fontSize: '0.75rem' }}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div style={{ fontSize: '0.82rem', color: 'var(--text-dim)' }}>
              Total recuperável:{' '}
              <strong style={{ color: 'var(--accent-green)' }}>
                R$ {(recoveryItems.reduce((acc, c) => acc + Number(c.amountCents), 0) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
              </strong>
            </div>
          </div>

          <div className="glass-panel" style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
<caption className="sr-only">Recuperação de vendas</caption>
              <thead>
                <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-dim)', fontSize: '0.75rem' }}>
                  <th scope="col" style={{ padding: '12px 16px' }}>CLIENTE</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>PRODUTO</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>VALOR</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>TIPO</th>
                  <th scope="col" style={{ padding: '12px 16px' }}>STATUS</th>
                  <th scope="col" style={{ padding: '12px 16px', textAlign: 'right' }}>ABORDAGEM</th>
                </tr>
              </thead>
              <tbody>
                {filteredRecovery.map((item) => (
                  <tr key={item.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.04)' }}>
                    <td style={{ padding: '14px 16px' }}>
                      <div style={{ fontWeight: 700, color: 'var(--white)' }}>{item.customerName}</div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)' }}>{item.customerPhone}</div>
                    </td>
                    <td style={{ padding: '14px 16px', fontWeight: 600 }}>{item.productName}</td>
                    <td style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--accent-amber)' }}>
                      R$ {(Number(item.amountCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      {item.type === 'ABANDONED_CART' && <span className="badge badge-amber">🛒 Carrinho</span>}
                      {item.type === 'PAYMENT_REFUSED' && <span className="badge badge-rose">💳 Negado</span>}
                      {item.type === 'PENDING_PIX_BOLETO' && <span className="badge badge-cyan">⚡ PIX Pendente</span>}
                      {item.type === 'REFUND' && <span className="badge" style={{ background: 'rgba(255,255,255,0.08)' }}>🔄 Reembolso</span>}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <select
                        value={item.status}
                        onChange={(e) => handleUpdateRecovery(item.id, e.target.value)}
                        style={{
                          background: 'rgba(255, 255, 255, 0.08)',
                          color: 'var(--white)',
                          border: '1px solid var(--border-subtle)',
                          borderRadius: '6px',
                          padding: '4px 8px',
                          fontSize: '0.75rem',
                          cursor: 'pointer',
                        }}
                      >
                        <option value="PENDING">🟡 Pendente</option>
                        <option value="CONTACTED">🔵 Em Contato</option>
                        <option value="RECOVERED">🟢 Recuperado</option>
                        <option value="LOST">🔴 Perdido</option>
                      </select>
                    </td>
                    <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                      <button
                        type="button"
                        onClick={() => {
                          const firstName = item.customerName.split(' ')[0] || item.customerName;
                          const formattedValue = (Number(item.amountCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                          let text = '';
                          if (item.type === 'ABANDONED_CART') {
                            text = `Olá ${firstName}, vi que você deixou o ${item.productName} no carrinho. Posso te ajudar a concluir sua inscrição?`;
                          } else if (item.type === 'PENDING_PIX_BOLETO') {
                            text = `Olá ${firstName}, vi que seu pedido do ${item.productName} de R$ ${formattedValue} gerou um PIX/boleto pendente. Posso te enviar a chave ou tirar dúvidas?`;
                          } else if (item.type === 'PAYMENT_REFUSED') {
                            text = `Olá ${firstName}, notamos que o pagamento do ${item.productName} não foi aprovado. Gostaria de tentar outro método ou PIX parcelado?`;
                          } else {
                            text = `Olá ${firstName}, vi seu contato referente ao ${item.productName}. Como posso te ajudar hoje?`;
                          }

                          onOpenChat?.({
                            name: item.customerName,
                            phone: item.customerPhone,
                            prefillText: text,
                            returnTo: { crmSubTab: 'recovery' },
                          });
                        }}
                        disabled={!item.customerPhone}
                        title={!item.customerPhone ? 'Lead sem WhatsApp cadastrado' : undefined}
                        className="btn btn-secondary"
                        style={{
                          padding: '4px 10px',
                          fontSize: '0.72rem',
                          color: item.customerPhone ? 'var(--accent-green)' : 'var(--text-dim)',
                          borderColor: item.customerPhone ? 'rgba(16, 185, 129, 0.3)' : 'rgba(255,255,255,0.1)',
                          cursor: item.customerPhone ? 'pointer' : 'not-allowed',
                          opacity: item.customerPhone ? 1 : 0.6,
                        }}
                      >
                        <MessageCircle size={13} />
                        Abordar no chat
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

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
      {selectedLead && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            justifyContent: 'flex-end',
            zIndex: 100,
          }}
          onClick={handleCloseLeadProfile}
        >
          <DialogBehavior targetId="dlg-lead" onClose={handleCloseLeadProfile} />
          <div
            id="dlg-lead"
            role="dialog"
            aria-modal="true"
            aria-label={`Ficha do lead ${selectedLead.name}`}
            tabIndex={-1}
            style={{
              width: '540px',
              maxWidth: '95vw',
              height: '100%',
              background: '#0B101D',
              borderLeft: '1px solid var(--border-highlight)',
              padding: '24px',
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: '18px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                  <span className="badge badge-cyan" style={{ fontSize: '0.65rem' }}>
                    <ShieldCheck size={12} /> IDENTITY GRAPH UNIFICADO
                  </span>
                  <span className={`badge ${selectedLead.temperature === 'HOT' ? 'badge-rose' : selectedLead.temperature === 'WARM' ? 'badge-amber' : 'badge-cyan'}`}>
                    {selectedLead.temperature === 'HOT' ? '🔥 Quente' : selectedLead.temperature === 'WARM' ? '⚡ Morno' : '❄️ Frio'}
                  </span>
                  <span className="badge badge-purple">{selectedLead.stage}</span>
                </div>
                <h3 style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--white)' }}>{selectedLead.name}</h3>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>{selectedLead.email}</div>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setEditingLead(selectedLead);
                    setIsLeadModalOpen(true);
                  }}
                  className="btn btn-secondary"
                  style={{ padding: '6px 10px', fontSize: '0.75rem', gap: '4px' }}
                >
                  <Edit3 size={13} /> Editar
                </button>
                {userRole === 'MASTER_AGENCY' && (
                  <button
                    type="button"
                    onClick={() => handleExportSubject(selectedLead.id)}
                    className="btn btn-secondary"
                    style={{ padding: '6px 10px', fontSize: '0.75rem', gap: '4px' }}
                    title="Exportar todos os dados deste titular (LGPD)"
                  >
                    <Download size={13} /> Dados (LGPD)
                  </button>
                )}
                <button
                  onClick={handleCloseLeadProfile}
                  className="btn btn-secondary"
                  style={{ padding: '6px 10px', fontSize: '0.75rem' }}
                >
                  Fechar
                </button>
              </div>
            </div>

            {/* Lead Stats Card */}
            <div style={{ background: 'rgba(255, 255, 255, 0.03)', padding: '16px', borderRadius: '10px', border: '1px solid var(--border-subtle)', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', textAlign: 'center' }}>
              <div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Pontos de engajamento</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-green)' }}>{selectedLead.rfmPoints} pts</div>
              </div>
              <div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Total Gasto</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--white)' }}>
                  R$ {(Number(selectedLead.totalSpentCents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>Compras</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>{selectedLead.purchaseCount} un</div>
              </div>
            </div>

            {/* Additional Info: Phone, CPF, BirthDate, Address */}
            <div style={{ background: 'rgba(255, 255, 255, 0.02)', padding: '14px', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.8rem' }}>
              <div>
                <span style={{ color: 'var(--text-dim)' }}>Telefone / WhatsApp:</span>{' '}
                <strong style={{ color: 'var(--accent-cyan)' }}>{selectedLead.phone}</strong>
              </div>
              {selectedLead.cpf && (
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>CPF:</span> <span>{selectedLead.cpf}</span>
                </div>
              )}
              {selectedLead.birthDate && (
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>Data de Nascimento:</span> <span>{selectedLead.birthDate}</span>
                </div>
              )}
              {selectedLead.address?.city && (
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>Localização:</span>{' '}
                  <span>
                    {selectedLead.address.city} - {selectedLead.address.state || 'UF'}
                    {selectedLead.address.street && ` (${selectedLead.address.street}, ${selectedLead.address.number || 'S/N'})`}
                  </span>
                </div>
              )}
              {selectedLead.tags && selectedLead.tags.length > 0 && (
                <div>
                  <span style={{ color: 'var(--text-dim)' }}>Tags:</span>
                  <div style={{ display: 'flex', gap: '4px', marginTop: '4px', flexWrap: 'wrap' }}>
                    {selectedLead.tags.map((t) => (
                      <span key={t} className="badge badge-green">{t}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Bloco 1: Rastreamento de Origem */}
            <div style={{ background: 'rgba(6, 182, 212, 0.05)', border: '1px solid rgba(6, 182, 212, 0.2)', padding: '14px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.8rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 800, color: 'var(--accent-cyan)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Globe size={15} /> Rastreamento de Origem do Lead
                </span>
                <span
                  style={{
                    fontSize: '0.7rem',
                    padding: '2px 8px',
                    borderRadius: '4px',
                    fontWeight: 700,
                    background: (selectedLead as any).ctwaClid
                      ? 'rgba(34, 197, 94, 0.2)'
                      : (selectedLead as any).fbc
                      ? 'rgba(56, 189, 248, 0.2)'
                      : 'rgba(148, 163, 184, 0.2)',
                    color: (selectedLead as any).ctwaClid
                      ? '#4ade80'
                      : (selectedLead as any).fbc
                      ? '#38bdf8'
                      : '#94a3b8',
                  }}
                >
                  {(selectedLead as any).originType || ((selectedLead as any).ctwaClid ? 'CLICK_TO_WHATSAPP' : 'UNTRACKED')}
                </span>
              </div>

              {(selectedLead as any).ctwaClid && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', color: '#cbd5e1' }}>
                  <div><strong>CTWA Click ID:</strong> <code style={{ color: '#a5f3fc' }}>{(selectedLead as any).ctwaClid}</code></div>
                  {(selectedLead as any).adId && <div><strong>ID do Anúncio:</strong> {(selectedLead as any).adId}</div>}
                  {(selectedLead as any).adTitle && <div><strong>Título:</strong> {(selectedLead as any).adTitle}</div>}
                  {(selectedLead as any).adBody && <div><strong>Corpo:</strong> {(selectedLead as any).adBody}</div>}
                </div>
              )}

              {(selectedLead as any).fbc && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', color: '#cbd5e1' }}>
                  <div><strong>Meta Click ID (_fbc):</strong> <code style={{ color: '#a5f3fc' }}>{(selectedLead as any).fbc}</code></div>
                  {(selectedLead as any).fbp && <div><strong>Meta Browser ID (_fbp):</strong> {(selectedLead as any).fbp}</div>}
                  {(selectedLead as any).clickTrackingCode && <div><strong>Código de Match:</strong> {(selectedLead as any).clickTrackingCode}</div>}
                </div>
              )}

              {!(selectedLead as any).ctwaClid && !(selectedLead as any).fbc && (
                <div style={{ color: '#94a3b8', fontStyle: 'italic' }}>
                  Origem: <strong>Sem identificador</strong> (contato direto sem link rastreado).
                </div>
              )}
            </div>

            {/* Bloco 2: Eventos de Conversão CAPI */}
            <div style={{ background: 'rgba(30, 41, 59, 0.5)', border: '1px solid rgba(255, 255, 255, 0.08)', padding: '14px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.8rem' }}>
              <div style={{ fontWeight: 800, color: '#f8fafc', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Zap size={15} color="#eab308" /> Compras enviadas à Meta (API de Conversões)
              </div>
              {/* Status real de envio de cada pedido (fila capi_outbox), sem eventos fixos */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {(leadProfileData?.orders || []).length === 0 && (
                  <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>{isProfileLoading ? 'Carregando...' : 'Nenhum pedido deste contato.'}</div>
                )}
                {(leadProfileData?.orders || []).map((o: any) => (
                  <div key={o.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 10px', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '6px', gap: '8px' }}>
                    <div>
                      <strong style={{ color: '#34d399' }}>Purchase</strong>
                      <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
                        {o.productName} · {(Number(o.grossAmountCents) / 100).toLocaleString('pt-BR', { style: 'currency', currency: o.currency || 'BRL' })} · {o.status}
                      </div>
                    </div>
                    <span style={{ fontSize: '0.7rem', fontWeight: 700, color: o.capiStatus === 'SENT' ? '#4ade80' : o.capiStatus === 'PENDING' ? '#facc15' : '#f87171' }}>
                      {o.capiStatus === 'SENT' ? 'ENVIADO À META' : o.capiStatus === 'PENDING' ? 'NA FILA' : o.capiStatus === 'FAILED' ? 'FALHOU' : 'NÃO ENVIADO'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Identity Graph Timeline */}
            <div>
              <h4 style={{ fontSize: '0.85rem', fontWeight: 800, color: 'var(--accent-cyan)', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Activity size={16} /> Linha do Tempo & Atribuição de Conversão
              </h4>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {leadProfileData?.timeline?.length > 0 ? (
                  leadProfileData.timeline.map((event: any) => (
                    <div
                      key={event.id}
                      style={{
                        background: 'rgba(255, 255, 255, 0.03)',
                        borderLeft: '3px solid var(--accent-cyan)',
                        borderRadius: '0 8px 8px 0',
                        padding: '10px 14px',
                        fontSize: '0.78rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '4px' }}>
                        <span style={{ fontWeight: 700, color: 'var(--white)' }}>{event.title}</span>
                        <span className="badge badge-cyan" style={{ fontSize: '0.62rem' }}>{event.type}</span>
                      </div>
                      <div style={{ color: 'var(--text-muted)' }}>{event.description}</div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-dim)', marginTop: '6px' }}>
                        {new Date(event.timestamp).toLocaleString('pt-BR')}
                      </div>
                    </div>
                  ))
                ) : (
                  <div style={{ background: 'rgba(255,255,255,0.02)', padding: '16px', borderRadius: '8px', textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.78rem' }}>
                    {isProfileLoading ? 'Carregando eventos do Identity Graph...' : 'Sem eventos registrados ainda para este contato.'}
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Actions */}
            <div style={{ marginTop: 'auto', paddingTop: '14px', borderTop: '1px solid var(--border-subtle)', display: 'flex', gap: '8px' }}>
              <button
                type="button"
                disabled={!selectedLead.phone}
                title={!selectedLead.phone ? 'Lead sem WhatsApp cadastrado' : undefined}
                onClick={() => {
                  if (!selectedLead.phone) return;
                  onOpenChat?.({
                    leadId: selectedLead.id,
                    name: selectedLead.name,
                    phone: selectedLead.phone,
                    returnTo: { crmSubTab: currentTab, leadId: selectedLead.id },
                  });
                }}
                className="btn btn-primary"
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  opacity: !selectedLead.phone ? 0.5 : 1,
                  cursor: !selectedLead.phone ? 'not-allowed' : 'pointer',
                }}
              >
                <MessageCircle size={15} /> Conversar no chat
              </button>

              <button
                onClick={() => handleRunSimulation('PURCHASE')}
                className="btn btn-secondary"
                title="Simular nova compra deste lead"
                style={{ fontSize: '0.75rem', padding: '0 12px' }}
              >
                ⚡ Testar Compra
              </button>
            </div>
          </div>
        </div>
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
        isOpen={isSaleModalOpen}
        onClose={() => setIsSaleModalOpen(false)}
        onSave={handleSaveSale}
        clientId={clientId}
      />
    </div>
  );
}
