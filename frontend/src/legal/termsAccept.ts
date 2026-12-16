/** Regras puras da janela de aceite dos termos (a chave vem do build). */

/** Só "1" liga a janela. */
export function janelaLigada(env: string | undefined = (import.meta as any).env?.VITE_TERMS_ACCEPT_MODAL): boolean {
  return env === '1';
}

export interface TermsStatus {
  versao: string;
  aceito: boolean;
  aceitoEm: string | null;
}

/** Só o usuário do cliente (CLIENT), com a chave ligada e sem aceite da versão vigente. */
export function precisaAceitar(p: { role: string; status: TermsStatus | null | undefined; ligada: boolean }): boolean {
  return p.ligada && p.role === 'CLIENT' && p.status?.aceito === false;
}
