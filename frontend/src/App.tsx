import React, { useState, useEffect } from 'react';
import {
  TrendingUp,
  LayoutDashboard,
  ArrowLeft,
  ChevronRight,
  LogOut,
  Users,
  KeyRound,
} from 'lucide-react';
import { ClientList } from './components/ClientList';
import { UsersAdmin, ChangePasswordModal } from './components/UsersAdmin';
import { ClientRegistration } from './components/ClientRegistration';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ClientSidebar, type ClientNavTab } from './components/ClientSidebar';
import { OrganicPanel } from './components/organic/OrganicPanel';
import { ClientDashboard } from './components/ClientDashboard';
import { ClientReports } from './components/ClientReports';
import { ClientCrm } from './components/ClientCrm';
import { ClientWhatsApp } from './components/ClientWhatsApp';
import { ClientMedia } from './components/ClientMedia';
import { ClientMiniClickUp } from './components/ClientMiniClickUp';
import type { CrmSubTab, WhatsAppSubTab } from './types/crm';
import { type AuthUser, isClientUser, logout } from './auth';

type AgencyView = 'clients' | 'users' | 'new-client' | 'edit-client' | 'client-portal';

export function App({ user }: { user: AuthUser }) {
  // O perfil vem do usuário logado. Operadores da agência usam a mesma visão da agência;
  // o backend aplica as restrições de cada perfil.
  const clientUser = isClientUser(user);
  const userRole: 'MASTER_AGENCY' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT' =
    user.growthRole === 'CLIENT_OWNER' || user.growthRole === 'CLIENT_ATTENDANT' ? user.growthRole : 'MASTER_AGENCY';
  // Agência abre na carteira de clientes; usuário de cliente vai direto ao portal dele
  const [agencyView, setAgencyView] = useState<AgencyView>(clientUser ? 'client-portal' : 'clients');
  const [showChangePassword, setShowChangePassword] = useState(false);
  const canManageUsers = ['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(user.role);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [activeClient, setActiveClient] = useState<any>(null);

  // Usuário de cliente nunca sai do portal do próprio cliente
  const goToAgency = () => {
    if (!clientUser) setAgencyView('clients');
  };

  // Client Portal Tabs
  const [clientTab, setClientTab] = useState<ClientNavTab>('organic');
  const [crmSubTab, setCrmSubTab] = useState<CrmSubTab>('leads');
  const [whatsappSubTab, setWhatsappSubTab] = useState<WhatsAppSubTab>('groups');

  // Load clients on initial mount
  useEffect(() => {
    if (clientUser) {
      if (!user.clientId) return;
      fetch(`/api/clients/${user.clientId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d) setActiveClient(d.client || d);
        })
        .catch((err) => console.error('Error fetching client:', err));
      return;
    }
  }, []);

  const handleClientSaved = () => {
    fetch('/api/clients')
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => {
        const list = Array.isArray(data) ? data : (data.clients || []);
        if (list.length > 0) {
          setActiveClient(list[0]);
        }
        setAgencyView('clients');
      });
  };

  const handleOpenClientPortal = (client: any, tab: ClientNavTab = 'organic') => {
    fetch(`/api/clients/${client.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        setActiveClient(d?.client || client);
        setClientTab(tab);
        setAgencyView('client-portal');
      })
      .catch(() => {
        setActiveClient(client);
        setClientTab(tab);
        setAgencyView('client-portal');
      });
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-canvas)' }}>
      {/* Global Top Navbar (Dark GFB Theme) */}
      <header
        style={{
          borderBottom: '1px solid var(--border-subtle)',
          background: 'rgba(9, 13, 20, 0.95)',
          backdropFilter: 'blur(12px)',
          position: 'sticky',
          top: 0,
          zIndex: 50,
          padding: '10px 24px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          {/* Logo Mark */}
          <div
            onClick={goToAgency}
            style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}
          >
            <div
              style={{
                width: '32px',
                height: '32px',
                borderRadius: '8px',
                background: '#0F1626',
                border: '1px solid rgba(16, 185, 129, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 1px 3px rgba(0, 0, 0, 0.4)',
              }}
            >
              <TrendingUp size={17} color="var(--accent-green)" />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontWeight: 800, fontSize: '0.98rem', letterSpacing: '-0.02em', color: '#fff' }}>
                  GFB <span style={{ color: 'var(--accent-green)' }}>GROWTH OS</span>
                </span>
                <span className="badge" style={{ fontSize: '0.62rem', padding: '1px 5px', color: 'var(--text-dim)', background: 'rgba(255,255,255,0.04)' }}>
                  v2.4
                </span>
              </div>
              <div style={{ fontSize: '0.65rem', color: 'var(--text-dim)', letterSpacing: '0.04em', fontWeight: 500 }}>
                TRAFFIC · CAPI GATEWAY · CRM · ORGANIC
              </div>
            </div>
          </div>

          <div style={{ height: '20px', width: '1px', background: 'var(--border-subtle)' }} />

          {/* Active Section Indicator & Breadcrumbs */}
          {agencyView === 'client-portal' && activeClient ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {!clientUser && (<>
              <button
                onClick={goToAgency}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: 'rgba(255, 255, 255, 0.05)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                  color: '#94A3B8',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <ArrowLeft size={13} />
                Clientes
              </button>
              <ChevronRight size={13} color="#64748B" />
              </>)}
              <span style={{ fontWeight: 700, fontSize: '0.82rem', color: '#F1F5F9' }}>
                {activeClient.tradeName || activeClient.name}
              </span>
              <ChevronRight size={13} color="#64748B" />
              <span
                style={{
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  color: clientTab === 'organic' ? '#F472B6' : 'var(--accent-cyan)',
                  background: clientTab === 'organic' ? 'rgba(244, 114, 182, 0.15)' : 'rgba(56, 189, 248, 0.12)',
                  padding: '2px 8px',
                  borderRadius: '4px',
                }}
              >
                {clientTab === 'organic' ? 'ORGÂNICO (INSTAGRAM)' : clientTab.toUpperCase()}
              </span>
            </div>
          ) : !clientUser ? (
            <nav style={{ display: 'flex', alignItems: 'center', gap: '6px' }} aria-label="Seções da agência">
              {[
                { id: 'clients' as AgencyView, label: 'Clientes', icon: LayoutDashboard, show: true },
                { id: 'users' as AgencyView, label: 'Usuários', icon: Users, show: canManageUsers },
              ]
                .filter((t) => t.show)
                .map((t) => {
                  const active = agencyView === t.id || (t.id === 'clients' && (agencyView === 'new-client' || agencyView === 'edit-client'));
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setAgencyView(t.id)}
                      aria-current={active ? 'page' : undefined}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '5px 12px',
                        borderRadius: '6px',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        color: active ? '#F8FAFC' : 'var(--text-muted)',
                        background: active ? 'rgba(14, 165, 233, 0.12)' : 'transparent',
                        border: `1px solid ${active ? 'rgba(14, 165, 233, 0.3)' : 'transparent'}`,
                      }}
                    >
                      <Icon size={14} color={active ? '#0EA5E9' : 'currentColor'} />
                      {t.label}
                    </button>
                  );
                })}
            </nav>
          ) : null}
        </div>

        {/* Right Status & Profile */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          {/* Usuário logado */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', paddingLeft: '8px', borderLeft: '1px solid var(--border-subtle)' }}>
            <div style={{ textAlign: 'right', lineHeight: 1.2 }}>
              <div style={{ fontSize: '0.76rem', fontWeight: 600, color: '#E2E8F0' }}>{user.name}</div>
              <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)' }}>{user.email}</div>
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowChangePassword(true)}
              title="Trocar minha senha"
              aria-label="Trocar minha senha"
              style={{ padding: '5px 8px' }}
            >
              <KeyRound size={14} />
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => logout()}
              title="Sair"
              aria-label="Sair"
              style={{ padding: '5px 8px' }}
            >
              <LogOut size={14} />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      {agencyView === 'client-portal' && activeClient ? (
        <div style={{ display: 'flex', flex: 1, minHeight: 'calc(100vh - 58px)' }}>
          {/* Client Left Navigation Sidebar */}
          <ClientSidebar
            activeTab={clientTab}
            onSelectTab={setClientTab}
            crmSubTab={crmSubTab}
            onSelectCrmSubTab={setCrmSubTab}
            whatsappSubTab={whatsappSubTab}
            onSelectWhatsAppSubTab={setWhatsappSubTab}
            clientName={activeClient.tradeName || activeClient.name}
            onSwitchToAgency={goToAgency}
            userRole={userRole}
          />

          {/* Client Main Workspace */}
          <main style={{ flex: 1, padding: '24px 28px', overflowY: 'auto', background: 'var(--bg-canvas)' }}>
            <ErrorBoundary>
              {clientTab === 'organic' && (
                <OrganicPanel client={activeClient} />
              )}
              {clientTab === 'dashboard' && (
                <ClientDashboard
                  clientData={{}}
                  clientName={activeClient.tradeName || activeClient.name}
                  onNavigateToTab={(tab: ClientNavTab) => setClientTab(tab)}
                />
              )}
              {clientTab === 'reports' && (
                <ClientReports clientId={activeClient.id} />
              )}
              {clientTab === 'crm' && (
                <ClientCrm
                  clientId={activeClient.id}
                  clientName={activeClient.tradeName || activeClient.name}
                  userRole={userRole}
                  subTab={crmSubTab}
                  onChangeSubTab={setCrmSubTab}
                />
              )}
              {clientTab === 'whatsapp' && (
                <ClientWhatsApp
                  clientId={activeClient.id}
                  subTab={whatsappSubTab}
                  onChangeSubTab={setWhatsappSubTab}
                />
              )}
              {clientTab === 'media' && (
                <ClientMedia />
              )}
              {clientTab === 'tasks' && (
                <ClientMiniClickUp
                  clientId={activeClient.id}
                  clientName={activeClient.tradeName || activeClient.name}
                  userRole={userRole}
                />
              )}
            </ErrorBoundary>
          </main>
        </div>
      ) : (
        <main style={{ flex: 1, padding: '32px 28px' }}>
          <ErrorBoundary>
            {clientUser && !activeClient && (
              <div className="glass-panel" style={{ maxWidth: '520px', margin: '40px auto', padding: '28px', textAlign: 'center' }}>
                <h2 style={{ fontSize: '1.05rem', fontWeight: 700, color: '#fff', marginBottom: '8px' }}>
                  {user.clientId ? 'Carregando seu painel…' : 'Seu acesso ainda não está vinculado a um cliente'}
                </h2>
                {!user.clientId && (
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Peça para a agência vincular seu usuário a um cliente.</p>
                )}
              </div>
            )}
            {agencyView === 'clients' && (
              <ClientList
                onNewClient={() => {
                  setSelectedClientId(null);
                  setAgencyView('new-client');
                }}
                onSelectClient={(client) => {
                  setSelectedClientId(client.id);
                  setAgencyView('edit-client');
                }}
                onOpenOrganic={(client) => {
                  handleOpenClientPortal(client, 'organic');
                }}
              />
            )}
            {agencyView === 'users' && canManageUsers && <UsersAdmin currentUserId={user.id} />}
            {agencyView === 'new-client' && (
              <ClientRegistration
                onClientCreated={handleClientSaved}
                onCancel={() => setAgencyView('clients')}
              />
            )}
            {agencyView === 'edit-client' && (
              <ClientRegistration
                clientId={selectedClientId}
                onClientCreated={handleClientSaved}
                onCancel={() => {
                  setSelectedClientId(null);
                  setAgencyView('clients');
                }}
              />
            )}
          </ErrorBoundary>
        </main>
      )}
      {showChangePassword && <ChangePasswordModal onClose={() => setShowChangePassword(false)} />}
    </div>
  );
}

export default App;
