/** Etapas fixas do funil de leads. Espelho de backend/src/modules/traffic/traffic.stages.ts. */
import type { DisqualifyReason, LeadStage, MetaEventName, MetaEnvioStatus } from '../traffic.types';

export const LEAD_STAGES: readonly LeadStage[] = ['NOVO', 'CONTATO', 'QUALIFICADO', 'VENDA', 'DESQUALIFICADO'];
export const STAGE_LABEL: Record<LeadStage, string> = {
  NOVO: 'Novo',
  CONTATO: 'Em contato',
  QUALIFICADO: 'Qualificado',
  VENDA: 'Venda',
  DESQUALIFICADO: 'Desqualificado',
};
/** Cores (texto/fundo) das etiquetas; usam os tokens do painel quando existem. */
export const STAGE_TONE: Record<LeadStage, { fg: string; bg: string }> = {
  NOVO: { fg: 'var(--o-text-2)', bg: 'var(--o-card-inset)' },
  CONTATO: { fg: 'var(--o-info)', bg: 'var(--o-info-bg)' },
  QUALIFICADO: { fg: 'var(--o-pos)', bg: 'var(--o-pos-bg)' },
  VENDA: { fg: '#0B6B3A', bg: 'color-mix(in srgb, var(--o-pos) 30%, transparent)' },
  DESQUALIFICADO: { fg: 'var(--o-neg, #C0392B)', bg: 'var(--o-neg-bg, rgba(192,57,43,.12))' },
};
export const DISQUALIFY_REASONS: readonly DisqualifyReason[] = ['NAO_ATENDE', 'SEM_PERFIL', 'SEM_ORCAMENTO', 'DUPLICADO', 'DADOS_FALSOS', 'OUTRO'];
export const REASON_LABEL: Record<DisqualifyReason, string> = {
  NAO_ATENDE: 'Não atende / sem resposta',
  SEM_PERFIL: 'Sem perfil',
  SEM_ORCAMENTO: 'Sem orçamento',
  DUPLICADO: 'Duplicado',
  DADOS_FALSOS: 'Dados falsos',
  OUTRO: 'Outro',
};
export const META_EVENT_LABEL: Record<MetaEventName, string> = {
  Contact: 'Contato',
  QualifiedLead: 'Lead qualificado',
  Purchase: 'Compra',
  DisqualifiedLead: 'Lead desqualificado',
};
export const META_STATUS_LABEL: Record<MetaEnvioStatus, string> = {
  NAO_ENVIA: 'Não enviado (sem conjunto de dados)',
  PENDENTE: 'Enviando para a Meta',
  ENVIADO: 'Enviado para a Meta',
  ERRO: 'Erro no envio para a Meta',
  IGNORADO: 'Já enviado antes',
  AGUARDANDO_VALOR: 'Aguardando o valor da venda',
};
