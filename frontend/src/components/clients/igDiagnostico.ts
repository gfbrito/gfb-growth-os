/** Regras puras da tela de diagnóstico da conexão Instagram (IG.1b, só agência; GET /api/clients/:id/instagram-diagnostic). */

/** VITE_IG_CONNECTION_DIAGNOSTIC_ENABLED: só "1" mostra a tela. */
export function igDiagnosticoLigado(env: string | undefined | null = import.meta.env?.VITE_IG_CONNECTION_DIAGNOSTIC_ENABLED): boolean {
  return env === '1';
}

/** Só com a chave ligada e o cliente já salvo (a rota recusa quem não é da agência). */
export function diagnosticoVisivel(ligado: boolean, clienteSalvo: boolean): boolean {
  return ligado && clienteSalvo;
}

export type StatusPre = 'ok' | 'atencao' | 'falta';

export const ROTULO_PRE: Record<StatusPre, string> = {
  ok: 'Pronto',
  atencao: 'Conferir',
  falta: 'Falta',
};

export const ROTULO_ESTADO: Record<string, string> = {
  pronto: 'Conexão pronta',
  acao_necessaria: 'Precisa de ação da agência',
  aguardando_verificacao: 'Aguardando verificação',
  nao_conectado: 'Instagram ainda não conectado',
};

export const ROTULO_ETAPA: Record<string, string> = {
  concluida: 'Concluída',
  parada: 'Parada aqui',
  erro: 'Com erro',
  pendente: 'Pendente',
};

/** Texto da métrica de dias da conexão até a primeira automação publicada. */
export function textoDias(m: { diasAtePrimeiraAutomacao: number | null; diasDesdeConexao: number | null }): string {
  const d = m.diasAtePrimeiraAutomacao;
  if (d !== null) return d === 0 ? 'Primeira automação publicada no mesmo dia da conexão.' : `Primeira automação publicada ${d} ${d === 1 ? 'dia' : 'dias'} depois da conexão.`;
  const c = m.diasDesdeConexao;
  if (c === null) return 'Ainda não há conexão para medir.';
  return `Conectado há ${c} ${c === 1 ? 'dia' : 'dias'}, sem automação publicada ainda.`;
}

/** Texto do erro mostrado no lugar do diagnóstico. */
export function mensagemDoErro(status: number): string {
  if (status === 403) return 'Só a agência vê o diagnóstico da conexão.';
  if (status === 404) return 'Diagnóstico indisponível para este cliente.';
  if (status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  return 'Não foi possível carregar o diagnóstico. Tente de novo.';
}
