import React, { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import {
  TrendingUp,
  LayoutDashboard,
  ArrowLeft,
  ChevronRight,
  LogOut,
  Users,
  KeyRound,
  Menu,
  ListChecks,
  LayoutTemplate,
  Bell,
  BellRing,
  Megaphone,
  MessageCircle,
} from 'lucide-react';
import { ClientList } from './components/ClientList';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AjudaPapel } from './components/ui/AjudaPapel';
import { ClientSidebar, type ClientNavTab, type AutomacoesSubTab } from './components/ClientSidebar';
import type { TaskScope } from './components/tasks/taskTypes';
import type { CrmSubTab, WhatsAppSubTab } from './types/crm';
import { ENABLED_TABS } from './config/tabs';
import { ROTAS, abasVisiveis, urlDaAba } from './routes';
import { abaConhecimentoVisivel, conhecimentoUiLigada } from './components/conhecimento/conhecimento';
import { type EstadoNav, lerNav, montarNav, aplicarNav, lerEntrada } from './nav';
import { chaveDaAbertura, deveContar, contarAbertura, type ChaveAbertura } from './usoAba';
import { readStored, writeStored } from './storage';
import { toast } from './components/ui/Toast';
import { usePortfolio } from './portfolio';
import {
  type AuthUser,
  isClientUser,
  isRestrictedUser,
  allowedModules,
  allowedTabs as allowedModuleTabs,
  setActiveClient as switchActiveClient,
  writeActiveClientCookie,
  logout,
} from './auth';
import { activateOnKey } from './components/ui/clickable';
import { Button } from './components/ui/Button';
import { InstallBanner } from './pwa/InstallBanner';
import { apiFetch } from './api';
import { igAutomacoesUiLigada } from './components/automations/automacoes';
import { sugestoesIaLigada } from './components/automations/sugestoes';
import { igDmInboxUiLigada, criarDirectApi, chaveDesligada } from './components/direct/direct';
import { janelaLigada, precisaAceitar, type TermsStatus } from './legal/termsAccept';
import { TermsAcceptModal } from './components/legal/TermsAcceptModal';

/**
 * Depois de um deploy, uma aba aberta com a versão antiga pede um arquivo que não
 * existe mais. Nesse caso recarrega a página uma vez (pega a versão nova).
 */
function lazyWithReload<T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() =>
    load().catch((err) => {
      const KEY = 'gfb:chunk-reload';
      let last = 0;
      try { last = Number(sessionStorage.getItem(KEY) || 0); } catch { /* sem storage */ }
      if (Date.now() - last > 60_000) {
        try { sessionStorage.setItem(KEY, String(Date.now())); } catch { /* sem storage */ }
        window.location.reload();
        return new Promise<{ default: T }>(() => {}); // segura até recarregar
      }
      throw err;
    }),
  );
}

const OrganicPanel = lazyWithReload(() => import('./components/organic/OrganicPanel').then(m => ({ default: m.OrganicPanel })));
const ConhecimentoPanel = lazyWithReload(() => import('./components/conhecimento/ConhecimentoPanel').then(m => ({ default: m.ConhecimentoPanel })));
const SugestoesPanel = lazyWithReload(() => import('./components/automations/SugestoesPanel').then(m => ({ default: m.SugestoesPanel })));
const DirectInbox = lazyWithReload(() => import('./components/direct/DirectInbox').then(m => ({ default: m.DirectInbox })));
const AutomationsPanel = lazyWithReload(() => import('./components/automations/AutomationsPanel').then(m => ({ default: m.AutomationsPanel })));
const TrafficPanel = lazyWithReload(() => import('./components/traffic/TrafficPanel').then(m => ({ default: m.TrafficPanel })));

const UsersAdmin = lazyWithReload(() => import('./components/UsersAdmin').then(m => ({ default: m.UsersAdmin })));
const ChangePasswordModal = lazyWithReload(() => import('./components/UsersAdmin').then(m => ({ default: m.ChangePasswordModal })));
const WhatsAppGatewayAdmin = lazyWithReload(() => import('./components/WhatsAppGatewayAdmin').then(m => ({ default: m.WhatsAppGatewayAdmin })));
const LeadNotifyAdmin = lazyWithReload(() => import('./components/LeadNotifyAdmin').then(m => ({ default: m.LeadNotifyAdmin })));
const ClientRegistration = lazyWithReload(() => import('./components/ClientRegistration').then(m => ({ default: m.ClientRegistration })));
const ClientDashboard = lazyWithReload(() => import('./components/ClientDashboard').then(m => ({ default: m.ClientDashboard })));
const ClientReports = lazyWithReload(() => import('./components/ClientReports').then(m => ({ default: m.ClientReports })));
const ReportTemplates = lazyWithReload(() => import('./components/reports/ReportTemplates').then(m => ({ default: m.ReportTemplates })));
const ClientCrm = lazyWithReload(() => import('./components/ClientCrm').then(m => ({ default: m.ClientCrm })));
const ClientWhatsApp = lazyWithReload(() => import('./components/ClientWhatsApp').then(m => ({ default: m.ClientWhatsApp })));
const ClientMedia = lazyWithReload(() => import('./components/ClientMedia').then(m => ({ default: m.ClientMedia })));
const ClientMiniClickUp = lazyWithReload(() => import('./components/ClientMiniClickUp').then(m => ({ default: m.ClientMiniClickUp })));
const TaskBoard = lazyWithReload(() => import('./components/tasks/TaskBoard').then(m => ({ default: m.TaskBoard })));
const NotificationsSettings = lazyWithReload(() => import('./pwa/NotificationsSettings').then(m => ({ default: m.NotificationsSettings })));
const PushCampaigns = lazyWithReload(() => import('./components/push/PushCampaigns').then(m => ({ default: m.PushCampaigns })));

/** Fallback único das telas carregadas sob demanda. */
function ScreenFallback({ label = 'Carregando…' }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" style={{ padding: 'var(--space-6)', color: 'var(--text-muted)' }}>
      {label}
    </div>
  );
}

type AgencyView = 'clients' | 'users' | 'tasks' | 'report-templates' | 'lead-notify' | 'whatsapp-gateway' | 'new-client' | 'edit-client' | 'client-portal' | 'notifications' | 'push-campaigns';

/**
 * Link de entrada, lido uma vez ao abrir o app: "/?view=notificacoes|tarefas|notificacoes-personalizadas",
 * "/notificacoes" (limpos da barra) e "/?cliente=<id>&aba=<aba>[&sub=<subaba>][&conversa=<id>]" (fica na barra).
 */
