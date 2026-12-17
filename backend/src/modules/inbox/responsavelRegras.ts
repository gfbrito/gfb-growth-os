/**
 * 2.1b: regras puras de transferir a conversa e de bloquear o envio por quem não é o responsável.
 * Sem banco e sem config/env: o teste unitário carrega este arquivo direto (npm test roda sem variáveis).
 */

export const conversationAssignEnabled = () => process.env.CONVERSATION_ASSIGN_ENABLED === "1";

/**
 * Bloqueio de envio (2.1b). Chave própria porque muda o envio que existe hoje; só vale com
 * CONVERSATION_ASSIGN_ENABLED também ligada (sem ela ninguém vê nem solta o responsável na tela).
 * Desligada: o envio fica igual a hoje.
 */
export const conversationSendLockEnabled = () =>
  process.env.CONVERSATION_SEND_LOCK_ENABLED === "1" && conversationAssignEnabled();

export const TEXTO_21B = {
  destinoNaoEncontrado: "Usuário não encontrado",
  pedidoInvalido: "Pedido inválido: informe para quem transferir e quem está com a conversa agora.",
  transferirProibido: "Só quem está com a conversa ou um administrador pode transferi-la.",
  mudouNome: (nome: string) => `A conversa mudou: agora está com ${nome}. Atualize a tela e tente de novo.`,
  mudouLivre: "A conversa mudou: agora está livre. Atualize a tela e tente de novo.",
  mudou: "A conversa mudou enquanto você transferia. Atualize a tela e tente de novo.",
  envioBloqueadoNome: (nome: string) => `Esta conversa está com ${nome}. Só quem está com a conversa pode enviar mensagens. Peça para transferir ou soltar.`,
  envioBloqueado: "Esta conversa está com outra pessoa. Só quem está com a conversa pode enviar mensagens. Peça para transferir ou soltar.",
} as const;

export type PedidoTransferir = { toUserId: string; expectedAssignedUserId: string | null };

/** Corpo do POST transferir: toUserId (texto) e expectedAssignedUserId (texto ou null, obrigatório). */
export function lerPedidoTransferir(body: unknown): PedidoTransferir | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.toUserId !== "string" || !b.toUserId.trim() || b.toUserId.length > 64) return null;
  if (!Object.hasOwn(b, "expectedAssignedUserId")) return null;
  const e = b.expectedAssignedUserId;
  if (e !== null && (typeof e !== "string" || !e.trim() || e.length > 64)) return null;
  return { toUserId: b.toUserId.trim(), expectedAssignedUserId: e === null ? null : (e as string).trim() };
}

/**
 * Quem pode transferir, olhando o responsável que a tela viu (o UPDATE confere que ainda é ele):
 * o próprio responsável ou OWNER/ADMIN. Conversa livre: só OWNER/ADMIN (atendente usa "assumir").
 */
export function podeTransferir(me: string, admin: boolean, esperado: string | null): boolean {
  if (admin) return true;
  return esperado !== null && esperado === me;
}

/**
 * Envio pelo painel com a conversa assumida (D37 provisória conservadora): só o responsável envia.
 * OWNER/ADMIN também é recusado; ele transfere para si (ou solta) antes. Livre: envia como hoje.
 */
export function envioBloqueado(responsavel: string | null, me: string | null | undefined): boolean {
  return responsavel !== null && responsavel !== me;
}
