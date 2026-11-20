import React, { useState, useEffect } from 'react';
import type { Launch, LaunchDetailTab } from './launchTypes';
import { getLaunch, updateLaunch } from './launchApi';
import { DashboardTab } from './tabs/DashboardTab';
import { GroupsTab } from './tabs/GroupsTab';
import { LeadsTab } from './tabs/LeadsTab';
import { AnalyticsTab } from './tabs/AnalyticsTab';
import { InboxIaTab } from './tabs/InboxIaTab';
import { ActionsTab } from './tabs/ActionsTab';
import { MessagesTab } from './tabs/MessagesTab';
import { PrivateMessagesTab } from './tabs/PrivateMessagesTab';
import { IntegrationsTab } from './tabs/IntegrationsTab';
import { ConfigTab } from './tabs/ConfigTab';
import WhatsAppSendBanner from './shared/WhatsAppSendBanner';
import {
  ArrowLeft,
  Rocket,
  ExternalLink,
  Copy,
  Check,
  ToggleLeft,
  ToggleRight,
  LayoutDashboard,
  Users,
  BarChart3,
  Bot,
  Calendar,
  MessageSquare,
  Lock,
  Globe,
  Settings,
} from 'lucide-react';
import { toast } from '../ui/Toast';
import { Button } from '../ui/Button';

interface LaunchDetailProps {
  launchId: string;
  onBack: () => void;
  onOpenChatWithPhone?: (phone: string, name?: string) => void;
}

