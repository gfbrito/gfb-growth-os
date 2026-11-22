/**
 * API das notificações personalizadas (backend/src/modules/push).
 * Campanhas (mensagem enviada na hora ou agendada) e alertas automáticos (regras de métrica).
 */

export type AudienceTipo = 'equipe' | 'clientes' | 'todos' | 'usuarios';

export interface Audience {
  tipo: AudienceTipo;
  /** Só em "clientes": null = todos os clientes */
  clientIds?: string[] | null;
  /** Só em "usuarios" */
  userIds?: string[];
}

export type CampaignStatus = 'agendada' | 'enviando' | 'enviada' | 'cancelada' | 'falhou';

export interface Campaign {
  id: string;
  title: string;
  body: string;
  url: string | null;
  audience: Audience | null;
  status: CampaignStatus;
  sent: number;
  failed: number;
  sendAt: string | null;
  createdAt: string | null;
  sentAt: string | null;
}

export type RuleMetric = 'custo_resultado' | 'gasto_dia' | 'sem_leads_horas' | 'roas' | 'resultados_dia' | 'seguidores_semana';
export type RuleWindow = 'ontem' | '7d';

export interface Rule {
  id: string;
  name: string;
  clientId: string;
  metric: RuleMetric;
  operator: '>' | '<';
  threshold: number;
  window: RuleWindow | null;
  recipients: Audience;
  cooldownHours: number;
  enabled: boolean;
  lastFiredAt?: string | null;
}

export type RuleInput = Omit<Rule, 'id' | 'lastFiredAt'>;

export interface Option {
  id: string;
  name: string;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** Mensagem simples para qualquer falha. */
export function friendly(e: unknown, fallback: string): string {
  if (e instanceof ApiError) {
    if (e.status === 404 || e.status === 501) return 'Esta função ainda não está disponível no servidor. Tente de novo mais tarde.';
    if (e.status === 401 || e.status === 403) return 'Seu usuário não tem permissão para isso.';
    if (e.status >= 500) return 'O servidor teve um problema agora. Tente de novo em alguns minutos.';
    return e.message || fallback;
  }
  if (e instanceof TypeError) return 'Sem conexão com o servidor. Confira a internet e tente de novo.';
  return fallback;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const d = data as { message?: unknown; error?: unknown } | null;
    const msg = d && typeof d === 'object' ? (typeof d.message === 'string' ? d.message : d.error) : null;
    throw new ApiError(typeof msg === 'string' ? msg : `Erro ${res.status}`, res.status);
  }
  return data as T;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

function normAudience(a: unknown): Audience | null {
  if (!a || typeof a !== 'object') return null;
  const o = a as Record<string, unknown>;
  const tipo = o.tipo;
  if (tipo !== 'equipe' && tipo !== 'clientes' && tipo !== 'todos' && tipo !== 'usuarios') return null;
  return {
    tipo,
    clientIds: Array.isArray(o.clientIds) ? o.clientIds.map(String) : o.clientIds === null ? null : undefined,
    userIds: Array.isArray(o.userIds) ? o.userIds.map(String) : undefined,
  };
}

/** Aceita lista pura ou { campaigns } / { rules } / { items }. */
function listOf(d: unknown, key: string): Record<string, unknown>[] {
  if (Array.isArray(d)) return d as Record<string, unknown>[];
  if (d && typeof d === 'object') {
    const o = d as Record<string, unknown>;
    const v = o[key] ?? o.items;
    if (Array.isArray(v)) return v as Record<string, unknown>[];
  }
  return [];
}

const STATUSES: CampaignStatus[] = ['agendada', 'enviando', 'enviada', 'cancelada', 'falhou'];

export async function fetchCampaigns(): Promise<Campaign[]> {
  const d = await api<unknown>('/api/push/campaigns');
  return listOf(d, 'campaigns').map((c) => ({
    id: String(c.id),
    title: str(c.title) ?? '(sem título)',
    body: str(c.body) ?? '',
    url: str(c.url),
    audience: normAudience(c.audience),
    status: (STATUSES as unknown[]).includes(c.status) ? (c.status as CampaignStatus) : 'enviada',
    sent: num(c.sent),
    failed: num(c.failed),
    sendAt: str(c.sendAt),
    createdAt: str(c.createdAt),
    sentAt: str(c.sentAt),
  }));
}

export async function previewAudience(audience: Audience): Promise<{ users: number; devices: number }> {
  const d = await api<{ users?: number; devices?: number }>('/api/push/campaigns/preview-audience', {
    method: 'POST',
    body: JSON.stringify({ audience }),
  });
  return { users: num(d?.users), devices: num(d?.devices) };
}

export async function createCampaign(input: { title: string; body: string; url: string; audience: Audience; sendAt: string | null }): Promise<void> {
  await api('/api/push/campaigns', { method: 'POST', body: JSON.stringify(input) });
}

export async function cancelCampaign(id: string): Promise<void> {
  await api(`/api/push/campaigns/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' });
}

const METRICS: RuleMetric[] = ['custo_resultado', 'gasto_dia', 'sem_leads_horas', 'roas', 'resultados_dia', 'seguidores_semana'];

export async function fetchRules(): Promise<Rule[]> {
  const d = await api<unknown>('/api/push/rules');
  return listOf(d, 'rules')
    .filter((r) => (METRICS as unknown[]).includes(r.metric))
    .map((r) => ({
      id: String(r.id),
      name: str(r.name) ?? '',
      clientId: String(r.clientId ?? ''),
      metric: r.metric as RuleMetric,
      operator: r.operator === '<' ? '<' : '>',
      threshold: num(r.threshold),
      window: r.window === 'ontem' || r.window === '7d' ? r.window : r.window === 'hoje' ? 'ontem' : null,
      recipients: normAudience(r.recipients) ?? { tipo: 'equipe' },
      cooldownHours: num(r.cooldownHours) || 24,
      enabled: r.enabled !== false,
      lastFiredAt: str(r.lastFiredAt),
    }));
}

export async function saveRule(id: string | null, input: RuleInput): Promise<void> {
  if (id) await api(`/api/push/rules/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) });
  else await api('/api/push/rules', { method: 'POST', body: JSON.stringify(input) });
}

