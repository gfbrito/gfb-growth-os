/**
 * Chamadas HTTP do construtor de relatórios (contrato em /root/auditorias/reportei/PLANO.md, ADENDO).
 * Respostas aceitam tanto o objeto direto quanto envelopado ({config}, {templates}, {template}),
 * para não quebrar se o backend embrulhar a resposta.
 */
import type { ReportConfig, ReportLayout, ReportPayload, ReportTemplate } from '../report.types';
import { normalizarLayout } from './layoutOps';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function api<T>(url: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, {
      method: init?.method ?? 'GET',
      credentials: 'same-origin',
      headers: init?.body !== undefined ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init?.signal,
    });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ApiError(0, 'Sem conexão com o servidor.');
  }
  const j = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) {
    const raw = j?.error;
    const msg = typeof raw === 'string' ? raw : raw?.message || j?.message || (r.status === 403 ? 'Você não tem permissão para esta ação.' : `Erro ${r.status}.`);
    throw new ApiError(r.status, msg);
  }
  return j as T;
}

const enc = encodeURIComponent;

function lerTemplate(raw: any): ReportTemplate {
  const t = raw?.template ?? raw;
  return {
    id: String(t.id),
    nome: String(t.nome ?? ''),
    descricao: t.descricao ?? null,
    layout: normalizarLayout(t.layout) ?? { versao: 1, blocos: [] },
    atualizado_em: String(t.atualizado_em ?? t.updated_at ?? ''),
  };
}

export async function carregarConfig(clientId: string, signal?: AbortSignal): Promise<ReportConfig> {
  const j = await api<any>(`/api/reports/${enc(clientId)}/config`, { signal });
  return (j?.config ?? j) as ReportConfig;
}

/** PUT da config inteira, trocando só o layout (os demais campos vêm da config carregada). */
export async function salvarLayoutCliente(clientId: string, config: ReportConfig, layout: ReportLayout | null): Promise<ReportConfig> {
  const j = await api<any>(`/api/reports/${enc(clientId)}/config`, { method: 'PUT', body: { ...config, layout } });
  const c = j?.config ?? j;
  return c && typeof c === 'object' && 'secoes_visiveis' in c ? (c as ReportConfig) : { ...config, layout };
}

export async function listarModelos(signal?: AbortSignal): Promise<ReportTemplate[]> {
  const j = await api<any>('/api/reports/templates', { signal });
  const lista = Array.isArray(j) ? j : j?.modelos ?? j?.templates ?? [];
  return lista.map(lerTemplate);
}

export async function criarModelo(dados: { nome: string; descricao: string | null; layout: ReportLayout }): Promise<ReportTemplate> {
  return lerTemplate(await api<any>('/api/reports/templates', { method: 'POST', body: dados }));
}

export async function atualizarModelo(id: string, dados: { nome: string; descricao: string | null; layout: ReportLayout }): Promise<ReportTemplate> {
  const j = await api<any>(`/api/reports/templates/${enc(id)}`, { method: 'PUT', body: dados });
  return j && (j.template || j.id) ? lerTemplate(j) : { id, ...dados, atualizado_em: new Date().toISOString() };
}

export async function excluirModelo(id: string): Promise<void> {
  await api<unknown>(`/api/reports/templates/${enc(id)}`, { method: 'DELETE' });
}

export async function carregarPayload(clientId: string, mes: string, signal?: AbortSignal): Promise<ReportPayload> {
  return api<ReportPayload>(`/api/reports/${enc(clientId)}/${enc(mes)}/completo`, { signal });
}

export interface ClienteOpcao { id: string; nome: string }

export async function listarClientes(signal?: AbortSignal): Promise<ClienteOpcao[]> {
  const j = await api<any>('/api/clients', { signal });
  const lista: any[] = Array.isArray(j) ? j : j?.clients ?? [];
  return lista
    .filter((c) => c && c.id)
    .map((c) => ({ id: String(c.id), nome: String(c.tradeName || c.name || 'Cliente sem nome') }))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

/**
 * Miniatura de criativo (mesma rota da aba Tráfego: GET /api/traffic/:clientId/midia/:key/thumb?conta=act_...).
 * O payload entrega thumb_key como "act_X|key"; sem "|" a chave vai sem conta (a rota responde 400 e a
 * miniatura cai no fallback da imagem).
 */
export function thumbUrlDe(clientId: string): (thumbKey: string) => string {
  return (thumbKey: string) => {
    const i = thumbKey.indexOf('|');
    const conta = i >= 0 ? thumbKey.slice(0, i) : '';
    const key = i >= 0 ? thumbKey.slice(i + 1) : thumbKey;
    return `/api/traffic/${enc(clientId)}/midia/${enc(key)}/thumb${conta ? `?conta=${enc(conta)}` : ''}`;
  };
}

/** Modelo pelo id (o backend só lista; não há GET por id). null = não encontrado. */
export async function carregarModelo(id: string, signal?: AbortSignal): Promise<ReportTemplate | null> {
  return (await listarModelos(signal)).find((t) => t.id === id) ?? null;
}
