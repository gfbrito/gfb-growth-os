import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { limparArmazemKb } from './components/conhecimento/conhecimento';
import { TrendingUp, LogIn, Loader2 } from 'lucide-react';
import { Button } from './components/ui/Button';

export type GrowthRole = 'MASTER_AGENCY' | 'AGENCY_OPERATOR' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
  role: string;
  growthRole: GrowthRole;
  clientId: string | null;
  clientName: string | null;
  clientSlug: string | null;
  organization: { id: string; name: string; slug: string } | null;
  /**
   * Clientes que o usuário pode acessar e, em cada um, as áreas liberadas.
   * null = irrestrito (proprietário/administrador vê todos os clientes e áreas).
   */
  clients?: AccessClient[] | null;
}

/** Áreas (módulos) do portal do cliente. Mesmas chaves das abas do ClientSidebar. */
export const MODULE_KEYS = ['dashboard', 'organic', 'traffic', 'tasks', 'reports', 'crm', 'automacoes', 'whatsapp', 'media'] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

/**
 * Abas dos módulos que têm abas (mesmas chaves do backend e dos painéis).
 * Permissão "<módulo>:<aba>" libera só aquela aba; a chave do módulo libera todas.
 */
export const MODULE_TABS = {
  traffic: ['visao_geral', 'campanhas', 'criativos', 'leads', 'publicos', 'status', 'configuracoes'],
  organic: ['visao_geral', 'conteudos', 'ranking', 'reels', 'stories', 'publico', 'comentarios', 'desempenho'],
} as const;
export type TabModule = keyof typeof MODULE_TABS;
export type TabKeyOf<M extends TabModule> = (typeof MODULE_TABS)[M][number];
/** Chave gravada no acesso: módulo inteiro ou "<módulo>:<aba>". */
export type AccessKey = ModuleKey | `${TabModule}:${string}`;

export const isTabModule = (m: string): m is TabModule => Object.prototype.hasOwnProperty.call(MODULE_TABS, m);

/** O módulo aparece se a lista tem o módulo inteiro ou alguma aba dele. */
export const grantsModule = (keys: readonly string[], m: ModuleKey) =>
  keys.includes(m) || keys.some((k) => k.startsWith(`${m}:`));

export interface AccessClient {
  id: string;
  name: string;
  slug: string;
  modules: AccessKey[];
}

export const isClientUser = (u: AuthUser) => u.growthRole === 'CLIENT_OWNER' || u.growthRole === 'CLIENT_ATTENDANT';

