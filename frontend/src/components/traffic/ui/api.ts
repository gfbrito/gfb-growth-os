import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ApiFailure, ApiState } from '../../organic/ui/api';
import type { TrafficPeriodKey } from '../traffic.types';

export type { ApiFailure, ApiState } from '../../organic/ui/api';

export type TrafficTabKey = 'visao_geral' | 'campanhas' | 'criativos' | 'leads' | 'publicos' | 'status' | 'configuracoes';

export interface TrafficContextValue {
  clientId: string; conta: string; contaNome: string; moeda: string;
  periodo: TrafficPeriodKey; refreshKey: number; podeEditar: boolean;
  requestRefresh: () => void; setTab: (t: TrafficTabKey) => void; openCreative: (key: string) => void;
}

export const TrafficContext: React.Context<TrafficContextValue | null> = createContext<TrafficContextValue | null>(null);

export function useTraffic(): TrafficContextValue {
  const ctx = useContext(TrafficContext);
  if (!ctx) throw new Error('useTraffic precisa estar dentro de <TrafficContext.Provider>.');
  return ctx;
}

type Params = Record<string, string | number | boolean | null | undefined>;

export function trafficUrl(clientId: string, path: string, params?: Params): string {
  const clean = path.replace(/^\/+/, '');
  const qs = new URLSearchParams();
  if (params) {
    for (const k of Object.keys(params).sort()) {
      const v = params[k];
      if (v === null || v === undefined || v === '') continue;
      qs.set(k, String(v));
    }
  }
  const q = qs.toString();
  return `/api/traffic/${encodeURIComponent(clientId)}/${clean}${q ? `?${q}` : ''}`;
}

const STATUS_MESSAGES: Record<number, string> = {
  400: 'Requisição inválida.',
  401: 'Sua sessão expirou. Entre novamente.',
  403: 'Você não tem permissão para esta ação.',
  404: 'Não encontrado.',
  409: 'A ação não pôde ser concluída agora.',
  429: 'Muitas solicitações. Aguarde um pouco e tente de novo.',
  502: 'A Meta retornou um erro. Tente novamente mais tarde.',
};

async function parseFailure(res: Response): Promise<ApiFailure> {
  let body: unknown = null;
  try {
    const text = await res.text();
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  const b = (body && typeof body === 'object' ? body : {}) as { error?: unknown; code?: unknown; retryAfterS?: unknown; message?: unknown };
  const message = typeof b.error === 'string' && b.error
    ? b.error
    : typeof b.message === 'string' && b.message
      ? b.message
      : STATUS_MESSAGES[res.status] ?? (res.status >= 500 ? 'Erro no servidor. Tente novamente.' : `Erro ${res.status}.`);
  const failure: ApiFailure = { status: res.status, code: typeof b.code === 'string' ? b.code : `HTTP_${res.status}`, message };
  if (typeof b.retryAfterS === 'number') failure.retryAfterS = b.retryAfterS;
  else {
    const ra = Number(res.headers.get('retry-after'));
    if (Number.isFinite(ra) && ra > 0) failure.retryAfterS = ra;
  }
  return failure;
}

const NETWORK_FAILURE: ApiFailure = { status: 0, code: 'REDE', message: 'Sem conexão com o servidor. Verifique a internet e tente novamente.' };

async function doFetch<T>(url: string, init: { method: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      credentials: 'same-origin',
      headers: init.body !== undefined ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw { status: 0, code: 'ABORTADO', message: 'Requisição cancelada.' } satisfies ApiFailure;
    }
    throw NETWORK_FAILURE;
  }
  if (!res.ok) throw await parseFailure(res);
  if (res.status === 204) return null as T;
  try {
    return (await res.json()) as T;
  } catch {
    throw { status: res.status, code: 'RESPOSTA_INVALIDA', message: 'Resposta inválida do servidor.' } satisfies ApiFailure;
  }
}

/** True when `e` looks like an ApiFailure (what every function here throws). */
export function isApiFailure(e: unknown): e is ApiFailure {
  return !!e && typeof e === 'object' && typeof (e as ApiFailure).code === 'string' && typeof (e as ApiFailure).message === 'string';
}

