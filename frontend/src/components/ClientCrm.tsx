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
  const { selectedLead, handleOpenLeadProfile, handleCloseLeadProfile } = profile;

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

  const [isLeadModalOpen, setIsLeadModalOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);

  // -------------------------------------------------------------
  // STATE: SIMULADOR WEBHOOK
  // -------------------------------------------------------------
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simulationStatus, setSimulationStatus] = useState<string | null>(null);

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

  // -------------------------------------------------------------
  // HANDLERS: LEADS & FICHA 360°
  // -------------------------------------------------------------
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
      {selectedLead && (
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
