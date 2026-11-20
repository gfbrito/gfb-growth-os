import type { KeyboardEvent } from 'react';

/**
 * Teclado para linha, cartão ou chip clicável (A11Y-7): Enter e Espaço acionam o onClick.
 * Só reage quando o foco está no próprio elemento (não rouba a tecla de botões e campos internos).
 * Uso: <tr tabIndex={0} onKeyDown={activateOnKey} onClick={...}> (div/span também levam role="button").
 */
export function activateOnKey(e: KeyboardEvent<HTMLElement>): void {
  if (e.target !== e.currentTarget) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    e.currentTarget.click();
  }
}
