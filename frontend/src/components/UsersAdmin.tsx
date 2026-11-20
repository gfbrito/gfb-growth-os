import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, X, Loader2, KeyRound, RefreshCw, Copy, Check, UserX, UserCheck, Trash2 } from 'lucide-react';
import { MODULE_KEYS, MODULE_TABS, grantsModule, isTabModule, type AccessKey, type ModuleKey, type TabModule } from '../auth';
import { toast } from './ui/Toast';
import { confirmDialog } from './ui/ConfirmDialog';

type Role = 'OWNER' | 'ADMIN' | 'GESTOR' | 'CLIENT' | 'COLLABORATOR';

interface UserRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  isActive: boolean;
  createdAt: string;
  clients: { id: string; name: string }[];
  /** Acesso por cliente/área. Vazio para proprietário/administrador (acesso total). */
  access?: AccessRow[];
}

interface AccessRow {
  clientId: string;
  clientName?: string;
  /** Módulo inteiro ("traffic") ou só algumas abas ("traffic:leads"). */
  modules: AccessKey[];
}

interface ClientOption {
  id: string;
  name: string;
}

interface TabOption {
  /** Chave gravada: "<módulo>:<aba>". */
  key: AccessKey;
  tab: string;
  label: string;
}

interface ModuleOption {
  key: ModuleKey;
  label: string;
  /** Só para módulos com abas (tráfego, orgânico). */
  tabs?: TabOption[];
}

const ROLE_INFO: Record<Role, { label: string; group: 'agency' | 'client'; hint: string; color: string }> = {
  OWNER: { label: 'Proprietário', group: 'agency', hint: 'Acesso total a todos os clientes e aos usuários', color: '#10B981' },
  ADMIN: { label: 'Administrador', group: 'agency', hint: 'Acesso total a todos os clientes; gerencia usuários', color: '#0EA5E9' },
  GESTOR: { label: 'Equipe da agência (acesso escolhido)', group: 'agency', hint: 'Trabalha só nos clientes e áreas marcados abaixo', color: '#6366F1' },
  CLIENT: { label: 'Cliente — dono da conta', group: 'client', hint: 'Vê o painel dos clientes e áreas marcados abaixo', color: '#F59E0B' },
  COLLABORATOR: { label: 'Cliente — atendente', group: 'client', hint: 'Atendimento: vê só as áreas marcadas abaixo', color: '#F472B6' },
};

const CLIENT_ROLES: Role[] = ['CLIENT', 'COLLABORATOR'];

/** Preset do backend (users.routes): dono da conta = orgânico, tráfego e tarefas; atendente = orgânico e tráfego; demais = tudo. */
function presetModules(role: Role): AccessKey[] {
  if (role === 'CLIENT') return ['organic', 'traffic', 'tasks'];
  if (role === 'COLLABORATOR') return ['organic', 'traffic'];
  return [...MODULE_KEYS];
}
const UNRESTRICTED_ROLES: Role[] = ['OWNER', 'ADMIN'];

/** Rótulos completos (usados se a API não mandar a lista). */
const DEFAULT_MODULES: ModuleOption[] = [
  { key: 'dashboard', label: 'Visão geral' },
  { key: 'organic', label: 'Orgânico (Instagram)' },
  { key: 'traffic', label: 'Tráfego pago' },
  { key: 'tasks', label: 'Tarefas' },
  { key: 'reports', label: 'Relatórios' },
  { key: 'crm', label: 'CRM e vendas' },
  { key: 'whatsapp', label: 'WhatsApp e lançamentos' },
  { key: 'media', label: 'Mídia' },
];

/** Rótulos das abas (usados se a API não mandar a lista). */
const DEFAULT_TAB_LABELS: { [M in TabModule]: Record<(typeof MODULE_TABS)[M][number], string> } = {
  traffic: {
    visao_geral: 'Visão geral', campanhas: 'Campanhas', criativos: 'Criativos', leads: 'Leads',
    publicos: 'Públicos', status: 'Status', configuracoes: 'Configurações',
  },
  organic: {
    visao_geral: 'Visão geral', conteudos: 'Conteúdos', ranking: 'Ranking', reels: 'Reels',
    stories: 'Stories', publico: 'Público', comentarios: 'Comentários', desempenho: 'Desempenho',
  },
};

