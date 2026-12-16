/** Regras puras do botão "Encerrar cliente" (a rota é POST /api/clients/:id/encerrar, só OWNER). */

export const MOTIVO_MIN = 5;
export const MOTIVO_MAX = 300;
export const PRAZO_APAGAR_DIAS = 30;

/** VITE_CLIENT_CLOSE_ENABLED: só "1" mostra o botão. */
export function encerrarLigado(env: string | undefined | null = import.meta.env?.VITE_CLIENT_CLOSE_ENABLED): boolean {
  return env === '1';
}

/** Só o OWNER, com a chave ligada e o cliente já salvo. */
export function botaoVisivel(papel: string | undefined | null, ligado: boolean, clienteSalvo: boolean): boolean {
  return papel === 'OWNER' && ligado && clienteSalvo;
}

/** Nome igual ao do cadastro (sem aparar, como o servidor) e motivo de 5 a 300 letras. */
export function podeConfirmar(nomeDigitado: string, nome: string, motivo: string): boolean {
  if (!nome || nomeDigitado !== nome) return false;
  const n = motivo.trim().length;
  return n >= MOTIVO_MIN && n <= MOTIVO_MAX;
}

/** Texto do erro mostrado dentro da janela. */
export function mensagemDoErro(status: number, code?: string | null): string {
  if (status === 400 && code === 'NOME') return 'Digite o nome do cliente exatamente como está no cadastro.';
  if (status === 400 && code === 'MOTIVO') return `Escreva o motivo do encerramento (de ${MOTIVO_MIN} a ${MOTIVO_MAX} letras).`;
  if (status === 403) return 'Só o dono da agência encerra um cliente.';
  if (status === 404) return 'Cliente não encontrado.';
  if (status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  return 'Não foi possível encerrar o cliente. Tente de novo.';
}
