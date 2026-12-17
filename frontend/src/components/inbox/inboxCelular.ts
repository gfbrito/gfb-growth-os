/** Caixa de entrada no celular (3.1b): funções puras de tela, foco, anúncio e teclado. */
import type { ModoColunasCaixa } from './inboxModo.ts';
import { modoColunas } from './inboxModo.ts';

/** Até esta largura (px, inclusive) lista e conversa viram telas separadas. */
export const LARGURA_CELULAR_MAX = 768;

/** Altura mínima (px) da área de toque das ações. */
export const ALVO_TOQUE_MIN = 44;

/** VITE_INBOX_31B_ENABLED: só "1" liga o modo celular da 3.1b; desligada, nada muda. */
export function caixa31bLigada(env: string | undefined | null = import.meta.env?.VITE_INBOX_31B_ENABLED): boolean {
  return env === '1';
}

/** Qual tela mostrar. Com a 3.1b desligada vale a regra da 3.1a (900 px). */
export function telaCaixa(larguraPx: number, conversaAberta: boolean, celularLigado: boolean): ModoColunasCaixa {
  if (!celularLigado) return modoColunas(larguraPx, conversaAberta);
  if (larguraPx > LARGURA_CELULAR_MAX) return 'lado_a_lado';
  return conversaAberta ? 'conversa' : 'lista';
}

export type AlvoFoco = 'titulo_conversa' | 'linha_lista' | 'nenhum';

/** Onde o foco vai ao trocar de tela: título da conversa ao abrir, linha da conversa ao voltar. */
export function alvoFocoTroca(anterior: ModoColunasCaixa, atual: ModoColunasCaixa): AlvoFoco {
  if (anterior === atual) return 'nenhum';
  if (atual === 'conversa') return 'titulo_conversa';
  if (atual === 'lista' && anterior === 'conversa') return 'linha_lista';
  return 'nenhum';
}

/**
 * Texto da região viva ao trocar de tela. Ao abrir a conversa o foco vai ao título (nome do contato)
 * e o leitor já o lê; repetir na região viva duplicaria, então fica vazio. Ao voltar, o foco vai a uma
 * linha da lista que não diz o total, e só então a região anuncia.
 */
export function anuncioTroca(atual: ModoColunasCaixa, _nomeContato: string | null | undefined, totalConversas: number): string {
  if (atual === 'lista') {
    return totalConversas === 1 ? 'Lista de conversas. 1 conversa.' : `Lista de conversas. ${totalConversas} conversas.`;
  }
  return '';
}

/** O histórico do navegador só entra com a chave ligada e até 768 px. */
export function usaHistoricoCelular(celularLigado: boolean, larguraPx: number): boolean {
  return celularLigado && larguraPx <= LARGURA_CELULAR_MAX;
}

/** Ao abrir uma conversa: empurra uma entrada de histórico (uma só por abertura). */
export function acaoAoAbrir(usaHistorico: boolean, entradaPendente: boolean): 'push' | 'nenhuma' {
  return usaHistorico && !entradaPendente ? 'push' : 'nenhuma';
}

/** Botão Voltar visível: com entrada pendente chama history.back() (o popstate fecha); sem ela, fecha direto. */
export function acaoBotaoVoltar(entradaPendente: boolean): 'history_back' | 'fechar_direto' {
  return entradaPendente ? 'history_back' : 'fechar_direto';
}

/** popstate (Voltar do navegador ou do Android): fecha a conversa só se a entrada era nossa. */
export function acaoPopstate(entradaPendente: boolean): 'fechar' | 'ignorar' {
  return entradaPendente ? 'fechar' : 'ignorar';
}

/** Altura (px) que o teclado cobre, a partir do visualViewport; nunca negativa. */
export function alturaTeclado(janelaAltura: number, vvAltura: number, vvTopo: number): number {
  const cobre = janelaAltura - vvAltura - vvTopo;
  return Number.isFinite(cobre) && cobre > 0 ? Math.round(cobre) : 0;
}

/** Teclado conta como aberto acima de 120 px (barras do navegador variam menos que isso). */
export function tecladoAberto(coberturaPx: number): boolean {
  return coberturaPx > 120;
}
