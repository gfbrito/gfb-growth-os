/**
 * Mapa de erros versionado da WhatsApp Cloud API da Meta (V3.11c / 1B.1c).
 * - Referência oficial: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/
 * - Regra do plano (1B.1c): código desconhecido reprova em vez de cair em "tentar de novo"
 *   (`reenviar: false`, `conhecido: false`; `assertKnownMetaError` lança `UnknownMetaErrorCodeError`).
 * - Erro 131048 (limite por spam): pausa o número (`pausarConta: true`) e abre tarefa (`abrirTarefa: true`).
 * - Todos os `motivo` são textos em português simples para exibição na tela, sem travessão e sem emoji.
 */

import { DEFAULT_META_GRAPH_API_VERSION } from "../../config/metaGraph.js";

export const META_ERROR_MAP_VERSION = "2026-12-15";

export const META_ERROR_MAP_SOURCE = {
  version: META_ERROR_MAP_VERSION,
  graphApiVersion: DEFAULT_META_GRAPH_API_VERSION,
  sourceUrl: "https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/",
  readDate: "2026-12-15",
} as const;

export type MetaErrorTipo = "temporario" | "permanente" | "conta" | "cobranca";

export interface MetaErrorEntry {
  readonly code: number;
  readonly tipo: MetaErrorTipo;
  readonly reenviar: boolean;
  readonly pausarConta: boolean;
  readonly abrirTarefa: boolean;
  readonly motivo: string;
}

export interface MetaErrorClassification extends MetaErrorEntry {
  readonly conhecido: boolean;
}

export const UNKNOWN_META_ERROR_MOTIVO =
  "Erro não reconhecido do WhatsApp oficial. A mensagem não foi reenviada automaticamente.";

export class UnknownMetaErrorCodeError extends Error {
  constructor(readonly code: number | null) {
    super(`Código de erro da Meta fora do mapa versionado (${META_ERROR_MAP_VERSION}): ${code ?? "ausente"}`);
    this.name = "UnknownMetaErrorCodeError";
  }
}

const ENTRIES: readonly MetaErrorEntry[] = [
  // Temporários (pode tentar de novo com espera)
  {
    code: 2,
    tipo: "temporario",
    reenviar: true,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Serviço do WhatsApp oficial instável no momento. O sistema tentará enviar de novo.",
  },
  {
    code: 4,
    tipo: "temporario",
    reenviar: true,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Muitas requisições no aplicativo oficial da Meta. O sistema tentará enviar de novo.",
  },
  {
    code: 80007,
    tipo: "temporario",
    reenviar: true,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Limite temporário de envios da conta oficial atingido. O sistema tentará enviar de novo.",
  },
  {
    code: 130429,
    tipo: "temporario",
    reenviar: true,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Limite momentâneo de envios por segundo atingido. O sistema tentará enviar de novo.",
  },
  {
    code: 131000,
    tipo: "temporario",
    reenviar: true,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Falha interna temporária do WhatsApp oficial. O sistema tentará enviar de novo.",
  },
  {
    code: 131016,
    tipo: "temporario",
    reenviar: true,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Serviço do WhatsApp oficial temporariamente fora do ar. O sistema tentará enviar de novo.",
  },
  {
    code: 131056,
    tipo: "temporario",
    reenviar: true,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Muitas mensagens em sequência para o mesmo contato. O sistema aguardará para tentar de novo.",
  },

  // Conta / autenticação / bloqueio / spam
  {
    code: 10,
    tipo: "conta",
    reenviar: false,
    pausarConta: true,
    abrirTarefa: true,
    motivo: "O aplicativo oficial está sem permissão para enviar por este número. Revise a conexão da conta.",
  },
  {
    code: 190,
    tipo: "conta",
    reenviar: false,
    pausarConta: true,
    abrirTarefa: true,
    motivo: "A conexão com o WhatsApp oficial expirou ou foi revogada. Reconecte a conta para voltar a enviar.",
  },
  {
    code: 200,
    tipo: "conta",
    reenviar: false,
    pausarConta: true,
    abrirTarefa: true,
    motivo: "Falta permissão na conta do WhatsApp oficial para concluir o envio. Revise as permissões da conta.",
  },
  {
    code: 368,
    tipo: "conta",
    reenviar: false,
    pausarConta: true,
    abrirTarefa: true,
    motivo: "Número temporariamente bloqueado pela Meta por regra de uso. Envios pausados até a conta ser revisada.",
  },
  {
    code: 131031,
    tipo: "conta",
    reenviar: false,
    pausarConta: true,
    abrirTarefa: true,
    motivo: "Conta do WhatsApp oficial bloqueada pela Meta. Envios pausados até regularizar a conta.",
  },
  {
    code: 131048,
    tipo: "conta",
    reenviar: false,
    pausarConta: true,
    abrirTarefa: true,
    motivo: "Limite de proteção contra spam atingido neste número. Envios pausados e equipe avisada para revisar a conta.",
  },
  {
    code: 132015,
    tipo: "conta",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: true,
    motivo: "Este modelo foi pausado pela Meta por baixa qualidade. Revise o texto antes de usar novamente.",
  },
  {
    code: 132016,
    tipo: "conta",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: true,
    motivo: "Este modelo foi desativado pela Meta por baixa qualidade. Crie um modelo novo.",
  },
  {
    code: 133010,
    tipo: "conta",
    reenviar: false,
    pausarConta: true,
    abrirTarefa: true,
    motivo: "Este número não está registrado na conta oficial do WhatsApp. Revise o cadastro na Meta.",
  },

  // Cobrança
  {
    code: 131042,
    tipo: "cobranca",
    reenviar: false,
    pausarConta: true,
    abrirTarefa: true,
    motivo: "Problema no pagamento da conta oficial na Meta. Regularize a forma de pagamento para voltar a enviar.",
  },

  // Permanentes (destinatário, janela, mídia ou modelo)
  {
    code: 100,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: true,
    motivo: "Os dados do envio foram recusados pelo WhatsApp oficial. Revise o modelo e o destinatário.",
  },
  {
    code: 470,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Passaram mais de 24 horas desde a última resposta do contato. Use um modelo aprovado para retomar a conversa.",
  },
  {
    code: 131021,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Não é possível enviar mensagem para o próprio número remetente.",
  },
  {
    code: 131026,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Não foi possível entregar ao contato. O número pode estar sem WhatsApp, desatualizado ou indisponível.",
  },
  {
    code: 131047,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Passaram mais de 24 horas desde a última resposta do contato. Envie um modelo aprovado pela Meta.",
  },
  {
    code: 131049,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "A Meta segurou esta mensagem para evitar excesso de envios ao mesmo contato. Não será reenviada automaticamente.",
  },
  {
    code: 131051,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Tipo de mensagem não aceito pelo WhatsApp oficial.",
  },
  {
    code: 131052,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Não foi possível baixar o arquivo de mídia enviado.",
  },
  {
    code: 131053,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: false,
    motivo: "Não foi possível enviar o arquivo de mídia. Confira o formato e o tamanho do arquivo.",
  },
  {
    code: 132000,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: true,
    motivo: "Quantidade de campos preenchidos não bate com o modelo aprovado. Revise o modelo antes de enviar.",
  },
  {
    code: 132001,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: true,
    motivo: "Modelo não encontrado neste idioma ou ainda não aprovado pela Meta.",
  },
  {
    code: 132005,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: true,
    motivo: "O texto final do modelo ficou longo demais para o WhatsApp oficial.",
  },
  {
    code: 132012,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: true,
    motivo: "Formato de um campo do modelo foi recusado pelo WhatsApp oficial.",
  },
];

