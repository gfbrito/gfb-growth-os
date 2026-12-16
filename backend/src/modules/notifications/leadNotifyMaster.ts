/**
 * V3.16b (1B.4 + 1B.5): aviso de lead pelo número mestre (conta oficial MASTER da organização) com o modelo de
 * utilidade aviso_lead_novo (texto aprovado na V3.15a, docs/MODELOS_MESTRE.md), pela fila da V3.15b.
 *
 * Arquivo sem banco: só regras puras (chave, parâmetros do modelo, decisão da reserva). Quem grava está em
 * leadNotify.outbox.ts e quem despacha em leadNotify.ts.
 *
 * - Chave LEAD_NOTIFY_MASTER_ENABLED=1, desligada por padrão. Só vale com as dependentes também ligadas:
 *   LEAD_NOTIFY_OUTBOX_ENABLED (V3.16a, aviso na fila), WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED (V3.15b, envio por
 *   modelo) e WHATSAPP_TEMPLATES_ENABLED (V3.14a, modelos sincronizados). Faltando qualquer uma: caminho de hoje.
 * - Recusa do mestre (1B.4, tabela por erro do número mestre): o aviso cai para o caminho de hoje (fila V3.16a pelo
 *   chip do aviso, ou EvoGo direta), uma vez por destino:
 *     - na hora de pôr na fila (sem mestre ativo, mais de um mestre, conta não conectada, sem token, modelo não
 *       sincronizado, não aprovado, fora de UTILITY, parâmetros): nada é gravado no mestre e o mesmo ciclo segue
 *       pelo caminho de hoje;
 *     - no envio (linha do mestre fechada sem SENT: modelo pausado/recusado, destino inválido, 3 tentativas
 *       temporárias, ambíguo, expirou): o lead volta para o despachante só para os destinos que o mestre não
 *       entregou, sem refazer e-mail, painel nem push. A linha da reserva usa sourceId "<lead>#rmestre": a chave
 *       única (source_type, source_id, recipient) impede uma segunda reserva para o mesmo destino.
 *     - Ambíguo também cai para a reserva e aceita duplicar (1B.4, D22). Escrito no plano; não é decisão nova.
 *     - DECISAO PROVISÓRIA (revisão): a linha do mestre vence em 20 min (MASTER_ROW_TTL_MS). O que só segura o
 *       mestre (chave do envio por modelo desligada, interruptor master) fecha na hora como NOT_SENT; o resto
 *       (freio geral, pausa, teto) segura até vencer e então vai para a reserva.
 *     - Lead em reserva não usa o limite de 6 h; tem teto próprio de 24 h (DECISAO PROVISÓRIA, RESERVA_MAX_AGE_MS
 *       em leadNotify.ts) e ganha uma tentativa além de MAX_ATTEMPTS.
 *     - O resultado final conta o que o mestre entregou: mestre entregou A e a reserva de B falhou = PARCIAL.
 * - DECISAO PROVISÓRIA: o reenvio manual (leadNotify.resend.ts) continua pelo caminho de hoje (V3.16a/EvoGo).
 *   O mestre fica só no aviso automático até o dono pedir o contrário.
 * - DECISAO PROVISÓRIA: organização com mais de um número mestre ativo não usa nenhum (cai para o caminho de hoje),
 *   para não escolher conta por acaso.
 * - Nada de telefone, nome, e-mail ou texto do lead em log: só ids, nome do modelo e motivo.
 */

/** "1" liga o aviso de lead pelo número mestre (V3.16b). Desligada por padrão. */
export function leadNotifyMasterFlag(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LEAD_NOTIFY_MASTER_ENABLED === "1";
}

/** Chaves de que o aviso pelo mestre depende (V3.16a, V3.15b, V3.14a). */
export const MASTER_DEPENDS_ON = ["LEAD_NOTIFY_OUTBOX_ENABLED", "WHATSAPP_UTILITY_TEMPLATE_SEND_ENABLED", "WHATSAPP_TEMPLATES_ENABLED"] as const;

/** Aviso pelo mestre ligado: a chave nova e todas as dependentes em "1". */
export function leadNotifyMasterOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return leadNotifyMasterFlag(env) && MASTER_DEPENDS_ON.every((k) => env[k] === "1");
}