/** Dono/administrador da agência: sem lista de clientes (mesmo critério do backend, isFullAccess). */
export const isFullAccessUser = (u: AuthUser) => !Array.isArray(u.clients) && ['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(u.role);

/** Atendente (COLLABORATOR): opera, mas o backend nega excluir, exportar, importar e configurar. */
export const isAttendantUser = (u: AuthUser) => u.growthRole === 'CLIENT_ATTENDANT';

export const AuthUserContext = createContext<AuthUser | null>(null);

/**
 * Capacidades do usuário logado, para esconder ou desabilitar (com explicação) o que o backend nega.
 * O backend continua sendo a barreira real; isto só evita botões que respondem 403.
 */
export function useCapabilities() {
  const user = useContext(AuthUserContext);
  const attendant = user ? isAttendantUser(user) : false;
  return {
    isAttendant: attendant,
    isClientUser: user ? isClientUser(user) : false,
    /** Excluir, exportar, importar e configurar (denyAttendant no backend). */
    canManage: !attendant,
    /** Webhooks de venda do CRM (denyNotFullAccess no backend). */
    isFullAccess: user ? isFullAccessUser(user) : false,
  };
}

/** Texto padrão do botão desabilitado para o atendente. */
export const ATTENDANT_HINT = 'Disponível para o dono da conta ou a agência.';

/** Usuário preso a uma lista de clientes/áreas (tudo que não é proprietário/administrador). */
export const isRestrictedUser = (u: AuthUser) => Array.isArray(u.clients);

/**
 * Áreas liberadas para o usuário num cliente. null = todas (usuário irrestrito).
 * Cliente fora da lista do usuário restrito => [] (nenhuma).
 */
export function allowedModules(user: AuthUser, clientId: string | null | undefined): ModuleKey[] | null {
  if (!Array.isArray(user.clients)) return null;
  if (!clientId) return [];
  const entry = user.clients.find((c) => c.id === clientId);
  if (!entry) return [];
  return MODULE_KEYS.filter((k) => grantsModule(entry.modules, k));
}

/**
 * Abas liberadas de um módulo com abas, na ordem do painel. null = todas
 * (irrestrito ou módulo inteiro); [] = nenhuma.
 */
export function allowedTabs<M extends TabModule>(user: AuthUser, clientId: string | null | undefined, module: M): TabKeyOf<M>[] | null {
  if (!Array.isArray(user.clients)) return null;
  const entry = clientId ? user.clients.find((c) => c.id === clientId) : undefined;
  if (!entry) return [];
  if (entry.modules.includes(module)) return null;
  return (MODULE_TABS[module] as readonly TabKeyOf<M>[]).filter((t) => entry.modules.includes(`${module}:${t}` as AccessKey));
}

export const ACTIVE_CLIENT_COOKIE = 'gfb_active_client';

/** Grava o cliente ativo no cookie lido pelo backend (sem recarregar). */
export function writeActiveClientCookie(clientId: string) {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${ACTIVE_CLIENT_COOKIE}=${encodeURIComponent(clientId)}; path=/; SameSite=Lax; max-age=31536000${secure}`;
}

/**
 * Troca o cliente ativo: grava o cookie e recarrega o app, para que /api/auth/me
 * e todas as telas passem a usar o novo cliente.
 */
export function setActiveClient(clientId: string) {
  writeActiveClientCookie(clientId);
  window.location.reload();
}

const AUTH_EXPIRED_EVENT = 'gfb:auth-expired';
const nativeFetch = window.fetch.bind(window);

/**
 * Intercepta o fetch global: se uma chamada à API voltar 401, tenta renovar a
 * sessão uma vez (refresh_token) e repete a chamada. Se não der, avisa o app
 * para mostrar a tela de login. Os cookies httpOnly vão automaticamente
 * (mesma origem).
 */
let refreshing: Promise<boolean> | null = null;
function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = nativeFetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => {
        setTimeout(() => (refreshing = null), 0);
      });
  }
  return refreshing;
}

export function installAuthFetch() {
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const isApi = url.startsWith('/api/') || url.startsWith(`${window.location.origin}/api/`);
    const isAuthCall = url.includes('/api/auth/');
    const res = await nativeFetch(input, init);
    if (!isApi || isAuthCall || res.status !== 401) return res;

    if (await refreshSession()) return nativeFetch(input, init);
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    return res;
  };
}

async function fetchMe(): Promise<AuthUser | null> {
  let r = await nativeFetch('/api/auth/me', { credentials: 'same-origin' });
  if (r.status === 401 && (await refreshSession())) {
    r = await nativeFetch('/api/auth/me', { credentials: 'same-origin' });
  }
  if (!r.ok) return null;
  const data = await r.json();
  return data.user as AuthUser;
}

export async function logout() {
  limparArmazemKb(typeof sessionStorage === 'undefined' ? null : sessionStorage); // 6.6/2: rascunhos da Base da IA não ficam no navegador
  await nativeFetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  window.location.reload();
}

function LoginPage({ onLoggedIn }: { onLoggedIn: (u: AuthUser) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [esqueci, setEsqueci] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const r = await nativeFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ email, password }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError(data.error || 'Não foi possível entrar. Tente novamente.');
        return;
      }
      onLoggedIn(data.user);
    } catch {
      setError('Sem conexão com o servidor. Tente novamente.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-canvas)', padding: 'var(--space-4)' }}>
      <form
        onSubmit={submit}
        className="glass-panel"
        style={{ width: '100%', maxWidth: '380px', padding: '32px 28px', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-2)' }}>
          <div
            style={{
              width: '36px', height: '36px', borderRadius: 'var(--radius-md)', background: '#0F1626',
              border: '1px solid rgba(16, 185, 129, 0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}
          >
            <TrendingUp size={20} color="var(--accent-green)" />
          </div>
          <span style={{ fontWeight: 800, fontSize: 'var(--fs-xl)', letterSpacing: '-0.02em', color: 'var(--white)' }}>
            GFB <span style={{ color: 'var(--accent-green)' }}>GROWTH OS</span>
          </span>
        </div>

        <label className="gfb-field">
          E-mail
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className="gfb-input" autoFocus />
        </label>
        <label className="gfb-field">
          Senha
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="gfb-input" />
        </label>

        {error && (
          <div role="alert" style={{ fontSize: 'var(--fs-md)', color: 'var(--accent-rose)', background: 'var(--accent-rose-bg)', border: '1px solid var(--accent-rose-border)', borderRadius: 'var(--radius-sm)', padding: '8px 10px' }}>
            {error}
          </div>
        )}

        <Button type="submit" variant="primary" disabled={loading} style={{ justifyContent: 'center' }}>
          {loading ? <Loader2 size={16} className="animate-spin" /> : <LogIn size={16} />}
          {loading ? 'Entrando…' : 'Entrar'}
        </Button>

        <button
          type="button"
          aria-expanded={esqueci}
          onClick={() => setEsqueci((v) => !v)}
          style={{ alignSelf: 'center', background: 'transparent', border: 'none', cursor: 'pointer', padding: '2px 4px', fontSize: 'var(--fs-sm)', color: 'var(--text-muted)', textDecoration: 'underline' }}
        >
          Esqueci a senha
        </button>
        {esqueci && (
          <div role="status" style={{ fontSize: 'var(--fs-md)', color: 'var(--text-muted)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', padding: '8px 10px' }}>
            Peça um link novo a quem cuida da sua conta na agência.
          </div>
        )}
      </form>
    </div>
  );
}

/** Mostra a tela de login até existir uma sessão válida; depois renderiza o app. */
export function AuthGate({ children }: { children: (user: AuthUser) => React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);

  const check = useCallback(() => {
    fetchMe()
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    check();
    const onExpired = () => setUser(null);
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  }, [check]);

  if (checking) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-canvas)' }}>
        <Loader2 size={20} color="var(--accent-green)" className="animate-spin" />
      </div>
    );
  }
  if (!user) return <LoginPage onLoggedIn={setUser} />;
  return <AuthUserContext.Provider value={user}>{children(user)}</AuthUserContext.Provider>;
}
