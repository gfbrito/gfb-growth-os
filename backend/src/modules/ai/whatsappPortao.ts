/**
 * 6.8/1: portão da sugestão de resposta da IA no WhatsApp. Puro: recebe os fatos já lidos (whatsappPortao.store.ts)
 * e devolve se pode, com o motivo em texto. Chamado na geração e de novo, sob trava, no envio: entre aprovar e
 * enviar o contato pode ter saído, a janela pode ter fechado ou o freio pode ter sido acionado.
 *
 * Não há freio por conversa no código: valem o geral (WHATSAPP_SENDS_DISABLED e sends.all), o da IA (ai.run),
 * o do cliente (whatsapp_sends_paused_at) e o do número (chip em quarentena ou conta liberada).
 */
import { contactKey } from "../../utils/phone.js";

export const TIPO_WHATSAPP = "WHATSAPP_REPLY";

/** Margem do portão do número oficial (modeloMotor.ts): a janela da IA fecha 10 min antes, em todo número. */
export const JANELA_MS = 24 * 3600_000;
export const MARGEM_JANELA_MS = 10 * 60_000;

/** 6.8/3: marca da resposta aprovada que não pode sair (fora da janela e sem modelo adequado). Ver whatsappModelo.ts. */
export const MOTIVO_PRECISA_MODELO = "fora da janela: precisa de modelo";

/** Números do dono que nunca recebem mensagem do Growth OS (servem ao Grupos). Comparados pelos 4 últimos dígitos. */
export const FINAIS_PROTEGIDOS = ["3763", "8640"] as const;

export function whatsappSuggestEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AI_WHATSAPP_SUGGEST_ENABLED === "1";
}

/** Chaves que precisam estar ligadas junto com AI_WHATSAPP_SUGGEST_ENABLED; devolve as que faltam. */
export function whatsappSuggestPrereqsFaltando(env: NodeJS.ProcessEnv = process.env): string[] {
  return ["AI_CLIENT_ENABLED", "AI_CONTEXT_ENABLED", "AI_BUDGET_ENABLED", "AI_KNOWLEDGE_CONTEXT_ENABLED", "AI_SUGGESTIONS_REVIEW_ENABLED"]
    .filter((k) => env[k] !== "1");
}

/**
 * Número protegido: termina num dos FINAIS_PROTEGIDOS ou está em WHATSAPP_NUMEROS_PROTEGIDOS (números inteiros,
 * separados por vírgula). Pelo final, um contato de cliente com o mesmo final também fica sem sugestão: é o lado seguro.
 */
export function numeroProtegido(telefone: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const d = String(telefone ?? "").replace(/\D/g, "");
  if (!d) return false;
  if (FINAIS_PROTEGIDOS.some((f) => d.endsWith(f))) return true;
  const k = contactKey(d) ?? d;
  return String(env.WHATSAPP_NUMEROS_PROTEGIDOS ?? "")
    .split(/[,;\n]+/)
    .map((s) => s.replace(/\D/g, ""))
    .filter((s) => s.length >= 8)
    .some((p) => (contactKey(p) ?? p) === k);
}

/** Aberta enquanto agora < última mensagem do contato + 24 h - margem. Hora no futuro ou ausente: fechada. */
export function janelaAberta(ultimaDoContatoEm: Date | null, agora: Date): boolean {
  const t = ultimaDoContatoEm?.getTime();
  return t !== undefined && Number.isFinite(t) && t <= agora.getTime() && agora.getTime() < t + JANELA_MS - MARGEM_JANELA_MS;
}

export type EstadoNumero = "ok" | "quarentena" | "liberado";

export interface FatosPortao {
  agora: Date;
  chaveLigada: boolean;
  prereqsFaltando: string[];
  /** null: cliente não achado na organização. */
  clienteStatus: string | null;
  temBase: boolean;
  /** Telefone da conversa (contato); null quando não há. */
  telefoneContato: string | null;
  /** O outro telefone gravado na conversa (contact_phone diferente de phone), só para o número protegido. */
  telefoneContatoAlt?: string | null;
  /** Telefone do chip da conversa, quando conhecido. */
  telefoneChip: string | null;
  /**
   * B2 das revisões da 6.8/3: telefones do número (channel_account) da conversa por onde a resposta pode sair: o
   * verificado na Meta da conta oficial (whatsappEmissor.ts, cache) e o do chip ligado à conta. Protegido em qualquer um:
   * recusa.
   */
  telefonesConta?: string[];
  /** Supressão ativa (cliente ou organização) ou opt-out antigo do lead. */
  descadastrado: boolean;
  /** SAIR, PARAR, CANCELAR ou botão da Meta ainda não resolvido (1.10b-1 e 1.10b-2). */
  sairPendente: boolean;
  freio: {
    /** WHATSAPP_SENDS_DISABLED=1 */
    geral: boolean;
    /** chave sends.all desligada */
    chaveEnvios: boolean;
    /** chave ai.run desligada */
    ia: boolean;
    cliente: boolean;
    numero: EstadoNumero;
  };
  /** Última mensagem recebida do contato (chat_conversations.last_inbound_at). */
  ultimaDoContatoEm: Date | null;
}