function defaultTabs(m: TabModule): TabOption[] {
  const labels = DEFAULT_TAB_LABELS[m] as Record<string, string>;
  return MODULE_TABS[m].map((t) => ({ key: `${m}:${t}` as AccessKey, tab: t, label: labels[t] }));
}

/** Lista do módulo com as abas (as que a API mandou ou as padrão). */
function withTabs(list: ModuleOption[]): ModuleOption[] {
  return list.map((m) => (isTabModule(m.key) && !(Array.isArray(m.tabs) && m.tabs.length) ? { ...m, tabs: defaultTabs(m.key) } : m));
}

/** Ordem estável e sem redundância: módulos inteiros, depois abas de módulos não inteiros. */
function normalizeKeys(keys: readonly string[]): AccessKey[] {
  const mods = MODULE_KEYS.filter((k) => keys.includes(k));
  const tabs = (Object.keys(MODULE_TABS) as TabModule[]).flatMap((m) =>
    mods.includes(m) ? [] : MODULE_TABS[m].map((t) => `${m}:${t}`).filter((k) => keys.includes(k)),
  );
  return [...mods, ...(tabs as AccessKey[])];
}

/** Rótulos curtos para o resumo da tabela. */
const MODULE_SHORT: Record<ModuleKey, string> = {
  dashboard: 'Visão geral',
  organic: 'Orgânico',
  traffic: 'Tráfego',
  tasks: 'Tarefas',
  reports: 'Relatórios',
  crm: 'CRM',
  whatsapp: 'WhatsApp',
  media: 'Mídia',
};

/** Acesso atual do usuário (com fallback para o campo legado `clients` = tudo liberado). */
function accessOf(u: UserRow): AccessRow[] {
  if (u.access) return u.access;
  return u.clients.map((c) => ({ clientId: c.id, clientName: c.name, modules: [...MODULE_KEYS] }));
}

function accessSummary(u: UserRow): string[] {
  if (UNRESTRICTED_ROLES.includes(u.role)) return ['Todos os clientes'];
  const rows = accessOf(u);
  if (rows.length === 0) return ['Nenhum cliente'];
  return rows.map((a) => {
    const name = a.clientName || 'Cliente';
    if (MODULE_KEYS.every((k) => a.modules.includes(k))) return `${name}: tudo`;
    if (a.modules.length === 0) return `${name}: nenhuma área`;
    const parts = MODULE_KEYS.filter((k) => grantsModule(a.modules, k)).map((k) => {
      if (a.modules.includes(k) || !isTabModule(k)) return MODULE_SHORT[k];
      const labels = DEFAULT_TAB_LABELS[k] as Record<string, string>;
      const tabs = MODULE_TABS[k].filter((t) => a.modules.includes(`${k}:${t}` as AccessKey)).map((t) => labels[t]);
      return `${MODULE_SHORT[k]} (só ${tabs.join(', ')})`;
    });
    return `${name}: ${parts.join(', ')}`;
  });
}

const quickBtnStyle: React.CSSProperties = {
  padding: '4px 10px',
  borderRadius: '6px',
  fontSize: '0.72rem',
  fontWeight: 600,
  cursor: 'pointer',
  color: '#E2E8F0',
  background: 'rgba(255,255,255,0.05)',
  border: '1px solid rgba(255,255,255,0.12)',
  fontFamily: 'inherit',
};

