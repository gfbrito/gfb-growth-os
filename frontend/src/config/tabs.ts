/**
 * Abas do portal do cliente liberadas neste build.
 *
 * VITE_ENABLED_TABS (separadas por vírgula) filtra as abas do cliente e a sidebar.
 * Default: dashboard, organic, traffic, tasks, reports, crm e whatsapp (CRM e WhatsApp religados depois
 * da auditoria; o acesso de cada usuário continua recortado por client_members.modules).
 * "media" nunca é liberada por aqui.
 */
export type EnableableTab = 'dashboard' | 'organic' | 'traffic' | 'tasks' | 'reports' | 'crm' | 'whatsapp';

/** Ordem de exibição na sidebar. */
const KNOWN_TABS: readonly EnableableTab[] = ['dashboard', 'organic', 'traffic', 'tasks', 'reports', 'crm', 'whatsapp'];

export const DEFAULT_ENABLED_TABS: readonly EnableableTab[] = ['dashboard', 'organic', 'traffic', 'tasks', 'reports', 'crm', 'whatsapp'];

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
