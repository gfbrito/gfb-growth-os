/**
 * 1C.3: porta da troca do código da Meta (Embedded Signup). A troca real ainda não existe: vem na 1C.1, que só troca o
 * adaptador (usarPortaMeta). Até lá, o adaptador padrão recusa tudo (META_NAO_CONFIGURADA) e os testes usam o falso.
 *
 * Contrato: a troca devolve o token de acesso e o resultado do debug_token desse token (app, validade e granular_scopes).
 * O token nunca sai desta camada para log, resposta ou banco nesta tarefa; quem grava é a 1C.1, cifrado em
 * whatsapp_cloud_accounts.access_token (enc:v3).
 *
 * Para o adaptador real (1C.1): o debug_token é chamado com o token do app (app_id|app_secret), nunca com o token do
 * cliente; conferir também o `type` do token e o business. granular_scopes sem target_ids hoje recusa (lado seguro):
 * confirmar com o Embedded Signup real se a Meta devolve target_ids para as duas permissões.
 */

/** Um item de granular_scopes do debug_token: permissão e as contas (WABA) a que ela vale. */
export interface EscopoGranular {
  scope: string;
  targetIds: string[];
}

export interface TrocaMeta {
  /** Token de acesso do usuário do sistema do cliente. Segredo: nunca registrar. */
  accessToken: string;
  /** Resultado do debug_token do token acima. */
  debug: {
    appId: string;
    isValid: boolean;
    granularScopes: EscopoGranular[];
  };
}

export interface PortaMetaConexao {
  /** App da Meta esperado no debug_token (o app da agência como Tech Provider). */
  readonly appId: string;
  /** Troca o código de uma vez da Meta pelo token e devolve o debug_token. Erro = recusa. */
  trocarCodigo(codigoMeta: string): Promise<TrocaMeta>;
  /** Números (phone_number_id) da WABA, lidos com o token do cliente. */
  numerosDaWaba(accessToken: string, wabaId: string): Promise<string[]>;
}

export class MetaNaoConfigurada extends Error {
  constructor() {
    super("Troca do código da Meta ainda não configurada (1C.1)");
    this.name = "MetaNaoConfigurada";
  }
}

/** Padrão até a 1C.1: nenhuma chamada à Meta sai; a conclusão responde 503. */
export const portaNaoConfigurada: PortaMetaConexao = {
  appId: "",
  async trocarCodigo() {
    throw new MetaNaoConfigurada();
  },
  async numerosDaWaba() {
    throw new MetaNaoConfigurada();
  },
};

/** Adaptador falso para testes: um mapa de código da Meta para o resultado, e os números por WABA. */
export function portaFalsa(opts: {
  appId?: string;
  trocas: Record<string, TrocaMeta>;
  numeros: Record<string, string[]>;
}): PortaMetaConexao & { chamadas: string[] } {
  const chamadas: string[] = [];
  return {
    appId: opts.appId ?? "app-teste",
    chamadas,
    async trocarCodigo(codigoMeta) {
      chamadas.push(`trocar:${codigoMeta}`);
      const t = opts.trocas[codigoMeta];
      if (!t) throw new Error("código da Meta recusado");
      return t;
    },
    async numerosDaWaba(accessToken, wabaId) {
      chamadas.push(`numeros:${wabaId}`);
      const lista = opts.numeros[`${accessToken}|${wabaId}`] ?? opts.numeros[wabaId];
      if (!lista) throw new Error("WABA fora do token");
      return lista;
    },
  };
}

let atual: PortaMetaConexao = portaNaoConfigurada;

export function portaMeta(): PortaMetaConexao {
  return atual;
}

/** Troca o adaptador (a 1C.1 chama com o real no boot; os testes, com o falso). Devolve o anterior. */
export function usarPortaMeta(p: PortaMetaConexao): PortaMetaConexao {
  const antes = atual;
  atual = p;
  return antes;
}
