/**
 * IG.6/c: resposta pública ao comentário. Módulo puro (sem banco, sem env.ts): chave e formato da
 * linha da fila. Tudo atrás de IG_PUBLIC_REPLY_ENABLED; desligada, o nó `resposta_publica` não existe.
 *
 * Sem migração: a linha da resposta pública vai para `instagram_outbox` com `comment_id` prefixado
 * por `pub:`. O índice único (channel_account_id, comment_id) já garante uma resposta pública por
 * comentário, sem colidir com a resposta privada (que usa o id puro).
 */

/** "1" liga o nó `resposta_publica` e o envio dessas linhas pela fila do Instagram. */
export const respostaPublicaLigada = (): boolean => process.env.IG_PUBLIC_REPLY_ENABLED === "1";

export const PREFIXO_PUBLICA = "pub:";

/** DECISAO PROVISÓRIA (IG.6/c): teto próprio por conta, menor que o do Direct (200/h, D93). */
export const TETO_PUBLICA_HORA = 30;
/** DECISAO PROVISÓRIA (IG.6/c): o atraso da resposta pública é o do Direct vezes este fator. */
export const FATOR_ATRASO_PUBLICA = 2;

export function chavePublica(commentId: string): string {
  return `${PREFIXO_PUBLICA}${commentId}`;
}

export type AlvoLinha =
  | { tipo: "publica"; commentId: string }
  | { tipo: "privada"; commentId: string }
  | { tipo: "direct" };

/** Lê o `comment_id` da linha da fila: `pub:<id>` = pública, id puro = privada, nulo = Direct. */
export function alvoDaLinha(commentId: string | null): AlvoLinha {
  if (!commentId) return { tipo: "direct" };
  if (commentId.startsWith(PREFIXO_PUBLICA)) return { tipo: "publica", commentId: commentId.slice(PREFIXO_PUBLICA.length) };
  return { tipo: "privada", commentId };
}
