import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { PeriodKeyDTO } from '../organic.types';

export interface OrganicContextValue {
  clientId: string; igUserId: string; username: string; clientName: string;
  periodo: PeriodKeyDTO;
  refreshKey: number;
  userRole: 'MASTER_AGENCY' | 'CLIENT_OWNER' | 'CLIENT_ATTENDANT';
  canTriggerSync: boolean;
  canEditPreferences: boolean;
  requestRefresh: () => void;
  openDiagnostic: () => void;
}

export const OrganicContext: React.Context<OrganicContextValue | null> = createContext<OrganicContextValue | null>(null);

export function useOrganic(): OrganicContextValue {
  const ctx = useContext(OrganicContext);
  if (!ctx) throw new Error('useOrganic precisa estar dentro de <OrganicContext.Provider>.');
  return ctx;
}

export interface ApiFailure { status: number; code: string; message: string; retryAfterS?: number; }
export interface ApiState<T> { data: T | null; error: ApiFailure | null; loading: boolean; stale: boolean; reload: () => void; }

type Params = Record<string, string | number | boolean | null | undefined>;

function buildUrl(clientId: string, igUserId: string, path: string, params?: Params): string {
  const clean = path.replace(/^\/+/, '');
  const qs = new URLSearchParams();
  qs.set('ig', igUserId);
  if (params) {
    for (const k of Object.keys(params).sort()) {
      const v = params[k];
      if (v === null || v === undefined || v === '') continue;
      qs.set(k, String(v));
    }
  }
  return `/api/organic/${encodeURIComponent(clientId)}/${clean}?${qs.toString()}`;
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
  const failure: ApiFailure = {
    status: res.status,
    code: typeof b.code === 'string' ? b.code : `HTTP_${res.status}`,
    message,
  };
  if (typeof b.retryAfterS === 'number') failure.retryAfterS = b.retryAfterS;
  else {
    const ra = Number(res.headers.get('retry-after'));
    if (Number.isFinite(ra) && ra > 0) failure.retryAfterS = ra;
  }
  return failure;
}

export async function organicRequest<T>(
  ctx: { clientId: string; igUserId: string },
  path: string,
  init?: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown; params?: Params; signal?: AbortSignal },
): Promise<{ ok: true; data: T } | { ok: false; error: ApiFailure }> {
  const method = init?.method ?? 'GET';
  const url = buildUrl(ctx.clientId, ctx.igUserId, path, init?.params);
  try {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: init?.body !== undefined ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init?.signal,
    });
    if (!res.ok) return { ok: false, error: await parseFailure(res) };
    if (res.status === 204) return { ok: true, data: null as T };
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      return { ok: false, error: { status: 0, code: 'ABORTADO', message: 'Requisição cancelada.' } };
    }
    return { ok: false, error: { status: 0, code: 'REDE', message: 'Sem conexão com o servidor. Verifique a internet e tente novamente.' } };
  }
}

/**
 * GET /api/organic/:clientId/<path>?ig=..[&periodo=..]&<params>.
 * Aborts the previous request on change; keeps old data while reloading (stale=true);
 * refetches on refreshKey. path=null → idle.
 */
export function useOrganicApi<T>(
  path: string | null,
  opts?: { params?: Params; withPeriodo?: boolean },
): ApiState<T> {
  const ctx = useOrganic();
  const withPeriodo = opts?.withPeriodo ?? true;
  const params: Params = { ...(opts?.params ?? {}) };
  if (withPeriodo) params.periodo = ctx.periodo;
  const key = path === null ? null : buildUrl(ctx.clientId, ctx.igUserId, path, params);

  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{ data: T | null; error: ApiFailure | null; loading: boolean; dataKey: string | null }>({
    data: null, error: null, loading: path !== null, dataKey: null,
  });
  const ctrlRef = useRef<AbortController | null>(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const pathRef = useRef(path);
  pathRef.current = path;
  const paramsRef = useRef(params);
  paramsRef.current = params;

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
    const c = ctxRef.current;
    organicRequest<T>({ clientId: c.clientId, igUserId: c.igUserId }, pathRef.current as string, {
      params: paramsRef.current, signal: ctrl.signal,
    }).then((r) => {
      if (ctrl.signal.aborted) return;
      if (r.ok) setState({ data: r.data, error: null, loading: false, dataKey: key });
      else setState((s) => ({ ...s, error: r.error, loading: false }));
    });
    return () => ctrl.abort();
  }, [key, ctx.refreshKey, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return {
    data: state.data,
    error: state.error,
    loading: state.loading,
    stale: state.loading && state.data !== null,
    reload,
  };
}
