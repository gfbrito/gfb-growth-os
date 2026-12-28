import React, { useState, useEffect, useRef } from 'react';
import { ROTAS, abasVisiveis } from '../routes';
import {
  BookOpen,
  LayoutDashboard,
  BarChart3,
  Users2,
  Users,
  ShoppingBag,
  DollarSign,
  RotateCcw,
  Zap,
  MessageCircle,
  MessageSquare,
  Megaphone,
  Upload,
  Repeat,
  Bell,
  Settings,
  Video,
  Radio,
  Flame,
  CheckCircle2,
  CheckSquare,
  Target,
  ChevronRight,
  ChevronDown,
  LogOut,
  ArrowLeft,
  X,
} from 'lucide-react';
import type { CrmSubTab, WhatsAppSubTab } from '../types/crm';

function InstagramIcon({ size = 16, color = '#E1306C' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5"></rect>
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"></path>
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5"></line>
    </svg>
  );
}

export type AutomacoesSubTab = 'fluxos' | 'direct';

export const AUTOMACOES_SUB_ITEMS: { id: AutomacoesSubTab; label: string; icon: React.ComponentType<{ size?: number; color?: string; className?: string }> }[] = [
  { id: 'fluxos', label: 'Fluxos', icon: Zap },
  { id: 'direct', label: 'Direct do Instagram', icon: MessageCircle },
];

export type ClientNavTab = 'dashboard' | 'reports' | 'organic' | 'traffic' | 'crm' | 'automacoes' | 'whatsapp' | 'media' | 'tasks' | 'conhecimento';

interface ClientSidebarProps {
  activeTab: ClientNavTab;
  onSelectTab: (tab: ClientNavTab) => void;
  crmSubTab?: CrmSubTab;
  onSelectCrmSubTab?: (subTab: CrmSubTab) => void;
  whatsappSubTab?: WhatsAppSubTab;
  onSelectWhatsAppSubTab?: (subTab: WhatsAppSubTab) => void;
  /** IG.dm-ui: "Direct do Instagram" sob AUTOMAÇÕES. Só com a chave ligada e o servidor liberando (App decide). */
  directDisponivel?: boolean;
  automacoesSub?: AutomacoesSubTab;
  onSelectAutomacoesSub?: (sub: AutomacoesSubTab) => void;
  onSwitchToAgency?: () => void;
  userRole?: 'MASTER_AGENCY' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT';
  totalLeadsCount?: number;
  unreadNotificationsCount?: number;
  /** Tarefas atrasadas do cliente (badge no item Tarefas). */
  overdueTasksCount?: number;
  clientName?: string;
  /** Nome real do usuário logado (vem do /me). Sem valor, nada é exibido. */
  currentUserName?: string;
  /** Rótulo do perfil do usuário logado (ex.: "Agência", "Dono da conta"). */
  currentUserRoleLabel?: string;
  /** true abaixo do breakpoint mobile: a sidebar vira drawer off-canvas. */
  isDrawer?: boolean;
  /** Estado do drawer (só relevante quando isDrawer). */
  drawerOpen?: boolean;
  /** Pedido para fechar o drawer (botão X / Esc). */
  onRequestClose?: () => void;
  /** Chamado após uma navegação "folha" (aba ou sub-aba), para fechar o drawer. */
  onNavigate?: () => void;
  /** Abas liberadas para o usuário neste cliente. null/undefined = todas. */
  allowedTabs?: ClientNavTab[] | null;
}

export const CRM_SUB_ITEMS: { id: CrmSubTab; label: string; icon: React.ComponentType<{ size?: number; color?: string; className?: string }>; badge?: string }[] = [
  { id: 'leads', label: 'Leads', icon: Users },
  { id: 'products', label: 'Produtos', icon: ShoppingBag },
  { id: 'sales', label: 'Vendas', icon: DollarSign },
  { id: 'recovery', label: 'Recuperação', icon: RotateCcw },
  { id: 'automations', label: 'Automações', icon: Zap },
  { id: 'conversionRules', label: 'Gatilhos de Conversão', icon: Target },
  { id: 'chat', label: 'Chat WhatsApp', icon: MessageSquare },
  { id: 'broadcasts', label: 'Mensagens em Massa', icon: Megaphone },
  { id: 'import', label: 'Importar CSV', icon: Upload },
  { id: 'subscriptions', label: 'Assinaturas', icon: Repeat },
  { id: 'notifications', label: 'Notificações', icon: Bell },
  { id: 'settings', label: 'Configurações', icon: Settings },
];