export function LaunchDetail({ launchId, onBack, onOpenChatWithPhone }: LaunchDetailProps) {
  const [launch, setLaunch] = useState<Launch | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<LaunchDetailTab>(() => {
    return (sessionStorage.getItem(`launch_tab_${launchId}`) as LaunchDetailTab) || 'dashboard';
  });
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const [togglingStatus, setTogglingStatus] = useState<boolean>(false);

  const loadLaunch = async () => {
    try {
      setLoading(true);
      const data = await getLaunch(launchId);
      setLaunch(data);
    } catch (e) {
      console.error(e);
      sessionStorage.removeItem('growth_selected_launch_id');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLaunch();
  }, [launchId]);

  const handleTabChange = (tab: LaunchDetailTab) => {
    setActiveTab(tab);
    sessionStorage.setItem(`launch_tab_${launchId}`, tab);
  };

  const publicUrl = launch ? `http://localhost:3000/l/${launch.slug}` : '';

  const handleCopyLink = () => {
    if (!publicUrl) return;
    navigator.clipboard.writeText(publicUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleToggleStatus = async () => {
    if (!launch) return;
    try {
      setTogglingStatus(true);
      const nextStatus = launch.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
      const updated = await updateLaunch(launch.id, { status: nextStatus });
      setLaunch(updated);
    } catch (err: any) {
      toast.error(err.message || 'Erro ao alterar status');
    } finally {
      setTogglingStatus(false);
    }
  };

  if (loading && !launch) {
    return (
      <div style={{ padding: '80px 0', textAlign: 'center', color: 'var(--text-muted)' }}>
        Carregando lançamento...
      </div>
    );
  }

  if (!launch) {
    return (
      <div style={{ padding: '60px 0', textAlign: 'center' }}>
        <p style={{ color: 'var(--accent-rose)', marginBottom: 'var(--space-4)' }}>Lançamento não encontrado ou indisponível.</p>
        <Button
          onClick={() => {
            sessionStorage.removeItem('growth_selected_launch_id');
            onBack();
          }}
        >
          Voltar para Lista
        </Button>
      </div>
    );
  }

  const tabItems: Array<{ id: LaunchDetailTab; label: string; icon: any }> = [
    { id: 'dashboard', label: 'Visão Geral', icon: LayoutDashboard },
    { id: 'groups', label: 'Grupos', icon: Users },
    { id: 'leads', label: 'Leads', icon: Users },
    { id: 'analytics', label: 'Análise', icon: BarChart3 },
    { id: 'inbox', label: 'Atendimento IA', icon: Bot },
    { id: 'actions', label: 'Ações Agendadas', icon: Calendar },
    { id: 'messages', label: 'Mensagens', icon: MessageSquare },
    { id: 'private', label: 'Privado', icon: Lock },
    { id: 'integrations', label: 'Rastreamento & Webhooks', icon: Globe },
    { id: 'config', label: 'Configurações', icon: Settings },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {/* Top Header Bar */}
      <div
        className="glass-panel"
        style={{
          padding: '18px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-4)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
          {/* Back button and title */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
            <Button
              onClick={onBack}
              style={{ display: 'flex' }}
            >
              <ArrowLeft size={15} /> Voltar aos Lançamentos
            </Button>

            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                <h2 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--white)', margin: 0 }}>
                  {launch.name}
                </h2>
                <span
                  className={launch.status === 'ACTIVE' ? 'badge badge-green' : 'badge badge-amber'}
                  style={{ fontSize: 'var(--fs-xs)' }}
                >
                  {launch.status === 'ACTIVE' ? 'Recebendo Leads' : 'Pausado'}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginTop: 'var(--space-1)' }}>
                <code style={{ fontSize: 'var(--fs-md)', color: 'var(--accent-cyan)' }}>/l/{launch.slug}</code>
                <button
                  onClick={handleCopyLink}
                  title="Copiar link"
                  style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', padding: '2px' }}
                >
                  {copiedLink ? <Check size={13} color="var(--accent-green)" /> : <Copy size={13} />}
                </button>
                <a
                  href={`/l/${launch.slug}`}
                  target="_blank"
                  rel="noreferrer"
                  title="Testar link público"
                  style={{ color: 'var(--text-dim)', display: 'flex', alignItems: 'center' }}
                >
                  <ExternalLink size={13} />
                </a>
              </div>
            </div>
          </div>

          {/* Quick status switch */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 700, color: 'var(--white)' }}>Recebendo Leads</div>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>
                {launch.status === 'ACTIVE' ? 'Link rotativo aberto' : 'Página de pausa ativa'}
              </div>
            </div>

            <Button
              onClick={handleToggleStatus}
              disabled={togglingStatus}
              variant="ghost" size="sm" iconOnly
              aria-label="Captação do lançamento ativa"
              aria-pressed={launch.status === 'ACTIVE'}
              style={{ background: 'none', border: 'none', cursor: 'pointer' }}
            >
              {launch.status === 'ACTIVE' ? (
                <ToggleRight size={34} color="var(--accent-green)" />
              ) : (
                <ToggleLeft size={34} color="var(--text-dim)" />
              )}
            </Button>
          </div>
        </div>

        {/* 10 Subtabs Bar */}
        <div
          style={{
            display: 'flex',
            gap: 'var(--space-2)',
            overflowX: 'auto',
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 'var(--space-3)',
          }}
        >
          {tabItems.map((item) => {
            const Icon = item.icon;
            const isSelected = activeTab === item.id;

            return (
              <button
                key={item.id}
                onClick={() => handleTabChange(item.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  padding: '8px 14px',
                  borderRadius: 'var(--radius-md)',
                  fontSize: 'var(--fs-md)',
                  fontWeight: isSelected ? 750 : 500,
                  background: isSelected ? 'rgba(6, 182, 212, 0.15)' : 'transparent',
                  border: isSelected ? '1px solid var(--accent-cyan)' : '1px solid transparent',
                  color: isSelected ? 'var(--accent-cyan)' : 'var(--text-muted)',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  transition: 'all 0.15s ease',
                }}
              >
                <Icon size={14} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <WhatsAppSendBanner clientId={launch.clientId} />

      {/* Render Active Tab */}
      <div>
        {activeTab === 'dashboard' && (
          <DashboardTab launch={launch} onLaunchUpdated={setLaunch} />
        )}
        {activeTab === 'groups' && (
          <GroupsTab launch={launch} onRefreshStats={loadLaunch} />
        )}
        {activeTab === 'leads' && (
          <LeadsTab launch={launch} onOpenChatWithPhone={onOpenChatWithPhone} />
        )}
        {activeTab === 'analytics' && (
          <AnalyticsTab launch={launch} />
        )}
        {activeTab === 'inbox' && (
          <InboxIaTab launch={launch} onLaunchUpdated={setLaunch} />
        )}
        {activeTab === 'actions' && (
          <ActionsTab launch={launch} />
        )}
        {activeTab === 'messages' && (
          <MessagesTab launch={launch} />
        )}
        {activeTab === 'private' && (
          <PrivateMessagesTab launch={launch} />
        )}
        {activeTab === 'integrations' && (
          <IntegrationsTab launch={launch} onLaunchUpdated={setLaunch} />
        )}
        {activeTab === 'config' && (
          <ConfigTab launch={launch} onLaunchUpdated={setLaunch} onDeleted={onBack} />
        )}
      </div>
    </div>
  );
}
