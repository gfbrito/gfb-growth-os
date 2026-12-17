/** Modo de exibição das colunas da caixa de entrada: lado a lado no computador, uma coluna no celular. */
export type ModoColunasCaixa = 'lado_a_lado' | 'lista' | 'conversa';

/** Largura mínima (px) para mostrar lista e conversa lado a lado (1280 px entra aqui). */
export const LARGURA_LADO_A_LADO = 900;

/** VITE_INBOX_31A_ENABLED: só "1" liga a nova caixa de entrada da 3.1a; desligada, fica a tela atual. */
export function caixa31aLigada(env: string | undefined | null = import.meta.env?.VITE_INBOX_31A_ENABLED): boolean {
  return env === '1';
}

/** Decide entre duas colunas (1280 px) ou uma coluna por vez em telas menores. */
export function modoColunas(larguraPx: number, conversaAberta: boolean): ModoColunasCaixa {
  if (larguraPx >= LARGURA_LADO_A_LADO) return 'lado_a_lado';
  return conversaAberta ? 'conversa' : 'lista';
}

/**
 * Com a 3.1a ligada, quem busca a lista e as mensagens é o InboxPanel; a tela antiga
 * (ClientWhatsApp) não busca nada, para não duplicar requisições. Desligada, segue como hoje.
 */
export function telaAntigaBusca(caixaLigada: boolean): { lista: boolean; mensagens: boolean } {
  return { lista: !caixaLigada, mensagens: !caixaLigada };
}
