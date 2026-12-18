/** 3.8/1: lógica pura do "?" por papel (testada em node). Os textos ficam em ajudaTextos.ts. */
import { ROTULO_BLOCO, TELAS_POR_PAPEL, TEXTOS, type Papel, type TelaAjuda } from './ajudaTextos.ts';

export type { Papel, TelaAjuda } from './ajudaTextos.ts';

/** VITE_HELP_BY_ROLE_ENABLED: só "1" mostra o "?" nas telas. */
export function ajudaLigada(env: string | undefined | null = import.meta.env?.VITE_HELP_BY_ROLE_ENABLED): boolean {
  return env === '1';
}

/** SUPER_ADMIN lê como OWNER. Papel desconhecido ou vazio devolve null (sem ajuda, nunca texto de outro papel). */
export function normalizarPapel(role: string | null | undefined): Papel | null {
  if (role === 'SUPER_ADMIN') return 'OWNER';
  if (role === 'OWNER' || role === 'ADMIN' || role === 'GESTOR' || role === 'CLIENT' || role === 'COLLABORATOR') return role;
  return null;
}

export interface AjudaMontada {
  titulo: string;
  blocos: { chave: 'oQueE' | 'seNaoFunciona' | 'noSeuPapel'; rotulo: string; texto: string }[];
}

/** Ajuda da tela para o papel, ou null quando o papel não é conhecido ou não pode abrir a tela. */
export function montarAjuda(tela: TelaAjuda, role: string | null | undefined): AjudaMontada | null {
  const papel = normalizarPapel(role);
  if (!papel || !TELAS_POR_PAPEL[papel].includes(tela)) return null;
  const t = TEXTOS[tela];
  return {
    titulo: t.titulo,
    blocos: [
      { chave: 'oQueE', rotulo: ROTULO_BLOCO.oQueE, texto: t.oQueE },
      { chave: 'seNaoFunciona', rotulo: ROTULO_BLOCO.seNaoFunciona, texto: t.seNaoFuncionaPorPapel[papel] ?? t.seNaoFunciona },
      { chave: 'noSeuPapel', rotulo: ROTULO_BLOCO.noSeuPapel, texto: t.noSeuPapel[papel] },
    ],
  };
}
