// Funções puras da tela "Definir senha" (sem React, para o node --test rodar direto).

export const SENHA_MIN = 10;
export const SENHA_MAX = 128;

export const MSG_LINK_VENCIDO =
  'Este link venceu ou já foi usado. Peça um link novo a quem cuida da sua conta na agência.';

/** Lê `#t=<token>`. Só aceita os caracteres de um JWT; qualquer outra coisa vira null. */
export function tokenDoEndereco(hash: string): string | null {
  const m = /^#t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(hash);
  if (!m || m[1].length > 2000) return null;
  return m[1];
}

/** Devolve o erro em texto ou null quando a senha serve. */
export function validarSenha(senha: string, repetir: string): string | null {
  if (senha.length < SENHA_MIN) return `A senha precisa ter pelo menos ${SENHA_MIN} caracteres.`;
  if (senha.length > SENHA_MAX) return `A senha pode ter no máximo ${SENHA_MAX} caracteres.`;
  if (senha !== repetir) return 'As duas senhas precisam ser iguais.';
  return null;
}

/** Traduz a resposta do servidor. status 0 = sem rede. */
export function mensagemDoErro(status: number, code?: string): string {
  if (status === 410 || code === 'LINK_INVALID') return MSG_LINK_VENCIDO;
  if (status === 429) return 'Muitas tentativas. Espere alguns minutos e tente de novo.';
  if (status === 0) return 'Sem conexão com o servidor. Confira sua internet e tente de novo.';
  return 'Não foi possível salvar. Tente de novo em alguns minutos.';
}