export const MASTER_TEMPLATE_NAME = "aviso_lead_novo";
export const MASTER_TEMPLATE_LANGUAGE = "pt_BR";
/** Marca do envio de reserva no sourceId (leadIdOfSource corta em "#r"). */
export const MASTER_FALLBACK_TAG = "mestre";
/** Valor de notify_channels.whatsapp.via. */
export const VIA_MASTER = "mestre";
export const VIA_FALLBACK = "reserva";
export const TEMPLATE_MEDIA_TYPE = "TEMPLATE";

/** Peças do aviso já formatadas (as mesmas do texto de hoje). */
export interface LeadMasterPieces {
  title: string;
  when: string;
  name: string | null;
  phoneFormatted: string | null;
  email: string | null;
  answerLines: string[];
  waDigits: string | null;
}

/** Os 7 parâmetros do aviso_lead_novo, na ordem de docs/MODELOS_MESTRE.md (entrada de buildAvisoLeadNovoTemplate). */
export interface AvisoLeadNovoInput {
  formOrClient: string;
  receivedAtAndOrigin: string;
  leadName: string | null;
  leadPhone: string | null;
  leadEmail: string | null;
  answers: string | null;
  whatsappLink: string | null;
}

/**
 * Teto das respostas no parâmetro {{6}}. DECISAO PROVISÓRIA: o corpo do modelo na Meta tem até 1024 caracteres
 * (limite lido em growthos-whatsapp-oficial §6, não conferido na página da Meta); o texto fixo tem ~130 e os outros
 * 6 parâmetros cabem em ~300, então as respostas ficam em 400, cortadas com "…".
 */
export const ANSWERS_MAX = 400;

/** Respostas numa variável só, separadas por " | " (a Meta não aceita quebra de linha no parâmetro), até ANSWERS_MAX. */
export function joinAnswers(lines: string[]): string | null {
  const parts = lines.map((s) => s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim()).filter(Boolean);
  if (!parts.length) return null;
  const all = parts.join(" | ");
  return all.length > ANSWERS_MAX ? `${all.slice(0, ANSWERS_MAX - 1).trimEnd()}…` : all;
}

/** Peças do aviso → parâmetros do modelo. Vazios viram os padrões do modelo em buildAvisoLeadNovoTemplate. */
export function avisoLeadNovoInput(p: LeadMasterPieces): AvisoLeadNovoInput {
  return {
    formOrClient: p.title,
    receivedAtAndOrigin: p.when,
    leadName: p.name?.trim() || null,
    leadPhone: p.phoneFormatted?.trim() || null,
    leadEmail: p.email?.trim() || null,
    answers: joinAnswers(p.answerLines),
    whatsappLink: p.waDigits ? `https://wa.me/${p.waDigits}` : null,
  };
}

export interface MasterRowState {
  status: string;
  mediaType: string | null;
}

const OPEN = new Set(["PENDING", "SENDING", "RETRY"]);

/**
 * Depois que todas as linhas do envio fecharam: true = alguma linha do mestre não saiu e o lead ainda não passou
 * pela reserva (o despachante manda a reserva só para esses destinos). Linha aberta = ainda não decide.
 */
export function needsMasterFallback(rows: MasterRowState[], whatsappChannel: { via?: unknown; reserva?: unknown } | undefined): boolean {
  if (!rows.length || rows.some((r) => OPEN.has(r.status))) return false;
  if (whatsappChannel?.via !== VIA_MASTER || whatsappChannel?.reserva === true) return false;
  return rows.some((r) => r.mediaType === TEMPLATE_MEDIA_TYPE && r.status !== "SENT");
}

/** O lead está na volta da reserva (o despachante não usa o mestre de novo nem refaz e-mail). */
export function inFallback(notifyChannels: unknown): boolean {
  const w = notifyChannels && typeof notifyChannels === "object" ? (notifyChannels as Record<string, { via?: unknown; reserva?: unknown } | undefined>).whatsapp : undefined;
  return w?.reserva === true || w?.via === VIA_FALLBACK;
}

/** Status do e-mail já resolvido no 1º envio (notify_channels.email.status), para não mandar de novo na reserva. */
export function previousEmail(notifyChannels: unknown): { sent: number; failed: number } {
  const e = notifyChannels && typeof notifyChannels === "object" ? (notifyChannels as Record<string, { status?: unknown } | undefined>).email : undefined;
  return { sent: e?.status === "SENT" ? 1 : 0, failed: e?.status === "FAILED" ? 1 : 0 };
}