/** GET helper outside hooks (used by the shell for polling). Throws ApiFailure. */
export function trafficGet<T>(clientId: string, path: string, params?: Params, signal?: AbortSignal): Promise<T> {
  return doFetch<T>(trafficUrl(clientId, path, params), { method: 'GET', signal });
}

/** POST/PUT/PATCH/DELETE /api/traffic/:clientId/<path>?conta=... Throws ApiFailure. */
export async function trafficRequest<T>(
  clientId: string,
  path: string,
  init: { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; conta: string },
): Promise<T> {
  return doFetch<T>(trafficUrl(clientId, path, { conta: init.conta }), { method: init.method, body: init.body });
}

/**
 * GET /api/traffic/:clientId/<path>?conta=&periodo=&<params>.
 * Aborts the previous request on change; keeps old data while reloading (stale=true);
 * refetches on refreshKey. opts.skip → idle.
 */
export function useTrafficApi<T>(
  path: string,
  params?: Params,
  opts?: { skip?: boolean; withPeriod?: boolean },
): ApiState<T> {
  const ctx = useTraffic();
  const withPeriod = opts?.withPeriod ?? true;
  const skip = opts?.skip ?? false;
  const all: Params = { ...(params ?? {}), conta: ctx.conta };
  if (withPeriod) all.periodo = ctx.periodo;
  const key = skip ? null : trafficUrl(ctx.clientId, path, all);

  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{ data: T | null; error: ApiFailure | null; loading: boolean; dataKey: string | null }>({
    data: null, error: null, loading: !skip, dataKey: null,
  });
  const ctrlRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (key === null) {
      ctrlRef.current?.abort();
      setState({ data: null, error: null, loading: false, dataKey: null });
      return;
    }
    const ctrl = new AbortController();
    ctrlRef.current?.abort();
    ctrlRef.current = ctrl;
    setState((s) => ({ ...s, loading: true, error: null }));
    doFetch<T>(key, { method: 'GET', signal: ctrl.signal }).then(
      (data) => { if (!ctrl.signal.aborted) setState({ data, error: null, loading: false, dataKey: key }); },
      (err: unknown) => {
        if (ctrl.signal.aborted) return;
        const failure = isApiFailure(err) ? err : NETWORK_FAILURE;
        setState((s) => ({ ...s, error: failure, loading: false }));
      },
    );
    return () => ctrl.abort();
  }, [key, ctx.refreshKey, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { data: state.data, error: state.error, loading: state.loading, stale: state.loading && state.data !== null, reload };
}

const moneyCache = new Map<string, Intl.NumberFormat>();
function moneyFormatter(moeda: string): Intl.NumberFormat {
  let f = moneyCache.get(moeda);
  if (!f) {
    try {
      f = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: moeda, minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } catch {
      f = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    moneyCache.set(moeda, f);
  }
  return f;
}

/** "R$ 1.234,56"; '—' for null. */
export function fmtMoney(v: number | null | undefined, moeda: string = 'BRL'): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return moneyFormatter(moeda || 'BRL').format(v).replace('-', '−').replace(/ /g, ' ');
}

/** "R$ 1,2 mil" for axis labels / compact spaces. */
export function fmtMoneyCompact(v: number | null | undefined, moeda: string = 'BRL'): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs < 1000) {
    const digits = abs >= 100 || Number.isInteger(v) ? 0 : 2;
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: moeda || 'BRL', minimumFractionDigits: digits, maximumFractionDigits: digits })
      .format(v).replace('-', '−').replace(/ /g, ' ');
  }
  const sym = moneyFormatter(moeda || 'BRL').formatToParts(0).find((p) => p.type === 'currency')?.value ?? 'R$';
  const unit = abs >= 1_000_000 ? 'mi' : 'mil';
  const n = abs >= 1_000_000 ? v / 1_000_000 : v / 1000;
  const s = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 1 }).format(n).replace('-', '−');
  return `${sym} ${s} ${unit}`;
}
