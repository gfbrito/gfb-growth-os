/**
 * 2.1c (absorve a 2.4): regras puras de situação, notas internas e marcos de resposta da conversa.
 * Sem banco e sem config/env: o teste unitário carrega este arquivo direto (npm test roda sem variáveis).
 */

/** Chave única da 2.1c. Desligada: rotas 404, nenhum marco gravado, nenhuma situação mudada. */
export const conversationSituationEnabled = () => process.env.CONVERSATION_SITUATION_ENABLED === "1";

export const SITUACOES = ["OPEN", "PENDING", "RESOLVED"] as const;
export type Situacao = (typeof SITUACOES)[number];

/** Rótulos para a tela (Fase 3); a API devolve o código. */
export const ROTULO_SITUACAO: Record<Situacao, string> = {
  OPEN: "Aberta",
  PENDING: "Aguardando",
  RESOLVED: "Resolvida",
};

export const NOTA_MAX = 2000;
export const NOTAS_POR_PAGINA = 200;
export const DIAS_PADRAO = 30;
export const DIAS_MAX = 90;

export const TEXTO_21C = {
  situacaoInvalida: "Situação inválida. Use Aberta, Aguardando ou Resolvida.",
  situacaoProibida: "Esta conversa está com outra pessoa. Só quem está com a conversa ou um administrador pode mudar a situação.",
  notaInvalida: `Escreva a nota (até ${NOTA_MAX} caracteres).`,
  diasInvalido: `Período inválido: informe de 1 a ${DIAS_MAX} dias.`,
} as const;

export function lerSituacao(body: unknown): Situacao | null {
  if (!body || typeof body !== "object") return null;
  const s = (body as Record<string, unknown>).situation;
  return typeof s === "string" && (SITUACOES as readonly string[]).includes(s) ? (s as Situacao) : null;
}

/** Texto da nota: aparado, 1 a NOTA_MAX caracteres. */
export function lerNota(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const t = (body as Record<string, unknown>).text;
  if (typeof t !== "string") return null;
  const texto = t.trim();
  return texto.length >= 1 && texto.length <= NOTA_MAX ? texto : null;
}

/**
 * DECISAO PROVISÓRIA: com o responsável ligado (CONVERSATION_ASSIGN_ENABLED) e a conversa com outra pessoa,
 * só o responsável ou OWNER/ADMIN muda a situação. Conversa livre (ou responsável desligado): quem vê a conversa.
 */
export function podeMudarSituacao(me: string, admin: boolean, responsavel: string | null, responsavelLigado: boolean): boolean {
  if (!responsavelLigado || responsavel === null || responsavel === me) return true;
  return admin;
}

/**
 * D18 PROVISÓRIA: só mensagem com origem conhecida e real serve de base para o tempo de resposta.
 * Entrada: só a recebida pelo ciclo de entrada (INBOUND). HISTORY, nula ou qualquer outra: não conta.
 */
export function contaComoEntrada(origin: string | null | undefined): boolean {
  return origin === "INBOUND";
}

/**
 * Resposta humana: envio pelo painel (PANEL) ou pelo celular do número (PHONE, eco fromMe).
 * Automação, IA, HISTORY e origem desconhecida não contam (DECISAO PROVISÓRIA).
 */
export function contaComoResposta(origin: string | null | undefined): boolean {
  return origin === "PANEL" || origin === "PHONE";
}

/**
 * Mensagem que entrou reabre a conversa sem situação ou resolvida; "Aguardando" fica (DECISAO PROVISÓRIA).
 */
export function situacaoAoReceber(atual: string | null): string | null {
  return atual === null || atual === "RESOLVED" ? "OPEN" : atual;
}

/** ?dias= da métrica: vazio = 30; inteiro de 1 a 90; senão null (400). */
export function lerDias(raw: unknown): number | null {
  if (raw === undefined || raw === "") return DIAS_PADRAO;
  if (typeof raw !== "string" || !/^\d{1,3}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= DIAS_MAX ? n : null;
}
