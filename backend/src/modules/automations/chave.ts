/**
 * 4.4: chave AUTOMATIONS_WHATSAPP_ENABLED. "1" deixa o motor rodar conta do WhatsApp e os nós
 * mover_etapa e criar_tarefa (em qualquer canal). Ausente: execução do WhatsApp para com
 * "canal sem motor"; grafo com esses nós é recusado (validarGrafo) e applyEffect os recusa.
 */
export const automacoesWhatsAppOn = () => process.env.AUTOMATIONS_WHATSAPP_ENABLED === "1";

/** Nós que só existem com a chave ligada. */
export const NOS_DA_CHAVE = ["mover_etapa", "criar_tarefa"] as const;
export const MOTIVO_NO_SEM_CHAVE = "nó exige AUTOMATIONS_WHATSAPP_ENABLED";

/**
 * Autor das mudanças de etapa feitas pelo motor (passo mover etapa). O gatilho etapa_mudou
 * ignora esses eventos: fluxo A move para X, fluxo B move de volta, e nada fica girando.
 */
export const AUTOR_SISTEMA = "sistema";
