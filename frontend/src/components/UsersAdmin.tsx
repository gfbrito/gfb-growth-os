import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, X, Loader2, KeyRound, Link2, RefreshCw, Copy, Check, UserX, UserCheck, Trash2 } from 'lucide-react';
import { MODULE_KEYS, MODULE_TABS, grantsModule, isTabModule, type AccessKey, type ModuleKey, type TabModule } from '../auth';
import { toast } from './ui/Toast';
import { Modal as SharedModal } from './organic/ui/Modal';
import { confirmDialog } from './ui/ConfirmDialog';
import { Button } from './ui/Button';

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
  OWNER: { label: 'Proprietário', group: 'agency', hint: 'Acesso total a todos os clientes e aos usuários', color: 'var(--accent-green)' },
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
  automacoes: 'Automações',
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text-muted)' }}>
        A quais clientes e áreas este usuário terá acesso?
      </div>
      {all.length === 0 && (
        <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--accent-amber)' }}>Cadastre um cliente antes de dar acesso a clientes.</span>
      )}
      {value.length === 0 && all.length > 0 && (
        <div style={{ fontSize: 'var(--fs-sm)', color: CLIENT_ROLES.includes(role) ? 'var(--accent-amber)' : 'var(--text-dim)' }}>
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
              borderRadius: 'var(--radius-md)',
              padding: '10px 12px',
              background: on ? 'rgba(16, 185, 129, 0.05)' : 'rgba(255,255,255,0.02)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: 'pointer', minWidth: 0, flex: '1 1 160px' }}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => setClient(c, e.target.checked)}
                  style={{ width: '17px', height: '17px', accentColor: 'var(--accent-green)', flex: '0 0 auto', margin: 0 }}
                />
                <span style={{ fontSize: 'var(--fs-base)', fontWeight: 700, color: '#F1F5F9', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.name}
                </span>
              </label>
              {on && (
                <>
                  <Button type="button" size="sm" onClick={() => update(c.id, [...MODULE_KEYS])} aria-label={`Liberar tudo em ${c.name}`}>
                    Tudo
                  </Button>
                  <Button type="button" size="sm" onClick={() => update(c.id, ['organic'])} aria-label={`Liberar só o Orgânico em ${c.name}`}>
                    Só Orgânico
                  </Button>
                </>
              )}
            </div>
            {on && (
              <>
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', margin: '8px 0 2px' }}>Áreas que ele vê neste cliente:</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 'var(--space-1) var(--space-3)' }}>
                  {modules.map((m) => {
                    const granted = grantsModule(row!.modules, m.key);
                    const partial = granted && !row!.modules.includes(m.key);
                    return (
                      <label key={m.key} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: '#E2E8F0', padding: '5px 0', cursor: 'pointer', minWidth: 0 }}>
                        <input
                          type="checkbox"
                          checked={granted}
                          ref={(el) => { if (el) el.indeterminate = partial; }}
                          onChange={() => toggle(row!, m.key)}
                          style={{ width: '16px', height: '16px', accentColor: 'var(--accent-green)', flex: '0 0 auto', margin: 0 }}
                        />
                        <span style={{ minWidth: 0 }}>
                          {m.label}
                          {partial && <span style={{ color: 'var(--text-dim)', fontSize: 'var(--fs-xs)' }}> · algumas abas</span>}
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
                          style={{ fontSize: 'var(--fs-xs)', fontWeight: 600, cursor: 'pointer', background: 'transparent', border: 'none', padding: '2px 0', color: 'var(--text-muted)' }}
                        >
                          {expanded ? '▾' : '▸'} Escolher abas de {m.label}
                          <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>
                            {' '}· {full ? 'todas' : `${row!.modules.filter((k) => k.startsWith(`${mk}:`)).length} de ${m.tabs!.length}`}
                          </span>
                        </button>
                        {expanded && (
                          <div id={panelId} role="group" aria-label={`Abas de ${m.label} em ${c.name}`} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: '2px 10px', padding: '4px 0 0 14px' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: '#E2E8F0', padding: 'var(--space-1) 0', cursor: 'pointer', fontWeight: 600 }}>
                              <input
                                type="checkbox"
                                checked={full}
                                onChange={() => (full ? undefined : setAllTabs(row!, mk))}
                                disabled={full}
                                style={{ width: '15px', height: '15px', accentColor: 'var(--accent-green)', flex: '0 0 auto', margin: 0 }}
                              />
                              Todas as abas
                            </label>
                            {m.tabs!.map((t) => (
                              <label key={t.key} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: '#CBD5E1', padding: 'var(--space-1) 0', cursor: 'pointer', minWidth: 0 }}>
                                <input
                                  type="checkbox"
                                  checked={full || row!.modules.includes(t.key)}
                                  onChange={() => toggleTab(row!, mk, t.key)}
                                  style={{ width: '15px', height: '15px', accentColor: 'var(--accent-green)', flex: '0 0 auto', margin: 0 }}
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
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-amber)', marginTop: '6px' }}>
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



function generatePassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint32Array(14);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

interface AccessLink {
  url: string;
  expiresAt: string;
  kind: 'invite' | 'reset';
}

/** Pede ao servidor um link novo de acesso (cancela o anterior). */
async function requestAccessLink(userId: string, kind: AccessLink['kind']): Promise<AccessLink> {
  const r = await fetch(`/api/admin/users/${userId}/access-link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind }),
  });
  if (!r.ok) throw new Error(await readError(r));
  return r.json();
}

const horaDeBrasilia = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

async function readError(r: Response): Promise<string> {
  const data = await r.json().catch(() => ({}));
  return data.error || 'Não foi possível salvar. Tente novamente.';
}

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  // Modal compartilhado: role=dialog, foco preso, Esc, devolve o foco
  return <SharedModal open onClose={onClose} title={title} size={wide ? 'lg' : 'md'}>{children}</SharedModal>;
}

function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" style={{ fontSize: 'var(--fs-md)', color: 'var(--accent-rose)', background: 'var(--accent-rose-bg)', border: '1px solid var(--accent-rose-border)', borderRadius: 'var(--radius-sm)', padding: '8px 10px' }}>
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
    <label className="gfb-field">
      {label}
      <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required={required}
          minLength={value || required ? 10 : undefined}
          autoComplete="new-password"
          placeholder="Mínimo de 10 caracteres"
          className="gfb-input" style={{ fontFamily: 'var(--font-mono)' }}
        />
        <Button type="button" title="Gerar senha" aria-label="Gerar senha" onClick={() => onChange(generatePassword())}>
          <RefreshCw size={14} />
        </Button>
        <Button type="button" title="Copiar senha" aria-label="Copiar senha" onClick={copy} disabled={!value}>
          {copied ? <Check size={14} color="var(--accent-green)" /> : <Copy size={14} />}
        </Button>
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
  onSaved: (u: UserRow, password?: string, needsAccessLink?: boolean) => void;
}) {
  const editing = Boolean(user);
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [role, setRole] = useState<Role>(user?.role ?? 'GESTOR');
  const [access, setAccess] = useState<AccessRow[]>(() => (user ? accessOf(user) : []));
  const [password, setPassword] = useState(editing ? '' : generatePassword());
  const [byLink, setByLink] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const roleOptions = useMemo(() => {
    const set = new Set<Role>(assignableRoles);
    if (user) set.add(user.role); // mostra o papel atual mesmo se não puder atribuí-lo
    return (Object.keys(ROLE_INFO) as Role[]).filter((r) => set.has(r));
  }, [assignableRoles, user]);
  const needsClient = CLIENT_ROLES.includes(role);
  const unrestricted = UNRESTRICTED_ROLES.includes(role);
  const linkMode = !editing && needsClient && byLink;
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
      if (password && !linkMode) body.password = password;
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
      if (linkMode || data.needsAccessLink) onSaved(data.user, undefined, true);
      else onSaved(data.user, password || undefined);
    } catch {
      setError('Sem conexão com o servidor. Tente novamente.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={editing ? 'Editar usuário' : 'Novo usuário'} onClose={onClose} wide>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <label className="gfb-field">
          Nome
          <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} className="gfb-input" />
        </label>
        <label className="gfb-field">
          E-mail (login)
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required disabled={editing} className="gfb-input" style={{ opacity: editing ? 0.6 : 1 }} />
        </label>
        <label className="gfb-field">
          Telefone / WhatsApp <span style={{ fontWeight: 400, color: 'var(--text-dim)' }}>(opcional)</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} className="gfb-input" />
        </label>
        <label className="gfb-field">
          Perfil de acesso
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={roleLocked} className="gfb-input" style={{ cursor: roleLocked ? 'default' : 'pointer' }}>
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
          <span style={{ fontWeight: 400, fontSize: 'var(--fs-xs)', color: 'var(--text-dim)' }}>{ROLE_INFO[role].hint}</span>
        </label>
        {unrestricted ? (
          <div style={{ fontSize: 'var(--fs-md)', color: 'var(--accent-green)', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: 'var(--radius-md)', padding: '10px 12px' }}>
            Acesso total a todos os clientes
          </div>
        ) : (
          <AccessEditor value={access} onChange={setAccess} clients={clients} modules={modules} role={role} />
        )}
        {!editing && needsClient && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-md)', color: '#E2E8F0', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={byLink}
              onChange={(e) => setByLink(e.target.checked)}
              style={{ width: '16px', height: '16px', accentColor: 'var(--accent-green)', flex: '0 0 auto', margin: 0 }}
            />
            Mandar link em vez de senha
          </label>
        )}
        {!linkMode && (
          <PasswordField
            label={editing ? 'Nova senha (deixe em branco para manter)' : 'Senha inicial'}
            value={password}
            onChange={setPassword}
            required={!editing}
          />
        )}
        <ErrorBox message={error} />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)', marginTop: 'var(--space-1)' }}>
          <Button type="button" onClick={onClose}>Cancelar</Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving && <Loader2 size={14} className="animate-spin" />}
            {editing ? 'Salvar' : 'Criar usuário'}
          </Button>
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
      <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', marginBottom: 'var(--space-3)' }}>
        Envie estes dados para a pessoa. A senha não será mostrada de novo.
      </p>
      <pre style={{ background: '#0B0F19', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', padding: 'var(--space-3)', fontSize: 'var(--fs-md)', color: '#E2E8F0', whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)' }}>
        {text}
      </pre>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)', marginTop: '14px' }}>
        <Button
          type="button"
          onClick={() => navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? 'Copiado' : 'Copiar'}
        </Button>
        <Button type="button" variant="primary" onClick={onClose}>Concluir</Button>
      </div>
    </Modal>
  );
}

/** Link de acesso para o admin repassar. Só aparece uma vez; gerar outro cancela este. */
function AccessLinkModal({ name, link, onClose }: { name: string; link: AccessLink; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal title="Link de acesso" onClose={onClose}>
      <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', marginBottom: 'var(--space-3)' }}>
        Envie este link para {name}. Ele vale até {horaDeBrasilia(link.expiresAt)} (Brasília) e só funciona uma vez.
        Gerar outro link cancela este e desconecta a pessoa.
      </p>
      <textarea
        readOnly
        rows={4}
        aria-label="Link de acesso"
        value={link.url}
        onFocus={(e) => e.currentTarget.select()}
        className="gfb-input"
        style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-sm)', wordBreak: 'break-all', resize: 'none' }}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)', marginTop: '14px' }}>
        <Button
          type="button"
          onClick={() => navigator.clipboard?.writeText(link.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? 'Copiado' : 'Copiar'}
        </Button>
        <Button type="button" variant="primary" onClick={onClose}>Concluir</Button>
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
  const [accessLink, setAccessLink] = useState<{ name: string; link: AccessLink } | null>(null);
  const [linkBusy, setLinkBusy] = useState<string | null>(null);

  const gerarLink = async (u: Pick<UserRow, 'id' | 'name'>, kind: AccessLink['kind']) => {
    setLinkBusy(u.id);
    try {
      setAccessLink({ name: u.name, link: await requestAccessLink(u.id, kind) });
    } catch (e: any) {
      toast.error(e.message || 'Não foi possível gerar o link. Tente novamente.');
    } finally {
      setLinkBusy(null);
    }
  };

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
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 'var(--space-4)', flexWrap: 'wrap', marginBottom: 'var(--space-5)' }}>
        <div>
          <h1 style={{ fontSize: 'var(--fs-2xl)', fontWeight: 800, color: 'var(--white)', letterSpacing: '-0.02em' }}>Usuários</h1>
          <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)', marginTop: 'var(--space-1)' }}>
            {counts.agency} da agência/parceiros · {counts.client} de clientes
          </p>
        </div>
        <Button type="button" variant="primary" onClick={() => setEditing('new')}>
          <Plus size={16} />
          Novo usuário
        </Button>
      </div>

      <div role="tablist" aria-label="Filtrar usuários" style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: '14px' }}>
        {([['all', 'Todos'], ['agency', 'Agência e parceiros'], ['client', 'Clientes']] as const).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={filter === id}
            type="button"
            onClick={() => setFilter(id)}
            style={{
              padding: '6px 12px', borderRadius: 'var(--radius-sm)', fontSize: 'var(--fs-sm)', fontWeight: 600, cursor: 'pointer',
              color: filter === id ? '#F8FAFC' : 'var(--text-muted)',
              background: filter === id ? 'rgba(255,255,255,0.06)' : 'transparent',
              border: `1px solid ${filter === id ? 'var(--border-default)' : 'transparent'}`,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div style={{ background: '#0E131F', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 'var(--radius-md)', overflowX: 'auto' }}>
        {loading ? (
          <div style={{ padding: 'var(--space-8)', display: 'flex', justifyContent: 'center' }}>
            <Loader2 size={20} color="var(--accent-green)" className="animate-spin" />
          </div>
        ) : error ? (
          <div style={{ padding: 'var(--space-5)' }}><ErrorBox message={error} /></div>
        ) : visible.length === 0 ? (
          <div style={{ padding: 'var(--space-8)', textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--fs-base)' }}>
            Nenhum usuário nesta lista ainda.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-base)', minWidth: '720px' }}>
<caption className="sr-only">Usuários e acessos</caption>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-dim)', fontSize: 'var(--fs-xs)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)', fontWeight: 600 }}>Nome</th>
                <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)', fontWeight: 600 }}>Perfil</th>
                <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)', fontWeight: 600 }}>Acesso</th>
                <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)', fontWeight: 600 }}>Status</th>
                <th scope="col" style={{ padding: 'var(--space-3) var(--space-4)', fontWeight: 600, textAlign: 'right' }}>Ações</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((u) => {
                const info = ROLE_INFO[u.role];
                const isSelf = u.id === currentUserId;
                const canEdit = isSelf || assignableRoles.includes(u.role);
                return (
                  <tr key={u.id} style={{ borderTop: '1px solid rgba(255,255,255,0.06)', opacity: u.isActive ? 1 : 0.55 }}>
                    <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                      <div style={{ fontWeight: 600, color: '#F1F5F9' }}>
                        {u.name} {isSelf && <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-dim)', fontWeight: 500 }}>(você)</span>}
                      </div>
                      <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-dim)' }}>{u.email}</div>
                    </td>
                    <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                      <span style={{ fontSize: 'var(--fs-xs)', fontWeight: 700, color: info.color, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', padding: '2px 8px', borderRadius: '4px', whiteSpace: 'nowrap' }}>
                        {info.label}
                      </span>
                    </td>
                    <td style={{ padding: 'var(--space-3) var(--space-4)', color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', maxWidth: '320px' }}>
                      {accessSummary(u).map((line, i) => (
                        <div key={i} style={{ lineHeight: 1.45 }}>{line}</div>
                      ))}
                    </td>
                    <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--fs-sm)', color: u.isActive ? 'var(--accent-green)' : 'var(--text-dim)' }}>
                        <span className={`status-dot ${u.isActive ? 'status-dot-green' : ''}`} style={u.isActive ? undefined : { background: '#475569' }} />
                        {u.isActive ? 'Ativo' : 'Desativado'}
                      </span>
                    </td>
                    <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {canEdit && (
                        <Button type="button" size="sm" onClick={() => setEditing(u)} title="Editar" aria-label={`Editar ${u.name}`} style={{ marginLeft: '6px' }}>
                          <Pencil size={14} />
                        </Button>
                      )}
                      {canEdit && !isSelf && u.isActive && CLIENT_ROLES.includes(u.role) && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => gerarLink(u, 'reset')}
                          disabled={linkBusy === u.id}
                          title="Gerar link de acesso"
                          aria-label={`Gerar link de acesso para ${u.name}`}
                          style={{ marginLeft: '6px' }}
                        >
                          {linkBusy === u.id ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}
                          Gerar link de acesso
                        </Button>
                      )}
                      {canEdit && !isSelf && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => toggleActive(u)}
                          title={u.isActive ? 'Desativar acesso' : 'Reativar acesso'}
                          aria-label={`${u.isActive ? 'Desativar' : 'Reativar'} ${u.name}`}
                          style={{ marginLeft: '6px' }}
                        >
                          {u.isActive ? <UserX size={14} /> : <UserCheck size={14} />}
                        </Button>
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
          onSaved={(saved, password, needsAccessLink) => {
            setUsers((list) => (list.some((x) => x.id === saved.id) ? list.map((x) => (x.id === saved.id ? saved : x)) : [...list, saved]));
            setEditing(null);
            if (password) setCredentials({ email: saved.email, password });
            if (needsAccessLink) gerarLink(saved, 'invite');
          }}
        />
      )}
      {accessLink && <AccessLinkModal {...accessLink} onClose={() => setAccessLink(null)} />}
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <p style={{ fontSize: 'var(--fs-base)', color: 'var(--text-muted)' }}>Senha alterada. Use a nova senha no próximo login.</p>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="button" variant="primary" onClick={onClose}>Fechar</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <label className="gfb-field">
            Senha atual
            <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" className="gfb-input" />
          </label>
          <PasswordField label="Nova senha" value={next} onChange={setNext} required />
          <ErrorBox message={error} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
            <Button type="button" onClick={onClose}>Cancelar</Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
              Salvar nova senha
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
