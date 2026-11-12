import type { ApiFailure } from '../../organic/ui/api';
import { trafficUrl } from '../ui/api';

type Params = Record<string, string | number | boolean | null | undefined>;

const NETWORK: ApiFailure = { status: 0, code: 'REDE', message: 'Sem conexão com o servidor. Verifique a internet e tente novamente.' };

/**
 * GET for "Carregar mais" pages (cursor). Never logs the URL or the body: lead data is personal.
 * Throws ApiFailure.
 */
export async function getTrafficJson<T>(clientId: string, path: string, params: Params, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(trafficUrl(clientId, path, params), { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw { status: 0, code: 'ABORTADO', message: 'Requisição cancelada.' } satisfies ApiFailure;
    throw NETWORK;
  }
  if (!res.ok) {
    let msg = res.status === 401 ? 'Sua sessão expirou. Entre novamente.' : res.status >= 500 ? 'Erro no servidor. Tente novamente.' : `Erro ${res.status}.`;
    let code = `HTTP_${res.status}`;
    try {
      const b = (await res.json()) as { error?: unknown; code?: unknown };
      if (typeof b.error === 'string' && b.error) msg = b.error;
      if (typeof b.code === 'string') code = b.code;
    } catch { /* body is not JSON */ }
    throw { status: res.status, code, message: msg } satisfies ApiFailure;
  }
  return (await res.json()) as T;
}

export function asFailure(e: unknown): ApiFailure {
  if (e && typeof e === 'object' && typeof (e as ApiFailure).message === 'string') return e as ApiFailure;
  return NETWORK;
}

export const PLATAFORMA_LABEL: Record<string, string> = { fb: 'Facebook', ig: 'Instagram', facebook: 'Facebook', instagram: 'Instagram', an: 'Audience Network', ms: 'Messenger', messenger: 'Messenger', wa: 'WhatsApp' };

export function plataformaLabel(p: string | null | undefined): string {
  if (!p) return '—';
  return PLATAFORMA_LABEL[p.toLowerCase()] ?? p;
}