export type CodigoPortao =
  | "DISABLED" | "NOT_READY" | "NOT_FOUND" | "CANCELADO" | "SEM_CONTATO" | "NUMERO_PROTEGIDO"
  | "DESCADASTRADO" | "SAIR_PENDENTE" | "FREIO" | "NO_KNOWLEDGE" | "FORA_DA_JANELA" | "NAO_APROVADA" | "CONFLITO";

export type Recusa = { code: CodigoPortao; motivo: string };
export type Veredito =
  | { ok: true }
  | { ok: false; code: CodigoPortao; motivo: string; soModelo: boolean; recusas: Recusa[] };

const freioTexto = (f: FatosPortao["freio"]): string | null => {
  if (f.geral) return "Envios de WhatsApp desligados para todos (freio geral).";
  if (f.chaveEnvios) return "Envios desligados pela chave geral.";
  if (f.ia) return "A IA está pausada pela chave da agência.";
  if (f.cliente) return "Envios do cliente pausados (freio de emergência).";
  if (f.numero === "quarentena") return "O número desta conversa está em quarentena.";
  if (f.numero === "liberado") return "O número desta conversa foi desligado do cliente.";
  return null;
};

/** Todas as recusas, na ordem em que a tela deve mostrar. A primeira é o motivo principal. */
function recusas(f: FatosPortao): Recusa[] {
  const out: Recusa[] = [];
  const r = (code: CodigoPortao, motivo: string) => out.push({ code, motivo });
  if (!f.chaveLigada) r("DISABLED", "A sugestão da IA no WhatsApp está desligada.");
  if (f.prereqsFaltando.length) r("NOT_READY", `A IA não está pronta: faltam as chaves ${f.prereqsFaltando.join(", ")}.`);
  if (f.clienteStatus === null) r("NOT_FOUND", "Cliente não encontrado.");
  else if (f.clienteStatus === "CANCELADO") r("CANCELADO", "Cliente cancelado: a IA não sugere respostas para ele.");
  if (!f.telefoneContato || !contactKey(f.telefoneContato)) r("SEM_CONTATO", "Conversa sem telefone válido.");
  if (numeroProtegido(f.telefoneContato) || numeroProtegido(f.telefoneContatoAlt) || numeroProtegido(f.telefoneChip)
    || (f.telefonesConta ?? []).some((t) => numeroProtegido(t))) {
    r("NUMERO_PROTEGIDO", "Número protegido: o Growth OS nunca manda mensagem para ele nem por ele.");
  }
  if (f.descadastrado) r("DESCADASTRADO", "O contato pediu para não receber mensagens.");
  if (f.sairPendente) r("SAIR_PENDENTE", "O contato pediu para sair e o pedido ainda não foi resolvido.");
  const freio = freioTexto(f.freio);
  if (freio) r("FREIO", freio);
  if (!f.temBase) r("NO_KNOWLEDGE", "Este cliente não tem base de conhecimento ativa. Sem base, a IA não sugere resposta.");
  if (!janelaAberta(f.ultimaDoContatoEm, f.agora)) {
    r("FORA_DA_JANELA", "Fora da janela de 24 horas desde a última mensagem do contato: só modelo aprovado.");
  }
  return out;
}

function veredito(lista: Recusa[]): Veredito {
  if (!lista.length) return { ok: true };
  const [p] = lista;
  // Fora da janela, a única saída é modelo aprovado (6.8/3), e só se nada mais recusar.
  return { ok: false, code: p.code, motivo: p.motivo, soModelo: lista.length === 1 && p.code === "FORA_DA_JANELA", recusas: lista };
}

/** Pode gerar a sugestão para esta conversa? */
export function podeSugerirWhatsapp(f: FatosPortao): Veredito {
  return veredito(recusas(f));
}

export interface AprovacaoSugestao {
  status: string;
  reviewedById: string | null;
  type: string;
}

/** Pode enviar a sugestão aprovada? Os mesmos motivos da geração, lidos de novo sob trava, e a aprovação humana. */
export function podeEnviarSugestaoWhatsapp(f: FatosPortao, s: AprovacaoSugestao): Veredito {
  const lista = recusas(f);
  if (s.type !== TIPO_WHATSAPP || (s.status !== "APPROVED" && s.status !== "EDITED") || !s.reviewedById) {
    lista.unshift({ code: "NAO_APROVADA", motivo: "A sugestão não foi aprovada por uma pessoa." });
  }
  return veredito(lista);
}