const MAP = new Map<number, MetaErrorEntry>(ENTRIES.map((e) => [e.code, Object.freeze({ ...e })]));

/** Lista somente leitura de todas as entradas versionadas, ordenadas por código. */
export const META_ERROR_LIST: readonly MetaErrorEntry[] = Object.freeze(
  [...ENTRIES].sort((a, b) => a.code - b.code).map((e) => Object.freeze({ ...e })),
);

/** Mapa imutável indexado pelo código numérico da Meta. */
export const META_ERRORS: Readonly<Record<number, MetaErrorEntry>> = Object.freeze(
  Object.fromEntries(META_ERROR_LIST.map((e) => [e.code, e])),
);

/** Busca direta no mapa versionado. Devolve `null` quando o código não é conhecido. */
export function lookupMetaError(code: number | null | undefined): MetaErrorEntry | null {
  if (typeof code !== "number" || !Number.isInteger(code)) return null;
  return MAP.get(code) ?? null;
}

/**
 * Classifica um código de erro da Meta.
 * Código desconhecido reprova (`conhecido: false`, `reenviar: false`, `tipo: "permanente"`):
 * nunca cai em nova tentativa automática.
 */
export function classifyMetaError(code: number | null | undefined): MetaErrorClassification {
  const found = lookupMetaError(code);
  if (found) return { ...found, conhecido: true };
  return {
    code: typeof code === "number" && Number.isInteger(code) ? code : -1,
    tipo: "permanente",
    reenviar: false,
    pausarConta: false,
    abrirTarefa: true,
    motivo: UNKNOWN_META_ERROR_MOTIVO,
    conhecido: false,
  };
}

/** Exige que o código esteja no mapa versionado; reprova lançando `UnknownMetaErrorCodeError` se desconhecido. */
export function assertKnownMetaError(code: number | null | undefined): MetaErrorEntry {
  const found = lookupMetaError(code);
  if (!found) {
    throw new UnknownMetaErrorCodeError(typeof code === "number" && Number.isInteger(code) ? code : null);
  }
  return found;
}