export const WHATSAPP_SUB_ITEMS: { id: WhatsAppSubTab; label: string; icon: React.ComponentType<{ size?: number; color?: string; className?: string }>; badge?: string }[] = [
  { id: 'groups', label: 'Lançamentos', icon: Users },
  { id: 'chat', label: 'Chat WhatsApp (Inbox)', icon: MessageSquare },
  { id: 'heater', label: 'Chips (Instâncias)', icon: Flame },
];

export function ClientSidebar({
  activeTab,
  onSelectTab,
  crmSubTab = 'leads',
  onSelectCrmSubTab,
  whatsappSubTab = 'groups',
  onSelectWhatsAppSubTab,
  directDisponivel = false,
  automacoesSub = 'fluxos',
  onSelectAutomacoesSub,
  onSwitchToAgency,
  userRole = 'MASTER_AGENCY',
  totalLeadsCount,
  unreadNotificationsCount = 0,
  overdueTasksCount = 0,
  clientName = 'Cliente',
  currentUserName,
  currentUserRoleLabel,
  isDrawer = false,
  drawerOpen = false,
  onRequestClose,
  onNavigate,
  allowedTabs,
}: ClientSidebarProps) {
  const asideRef = useRef<HTMLElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const drawerActive = isDrawer && drawerOpen;

  // Drawer aberto: foco vai para o botão de fechar
  useEffect(() => {
    if (drawerActive) closeBtnRef.current?.focus();
  }, [drawerActive]);

  // Mantém o foco do teclado dentro do drawer enquanto ele estiver aberto (Esc fecha)
  const handleDrawerKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!drawerActive) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      onRequestClose?.();
      return;
    }
    if (e.key !== 'Tab' || !asideRef.current) return;
    const focusables = Array.from(
      asideRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'),
    ).filter((el) => el.offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  const [isCrmExpanded, setIsCrmExpanded] = useState<boolean>(activeTab === 'crm');
  const [isWhatsAppExpanded, setIsWhatsAppExpanded] = useState<boolean>(activeTab === 'whatsapp');

  useEffect(() => {
    if (activeTab === 'crm') {
      setIsCrmExpanded(true);
      setIsWhatsAppExpanded(false);
    } else if (activeTab === 'whatsapp') {
      setIsWhatsAppExpanded(true);
      setIsCrmExpanded(false);
    } else {
      setIsCrmExpanded(false);
      setIsWhatsAppExpanded(false);
    }
  }, [activeTab]);

  const allMenuItems = [
    {
      id: 'dashboard' as ClientNavTab,
      label: 'VISÃO GERAL',
      desc: 'Performance & Metas',
      icon: LayoutDashboard,
      badge: null,
    },
    {
      id: 'organic' as ClientNavTab,
      label: 'ORGÂNICO (IG)',
      desc: 'Métricas, Postagens & Fila',
      icon: InstagramIcon,
      badge: null,
    },
    {
      id: 'traffic' as ClientNavTab,
      label: 'TRÁFEGO PAGO',
      desc: 'Meta Ads: campanhas, criativos & leads',
      icon: Megaphone,
      badge: 'NOVO',
    },
    {
      id: 'tasks' as ClientNavTab,
      label: 'TAREFAS & SPRINT',
      desc: 'Quadro Operacional & Entregáveis',
      icon: CheckSquare,
      badge: overdueTasksCount > 0 ? `${overdueTasksCount} atrasada${overdueTasksCount === 1 ? '' : 's'}` : null,
      badgeDanger: overdueTasksCount > 0,
    },
    {
      id: 'reports' as ClientNavTab,
      label: 'RELATÓRIOS',
      desc: 'Funil & Atribuição CAPI',
      icon: BarChart3,
      badge: 'CAPI',
    },
    {
      id: 'crm' as ClientNavTab,
      label: 'CRM & VENDAS',
      desc: 'Funil, Automações & Disparos',
      icon: Users2,
      badge: totalLeadsCount !== undefined ? `${totalLeadsCount.toLocaleString('pt-BR')}` : undefined,
    },
    {
      id: 'automacoes' as ClientNavTab,
      label: 'AUTOMAÇÕES',
      desc: 'Comentário vira Direct (Instagram)',
      icon: Zap,
      badge: null,
    },
    {
      id: 'conhecimento' as ClientNavTab,
      label: 'BASE DA IA',
      desc: 'O que a IA sabe do negócio',
      icon: BookOpen,
      badge: null,
    },
    {
      id: 'whatsapp' as ClientNavTab,
      label: 'WHATSAPP',
      desc: 'Grupos, Chat & Chips',
      icon: MessageSquare,
    },
    {
      id: 'media' as ClientNavTab,
      label: 'MÍDIA',
      desc: 'Arquivos do cliente',
      icon: Video,
    },
  ];

  // Com lista de acesso (usuário restrito), ela manda; sem ela, mantém a regra antiga do atendente
  const menuItems = (allowedTabs
    ? allMenuItems.filter((i) => allowedTabs.includes(i.id))
    : userRole === 'CLIENT_ATTENDANT'
      ? allMenuItems.filter((i) => i.id === 'whatsapp')
      : allMenuItems
  ).filter((i) => i.id === 'conhecimento' ? !!allowedTabs?.includes('conhecimento') : abasVisiveis([i.id], null, ROTAS).length > 0); // aba sem tela não vira item; a Base da IA é decidida em App (chave, papel e módulo)

  const handleMainMenuClick = (itemId: ClientNavTab) => {
    if (itemId === 'crm') {
      if (activeTab !== 'crm') {
        onSelectTab('crm');
        setIsCrmExpanded(true);
        setIsWhatsAppExpanded(false);
      } else {
        setIsCrmExpanded(!isCrmExpanded);
      }
    } else if (itemId === 'whatsapp') {
      if (activeTab !== 'whatsapp') {
        onSelectTab('whatsapp');
        setIsWhatsAppExpanded(true);
        setIsCrmExpanded(false);
      } else {
        setIsWhatsAppExpanded(!isWhatsAppExpanded);
      }
    } else {
      setIsCrmExpanded(false);
      setIsWhatsAppExpanded(false);
      onSelectTab(itemId);
      onNavigate?.();
    }
  };

  return (
    <aside
      ref={asideRef}
      id="client-sidebar"
      className={`client-sidebar${drawerActive ? ' is-open' : ''}`}
      aria-label="Menu do cliente"
      role={isDrawer ? 'dialog' : undefined}
      aria-modal={drawerActive ? true : undefined}
      aria-hidden={isDrawer && !drawerOpen ? true : undefined}
      onKeyDown={handleDrawerKeyDown}
      style={{
        width: '280px',
        minWidth: '280px',
        background: 'rgba(11, 16, 29, 0.95)',
        borderRight: '1px solid var(--border-subtle)',
        display: 'flex',
        flexDirection: 'column',
        height: 'calc(100vh - 42px)',
        position: 'sticky',
        top: 0,
        zIndex: 40,
        backdropFilter: 'blur(20px)',
      }}
    >
      {/* Client Brand & Status Header */}
      <div style={{ padding: '20px 18px', borderBottom: '1px solid var(--border-subtle)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-3)' }}>
          {isDrawer && (
            <button
              ref={closeBtnRef}
              type="button"
              className="client-sidebar__close"
              onClick={onRequestClose}
              aria-label="Fechar menu"
            >
              <X size={20} />
            </button>
          )}
          <img
            src={`https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(clientName)}`}
            alt={clientName}
            style={{ width: '42px', height: '42px', borderRadius: 'var(--radius-lg)', border: '2px solid var(--accent-cyan)' }}
          />
          <div style={{ overflow: 'hidden', minWidth: 0, flex: 1 }}>
            <div style={{ fontWeight: 800, fontSize: 'var(--fs-lg)', color: 'var(--white)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {clientName}
            </div>
          </div>
        </div>
      </div>

      {/* Main Navigation List */}
      <nav style={{ flex: 1, padding: 'var(--space-4) var(--space-3)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
        <div style={{ fontSize: 'var(--fs-xs)', fontWeight: 700, color: 'var(--text-dim)', padding: '0 8px 6px 8px', letterSpacing: '0.06em' }}>
          MENU DO CLIENTE
        </div>

        {menuItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          const isCrmItem = item.id === 'crm';
          const isWhatsAppItem = item.id === 'whatsapp';

          return (
            <div key={item.id} style={{ marginBottom: '2px' }}>
              <button
                type="button"
                onClick={() => handleMainMenuClick(item.id)}
                aria-expanded={isCrmItem ? isCrmExpanded : isWhatsAppItem ? isWhatsAppExpanded : undefined}
                aria-controls={isCrmItem ? 'crm-submenu' : isWhatsAppItem ? 'whatsapp-submenu' : undefined}
                style={{
                  width: '100%',
                  background: isActive ? 'var(--bg-surface-elevated)' : 'transparent',
                  border: isActive ? '1px solid var(--border-default)' : '1px solid transparent',
                  borderLeft: isActive ? '3px solid var(--accent-cyan)' : '3px solid transparent',
                  borderRadius: 'var(--radius-md)',
                  padding: '9px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  color: isActive ? 'var(--white)' : 'var(--text-muted)',
                  textAlign: 'left',
                  transition: 'all 0.12s ease',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                  <div
                    style={{
                      width: '28px',
                      height: '28px',
                      borderRadius: 'var(--radius-sm)',
                      background: isActive ? 'rgba(56, 189, 248, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: isActive ? 'var(--accent-cyan)' : 'currentColor',
                    }}
                  >
                    <Icon size={16} strokeWidth={isActive ? 2 : 1.75} />
                  </div>
                  <div>
                    <div style={{ fontSize: 'var(--fs-md)', fontWeight: isActive ? 700 : 600, color: isActive ? 'var(--white)' : 'inherit' }}>
                      {item.label}
                    </div>
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>{item.desc}</div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                  {item.badge && (
                    <span
                      className={`badge ${'badgeDanger' in item && item.badgeDanger ? 'badge-rose' : isActive ? 'badge-cyan' : 'badge-green'}`}
                      style={{ fontSize: 'var(--fs-xs)', padding: '2px 6px' }}
                    >
                      {item.badge}
                    </span>
                  )}
                  {(isCrmItem || isWhatsAppItem) && (
                    <ChevronDown
                      size={14}
                      style={{
                        transform: (isCrmItem && isCrmExpanded) || (isWhatsAppItem && isWhatsAppExpanded)
                          ? 'rotate(180deg)'
                          : 'rotate(0deg)',
                        transition: 'transform 0.2s ease',
                        color: isActive ? 'var(--accent-cyan)' : 'var(--text-dim)',
                      }}
                    />
                  )}
                </div>
              </button>

              {/* Expandable CRM Submenu */}
              {isCrmItem && isCrmExpanded && (
                <div
                  id="crm-submenu"
                  role="region"
                  aria-label="Submenu do CRM"
                  style={{
                    margin: '4px 0 8px 14px',
                    paddingLeft: '10px',
                    borderLeft: '2px solid rgba(6, 182, 212, 0.25)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '2px',
                  }}
                >
                  {CRM_SUB_ITEMS.map((sub) => {
                    const SubIcon = sub.icon;
                    const isSubActive = activeTab === 'crm' && crmSubTab === sub.id;
                    const notifBadge =
                      sub.id === 'notifications' && unreadNotificationsCount > 0
                        ? `${unreadNotificationsCount}`
                        : undefined;
                    const displayBadge = sub.badge || notifBadge;

                    return (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => {
                          if (activeTab !== 'crm') onSelectTab('crm');
                          if (onSelectCrmSubTab) onSelectCrmSubTab(sub.id);
                          onNavigate?.();
                        }}
                        style={{
                          width: '100%',
                          background: isSubActive ? 'rgba(6, 182, 212, 0.15)' : 'transparent',
                          border: isSubActive ? '1px solid rgba(6, 182, 212, 0.35)' : '1px solid transparent',
                          borderRadius: 'var(--radius-md)',
                          padding: '7px 10px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          cursor: 'pointer',
                          color: isSubActive ? 'var(--white)' : 'var(--text-muted)',
                          textAlign: 'left',
                          transition: 'all 0.15s ease',
                          fontSize: 'var(--fs-sm)',
                          fontWeight: isSubActive ? 700 : 500,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                          <SubIcon size={14} color={isSubActive ? 'var(--accent-cyan)' : 'currentColor'} />
                          <span style={{ color: isSubActive ? 'var(--white)' : 'inherit' }}>{sub.label}</span>
                        </div>
                        {displayBadge && (
                          <span
                            className="badge badge-cyan"
                            style={{ fontSize: 'var(--fs-xs)', padding: '1px 5px', borderRadius: '4px' }}
                          >
                            {displayBadge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* IG.dm-ui: submenu de AUTOMAÇÕES (Fluxos e Direct do Instagram), só com a chave ligada e o servidor liberando */}
              {item.id === 'automacoes' && directDisponivel && activeTab === 'automacoes' && (
                <div
                  id="automacoes-submenu"
                  role="region"
                  aria-label="Submenu de Automações"
                  style={{
                    margin: '4px 0 8px 14px',
                    paddingLeft: '10px',
                    borderLeft: '2px solid rgba(6, 182, 212, 0.25)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '2px',
                  }}
                >
                  {AUTOMACOES_SUB_ITEMS.map((sub) => {
                    const SubIcon = sub.icon;
                    const isSubActive = automacoesSub === sub.id;
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        aria-current={isSubActive ? 'page' : undefined}
                        onClick={() => {
                          onSelectAutomacoesSub?.(sub.id);
                          onNavigate?.();
                        }}
                        style={{
                          width: '100%',
                          background: isSubActive ? 'rgba(6, 182, 212, 0.15)' : 'transparent',
                          border: isSubActive ? '1px solid rgba(6, 182, 212, 0.35)' : '1px solid transparent',
                          borderRadius: 'var(--radius-md)',
                          padding: '7px 10px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 'var(--space-2)',
                          cursor: 'pointer',
                          color: isSubActive ? 'var(--white)' : 'var(--text-muted)',
                          textAlign: 'left',
                          fontSize: 'var(--fs-sm)',
                          fontWeight: isSubActive ? 700 : 500,
                        }}
                      >
                        <SubIcon size={14} color={isSubActive ? 'var(--accent-cyan)' : 'currentColor'} />
                        <span>{sub.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Expandable WhatsApp Submenu */}
              {isWhatsAppItem && isWhatsAppExpanded && (
                <div
                  id="whatsapp-submenu"
                  role="region"
                  aria-label="Submenu do WhatsApp"
                  style={{
                    margin: '4px 0 8px 14px',
                    paddingLeft: '10px',
                    borderLeft: '2px solid rgba(16, 185, 129, 0.35)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '2px',
                  }}
                >
                  {WHATSAPP_SUB_ITEMS.map((sub) => {
                    const SubIcon = sub.icon;
                    const isSubActive = activeTab === 'whatsapp' && whatsappSubTab === sub.id;

                    return (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => {
                          if (activeTab !== 'whatsapp') onSelectTab('whatsapp');
                          if (onSelectWhatsAppSubTab) onSelectWhatsAppSubTab(sub.id);
                          onNavigate?.();
                        }}
                        style={{
                          width: '100%',
                          background: isSubActive ? 'rgba(16, 185, 129, 0.15)' : 'transparent',
                          border: isSubActive ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid transparent',
                          borderRadius: 'var(--radius-md)',
                          padding: '7px 10px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          cursor: 'pointer',
                          color: isSubActive ? 'var(--white)' : 'var(--text-muted)',
                          textAlign: 'left',
                          transition: 'all 0.15s ease',
                          fontSize: 'var(--fs-sm)',
                          fontWeight: isSubActive ? 700 : 500,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                          <SubIcon size={14} color={isSubActive ? 'var(--accent-green)' : 'currentColor'} />
                          <span style={{ color: isSubActive ? 'var(--white)' : 'inherit' }}>{sub.label}</span>
                        </div>
                        {sub.badge && (
                          <span
                            className="badge badge-green"
                            style={{ fontSize: 'var(--fs-xs)', padding: '1px 5px', borderRadius: '4px' }}
                          >
                            {sub.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Footer Profile & Agency Switcher */}
      <div style={{ padding: '14px 16px', borderTop: '1px solid var(--border-subtle)', background: 'rgba(6, 9, 17, 0.6)' }}>
        {userRole === 'MASTER_AGENCY' && onSwitchToAgency && (
          <button
            onClick={onSwitchToAgency}
            style={{
              width: '100%',
              background: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              borderRadius: 'var(--radius-md)',
              padding: '8px 10px',
              color: 'var(--accent-green)',
              fontSize: 'var(--fs-sm)',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: '10px',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <ArrowLeft size={14} color="var(--accent-green)" />
              Voltar à Agência Master
            </span>
            <ChevronRight size={14} />
          </button>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <div
              style={{
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                background: userRole === 'CLIENT_ATTENDANT' ? 'var(--accent-green)' : 'var(--accent-cyan)',
              }}
            />
            <div style={{ minWidth: 0 }}>
              {currentUserName && (
                <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 700, color: 'var(--white)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {currentUserName}
                </div>
              )}
              {currentUserRoleLabel && (
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>{currentUserRoleLabel}</div>
              )}
            </div>
          </div>
          <button
            onClick={() => {
              if (userRole === 'MASTER_AGENCY' && onSwitchToAgency) {
                onSwitchToAgency();
              }
            }}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-dim)',
              cursor: userRole === 'MASTER_AGENCY' ? 'pointer' : 'default',
              padding: 'var(--space-1)',
            }}
            title={userRole === 'MASTER_AGENCY' ? 'Voltar ao portal da agência' : 'Sessão ativa'}
          >
            {userRole === 'MASTER_AGENCY' ? <LogOut size={14} /> : <CheckCircle2 size={14} color="var(--accent-green)" />}
          </button>
        </div>
      </div>
    </aside>
  );
}
