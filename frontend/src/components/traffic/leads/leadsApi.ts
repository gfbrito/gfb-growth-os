import type { ApiFailure } from '../../organic/ui/api';
import { trafficRequest, trafficUrl } from '../ui/api';
import type { LeadStage, LeadsEtapaLoteResponse } from '../traffic.types';
import type { StageExtras } from './StageChanger';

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

/** Mudança em lote (POST leads/etapas), em blocos de 100 ids. Soma os resultados. Throws ApiFailure. */
export class LoteParcialError extends Error {
  parcial: LeadsEtapaLoteResponse;
  causa: ApiFailure;
  constructor(parcial: LeadsEtapaLoteResponse, causa: ApiFailure) {
    super('Parte dos leads foi movida; tente de novo para os restantes.');
    this.parcial = parcial;
    this.causa = causa;
  }
}

export async function moverLeadsEmLote(clientId: string, conta: string, ids: string[], etapa: LeadStage, extras: StageExtras): Promise<LeadsEtapaLoteResponse> {
  const total: LeadsEtapaLoteResponse = { atualizados: 0, ignorados: 0 };
  for (let i = 0; i < ids.length; i += 100) {
    const body: Record<string, unknown> = { ids: ids.slice(i, i + 100), etapa };
    if (extras.motivo) body.motivo = extras.motivo;
    if (extras.nota) body.nota = extras.nota;
    let r: LeadsEtapaLoteResponse;
    try {
      r = await trafficRequest<LeadsEtapaLoteResponse>(clientId, 'leads/etapas', { method: 'POST', body, conta });
    } catch (e) {
      if (i > 0) throw new LoteParcialError(total, asFailure(e));
      throw e;
    }
    total.atualizados += r.atualizados;
    total.ignorados += r.ignorados;
  }
  return total;
}

/** Avisos de novo lead: estado do cliente (GET leads/avisos). */
export interface LeadsAvisosStatus {
  ativo: boolean;
  podeReenviar: boolean;
  naFila: number;
  intervaloSegundos: number;
}
export interface LeadsReenvioResponse {
  enfileirados: number;
  ignorados: number;
  jaNaFila: number;
  naFila: number;
  previsaoSegundos: number;
}

/** Reenvio de avisos (POST leads/avisos/reenviar), em blocos de 100 ids. Soma os resultados. Throws ApiFailure. */
export async function reenviarAvisos(clientId: string, conta: string, ids: string[]): Promise<LeadsReenvioResponse> {
  const total: LeadsReenvioResponse = { enfileirados: 0, ignorados: 0, jaNaFila: 0, naFila: 0, previsaoSegundos: 0 };
  for (let i = 0; i < ids.length; i += 100) {
    const r = await trafficRequest<LeadsReenvioResponse>(clientId, 'leads/avisos/reenviar', { method: 'POST', body: { ids: ids.slice(i, i + 100) }, conta });
    total.enfileirados += r.enfileirados;
    total.ignorados += r.ignorados;
    total.jaNaFila += r.jaNaFila;
    total.naFila = r.naFila;
    total.previsaoSegundos = r.previsaoSegundos;
  }
  return total;
}
