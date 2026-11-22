import { getRegistration, serviceWorkerEnabled } from './serviceWorker';

/** Aparelho e navegador (para o guia de instalação e o nome do aparelho). */
export function isIOS(): boolean {
  const ua = navigator.userAgent || '';
  // iPadOS se apresenta como Mac; o toque denuncia
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

export function isAndroid(): boolean {
  return /Android/i.test(navigator.userAgent || '');
}

export function isMobileDevice(): boolean {
  return isIOS() || isAndroid();
}

/** Aberto pelo ícone na tela de início (app instalado). */
export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: fullscreen)').matches;
}

/** Nome amigável do aparelho: "iPhone", "Android", "Mac · Chrome"... (igual ao public/sw.js). */
export function deviceLabel(): string {
  const ua = navigator.userAgent || '';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  const os = /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux|CrOS/.test(ua) ? 'Linux' : 'Computador';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
  return `${os} · ${br}`;
}

/**
 * Situação do push neste aparelho:
 * - ios-install: iPhone/iPad no Safari, fora do app instalado (precisa instalar primeiro)
 * - unsupported: navegador sem suporte (ou SW desligado neste ambiente)
 * - denied: a pessoa bloqueou as notificações para este site
 * - on: ativadas neste aparelho
 * - off: dá para ativar
 */
export type PushState = 'ios-install' | 'unsupported' | 'denied' | 'on' | 'off';

export function pushApisAvailable(): boolean {
  return serviceWorkerEnabled() && 'PushManager' in window && 'Notification' in window;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushApisAvailable()) return null;
  const reg = await getRegistration();
  if (!reg) return null;
  return reg.pushManager.getSubscription().catch(() => null);
}

export async function detectPushState(): Promise<PushState> {
  if (isIOS() && !isStandalone()) return 'ios-install';
  if (!pushApisAvailable()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const sub = await currentSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

// ---------------------------------------------------------------------------
// API (backend/src/modules/push)
// ---------------------------------------------------------------------------

export type PushEventKey =
  | 'lead_novo'
  | 'alerta_conta'
  | 'metrica_ruim'
  | 'tarefa_atribuida'
  | 'aprovacao_pendente'
  | 'relatorio_disponivel';

export interface PushPreferences {
  events: Record<PushEventKey, boolean>;
  /** null = todos os clientes */
  clientIds: string[] | null;
  /** Avisos que este usuário pode ligar (o backend decide pelo perfil). */
  available: PushEventKey[];
}

export interface PushDevice {
  id: string;
  deviceLabel: string | null;
  createdAt: string | null;
  lastSuccessAt: string | null;
}

export class PushApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'PushApiError';
    this.status = status;
  }
}

