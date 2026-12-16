/**
 * IG.6/c: ice breakers (perguntas iniciais do Direct) pela Messenger Profile API. Parte pura:
 * chave, validação e corpo do pedido. Sem banco, sem env.ts, sem rede.
 * As perguntas vêm da configuração do cliente; o payload é fixo do sistema (ICE_BREAKER_1..4).
 */

/** "1" liga a rota PUT .../ice-breakers; desligada responde 404, como antes. */
export const iceBreakersLigados = (): boolean => process.env.IG_ICE_BREAKERS_ENABLED === "1";

/** A Meta aceita até 4 perguntas. */
export const ICE_BREAKERS_MAX = 4;
/** DECISAO PROVISÓRIA (IG.6/c): tamanho máximo da pergunta, até confirmar o limite da Meta na conta da agência. */
export const PERGUNTA_MAX_CHARS = 80;

export const ERRO_ICE_BREAKERS = {
  quantidade: "Envie de 1 a 4 perguntas.",
  texto: `Cada pergunta precisa de texto, com até ${PERGUNTA_MAX_CHARS} caracteres.`,
  repetida: "Há perguntas repetidas.",
} as const;

export type ValidacaoIceBreakers = { ok: true; perguntas: string[] } | { ok: false; erro: string };

export function validarIceBreakers(entrada: unknown): ValidacaoIceBreakers {
  if (!Array.isArray(entrada) || entrada.length < 1 || entrada.length > ICE_BREAKERS_MAX) {
    return { ok: false, erro: ERRO_ICE_BREAKERS.quantidade };
  }
  const perguntas: string[] = [];
  for (const p of entrada) {
    if (typeof p !== "string") return { ok: false, erro: ERRO_ICE_BREAKERS.texto };
    const t = p.trim();
    if (!t || Array.from(t).length > PERGUNTA_MAX_CHARS) return { ok: false, erro: ERRO_ICE_BREAKERS.texto };
    perguntas.push(t);
  }
  if (new Set(perguntas.map((p) => p.toLocaleLowerCase("pt-BR"))).size !== perguntas.length) {
    return { ok: false, erro: ERRO_ICE_BREAKERS.repetida };
  }
  return { ok: true, perguntas };
}

/** Caminho relativo à versão da Graph (o cliente da Graph põe a versão de config/metaGraph.ts). */
export function caminhoIceBreakers(pageId: string): string {
  return `${pageId}/messenger_profile?platform=instagram`;
}

export function corpoIceBreakers(perguntas: string[]): {
  platform: "instagram";
  ice_breakers: Array<{ call_to_actions: Array<{ question: string; payload: string }>; locale: "default" }>;
} {
  return {
    platform: "instagram",
    ice_breakers: [
      {
        call_to_actions: perguntas.map((question, i) => ({ question, payload: `ICE_BREAKER_${i + 1}` })),
        locale: "default",
      },
    ],
  };
}

export type ResultadoIceBreakers =
  | { ok: true; perguntas: number }
  | { ok: false; status: number; erro: string; code: string };

/** Textos de erro da operação (sem ecoar a mensagem da Meta). */
export const FALHA_ICE_BREAKERS = {
  conta: { status: 404, erro: "Conta do Instagram não encontrada", code: "IG_ACCOUNT_NOT_FOUND" },
  desconectada: { status: 409, erro: "Conta do Instagram desconectada ou sem Página vinculada", code: "IG_ACCOUNT_UNAVAILABLE" },
  token: { status: 409, erro: "Token da Meta inválido; reconecte o Instagram", code: "IG_TOKEN_INVALID" },
  permissao: { status: 409, erro: "Falta permissão na Meta para configurar as perguntas", code: "IG_PERMISSION" },
  espera: { status: 429, erro: "Limite de uso da Meta; tente de novo em alguns minutos", code: "IG_RATE_LIMIT" },
  ambiguo: { status: 502, erro: "Não deu para confirmar com a Meta; confira no Instagram e tente de novo", code: "IG_AMBIGUOUS" },
  outro: { status: 502, erro: "A Meta recusou as perguntas", code: "IG_REJECTED" },
} as const;
