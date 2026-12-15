/** Como o funil de leads aparece: colunas no computador; no celular, abas ou lista agrupada por etapa. */
export type ModoFunil = 'colunas' | 'abas' | 'lista';

/** VITE_LEADS_FUNIL_LISTA_CELULAR: só "1" liga a lista no celular (D83 provisória). */
export function listaCelularLigada(env: string | undefined | null = import.meta.env?.VITE_LEADS_FUNIL_LISTA_CELULAR): boolean {
  return env === '1';
}

export function modoFunil(narrow: boolean, ligada: boolean): ModoFunil {
  if (!narrow) return 'colunas';
  return ligada ? 'lista' : 'abas';
}
