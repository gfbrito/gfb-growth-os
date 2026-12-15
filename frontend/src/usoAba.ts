// Contagem de abertura de aba. Só conta quando a aba muda; erro nunca aparece na tela.
import { apiFetch } from './api.ts';

export interface ChaveAbertura {
  tab: string;
  clientId: string | null;
}

/** Telas da agência que contam. Portal e formulários de cliente ficam de fora. */
const TELAS_AGENCIA = new Set(['clients', 'users', 'tasks', 'report-templates', 'lead-notify', 'whatsapp-gateway', 'notifications', 'push-campaigns']);

export function chaveDaAbertura(clientId: string | null, clientTab: string | null, agencyView: string): ChaveAbertura | null {
  if (agencyView === 'client-portal') return clientId && clientTab ? { tab: clientTab, clientId } : null;
  if (TELAS_AGENCIA.has(agencyView)) return { tab: agencyView, clientId: null };
  return null;
}

export function deveContar(anterior: ChaveAbertura | null, atual: ChaveAbertura | null): boolean {
  if (!atual) return false;
  return !anterior || anterior.tab !== atual.tab || anterior.clientId !== atual.clientId;
}

export function contarAbertura(chave: ChaveAbertura): void {
  const body = chave.clientId ? { tab: chave.tab, clientId: chave.clientId } : { tab: chave.tab };
  apiFetch('/api/usage/tab-open', { method: 'POST', body }).catch(() => {});
}
