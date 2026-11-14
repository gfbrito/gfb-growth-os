/**
 * Etapas fixas do funil de leads (docs/PLANO_FUNIL_LEADS_META.md). Único lugar com a lista;
 * espelhado em frontend/src/components/traffic/leads/stages.ts.
 */
import type { DisqualifyReason, LeadStage, MetaEventName } from "./traffic.types.js";

export const LEAD_STAGES: readonly LeadStage[] = ["NOVO", "CONTATO", "QUALIFICADO", "VENDA", "DESQUALIFICADO"] as const;
export const STAGE_LABEL: Record<LeadStage, string> = {
  NOVO: "Novo",
  CONTATO: "Em contato",
  QUALIFICADO: "Qualificado",
  VENDA: "Venda",
  DESQUALIFICADO: "Desqualificado",
};
/** Evento enviado para a Meta ao entrar na etapa (null = não envia). Cada evento vai no máximo 1 vez por lead. */
export const STAGE_META_EVENT: Record<LeadStage, MetaEventName | null> = {
  NOVO: null,
  CONTATO: "Contact",
  QUALIFICADO: "QualifiedLead",
  VENDA: "Purchase",
  DESQUALIFICADO: "DisqualifiedLead",
};
export const DISQUALIFY_REASONS: readonly DisqualifyReason[] = ["NAO_ATENDE", "SEM_PERFIL", "SEM_ORCAMENTO", "DUPLICADO", "DADOS_FALSOS", "OUTRO"] as const;
export const REASON_LABEL: Record<DisqualifyReason, string> = {
  NAO_ATENDE: "Não atende / sem resposta",
  SEM_PERFIL: "Sem perfil",
  SEM_ORCAMENTO: "Sem orçamento",
  DUPLICADO: "Duplicado",
  DADOS_FALSOS: "Dados falsos",
  OUTRO: "Outro",
};
/** Etapas que contam como "qualificado" nas métricas (custo por lead qualificado). */
export const QUALIFIED_STAGES: readonly LeadStage[] = ["QUALIFICADO", "VENDA"] as const;

export const isLeadStage = (v: unknown): v is LeadStage => typeof v === "string" && (LEAD_STAGES as readonly string[]).includes(v);
export const isDisqualifyReason = (v: unknown): v is DisqualifyReason => typeof v === "string" && (DISQUALIFY_REASONS as readonly string[]).includes(v);
