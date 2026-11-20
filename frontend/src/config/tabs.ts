/**
 * Abas do portal do cliente liberadas neste build.
 *
 * VITE_ENABLED_TABS (separadas por vírgula) filtra as abas do cliente e a sidebar.
 * Default: as abas com dados reais (dashboard, organic, traffic, tasks, reports). Os módulos
 * crm e whatsapp ficam escondidos até serem consertados; basta listá-los na variável para religar.
 * "media" nunca é liberada por aqui.
 */
export type EnableableTab = 'dashboard' | 'organic' | 'traffic' | 'tasks' | 'reports' | 'crm' | 'whatsapp';

/** Ordem de exibição na sidebar. */
const KNOWN_TABS: readonly EnableableTab[] = ['dashboard', 'organic', 'traffic', 'tasks', 'reports', 'crm', 'whatsapp'];

export const DEFAULT_ENABLED_TABS: readonly EnableableTab[] = ['dashboard', 'organic', 'traffic', 'tasks', 'reports'];

/** Interpreta o valor da variável; valor vazio ou sem nenhuma aba válida cai no default. */
export function parseEnabledTabs(raw: string | undefined | null): EnableableTab[] {
  const wanted = String(raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const valid = KNOWN_TABS.filter((t) => wanted.includes(t));
  return valid.length > 0 ? valid : [...DEFAULT_ENABLED_TABS];
}

export const ENABLED_TABS: readonly EnableableTab[] = parseEnabledTabs(import.meta.env?.VITE_ENABLED_TABS);