export async function deleteRule(id: string): Promise<void> {
  await api(`/api/push/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function testRule(id: string, send: boolean): Promise<{ value: number | null; wouldFire: boolean; sent?: number; formatted?: string }> {
  const d = await api<{ value?: unknown; wouldFire?: unknown; sent?: unknown; formatted?: unknown }>(
    `/api/push/rules/${encodeURIComponent(id)}/test${send ? '?send=1' : ''}`,
    { method: 'POST', body: '{}' },
  );
  const v = d?.value;
  return {
    value: v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v),
    wouldFire: d?.wouldFire === true,
    sent: d?.sent === undefined ? undefined : num(d.sent),
    formatted: typeof d?.formatted === 'string' && d.formatted.trim() ? d.formatted.trim() : undefined,
  };
}

export async function fetchClients(): Promise<Option[]> {
  const d = await api<unknown>('/api/clients');
  return listOf(d, 'clients')
    .map((c) => ({ id: String(c.id), name: str(c.tradeName) ?? str(c.name) ?? 'Cliente sem nome' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/** Usuários (só proprietário/administrador consegue listar). */
export async function fetchUsers(): Promise<Array<Option & { email: string; isActive: boolean }>> {
  const d = await api<unknown>('/api/admin/users');
  return listOf(d, 'users')
    .map((u) => ({ id: String(u.id), name: str(u.name) ?? str(u.email) ?? 'Usuário', email: str(u.email) ?? '', isActive: u.isActive !== false }))
    .filter((u) => u.isActive)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

// ---------------------------------------------------------------------------
// Datas em horário de Brasília (UTC-3 fixo, sem horário de verão)
// ---------------------------------------------------------------------------

/** "2026-11-22" + "14:30" (Brasília) -> ISO em UTC. */
export function brtToIso(date: string, time: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m || !t) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(t[1]) + 3, Number(t[2]));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Data/hora de agora em Brasília, para os valores iniciais dos campos. */
export function nowBrt(offsetMinutes = 0): { date: string; time: string } {
  const d = new Date(Date.now() - 3 * 3600_000 + offsetMinutes * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return { date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` };
}

export function fmtDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 2 });