/** Editor de acesso: clientes que o usuário vê e, em cada um, as áreas liberadas. */
function AccessEditor({
  value,
  onChange,
  clients,
  modules,
  role,
}: {
  value: AccessRow[];
  onChange: (rows: AccessRow[]) => void;
  clients: ClientOption[];
  modules: ModuleOption[];
  role: Role;
}) {
  const [openTabs, setOpenTabs] = useState<Record<string, boolean>>({});
  const update = (clientId: string, mods: readonly string[]) =>
    onChange(value.map((a) => (a.clientId === clientId ? { ...a, modules: normalizeKeys(mods) } : a)));
  /** Marca o módulo inteiro; desmarcar tira o módulo e todas as abas dele. */
  const toggle = (row: AccessRow, key: ModuleKey) =>
    update(
      row.clientId,
      grantsModule(row.modules, key)
        ? row.modules.filter((m) => m !== key && !m.startsWith(`${key}:`))
        : [...row.modules, key],
    );
  /** "Todas as abas" = chave do módulo; escolher abas grava "<módulo>:<aba>". */
  const setAllTabs = (row: AccessRow, m: TabModule) =>
    update(row.clientId, [...row.modules.filter((k) => !k.startsWith(`${m}:`)), m]);
  const toggleTab = (row: AccessRow, m: TabModule, tabKey: AccessKey) => {
    const all = MODULE_TABS[m].map((t) => `${m}:${t}`);
    const current = row.modules.includes(m) ? all : row.modules.filter((k) => k.startsWith(`${m}:`));
    const next = current.includes(tabKey) ? current.filter((k) => k !== tabKey) : [...current, tabKey];
    const rest = row.modules.filter((k) => k !== m && !k.startsWith(`${m}:`));
    // Todas marcadas volta a ser o módulo inteiro (inclui abas que vierem a existir)
    update(row.clientId, next.length === all.length ? [...rest, m] : [...rest, ...next]);
  };
  const setClient = (c: ClientOption, on: boolean) =>
    onChange(
      on
        ? [...value.filter((a) => a.clientId !== c.id), { clientId: c.id, clientName: c.name, modules: presetModules(role) }]
        : value.filter((a) => a.clientId !== c.id),
    );
  // Clientes que só existem no acesso salvo (ex.: lista ainda carregando) também aparecem
  const all: ClientOption[] = [
    ...clients,
    ...value.filter((a) => !clients.some((c) => c.id === a.clientId)).map((a) => ({ id: a.clientId, name: a.clientName || 'Cliente' })),
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-muted)' }}>
        A quais clientes e áreas este usuário terá acesso?
      </div>
      {all.length === 0 && (
        <span style={{ fontSize: '0.75rem', color: 'var(--accent-amber)' }}>Cadastre um cliente antes de dar acesso a clientes.</span>
      )}
      {value.length === 0 && all.length > 0 && (
        <div style={{ fontSize: '0.75rem', color: CLIENT_ROLES.includes(role) ? 'var(--accent-amber)' : 'var(--text-dim)' }}>
          {CLIENT_ROLES.includes(role)
            ? 'Marque pelo menos um cliente.'
            : 'Nenhum cliente marcado: o usuário entra, mas não vê nada até você liberar algum.'}
        </div>
      )}
      {all.map((c) => {
        const row = value.find((a) => a.clientId === c.id);
        const on = Boolean(row);
        const empty = on && row!.modules.length === 0;
        return (
          <div
            key={c.id}
            role="group"
            aria-label={`Acesso a ${c.name}`}
            style={{
              minWidth: 0,
              border: `1px solid ${empty ? 'rgba(245, 158, 11, 0.45)' : on ? 'rgba(16, 185, 129, 0.45)' : 'rgba(255,255,255,0.1)'}`,
              borderRadius: '8px',
              padding: '10px 12px',
              background: on ? 'rgba(16, 185, 129, 0.05)' : 'rgba(255,255,255,0.02)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', minWidth: 0, flex: '1 1 160px' }}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => setClient(c, e.target.checked)}
                  style={{ width: '17px', height: '17px', accentColor: '#10B981', flex: '0 0 auto', margin: 0 }}
                />
                <span style={{ fontSize: '0.86rem', fontWeight: 700, color: '#F1F5F9', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.name}
                </span>
              </label>
              {on && (
                <>
                  <button type="button" style={quickBtnStyle} onClick={() => update(c.id, [...MODULE_KEYS])} aria-label={`Liberar tudo em ${c.name}`}>
                    Tudo
                  </button>
                  <button type="button" style={quickBtnStyle} onClick={() => update(c.id, ['organic'])} aria-label={`Liberar só o Orgânico em ${c.name}`}>
                    Só Orgânico
                  </button>
                </>
              )}
            </div>
            {on && (
              <>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', margin: '8px 0 2px' }}>Áreas que ele vê neste cliente:</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: '4px 10px' }}>
                  {modules.map((m) => {
                    const granted = grantsModule(row!.modules, m.key);
                    const partial = granted && !row!.modules.includes(m.key);
                    return (
                      <label key={m.key} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', color: '#E2E8F0', padding: '5px 0', cursor: 'pointer', minWidth: 0 }}>
                        <input
                          type="checkbox"
                          checked={granted}
                          ref={(el) => { if (el) el.indeterminate = partial; }}
                          onChange={() => toggle(row!, m.key)}
                          style={{ width: '16px', height: '16px', accentColor: '#10B981', flex: '0 0 auto', margin: 0 }}
                        />
                        <span style={{ minWidth: 0 }}>
                          {m.label}
                          {partial && <span style={{ color: 'var(--text-dim)', fontSize: '0.7rem' }}> · algumas abas</span>}
                        </span>
                      </label>
                    );
                  })}
                </div>
                {modules
                  .filter((m) => isTabModule(m.key) && m.tabs?.length && grantsModule(row!.modules, m.key))
                  .map((m) => {
                    const mk = m.key as TabModule;
                    const panelKey = `${c.id}:${mk}`;
                    const full = row!.modules.includes(mk);
                    const expanded = openTabs[panelKey] ?? !full;
                    const panelId = `tabs-${c.id}-${mk}`;
                    return (
                      <div key={mk} style={{ marginTop: '6px', borderTop: '1px dashed rgba(255,255,255,0.08)', paddingTop: '6px' }}>
                        <button
                          type="button"
                          aria-expanded={expanded}
                          aria-controls={panelId}
                          onClick={() => setOpenTabs((o) => ({ ...o, [panelKey]: !expanded }))}
                          style={{ ...quickBtnStyle, background: 'transparent', border: 'none', padding: '2px 0', color: 'var(--text-muted)' }}
                        >
                          {expanded ? '▾' : '▸'} Escolher abas de {m.label}
                          <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>
                            {' '}· {full ? 'todas' : `${row!.modules.filter((k) => k.startsWith(`${mk}:`)).length} de ${m.tabs!.length}`}
                          </span>
                        </button>
                        {expanded && (
                          <div id={panelId} role="group" aria-label={`Abas de ${m.label} em ${c.name}`} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: '2px 10px', padding: '4px 0 0 14px' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.78rem', color: '#E2E8F0', padding: '4px 0', cursor: 'pointer', fontWeight: 600 }}>
                              <input
                                type="checkbox"
                                checked={full}
                                onChange={() => (full ? undefined : setAllTabs(row!, mk))}
                                disabled={full}
                                style={{ width: '15px', height: '15px', accentColor: '#10B981', flex: '0 0 auto', margin: 0 }}
                              />
                              Todas as abas
                            </label>
                            {m.tabs!.map((t) => (
                              <label key={t.key} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.78rem', color: '#CBD5E1', padding: '4px 0', cursor: 'pointer', minWidth: 0 }}>
                                <input
                                  type="checkbox"
                                  checked={full || row!.modules.includes(t.key)}
                                  onChange={() => toggleTab(row!, mk, t.key)}
                                  style={{ width: '15px', height: '15px', accentColor: '#10B981', flex: '0 0 auto', margin: 0 }}
                                />
                                <span style={{ minWidth: 0 }}>{t.label}</span>
                              </label>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                {empty && (
                  <div style={{ fontSize: '0.72rem', color: 'var(--accent-amber)', marginTop: '6px' }}>
                    Marque pelo menos uma área para este cliente.
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '9px 12px',
  background: '#0B0F19',
  border: '1px solid rgba(255,255,255,0.12)',
  borderRadius: '8px',
  color: '#F8FAFC',
  fontSize: '0.85rem',
  fontFamily: 'inherit',
  outline: 'none',
  boxSizing: 'border-box',
};

const labelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  fontSize: '0.75rem',
  fontWeight: 600,
  color: 'var(--text-muted)',
};

function generatePassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint32Array(14);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

async function readError(r: Response): Promise<string> {
  const data = await r.json().catch(() => ({}));
  return data.error || 'Não foi possível salvar. Tente novamente.';
}

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(2, 6, 15, 0.7)', zIndex: 100,
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
      }}
    >
      <div className="glass-panel" style={{ width: '100%', maxWidth: wide ? '580px' : '460px', padding: '24px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '18px' }}>
          <h3 style={{ fontSize: '1rem', fontWeight: 700, color: '#fff' }}>{title}</h3>
          <button type="button" onClick={onClose} aria-label="Fechar" className="btn btn-secondary" style={{ padding: '4px 6px' }}>
            <X size={14} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" style={{ fontSize: '0.8rem', color: 'var(--accent-rose)', background: 'var(--accent-rose-bg)', border: '1px solid var(--accent-rose-border)', borderRadius: '6px', padding: '8px 10px' }}>
      {message}
    </div>
  );
}

/** Campo de senha com botão de gerar e copiar. */
function PasswordField({ value, onChange, label, required }: { value: string; onChange: (v: string) => void; label: string; required?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (!value) return;
    navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <label style={labelStyle}>
      {label}
      <div style={{ display: 'flex', gap: '6px' }}>
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required={required}
          minLength={value || required ? 10 : undefined}
          autoComplete="new-password"
          placeholder="Mínimo de 10 caracteres"
          style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }}
        />
        <button type="button" className="btn btn-secondary" title="Gerar senha" aria-label="Gerar senha" onClick={() => onChange(generatePassword())} style={{ padding: '6px 9px' }}>
          <RefreshCw size={14} />
        </button>
        <button type="button" className="btn btn-secondary" title="Copiar senha" aria-label="Copiar senha" onClick={copy} disabled={!value} style={{ padding: '6px 9px' }}>
          {copied ? <Check size={14} color="var(--accent-green)" /> : <Copy size={14} />}
        </button>
      </div>
    </label>
  );
}

function UserFormModal({
  user,
  assignableRoles,
  clients,
  modules,
  isSelf,
  onClose,
  onSaved,
}: {
  user: UserRow | null;
  assignableRoles: Role[];
  clients: ClientOption[];
  modules: ModuleOption[];
  isSelf: boolean;
  onClose: () => void;
  onSaved: (u: UserRow, password?: string) => void;
}) {
  const editing = Boolean(user);
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [role, setRole] = useState<Role>(user?.role ?? 'GESTOR');
  const [access, setAccess] = useState<AccessRow[]>(() => (user ? accessOf(user) : []));
  const [password, setPassword] = useState(editing ? '' : generatePassword());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const roleOptions = useMemo(() => {
    const set = new Set<Role>(assignableRoles);
    if (user) set.add(user.role); // mostra o papel atual mesmo se não puder atribuí-lo
    return (Object.keys(ROLE_INFO) as Role[]).filter((r) => set.has(r));
  }, [assignableRoles, user]);
  const needsClient = CLIENT_ROLES.includes(role);
  const unrestricted = UNRESTRICTED_ROLES.includes(role);
  const roleLocked = isSelf || (user ? !assignableRoles.includes(user.role) : false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!unrestricted) {
      if (needsClient && access.length === 0) {
        setError('Escolha pelo menos um cliente para este usuário');
        return;
      }
      const empty = access.find((a) => a.modules.length === 0);
      if (empty) {
        setError(`Marque pelo menos uma área para ${clients.find((c) => c.id === empty.clientId)?.name || empty.clientName || 'cada cliente'}`);
        return;
      }
    }
    setSaving(true);
    try {
      const body: Record<string, unknown> = { name, phone: phone || null };
      if (!roleLocked) body.role = role;
      if (!unrestricted) body.access = access.map((a) => ({ clientId: a.clientId, modules: a.modules }));
      if (password) body.password = password;
      if (!editing) body.email = email;
      const r = await fetch(editing ? `/api/admin/users/${user!.id}` : '/api/admin/users', {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        setError(await readError(r));
        return;
      }
      const data = await r.json();
      onSaved(data.user, password || undefined);
    } catch {
      setError('Sem conexão com o servidor. Tente novamente.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={editing ? 'Editar usuário' : 'Novo usuário'} onClose={onClose} wide>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <label style={labelStyle}>
          Nome
          <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} style={inputStyle} autoFocus />
        </label>
        <label style={labelStyle}>
          E-mail (login)
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required disabled={editing} style={{ ...inputStyle, opacity: editing ? 0.6 : 1 }} />
        </label>
        <label style={labelStyle}>
          Telefone / WhatsApp <span style={{ fontWeight: 400, color: 'var(--text-dim)' }}>(opcional)</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} style={inputStyle} />
        </label>
        <label style={labelStyle}>
          Perfil de acesso
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={roleLocked} style={{ ...inputStyle, cursor: roleLocked ? 'default' : 'pointer' }}>
            <optgroup label="Agência (equipe e parceiros)">
              {roleOptions.filter((r) => ROLE_INFO[r].group === 'agency').map((r) => (
                <option key={r} value={r}>{ROLE_INFO[r].label}</option>
              ))}
            </optgroup>
            <optgroup label="Cliente">
              {roleOptions.filter((r) => ROLE_INFO[r].group === 'client').map((r) => (
                <option key={r} value={r}>{ROLE_INFO[r].label}</option>
              ))}
            </optgroup>
          </select>
          <span style={{ fontWeight: 400, fontSize: '0.72rem', color: 'var(--text-dim)' }}>{ROLE_INFO[role].hint}</span>
        </label>
        {unrestricted ? (
          <div style={{ fontSize: '0.8rem', color: 'var(--accent-green)', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: '8px', padding: '10px 12px' }}>
            Acesso total a todos os clientes
          </div>
        ) : (
          <AccessEditor value={access} onChange={setAccess} clients={clients} modules={modules} role={role} />
        )}
        <PasswordField
          label={editing ? 'Nova senha (deixe em branco para manter)' : 'Senha inicial'}
          value={password}
          onChange={setPassword}
          required={!editing}
        />
        <ErrorBox message={error} />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving && <Loader2 size={14} className="animate-spin" />}
            {editing ? 'Salvar' : 'Criar usuário'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Mostrado depois de criar usuário / trocar senha, para repassar o acesso. */
function CredentialsModal({ email, password, onClose }: { email: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = `Acesso ao GFB Growth OS\nEndereço: ${window.location.origin}\nE-mail: ${email}\nSenha: ${password}`;
  return (
    <Modal title="Acesso pronto" onClose={onClose}>
      <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '12px' }}>
        Envie estes dados para a pessoa. A senha não será mostrada de novo.
      </p>
      <pre style={{ background: '#0B0F19', border: '1px solid var(--border-default)', borderRadius: '8px', padding: '12px', fontSize: '0.8rem', color: '#E2E8F0', whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)' }}>
        {text}
      </pre>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px' }}>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? 'Copiado' : 'Copiar'}
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>Concluir</button>
      </div>
    </Modal>
  );
}

export function UsersAdmin({ currentUserId }: { currentUserId: string }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [assignableRoles, setAssignableRoles] = useState<Role[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [modules, setModules] = useState<ModuleOption[]>(() => withTabs(DEFAULT_MODULES));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'agency' | 'client'>('all');
  const [editing, setEditing] = useState<UserRow | null | 'new'>(null);
  const [credentials, setCredentials] = useState<{ email: string; password: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const ru = await fetch('/api/admin/users');
      if (!ru.ok) throw new Error(await readError(ru));
      const du = await ru.json();
      setUsers(du.users);
      setAssignableRoles(du.assignableRoles);
      if (Array.isArray(du.modules) && du.modules.length) setModules(withTabs(du.modules));
      if (Array.isArray(du.clientsAvailable)) {
        setClients(du.clientsAvailable);
      } else {
        // API antiga: cai para a lista de clientes
        const rc = await fetch('/api/clients');
        if (rc.ok) {
          const dc = await rc.json();
          const list = Array.isArray(dc) ? dc : dc.clients || [];
          setClients(list.map((c: any) => ({ id: c.id, name: c.tradeName || c.name })));
        }
      }
    } catch (e: any) {
      setError(e.message || 'Erro ao carregar usuários');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggleActive = async (u: UserRow) => {
    const action = u.isActive ? 'desativar' : 'reativar';
    if (!(await confirmDialog({ title: `${action.charAt(0).toUpperCase()}${action.slice(1)} acesso?`, message: `Deseja ${action} o acesso de ${u.name}?`, confirmLabel: action.charAt(0).toUpperCase() + action.slice(1), tone: u.isActive ? 'danger' : 'default' }))) return;
    const r = await fetch(`/api/admin/users/${u.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !u.isActive }),
    });
    if (!r.ok) {
      toast.error(await readError(r));
      return;
    }
    const { user } = await r.json();
    setUsers((list) => list.map((x) => (x.id === user.id ? user : x)));
  };

  const visible = users.filter((u) => filter === 'all' || ROLE_INFO[u.role].group === filter);
  const counts = {
    agency: users.filter((u) => ROLE_INFO[u.role].group === 'agency' && u.isActive).length,
    client: users.filter((u) => ROLE_INFO[u.role].group === 'client' && u.isActive).length,
  };

  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap', marginBottom: '20px' }}>
        <div>
          <h1 style={{ fontSize: '1.4rem', fontWeight: 800, color: '#fff', letterSpacing: '-0.02em' }}>Usuários</h1>
          <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: '4px' }}>
            {counts.agency} da agência/parceiros · {counts.client} de clientes
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
          <Plus size={15} />
          Novo usuário
        </button>
      </div>

      <div role="tablist" aria-label="Filtrar usuários" style={{ display: 'flex', gap: '6px', marginBottom: '14px' }}>
        {([['all', 'Todos'], ['agency', 'Agência e parceiros'], ['client', 'Clientes']] as const).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={filter === id}
            type="button"
            onClick={() => setFilter(id)}
            style={{
              padding: '6px 12px', borderRadius: '6px', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer',
              color: filter === id ? '#F8FAFC' : 'var(--text-muted)',
              background: filter === id ? 'rgba(255,255,255,0.06)' : 'transparent',
              border: `1px solid ${filter === id ? 'var(--border-default)' : 'transparent'}`,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div style={{ background: '#0E131F', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '10px', overflowX: 'auto' }}>
        {loading ? (
          <div style={{ padding: '40px', display: 'flex', justifyContent: 'center' }}>
            <Loader2 size={20} color="var(--accent-green)" className="animate-spin" />
          </div>
        ) : error ? (
          <div style={{ padding: '20px' }}><ErrorBox message={error} /></div>
        ) : visible.length === 0 ? (
          <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
            Nenhum usuário nesta lista ainda.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem', minWidth: '720px' }}>
<caption className="sr-only">Usuários e acessos</caption>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-dim)', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                <th scope="col" style={{ padding: '12px 16px', fontWeight: 600 }}>Nome</th>
                <th scope="col" style={{ padding: '12px 16px', fontWeight: 600 }}>Perfil</th>
                <th scope="col" style={{ padding: '12px 16px', fontWeight: 600 }}>Acesso</th>
                <th scope="col" style={{ padding: '12px 16px', fontWeight: 600 }}>Status</th>
                <th scope="col" style={{ padding: '12px 16px', fontWeight: 600, textAlign: 'right' }}>Ações</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((u) => {
                const info = ROLE_INFO[u.role];
                const isSelf = u.id === currentUserId;
                const canEdit = isSelf || assignableRoles.includes(u.role);
                return (
                  <tr key={u.id} style={{ borderTop: '1px solid rgba(255,255,255,0.06)', opacity: u.isActive ? 1 : 0.55 }}>
                    <td style={{ padding: '12px 16px' }}>
                      <div style={{ fontWeight: 600, color: '#F1F5F9' }}>
                        {u.name} {isSelf && <span style={{ fontSize: '0.7rem', color: 'var(--text-dim)', fontWeight: 500 }}>(você)</span>}
                      </div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>{u.email}</div>
                    </td>
                    <td style={{ padding: '12px 16px' }}>
                      <span style={{ fontSize: '0.72rem', fontWeight: 700, color: info.color, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', padding: '2px 8px', borderRadius: '4px', whiteSpace: 'nowrap' }}>
                        {info.label}
                      </span>
                    </td>
                    <td style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: '0.78rem', maxWidth: '320px' }}>
                      {accessSummary(u).map((line, i) => (
                        <div key={i} style={{ lineHeight: 1.45 }}>{line}</div>
                      ))}
                    </td>
                    <td style={{ padding: '12px 16px' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', color: u.isActive ? 'var(--accent-green)' : 'var(--text-dim)' }}>
                        <span className={`status-dot ${u.isActive ? 'status-dot-green' : ''}`} style={u.isActive ? undefined : { background: '#475569' }} />
                        {u.isActive ? 'Ativo' : 'Desativado'}
                      </span>
                    </td>
                    <td style={{ padding: '12px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {canEdit && (
                        <button type="button" className="btn btn-secondary" onClick={() => setEditing(u)} title="Editar" aria-label={`Editar ${u.name}`} style={{ padding: '5px 8px', marginLeft: '6px' }}>
                          <Pencil size={13} />
                        </button>
                      )}
                      {canEdit && !isSelf && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => toggleActive(u)}
                          title={u.isActive ? 'Desativar acesso' : 'Reativar acesso'}
                          aria-label={`${u.isActive ? 'Desativar' : 'Reativar'} ${u.name}`}
                          style={{ padding: '5px 8px', marginLeft: '6px' }}
                        >
                          {u.isActive ? <UserX size={13} /> : <UserCheck size={13} />}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {editing && (
        <UserFormModal
          user={editing === 'new' ? null : editing}
          assignableRoles={assignableRoles}
          clients={clients}
          modules={modules}
          isSelf={editing !== 'new' && editing.id === currentUserId}
          onClose={() => setEditing(null)}
          onSaved={(saved, password) => {
            setUsers((list) => (list.some((x) => x.id === saved.id) ? list.map((x) => (x.id === saved.id ? saved : x)) : [...list, saved]));
            setEditing(null);
            if (password) setCredentials({ email: saved.email, password });
          }}
        />
      )}
      {credentials && <CredentialsModal {...credentials} onClose={() => setCredentials(null)} />}
    </div>
  );
}

/** Troca da própria senha (qualquer usuário logado). */
export function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const r = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      if (!r.ok) {
        setError(await readError(r));
        return;
      }
      setDone(true);
    } catch {
      setError('Sem conexão com o servidor. Tente novamente.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="Trocar minha senha" onClose={onClose}>
      {done ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Senha alterada. Use a nova senha no próximo login.</p>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-primary" onClick={onClose}>Fechar</button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <label style={labelStyle}>
            Senha atual
            <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" style={inputStyle} autoFocus />
          </label>
          <PasswordField label="Nova senha" value={next} onChange={setNext} required />
          <ErrorBox message={error} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
              Salvar nova senha
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