type EntryLink = { view?: 'notifications' | 'tasks' | 'push-campaigns'; clientId?: string; tab?: string; sub?: string; conversa?: string };
let entryLinkCache: EntryLink | null = null;
function readEntryLink(): EntryLink {
  if (entryLinkCache) return entryLinkCache;
  entryLinkCache = parseEntryLink();
  return entryLinkCache;
}
function parseEntryLink(): EntryLink {
  try {
    const url = new URL(window.location.href);
    const { view, nav } = lerEntrada(url.pathname, url.search);
    // Compatibilidade com ?view= e /notificacoes; sai depois de duas versões (L1028).
    if (view) window.history.replaceState(null, '', '/');
    return { view, clientId: nav.cliente, tab: nav.aba, sub: nav.sub, conversa: nav.conversa };
  } catch {
    return {};
  }
}

const SEM_WHATSAPP = 'Seu acesso não inclui a área de WhatsApp.';

const AGENCY_TASK_SCOPE: TaskScope = { kind: 'agency' };

const CRM_SUB_TABS: CrmSubTab[] = [
  'leads', 'products', 'sales', 'recovery', 'automations', 'conversionRules', 'chat',
  'broadcasts', 'import', 'subscriptions', 'notifications', 'settings',
];
const WHATSAPP_SUB_TABS: WhatsAppSubTab[] = ['groups', 'chat', 'heater'];
/** Apelidos antigos de subaba usados em links de tarefas (ex.: "/whatsapp/chips"). */
const SUB_TAB_ALIASES: Record<string, string> = { chips: 'heater', instancias: 'heater', instances: 'heater' };

/**
 * Link de tarefa ("Abrir onde resolver") -> aba/subaba do portal.
 * Aceita "aba:subaba" (ex.: "whatsapp:heater") e caminhos "/aba/subaba/..." (usa as primeiras partes).
 */
