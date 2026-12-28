import type { EnableableTab } from './config/tabs.ts';
import { igAutomacoesUiLigada } from './components/automations/automacoes.ts';
import { sugestoesIaLigada } from './components/automations/sugestoes.ts';
import { igDmInboxUiLigada } from './components/direct/direct.ts';

/** Uma linha por aba. `tela: null` = ainda sem tela: a aba não aparece nem abre por link. */
export interface RotaAba {
  tela: string | null;
  /** Grava `?aba=<id>` no histórico, para o Voltar do navegador funcionar. */
  historico?: boolean;
}

export type Rotas = Record<EnableableTab, RotaAba>;

export const ROTAS: Rotas = {
  dashboard: { tela: 'DashboardPanel' },
  organic: { tela: 'OrganicPanel' },
  traffic: { tela: 'TrafficPanel' },
  tasks: { tela: 'TasksPanel' },
  reports: { tela: 'ReportsPanel' },
  crm: { tela: 'CrmPanel' },
  // IG.9a: a tela só existe com VITE_IG_AUTOMATIONS_UI_ENABLED=1; sem a chave, a aba continua escondida.
  // 6.11: a seção Sugestões da IA mora na mesma aba e também a libera (VITE_AI_SUGGESTIONS_REVIEW_ENABLED).
  // IG.dm-ui: a caixa de Direct também a libera (VITE_IG_DM_INBOX_UI_ENABLED).
  automacoes: { tela: igAutomacoesUiLigada() ? 'AutomationsPanel' : sugestoesIaLigada() ? 'SugestoesPanel' : igDmInboxUiLigada() ? 'DirectInbox' : null, historico: true },
  whatsapp: { tela: 'WhatsAppPanel' },
  media: { tela: 'MediaPanel' },
};

/**
 * Abas que o usuário vê: do build, com tela e liberadas para ele.
 * modulosDoUsuario null = sem restrição.
 */
export function abasVisiveis<T extends string = EnableableTab>(
  abasDoBuild: readonly T[],
  modulosDoUsuario: readonly string[] | null,
  rotas: Partial<Record<string, RotaAba>> = ROTAS,
): T[] {
  return abasDoBuild.filter((aba) => rotas[aba]?.tela != null && (modulosDoUsuario === null || modulosDoUsuario.includes(aba)));
}

/** Query gravada no histórico ao abrir a aba; null para as abas que não usam histórico. */
export function urlDaAba(aba: string, rotas: Partial<Record<string, RotaAba>> = ROTAS): string | null {
  return rotas[aba]?.historico ? `?aba=${aba}` : null;
}

/** Aba pedida por `?aba=`; só vale se for de histórico e estiver entre as visíveis. */
export function abaDaUrl(
  search: string,
  visiveis: readonly string[],
  rotas: Partial<Record<string, RotaAba>> = ROTAS,
): string | null {
  const aba = new URLSearchParams(search).get('aba');
  return aba && rotas[aba]?.historico && visiveis.includes(aba) ? aba : null;
}