/** Mensagem simples para qualquer falha da API de notificações. */
export function friendlyError(e: unknown, fallback: string): string {
  if (e instanceof PushApiError) {
    if (e.status === 404 || e.status === 501 || e.status === 503) {
      return 'As notificações ainda não estão disponíveis no servidor. Tente de novo mais tarde.';
    }
    if (e.status === 401 || e.status === 403) return 'Sua sessão não permite isso. Entre de novo e tente outra vez.';
    if (e.status >= 500) return 'O servidor teve um problema agora. Tente de novo em alguns minutos.';
    return e.message || fallback;
  }
  if (e instanceof TypeError) return 'Sem conexão com o servidor. Confira a internet e tente de novo.';
  return fallback;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/push${path}`, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data && typeof data === 'object' ? (data as { message?: unknown; error?: unknown }).message ?? (data as { error?: unknown }).error : null;
    throw new PushApiError(typeof msg === 'string' ? msg : `Erro ${res.status}`, res.status);
  }
  return data as T;
}

export async function fetchPublicKey(): Promise<string> {
  const d = await api<{ publicKey?: string }>('/public-key');
  if (!d?.publicKey) throw new PushApiError('Chave de notificação indisponível no servidor.', 503);
  return d.publicKey;
}

/** Tira um aparelho da lista (ex.: celular antigo). Ele para de receber avisos. */
export async function removeDevice(id: string): Promise<void> {
  await api(`/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function fetchDevices(): Promise<PushDevice[]> {
  const d = await api<{ devices?: PushDevice[] } | PushDevice[]>('/subscriptions');
  const list = Array.isArray(d) ? d : Array.isArray(d?.devices) ? d.devices : [];
  return list.map((x) => ({
    id: String(x.id),
    deviceLabel: x.deviceLabel ?? null,
    createdAt: x.createdAt ?? null,
    lastSuccessAt: x.lastSuccessAt ?? null,
  }));
}

export const EVENT_KEYS: PushEventKey[] = [
  'lead_novo',
  'alerta_conta',
  'metrica_ruim',
  'tarefa_atribuida',
  'aprovacao_pendente',
  'relatorio_disponivel',
];

/** Avisos de quem é do cliente (dono/atendente) quando o backend não manda `available`. */
export const CLIENT_EVENT_KEYS: PushEventKey[] = ['lead_novo', 'tarefa_atribuida', 'aprovacao_pendente', 'relatorio_disponivel'];

const isEventKey = (k: unknown): k is PushEventKey => typeof k === 'string' && (EVENT_KEYS as string[]).includes(k);

type RawPrefs = { events?: Partial<Record<string, unknown>>; clientIds?: unknown; available?: unknown } | null;

function normalizePrefs(d: RawPrefs, fallbackAvailable: PushEventKey[], prev?: PushPreferences): PushPreferences {
  const events = {} as Record<PushEventKey, boolean>;
  for (const k of EVENT_KEYS) {
    const v = d?.events?.[k];
    events[k] = typeof v === 'boolean' ? v : prev ? prev.events[k] : true;
  }
  const available = Array.isArray(d?.available) ? d.available.filter(isEventKey) : prev?.available ?? fallbackAvailable;
  const clientIds = Array.isArray(d?.clientIds)
    ? d.clientIds.map(String)
    : d && 'clientIds' in d && d.clientIds === null
      ? null
      : prev
        ? prev.clientIds
        : null;
  return { events, clientIds, available };
}

/** `clientUser`: usado só se o backend não disser quais avisos estão liberados. */
export async function fetchPreferences(clientUser: boolean): Promise<PushPreferences> {
  const d = await api<RawPrefs>('/preferences');
  return normalizePrefs(d, clientUser ? CLIENT_EVENT_KEYS : EVENT_KEYS);
}

export async function savePreferences(p: PushPreferences): Promise<PushPreferences> {
  const body = { events: p.events, clientIds: p.clientIds };
  const d = await api<RawPrefs>('/preferences', { method: 'PUT', body: JSON.stringify(body) });
  if (!d || !d.events) return p;
  return normalizePrefs(d, p.available, p);
}

export async function sendTest(): Promise<{ sent: number; failed: number }> {
  const d = await api<{ sent?: number; failed?: number }>('/test', { method: 'POST', body: '{}' });
  return { sent: Number(d?.sent ?? 0), failed: Number(d?.failed ?? 0) };
}

function base64UrlToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(sub: PushSubscription, key: Uint8Array): boolean {
  const cur = sub.options?.applicationServerKey;
  if (!cur) return true; // navegador não informa: mantém a assinatura
  const a = new Uint8Array(cur);
  if (a.length !== key.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== key[i]) return false;
  return true;
}

/**
 * Ativa neste aparelho. Precisa ser chamado direto do clique (o iPhone exige o toque
 * da pessoa para pedir a permissão). Pede a permissão primeiro, depois assina e salva.
 * `publicKey` já carregada evita esperar a rede antes do pedido de permissão.
 */
export async function enablePush(publicKey: string | null): Promise<'on' | 'denied' | 'dismissed'> {
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return 'denied';
  if (permission !== 'granted') return 'dismissed';

  const reg = await getRegistration();
  if (!reg) throw new Error('SW_UNAVAILABLE');
  const key = base64UrlToBytes(publicKey ?? (await fetchPublicKey()));

  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });

  await api<{ id: string }>('/subscriptions', {
    method: 'POST',
    body: JSON.stringify({ subscription: sub.toJSON(), deviceLabel: deviceLabel() }),
  });
  return 'on';
}

/** Desativa neste aparelho (avisa o servidor e cancela a assinatura do navegador). */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  try {
    await api('/subscriptions', { method: 'DELETE', body: JSON.stringify({ endpoint: sub.endpoint }) });
  } finally {
    await sub.unsubscribe().catch(() => false);
  }
}