function parseTaskLink(link: string): { tab: string; subTab?: string } | null {
  const raw = (link || '').trim();
  if (!raw) return null;
  let parts: string[];
  if (!raw.startsWith('/') && /^[a-z0-9_-]+:[a-z0-9_-]*$/i.test(raw)) {
    parts = raw.split(':');
  } else {
    parts = raw.split(/[?#]/)[0].split('/').filter(Boolean);
  }
  const tab = (parts[0] || '').toLowerCase();
  if (!tab) return null;
  const sub = parts[1] ? parts[1] : undefined;
  return { tab, subTab: sub ? SUB_TAB_ALIASES[sub.toLowerCase()] || sub : undefined };
}

// Abaixo deste breakpoint a sidebar do cliente vira drawer off-canvas (ver "app shell mobile" no index.css)
const SHELL_DRAWER_QUERY = '(max-width: 900px)';

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** Abas liberadas neste build (VITE_ENABLED_TABS; default organic, traffic, tasks). */
// 6.6/2: a Base da IA só entra com VITE_AI_KNOWLEDGE_UI_ENABLED=1; papel e módulo são checados em abaConhecimentoVisivel.
const ALL_CLIENT_TABS: ClientNavTab[] = [...ENABLED_TABS, ...(conhecimentoUiLigada() ? (['conhecimento'] as ClientNavTab[]) : [])];

/** Aba inicial: a preferida (default Tráfego) se liberada, senão Orgânico, senão a primeira liberada. */
function pickTab(allowed: ClientNavTab[], preferred: ClientNavTab = 'traffic'): ClientNavTab | null {
  if (allowed.includes(preferred)) return preferred;
  if (allowed.includes('traffic')) return 'traffic';
  if (allowed.includes('organic')) return 'organic';
  return allowed[0] ?? null;
}

const lastTabKey = (clientId: string) => `gfb:lastTab:${clientId}`;
/** Última aba usada neste cliente (só vale se for uma aba real deste build). */
function readLastTab(clientId: string): ClientNavTab | undefined {
  const v = readStored(lastTabKey(clientId));
  return v && (ALL_CLIENT_TABS as string[]).includes(v) ? (v as ClientNavTab) : undefined;
}

const GROWTH_ROLE_LABEL: Record<AuthUser['growthRole'], string> = {
  MASTER_AGENCY: 'Agência',
  AGENCY_OPERATOR: 'Equipe da agência',
  CLIENT_OWNER: 'Dono da conta',
  CLIENT_ATTENDANT: 'Atendimento',
};

export function App({ user }: { user: AuthUser }) {
  // O perfil vem do usuário logado. Operadores da agência usam a mesma visão da agência;
  // o backend aplica as restrições de cada perfil.
  const clientUser = isClientUser(user);
  // Janela de aceite dos termos: chave desligada = nenhuma chamada a /api/terms/status
  const termsOn = janelaLigada() && user.role === 'CLIENT';
  const [termsStatus, setTermsStatus] = useState<TermsStatus | null>(null);
  useEffect(() => {
    if (!termsOn) return;
    let vivo = true;
    apiFetch<TermsStatus>('/api/terms/status').then((r) => { if (vivo) setTermsStatus(r); }).catch(() => {});
    return () => { vivo = false; };
  }, [termsOn, user.clientId]);
  const userRole: 'MASTER_AGENCY' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT' =
    user.growthRole === 'CLIENT_OWNER' || user.growthRole === 'CLIENT_ATTENDANT' ? user.growthRole : 'MASTER_AGENCY';
  // Link de entrada (notificação): lido uma vez
  const [entry] = useState(readEntryLink);
  // Agência abre na carteira de clientes; usuário de cliente vai direto ao portal dele
  const [agencyView, setAgencyView] = useState<AgencyView>(() => {
    if (entry.view === 'notifications') return 'notifications';
    if (!clientUser && entry.view === 'tasks' && !isRestrictedUser(user)) return 'tasks';
    if (!clientUser && entry.view === 'push-campaigns' && ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'GESTOR'].includes(user.role)) return 'push-campaigns';
    return clientUser ? 'client-portal' : 'clients';
  });
  // Tela de onde a pessoa veio ao abrir Notificações (o "Voltar" leva de volta)
  const [notificationsReturn, setNotificationsReturn] = useState<AgencyView>(clientUser ? 'client-portal' : 'clients');
  const openNotifications = () => {
    if (agencyView !== 'notifications') setNotificationsReturn(agencyView);
    setAgencyView('notifications');
  };
  const [showChangePassword, setShowChangePassword] = useState(false);
  const canManageUsers = ['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(user.role);
  // Avisos de leads: canais (EvoGo/SMTP) e destinos — só o proprietário
  const isOwner = ['SUPER_ADMIN', 'OWNER'].includes(user.role);
  // Modelos de relatório: escrita no backend para OWNER/ADMIN/GESTOR
  const canEditReportTemplates = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'GESTOR'].includes(user.role);
  // Usuário restrito (equipe com acesso escolhido ou usuário de cliente): só os clientes/áreas liberados
  const restricted = isRestrictedUser(user);
  const accessClients = user.clients ?? [];
  const canManageClients = !restricted;
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [activeClient, setActiveClient] = useState<any>(null);

  // Usuário de cliente nunca sai do portal do próprio cliente (o logo leva de volta ao painel dele)
  const goToAgency = () => {
    if (!clientUser) setAgencyView('clients');
    else if (activeClient) setAgencyView('client-portal');
  };

  // IG.dm-ui: sub-item "Direct do Instagram" sob Automações. directOk = chave do build ligada e servidor sem 404 IG_DM_OFF.
  const [automacoesSub, setAutomacoesSub] = useState<AutomacoesSubTab>('fluxos');
  const [directOk, setDirectOk] = useState(false);
  // Client Portal Tabs
  const [clientTab, setClientTab] = useState<ClientNavTab>('traffic');

  // Abas liberadas para o cliente aberto (null = todas)
  const allowedTabs: ClientNavTab[] | null = activeClient ? allowedModules(user, activeClient.id) : null;
  // O que o usuário vê: abas do build, com tela em routes.ts e liberadas para ele
  const visibleTabs: ClientNavTab[] = [
    ...abasVisiveis(ALL_CLIENT_TABS.filter((t) => t !== 'conhecimento'), allowedTabs, ROTAS),
    ...(abaConhecimentoVisivel(conhecimentoUiLigada(), user.role, allowedTabs) ? (['conhecimento'] as ClientNavTab[]) : []),
  ];
  const visibleTabsKey = visibleTabs.join(',');
  const directClienteId: string | null = activeClient?.id ?? null;
  const podeAutomacoes = visibleTabs.includes('automacoes');
  useEffect(() => {
    setDirectOk(false);
    if (!igDmInboxUiLigada() || !directClienteId || !podeAutomacoes) return;
    let vivo = true;
    criarDirectApi(directClienteId).status()
      .then(() => { if (vivo) setDirectOk(true); })
      .catch((e) => { if (vivo) setDirectOk(!chaveDesligada(e) && !(e && (e as { status?: number }).status === 404)); });
    return () => { vivo = false; };
  }, [directClienteId, podeAutomacoes]);
  const fluxosDisponiveis = igAutomacoesUiLigada() || sugestoesIaLigada();
  // Sem a tela de Fluxos no build, a aba Automações abre direto na caixa de Direct.
  const automacoesSubAtiva: AutomacoesSubTab = directOk && (automacoesSub === 'direct' || !fluxosDisponiveis) ? 'direct' : 'fluxos';
  // Nunca renderiza (nem dispara chamadas de) uma aba não liberada, nem por um quadro
  const shownTab: ClientNavTab | null = visibleTabs.includes(clientTab) ? clientTab : null;

  // Se a aba atual não é liberada, vai para a primeira liberada
  useEffect(() => {
    if (!activeClient) return;
    if (!visibleTabs.includes(clientTab)) {
      const next = pickTab(visibleTabs);
      if (next) setClientTab(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClient?.id, visibleTabsKey, clientTab]);

  // Conta a abertura de aba (o servidor descarta se a contagem estiver desligada)
  const ultimaAbertura = useRef<ChaveAbertura | null>(null);
  useEffect(() => {
    const chave = chaveDaAbertura(activeClient?.id ?? null, shownTab, agencyView);
    if (deveContar(ultimaAbertura.current, chave) && chave) contarAbertura(chave);
    // Tela sem chave zera o ref: voltar a uma tela contada conta de novo
    ultimaAbertura.current = chave;
  }, [activeClient?.id, shownTab, agencyView]);

  // Lembra a última aba usada em cada cliente
  useEffect(() => {
    if (activeClient?.id && shownTab) writeStored(lastTabKey(activeClient.id), shownTab);
  }, [activeClient?.id, shownTab]);

  // Só navega para abas liberadas (ex.: atalhos do dashboard)
  const [crmSubTab, setCrmSubTab] = useState<CrmSubTab>('leads');
  const [whatsappSubTab, setWhatsappSubTab] = useState<WhatsAppSubTab>('groups');
  // Aba do Tráfego pedida por link (notificação/atalho); o painel lê só ao montar
  const [trafficInitialTab, setTrafficInitialTab] = useState<string | null>(null);
  // Só navega para abas liberadas; a subaba (CRM/WhatsApp) é aplicada quando válida
  const goToTab = useCallback(
    (tab: ClientNavTab, subTab?: string): boolean => {
      if (!visibleTabs.includes(tab)) return false;
      setClientTab(tab);
      if (subTab && tab === 'crm' && (CRM_SUB_TABS as string[]).includes(subTab)) setCrmSubTab(subTab as CrmSubTab);
      if (subTab && tab === 'whatsapp' && (WHATSAPP_SUB_TABS as string[]).includes(subTab)) {
        setWhatsappSubTab(subTab as WhatsAppSubTab);
      }
      if (subTab && tab === 'automacoes') setAutomacoesSub(subTab === 'direct' ? 'direct' : 'fluxos');
      if (subTab && tab === 'traffic') setTrafficInitialTab(subTab);
      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleTabsKey],
  );

  // Saiu do Tráfego: o próximo link com aba volta a valer (remonta o painel na aba pedida)
  useEffect(() => {
    if (shownTab !== 'traffic' && trafficInitialTab) setTrafficInitialTab(null);
  }, [shownTab, trafficInitialTab]);

  // "Conversar no chat" do CRM: abre (ou cria) a conversa no backend e leva para WhatsApp > Chat
  const [chatTarget, setChatTarget] = useState<{
    leadId?: string; conversationId?: string; name?: string; phone?: string; returnTo?: { crmSubTab: string; leadId?: string };
  } | null>(null);
  const handleOpenChat = useCallback(
    async (p: { leadId?: string; name: string; phone: string; prefillText?: string; returnTo?: { crmSubTab: CrmSubTab; leadId?: string } }) => {
      if (!activeClient?.id) return;
      if (!visibleTabs.includes('whatsapp')) {
        toast.error(SEM_WHATSAPP);
        return;
      }
      try {
        const res = await fetch('/api/whatsapp/chats/open', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId: activeClient.id, leadId: p.leadId, phone: p.phone, contactName: p.name }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(
            data.error === 'NO_CONNECTED_INSTANCE'
              ? 'Nenhum chip conectado. Conecte um chip no menu WhatsApp antes de iniciar conversas.'
              : data.message || (typeof data.error === 'string' ? data.error : 'Não foi possível abrir a conversa.'),
          );
          return;
        }
        setChatTarget({ ...p, conversationId: data.conversation?.id });
        goToTab('whatsapp', 'chat');
      } catch {
        toast.error('Sem conexão com o servidor. Tente de novo.');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeClient?.id, visibleTabsKey, goToTab],
  );

  // "Abrir onde resolver" das tarefas: o drawer dispara 'growth_navigate' com o link.
  // preventDefault() avisa ao drawer que a navegação foi tratada.
  const inPortal = agencyView === 'client-portal' && Boolean(activeClient);
  // Ref para o listener usar a versão atual sem re-registrar a cada render
  const openPortalRef = useRef<(client: any, tab: ClientNavTab) => void>(() => {});
  useEffect(() => {
    const onNavigate = (e: Event) => {
      const detail = (e as CustomEvent<{ link?: string; clientId?: string | null }>).detail;
      const link = detail?.link;
      if (!link) return;
      const target = parseTaskLink(link);
      if (!target) return;
      if (!(ALL_CLIENT_TABS as string[]).includes(target.tab)) return;
      if (inPortal) {
        if (goToTab(target.tab as ClientNavTab, target.subTab)) e.preventDefault();
        return;
      }
      // Tela "Tarefas" da agência: abre o portal do cliente da tarefa já na aba certa
      if (agencyView === 'tasks' && detail?.clientId) {
        if (target.subTab && target.tab === 'whatsapp' && (WHATSAPP_SUB_TABS as string[]).includes(target.subTab)) {
          setWhatsappSubTab(target.subTab as WhatsAppSubTab);
        }
        if (target.subTab && target.tab === 'crm' && (CRM_SUB_TABS as string[]).includes(target.subTab)) {
          setCrmSubTab(target.subTab as CrmSubTab);
        }
        openPortalRef.current({ id: detail.clientId, name: '' }, target.tab as ClientNavTab);
        e.preventDefault();
      }
    };
    window.addEventListener('growth_navigate', onNavigate);
    return () => window.removeEventListener('growth_navigate', onNavigate);
  }, [inPortal, goToTab, agencyView]);

  // Drawer de navegação (mobile)
  const isDrawerLayout = useMediaQuery(SHELL_DRAWER_QUERY);
  const [navOpen, setNavOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerOpen = isDrawerLayout && navOpen && agencyView === 'client-portal';

  const closeNav = useCallback((restoreFocus = true) => {
    setNavOpen(false);
    if (restoreFocus) {
      // devolve o foco ao botão que abriu o menu
      requestAnimationFrame(() => menuButtonRef.current?.focus());
    }
  }, []);

  // Fecha o drawer ao voltar para desktop ou sair do portal
  useEffect(() => {
    if (!isDrawerLayout || agencyView !== 'client-portal') setNavOpen(false);
  }, [isDrawerLayout, agencyView]);

  // Esc fecha (mesmo com foco fora do drawer) e trava o scroll do body enquanto aberto
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeNav();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [drawerOpen, closeNav]);

  // Navegação a partir do drawer: fecha e leva o foco ao conteúdo
  const handleDrawerNavigate = useCallback(() => {
    if (!isDrawerLayout) return;
    setNavOpen(false);
    requestAnimationFrame(() => {
      const main = document.getElementById('client-main');
      main?.focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    });
  }, [isDrawerLayout]);

  // Load clients on initial mount
  useEffect(() => {
    if (clientUser) {
      if (!user.clientId) return;
      fetch(`/api/clients/${user.clientId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d) {
            const c = d.client || d;
            setActiveClient(c);
            const last = c?.id ? readLastTab(c.id) : undefined;
            if (last && !entry.tab) setClientTab(last);
          }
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

  // Abertura de cliente em andamento (id do pedido; 0 = nenhuma). Só a mais recente vale.
  const abrirSeq = useRef(0);
  const abrindo = useRef(0);
  const handleOpenClientPortal = (client: any, tab?: ClientNavTab) => {
    const pedido = ++abrirSeq.current;
    abrindo.current = pedido;
    // Equipe restrita: o backend usa o cookie como cliente padrão; mantém igual ao cliente aberto
    if (restricted) writeActiveClientCookie(client.id);
    const allowed = (allowedModules(user, client.id) ?? ALL_CLIENT_TABS).filter((t) => ALL_CLIENT_TABS.includes(t));
    // Sem aba pedida: abre na última usada neste cliente ou em Tráfego
    const wanted: ClientNavTab = tab ?? readLastTab(client.id) ?? 'traffic';
    const firstTab = pickTab(allowed, wanted) ?? wanted;
    const open = (c: any) => {
      if (abrirSeq.current !== pedido) return;
      abrindo.current = 0;
      setActiveClient(c);
      setClientTab(firstTab);
      setAgencyView('client-portal');
    };
    fetch(`/api/clients/${client.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => open(d?.client || client))
      .catch(() => open(client));
  };

  openPortalRef.current = handleOpenClientPortal;

  // Link de entrada para o painel de um cliente (ex.: notificação de lead): abre uma vez
  const entryHandled = useRef(false);
  useEffect(() => {
    if (entryHandled.current) return;
    entryHandled.current = true;
    if (entry.view) return;
    const tab = entry.tab && (ALL_CLIENT_TABS as string[]).includes(entry.tab) ? (entry.tab as ClientNavTab) : undefined;
    if (entry.sub && tab === 'crm' && (CRM_SUB_TABS as string[]).includes(entry.sub)) setCrmSubTab(entry.sub as CrmSubTab);
    if (entry.sub && tab === 'whatsapp' && (WHATSAPP_SUB_TABS as string[]).includes(entry.sub)) setWhatsappSubTab(entry.sub as WhatsAppSubTab);
    if (entry.sub && tab === 'automacoes') setAutomacoesSub(entry.sub === 'direct' ? 'direct' : 'fluxos');
    if (entry.sub && tab === 'traffic') setTrafficInitialTab(entry.sub);
    const clienteId = clientUser ? user.clientId : entry.clientId;
    if (entry.conversa && tab === 'whatsapp' && clienteId) {
      if (abasVisiveis(ALL_CLIENT_TABS, allowedModules(user, clienteId), ROTAS).includes('whatsapp')) {
        setWhatsappSubTab('chat');
        setChatTarget({ conversationId: entry.conversa });
      } else {
        toast.error(SEM_WHATSAPP);
      }
    }
    if (clientUser) {
      // Usuário de cliente: só a aba (o cliente é sempre o dele)
      if (tab) setClientTab(tab);
      return;
    }
    if (entry.clientId) handleOpenClientPortal({ id: entry.clientId, name: '' }, tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Endereço ?cliente=&aba=&sub= (D71, D72). Usuário de cliente não leva cliente no endereço.
  const semClienteSeFor = (n: EstadoNav): EstadoNav => (clientUser ? { ...n, cliente: undefined } : n);
  const navGravado = useRef<EstadoNav | null>(null);
  if (!navGravado.current) navGravado.current = semClienteSeFor(lerNav(window.location.search));
  const navAtual: EstadoNav = inPortal
    ? {
        cliente: clientUser ? undefined : activeClient.id,
        aba: shownTab ?? undefined,
        sub: shownTab === 'crm' ? crmSubTab : shownTab === 'whatsapp' ? whatsappSubTab : shownTab === 'automacoes' && automacoesSubAtiva === 'direct' && fluxosDisponiveis ? 'direct' : undefined,
      }
    : {};
  const navUrl = montarNav(navAtual);
  // Esperando o cliente abrir ou a aba valer: não grava, senão o endereço do link se perde
  const navEsperando = agencyView === 'client-portal' && (!activeClient || !shownTab);
  useEffect(() => {
    // abrindo é lido aqui: o link de entrada abre o cliente no mesmo ciclo de efeitos
    if (navEsperando || abrindo.current !== 0) return;
    const antes = navGravado.current ?? {};
    // Aba de histórico (1.17/r): entrar nela grava entrada nova
    aplicarNav(window.history, antes, navAtual, Boolean(navAtual.aba && urlDaAba(navAtual.aba, ROTAS)));
    navGravado.current = navAtual;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navUrl, navEsperando]);

  // Voltar e Avançar: aplica o que está no endereço. O endereço vira o gravado, então não há laço.
  const onPopRef = useRef<() => void>(() => {});
  onPopRef.current = () => {
    const nav = semClienteSeFor(lerNav(window.location.search));
    navGravado.current = nav;
    const aba = nav.aba && (ALL_CLIENT_TABS as string[]).includes(nav.aba) ? (nav.aba as ClientNavTab) : undefined;
    const aplicarAba = () => {
      if (aba) goToTab(aba, nav.sub);
    };
    if (clientUser) {
      if (activeClient) setAgencyView('client-portal');
      aplicarAba();
      return;
    }
    if (!nav.cliente) {
      abrirSeq.current++;
      abrindo.current = 0;
      setAgencyView('clients');
      return;
    }
    if (activeClient?.id === nav.cliente && abrindo.current === 0) {
      setAgencyView('client-portal');
      aplicarAba();
      return;
    }
    if (nav.sub && aba === 'crm' && (CRM_SUB_TABS as string[]).includes(nav.sub)) setCrmSubTab(nav.sub as CrmSubTab);
    if (nav.sub && aba === 'whatsapp' && (WHATSAPP_SUB_TABS as string[]).includes(nav.sub)) setWhatsappSubTab(nav.sub as WhatsAppSubTab);
    if (nav.sub && aba === 'automacoes') setAutomacoesSub(nav.sub === 'direct' ? 'direct' : 'fluxos');
    handleOpenClientPortal({ id: nav.cliente, name: '' }, aba);
  };
  useEffect(() => {
    const onPop = () => onPopRef.current();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Carteira (OWNER/ADMIN): indicadores na lista de clientes e badges de tarefas atrasadas
  const { portfolio, refresh: refreshPortfolio } = usePortfolio(!clientUser && !restricted);
  useEffect(() => {
    if (agencyView === 'clients' || agencyView === 'tasks') refreshPortfolio();
  }, [agencyView, refreshPortfolio]);

  // Seletor de cliente para o dono/administrador (agência sem restrição)
  const [allClients, setAllClients] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    if (clientUser || restricted || agencyView !== 'client-portal') return;
    let cancelled = false;
    fetch('/api/clients')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        const list = Array.isArray(d) ? d : d.clients || [];
        setAllClients(list.map((c: any) => ({ id: c.id, name: c.tradeName || c.name })));
      })
      .catch(() => { /* sem seletor */ });
    return () => { cancelled = true; };
  }, [clientUser, restricted, agencyView]);
  const showOwnerSwitcher = !clientUser && !restricted && allClients.length > 1;

  // Troca de cliente no topo do portal (usuário restrito com mais de um cliente)
  const showClientSwitcher = restricted && accessClients.length > 1;
  const handleSwitchClient = (clientId: string) => {
    if (!clientId || clientId === activeClient?.id) return;
    if (clientUser) {
      // Usuário de cliente: recarrega para /me e todas as telas usarem o novo cliente
      switchActiveClient(clientId);
      return;
    }
    const target = accessClients.find((c) => c.id === clientId) ?? allClients.find((c) => c.id === clientId);
    handleOpenClientPortal({ id: clientId, name: target?.name ?? '' }, clientTab);
  };

  // Usuário restrito sem nenhum cliente liberado
  if (restricted && accessClients.length === 0) {
    return (
      <div className="app-root" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-canvas)', padding: 'var(--space-4)' }}>
        <main className="glass-panel" style={{ width: '100%', maxWidth: '440px', padding: '28px 24px', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', alignItems: 'center' }}>
          <div
            style={{
              width: '40px', height: '40px', borderRadius: 'var(--radius-md)', background: '#0F1626',
              border: '1px solid rgba(16, 185, 129, 0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}
            aria-hidden="true"
          >
            <TrendingUp size={20} color="var(--accent-green)" />
          </div>
          <h1 style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--white)' }}>Olá, {user.name}</h1>
          <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
            Seu usuário ainda não tem acesso a nenhum cliente. Fale com a agência.
          </p>
          <Button type="button" onClick={() => logout()}>
            <LogOut size={14} />
            Sair
          </Button>
        </main>
      </div>
    );
  }

  return (
    <div className="app-root" style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-canvas)' }}>
      {agencyView === 'client-portal' && activeClient && (
        <a
          className="skip-link"
          href="#client-main"
          onClick={(e) => {
            e.preventDefault();
            document.getElementById('client-main')?.focus();
          }}
        >
          Pular para o conteúdo
        </a>
      )}
      {/* Global Top Navbar (Dark GFB Theme) */}
      <header
        className={`app-header${agencyView === 'client-portal' && activeClient ? ' app-header--portal' : ''}`}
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
        <div className="app-header__left" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
          {/* Hamburger (só aparece no layout mobile, dentro do portal do cliente) */}
          {agencyView === 'client-portal' && activeClient && (
            <button
              ref={menuButtonRef}
              type="button"
              className="app-menu-btn"
              onClick={() => setNavOpen((o) => !o)}
              aria-label={drawerOpen ? 'Fechar menu do cliente' : 'Abrir menu do cliente'}
              aria-expanded={drawerOpen}
              aria-controls="client-sidebar"
            >
              <Menu size={20} />
            </button>
          )}
          {/* Logo Mark */}
          <div tabIndex={0} onKeyDown={activateOnKey} role="button"
            className="app-header__brand"
            onClick={goToAgency}
            style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', cursor: 'pointer' }}
          >
            <div
              style={{
                width: '32px',
                height: '32px',
                borderRadius: 'var(--radius-md)',
                background: '#0F1626',
                border: '1px solid rgba(16, 185, 129, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 1px 3px rgba(0, 0, 0, 0.4)',
              }}
            >
              <TrendingUp size={16} color="var(--accent-green)" />
            </div>
            <div className="app-header__wordmark">
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                <span style={{ fontWeight: 800, fontSize: 'var(--fs-lg)', letterSpacing: '-0.02em', color: 'var(--white)' }}>
                  GFB <span style={{ color: 'var(--accent-green)' }}>GROWTH OS</span>
                </span>
              </div>
            </div>
          </div>

          <div className="app-header__sep" style={{ height: '20px', width: '1px', background: 'var(--border-subtle)' }} />

          {/* Active Section Indicator & Breadcrumbs */}
          {agencyView === 'client-portal' && activeClient ? (
            <div className="app-crumbs" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              {!clientUser && (<>
              <button
                className="app-crumbs__back"
                aria-label="Voltar para clientes"
                onClick={goToAgency}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 'var(--space-1)',
                  background: 'rgba(255, 255, 255, 0.05)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                  color: '#94A3B8',
                  borderRadius: 'var(--radius-sm)',
                  padding: '4px 10px',
                  fontSize: 'var(--fs-sm)',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <ArrowLeft size={14} />
                Clientes
              </button>
              <ChevronRight className="app-crumbs__chev" size={14} color="#64748B" />
              </>)}
              {showClientSwitcher || showOwnerSwitcher ? (
                <select
                  className="app-crumbs__switch"
                  aria-label="Trocar de cliente"
                  value={activeClient.id}
                  onChange={(e) => handleSwitchClient(e.target.value)}
                >
                  {!(showOwnerSwitcher ? allClients : accessClients).some((c) => c.id === activeClient.id) && (
                    <option value={activeClient.id}>{activeClient.tradeName || activeClient.name}</option>
                  )}
                  {(showOwnerSwitcher ? allClients : accessClients).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              ) : (
                <span className="app-crumbs__client" style={{ fontWeight: 700, fontSize: 'var(--fs-md)', color: '#F1F5F9' }}>
                  {activeClient.tradeName || activeClient.name}
                </span>
              )}
              <ChevronRight className="app-crumbs__chev" size={14} color="#64748B" />
              <span
                className={`app-crumbs__tab${showClientSwitcher || showOwnerSwitcher ? ' app-crumbs__tab--with-switch' : ''}`}
                style={{
                  fontSize: 'var(--fs-sm)',
                  fontWeight: 700,
                  color: clientTab === 'organic' ? '#F472B6' : 'var(--accent-cyan)',
                  background: clientTab === 'organic' ? 'rgba(244, 114, 182, 0.15)' : 'rgba(56, 189, 248, 0.12)',
                  padding: '2px 8px',
                  borderRadius: '4px',
                }}
              >
                {clientTab === 'organic' ? 'Orgânico (Instagram)' : clientTab === 'traffic' ? 'Tráfego pago' : clientTab === 'tasks' ? 'Tarefas' : clientTab === 'reports' ? 'Relatórios' : clientTab === 'media' ? 'Mídia' : clientTab.charAt(0).toUpperCase() + clientTab.slice(1)}
              </span>
            </div>
          ) : !clientUser ? (
            <nav className="app-agency-nav" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }} aria-label="Seções da agência">
              {[
                { id: 'clients' as AgencyView, label: 'Clientes', icon: LayoutDashboard, show: true },
                { id: 'tasks' as AgencyView, label: 'Tarefas', icon: ListChecks, show: !restricted },
                { id: 'report-templates' as AgencyView, label: 'Modelos de relatório', icon: LayoutTemplate, show: canEditReportTemplates },
                { id: 'users' as AgencyView, label: 'Usuários', icon: Users, show: canManageUsers },
                { id: 'lead-notify' as AgencyView, label: 'Avisos de leads', icon: Bell, show: isOwner && !clientUser },
                { id: 'whatsapp-gateway' as AgencyView, label: 'WhatsApp (gateway)', icon: MessageCircle, show: isOwner && !clientUser },
                { id: 'push-campaigns' as AgencyView, label: 'Notificações personalizadas', icon: Megaphone, show: canEditReportTemplates && !clientUser },
                { id: 'notifications' as AgencyView, label: 'Notificações', icon: BellRing, show: true },
              ]
                .filter((t) => t.show)
                .map((t) => {
                  const active = agencyView === t.id || (t.id === 'clients' && (agencyView === 'new-client' || agencyView === 'edit-client'));
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => (t.id === 'notifications' ? openNotifications() : setAgencyView(t.id))}
                      aria-current={active ? 'page' : undefined}
                      aria-label={t.label}
                      title={t.label}
                      className={active ? 'is-active' : undefined}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--space-2)',
                        padding: '5px 12px',
                        borderRadius: 'var(--radius-sm)',
                        fontSize: 'var(--fs-sm)',
                        fontWeight: 600,
                        cursor: 'pointer',
                        color: active ? '#F8FAFC' : 'var(--text-muted)',
                        background: active ? 'rgba(14, 165, 233, 0.12)' : 'transparent',
                        border: `1px solid ${active ? 'rgba(14, 165, 233, 0.3)' : 'transparent'}`,
                      }}
                    >
                      <Icon size={14} color={active ? '#0EA5E9' : 'currentColor'} />
                      <span className="app-agency-nav__label">{t.label}</span>
                      {t.id === 'tasks' && (portfolio?.totalOverdueTasks ?? 0) > 0 && (
                        <span
                          className="badge badge-rose"
                          style={{ fontSize: 'var(--fs-xs)', padding: '1px 6px' }}
                          title={`${portfolio?.totalOverdueTasks} tarefas atrasadas`}
                          aria-label={`${portfolio?.totalOverdueTasks} tarefas atrasadas`}
                        >
                          {portfolio?.totalOverdueTasks}
                        </span>
                      )}
                    </button>
                  );
                })}
            </nav>
          ) : null}
        </div>

        {/* Right Status & Profile */}
        <div className="app-header__right" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
          {/* Usuário logado */}
          <div className="app-header__user" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', paddingLeft: 'var(--space-2)', borderLeft: '1px solid var(--border-subtle)' }}>
            <div className="app-header__user-text" style={{ textAlign: 'right', lineHeight: 1.2 }}>
              <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: '#E2E8F0' }}>{user.name}</div>
              <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>{user.email}</div>
            </div>
            <Button
              type="button"
              iconOnly
              className={`app-header__bell${agencyView === 'notifications' ? ' is-active' : ''}`}
              onClick={openNotifications}
              title="Notificações"
              aria-label="Notificações"
              aria-current={agencyView === 'notifications' ? 'page' : undefined}
            >
              <BellRing size={14} />
            </Button>
            <Button
              type="button"
              iconOnly
              onClick={() => setShowChangePassword(true)}
              title="Trocar minha senha"
              aria-label="Trocar minha senha"
            >
              <KeyRound size={14} />
            </Button>
            <Button
              type="button"
              iconOnly
              onClick={() => logout()}
              title="Sair"
              aria-label="Sair"
            >
              <LogOut size={14} />
            </Button>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      {agencyView === 'client-portal' && activeClient ? (
        <div className="app-shell" style={{ display: 'flex', flex: 1, minHeight: 'calc(100vh - 58px)' }}>
          {/* Backdrop do drawer (mobile) */}
          {drawerOpen && (
            <div className="app-drawer-backdrop" onClick={() => closeNav()} aria-hidden="true" />
          )}
          {/* Client Left Navigation Sidebar */}
          <ClientSidebar
            activeTab={clientTab}
            onSelectTab={setClientTab}
            crmSubTab={crmSubTab}
            onSelectCrmSubTab={setCrmSubTab}
            whatsappSubTab={whatsappSubTab}
            onSelectWhatsAppSubTab={setWhatsappSubTab}
            directDisponivel={directOk && fluxosDisponiveis}
            automacoesSub={automacoesSubAtiva}
            onSelectAutomacoesSub={setAutomacoesSub}
            clientName={activeClient.tradeName || activeClient.name}
            onSwitchToAgency={goToAgency}
            userRole={userRole}
            currentUserName={user.name || undefined}
            currentUserRoleLabel={GROWTH_ROLE_LABEL[user.growthRole]}
            isDrawer={isDrawerLayout}
            drawerOpen={drawerOpen}
            onRequestClose={() => closeNav()}
            onNavigate={handleDrawerNavigate}
            allowedTabs={visibleTabs}
            overdueTasksCount={portfolio?.byClient[activeClient.id]?.overdueTasks ?? 0}
          />

          {/* Client Main Workspace */}
          <main id="client-main" tabIndex={-1} className="app-main" style={{ flex: 1, minWidth: 0, padding: '24px 28px', overflowY: 'auto', background: 'var(--bg-canvas)', outline: 'none' }}>
            {/* key: o erro de uma aba não trava as outras; trocar de aba ou de cliente reinicia o boundary */}
            {/* 3.8/2: "?" por papel da aba aberta (some sem VITE_HELP_BY_ROLE_ENABLED=1) */}
            {shownTab && <div className="gfb-ajuda-tela"><AjudaPapel key={shownTab} tela={shownTab} /></div>}
            <ErrorBoundary key={`${activeClient.id}:${shownTab ?? 'none'}`}>
              {shownTab === 'organic' && (
                <Suspense
                  fallback={
                    <div role="status" aria-live="polite" style={{ padding: 'var(--space-6)', color: 'var(--text-muted)' }}>
                      Carregando painel orgânico…
                    </div>
                  }
                >
                  <OrganicPanel key={activeClient.id} client={activeClient} userRole={userRole} allowedTabs={allowedModuleTabs(user, activeClient?.id, 'organic')} />
                </Suspense>
              )}
              {shownTab === 'traffic' && (
                <Suspense
                  fallback={
                    <div role="status" aria-live="polite" style={{ padding: 'var(--space-6)', color: 'var(--text-muted)' }}>
                      Carregando painel de tráfego…
                    </div>
                  }
                >
                  <TrafficPanel
                    key={`${activeClient.id}:${trafficInitialTab ?? ''}`}
                    client={activeClient}
                    userRole={userRole}
                    allowedTabs={allowedModuleTabs(user, activeClient?.id, 'traffic')}
                    initialTab={trafficInitialTab}
                  />
                </Suspense>
              )}
              <Suspense fallback={<ScreenFallback />}>
              {shownTab === 'dashboard' && (
                <ClientDashboard
                  key={activeClient.id}
                  clientId={activeClient.id}
                  showCrmLink={visibleTabs.includes('crm')}
                  clientName={activeClient.tradeName || activeClient.name}
                  onNavigateToTab={(tab: ClientNavTab) => goToTab(tab)}
                />
              )}
              {shownTab === 'reports' && (
                <ClientReports
                  key={activeClient.id}
                  clientId={activeClient.id}
                  clientName={activeClient.tradeName || activeClient.name}
                  igAccounts={Array.isArray(activeClient.selectedInstagramAccounts) ? activeClient.selectedInstagramAccounts : []}
                  // Papel da agência e módulo de tarefas liberado no cliente (mesmo critério da aba Tarefas)
                  canManageTasks={userRole === 'MASTER_AGENCY' && visibleTabs.includes('tasks')}
                />
              )}
              {shownTab === 'crm' && (
                <ClientCrm
                  key={activeClient.id}
                  clientId={activeClient.id}
                  clientName={activeClient.tradeName || activeClient.name}
                  userRole={userRole}
                  subTab={crmSubTab}
                  onChangeSubTab={setCrmSubTab}
                  onOpenChat={handleOpenChat}
                />
              )}
              {shownTab === 'automacoes' && automacoesSubAtiva === 'direct' && (
                <DirectInbox key={`dm-${activeClient.id}`} clientId={activeClient.id} clientName={activeClient.tradeName || activeClient.name} />
              )}
              {shownTab === 'automacoes' && automacoesSubAtiva === 'fluxos' && igAutomacoesUiLigada() && (
                <AutomationsPanel key={activeClient.id} clientId={activeClient.id} clientName={activeClient.tradeName || activeClient.name} role={user.role} />
              )}
              {shownTab === 'automacoes' && automacoesSubAtiva === 'fluxos' && sugestoesIaLigada() && (
                <SugestoesPanel key={`sug-${activeClient.id}`} clientId={activeClient.id} clientName={activeClient.tradeName || activeClient.name} role={user.role} />
              )}
              {shownTab === 'conhecimento' && (
                <ConhecimentoPanel key={`kb-${activeClient.id}`} clientId={activeClient.id} clientName={activeClient.tradeName || activeClient.name} role={user.role} userId={user.id} organizationId={user.organization?.id ?? null} />
              )}
              {shownTab === 'whatsapp' && (
                <ClientWhatsApp
                  key={activeClient.id}
                  clientId={activeClient.id}
                  subTab={whatsappSubTab}
                  onChangeSubTab={setWhatsappSubTab}
                  chatTarget={chatTarget}
                  onChatTargetConsumed={() => setChatTarget(null)}
                  onNavigateToCrmLead={(_leadId, sub) => goToTab('crm', sub)}
                />
              )}
              {shownTab === 'media' && (
                <ClientMedia key={activeClient.id} clientId={activeClient.id} canDelete={userRole !== 'CLIENT_ATTENDANT'} />
              )}
              {shownTab === 'tasks' && (
                <ClientMiniClickUp
                  key={activeClient.id}
                  clientId={activeClient.id}
                  clientName={activeClient.tradeName || activeClient.name}
                  userRole={userRole}
                  canManageRoutines={!restricted}
                />
              )}
              </Suspense>
              {visibleTabs.length === 0 && (
                <div className="glass-panel" style={{ maxWidth: '520px', margin: '40px auto', padding: '28px', textAlign: 'center' }}>
                  <h2 style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--white)', marginBottom: 'var(--space-2)' }}>Nenhuma área liberada</h2>
                  <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)' }}>
                    Seu acesso a este cliente ainda não inclui nenhuma área. Fale com a agência.
                  </p>
                </div>
              )}
            </ErrorBoundary>
          </main>
        </div>
      ) : (
        <main className="app-main app-main--agency" style={{ flex: 1, minWidth: 0, padding: '32px 28px' }}>
          <ErrorBoundary key={agencyView}>
            <Suspense fallback={<ScreenFallback />}>
            {clientUser && !activeClient && agencyView !== 'notifications' && (
              <div className="glass-panel" style={{ maxWidth: '520px', margin: '40px auto', padding: '28px', textAlign: 'center' }}>
                <h2 style={{ fontSize: 'var(--fs-xl)', fontWeight: 700, color: 'var(--white)', marginBottom: 'var(--space-2)' }}>
                  {user.clientId ? 'Carregando seu painel…' : 'Seu acesso ainda não está vinculado a um cliente'}
                </h2>
                {!user.clientId && (
                  <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)' }}>Peça para a agência vincular seu usuário a um cliente.</p>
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
                  if (!canManageClients) {
                    handleOpenClientPortal(client);
                    return;
                  }
                  setSelectedClientId(client.id);
                  setAgencyView('edit-client');
                }}
                canManageClients={canManageClients}
                onOpenOrganic={(client) => {
                  // Abre na última aba usada neste cliente (ou em Tráfego)
                  handleOpenClientPortal(client);
                }}
                portfolio={portfolio}
                onRefreshPortfolio={refreshPortfolio}
              />
            )}
            {agencyView === 'users' && canManageUsers && <UsersAdmin currentUserId={user.id} />}
            {agencyView === 'report-templates' && !clientUser && canEditReportTemplates && <ReportTemplates canEdit={canEditReportTemplates} />}
            {agencyView === 'lead-notify' && isOwner && !clientUser && <LeadNotifyAdmin />}
            {agencyView === 'whatsapp-gateway' && isOwner && !clientUser && <WhatsAppGatewayAdmin />}
            {agencyView === 'notifications' && (
              <NotificationsSettings
                clientUser={clientUser}
                onBack={() => setAgencyView(notificationsReturn === 'notifications' ? (clientUser ? 'client-portal' : 'clients') : notificationsReturn)}
              />
            )}
            {agencyView === 'push-campaigns' && !clientUser && canEditReportTemplates && <PushCampaigns currentUserId={user.id} />}
            {agencyView === 'tasks' && !clientUser && !restricted && (
              <TaskBoard scope={AGENCY_TASK_SCOPE} viewerRole={userRole} canManageRoutines={!restricted} />
            )}
            {agencyView === 'new-client' && canManageClients && (
              <ClientRegistration
                podeEncerrar={user.role === 'OWNER'}
                onClientCreated={handleClientSaved}
                onCancel={() => setAgencyView('clients')}
              />
            )}
            {agencyView === 'edit-client' && canManageClients && (
              <ClientRegistration
                podeEncerrar={user.role === 'OWNER'}
                clientId={selectedClientId}
                onClientCreated={handleClientSaved}
                onCancel={() => {
                  setSelectedClientId(null);
                  setAgencyView('clients');
                }}
              />
            )}
            </Suspense>
          </ErrorBoundary>
        </main>
      )}
      <InstallBanner />
      {precisaAceitar({ role: user.role, status: termsStatus, ligada: termsOn }) && termsStatus && (
        <TermsAcceptModal versao={termsStatus.versao} onAccepted={() => setTermsStatus({ ...termsStatus, aceito: true })} />
      )}
      {showChangePassword && (
        <Suspense fallback={null}>
          <ChangePasswordModal onClose={() => setShowChangePassword(false)} />
        </Suspense>
      )}
    </div>
  );
}

export default App;
