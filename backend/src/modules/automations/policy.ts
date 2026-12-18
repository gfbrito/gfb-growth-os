/**
 * Porta de canal local, com a assinatura da 3.04 (windowFor(contato, conta, agora)).
 * Na IG.3c troca pelo tipo de modules/channels/policy.ts (validateFlow, triggerTypes e
 * variables entram lá).
 */
import { janelaOficialAberta, MARGEM_JANELA_OFICIAL_MS, modelosMotorOn } from "./modeloMotor.js";

export interface ContaCanal {
  id: string;
  provider: string;
  scope: string;
  /** 4.10 (só com AUTOMATION_WHATSAPP_TEMPLATES_ENABLED): conta do WhatsApp é número oficial (Cloud API). Ausente = não. */
  oficial?: boolean;
}

export interface ContatoCanal {
  id: string;
  /** Última mensagem ou comentário da pessoa. */
  ultimaMensagemEm: Date | null;
  /** Pessoa pediu para sair. */
  saiu: boolean;
  etiquetas: string[];
  campos: Record<string, string>;
  /** 4.9: lead do contato (etapa e origem), só carregado com AUTOMATION_CONDITIONS_V2_ENABLED; ausente = não achado. */
  lead?: { etapa: string | null; origem: string | null } | null;
  /** IG.7b/2: ref do ig.me que trouxe o contato (origem_kind = ref, a primeira vence); ausente = sem ref. */
  origemRef?: string | null;
}

export interface JanelaCanal {
  aberta: boolean;
  fechaEm: Date | null;
  motivo: string | null;
}

export interface PoliticaCanal {
  channel: string;
  windowFor(contato: ContatoCanal, conta: ContaCanal, agora: Date): JanelaCanal;
}

export const MOTIVO_JANELA = "janela de 24 h";
const JANELA_MS = 24 * 60 * 60 * 1000;

/** Fonte única da janela de 24 h: última mensagem da pessoa (lastInboundAt), no passado e há menos de 24 h. */
export function janelaDeContatoAberta(ultimaMensagemEm: Date | null, agora: Date): boolean {
  const t = ultimaMensagemEm?.getTime();
  return t !== undefined && Number.isFinite(t) && t <= agora.getTime() && agora.getTime() - t < JANELA_MS;
}

/** A resposta privada inicial usa o comentário; mensagens seguintes exigem Direct recente. */
export function canalInstagram(commentId: string | null, ultimaMensagemEm: Date | null, agora: Date): "comentario" | "direct" | "fechado" {
  if (commentId) return "comentario";
  const t = ultimaMensagemEm?.getTime();
  return t !== undefined && Number.isFinite(t) && t <= agora.getTime() && agora.getTime() - t < JANELA_MS
    ? "direct" : "fechado";
}

/** Instagram: só manda Direct até 24 h depois da última mensagem da pessoa. */
export const politicaInstagramSimulada: PoliticaCanal = {
  channel: "instagram",
  windowFor(contato, _conta, agora) {
    if (!contato.ultimaMensagemEm) return { aberta: false, fechaEm: null, motivo: MOTIVO_JANELA };
    const fechaEm = new Date(contato.ultimaMensagemEm.getTime() + JANELA_MS);
    const aberta = canalInstagram(null, contato.ultimaMensagemEm, agora) === "direct";
    return { aberta, fechaEm, motivo: aberta ? null : MOTIVO_JANELA };
  },
};

/**
 * WhatsApp (4.4). DECISAO PROVISÓRIA D31: chip não oficial só envia para quem escreveu nas
 * últimas 24 h; número oficial também, porque texto livre fora da janela de 24 h é proibido e o
 * modelo aprovado só entra na 4.10 (4B). Mesma regra para os dois até a D31 e a 4.10.
 * 4.10 (AUTOMATION_WHATSAPP_TEMPLATES_ENABLED): o número oficial fecha 10 min antes (margem do portão) e,
 * fechada, o motor manda modelo (engine.ts); o chip não oficial segue a D31 (confirmada em 16/12), sem mudança.
 */
export const politicaWhatsApp: PoliticaCanal = {
  channel: "whatsapp",
  windowFor(contato, conta, agora) {
    const t = contato.ultimaMensagemEm?.getTime();
    if (t === undefined || !Number.isFinite(t)) return { aberta: false, fechaEm: null, motivo: MOTIVO_JANELA };
    // 4.10: no número oficial a janela fecha no mesmo ponto do portão da fila e da faixa da 3.1c (10 min antes).
    if (modelosMotorOn() && conta.oficial === true) {
      const aberta = janelaOficialAberta(contato.ultimaMensagemEm, agora);
      return { aberta, fechaEm: new Date(t + JANELA_MS - MARGEM_JANELA_OFICIAL_MS), motivo: aberta ? null : MOTIVO_JANELA };
    }
    const fechaEm = new Date(t + JANELA_MS);
    const aberta = janelaDeContatoAberta(contato.ultimaMensagemEm, agora);
    return { aberta, fechaEm, motivo: aberta ? null : MOTIVO_JANELA };
  },
};
