/**
 * 6.6/1: base de conhecimento por cliente (knowledge_items), parte pura: tipos, limites, chaves, ordem e validação.
 * Banco e rotas em knowledge.store.ts e routes/aiKnowledge.routes.ts; a montagem da seção da base no contexto da IA
 * fica no montador da 6.4 (context.ts, `montarBase`), que importa daqui.
 *
 * - AI_KNOWLEDGE_ENABLED=1: rotas da agência para ler e escrever a base (D36: quem escreve é a agência).
 * - AI_KNOWLEDGE_CONTEXT_ENABLED=1: o montador lê a base (só itens ativos do cliente) e a qualificação (6.5) a envia.
 * Ambas desligadas por padrão. A base é dado do cliente, não de titular; mesmo assim passa pela máscara da 6.4 antes
 * de ir à IA (telefone, e-mail e CPF escritos viram marcas).
 *
 * Ordem determinística (montador e lista): tipo na ordem de KNOWLEDGE_KINDS, depois created_at e id (ordem de bytes).
 * "O que nunca prometer" e "tom" vêm primeiro: são os últimos a sair quando o teto corta.
 */

/** Tipos do item, na ordem do montador. Igual ao CHECK knowledge_items_kind_chk (ver docs/SQL_MANUAL.md). */
export const KNOWLEDGE_KINDS = ["NUNCA_PROMETER", "TOM", "SERVICOS", "PRECOS", "HORARIOS", "OUTROS"] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];
/** Rótulo que vai no texto enviado à IA. */
export const KNOWLEDGE_KIND_LABELS: Record<KnowledgeKind, string> = {
  NUNCA_PROMETER: "o que nunca prometer",
  TOM: "tom de voz",
  SERVICOS: "serviços",
  PRECOS: "preços",
  HORARIOS: "horários",
  OUTROS: "outros",
};

/** Iguais aos CHECKs da 6.6-e (char_length do PostgreSQL = code points). */
export const TITLE_MAX = 200;
export const CONTENT_MAX = 50_000;
/** Itens por cliente (ativos e inativos). "Texto curto" (plano 6.6); limita também a leitura do montador. */
export const MAX_ITENS_POR_CLIENTE = 100;

/** Teto da seção da base no contexto, em caracteres (code points), por chamada. */
export const DEFAULT_KNOWLEDGE_MAX_CHARS = 4000;
export const MIN_KNOWLEDGE_MAX_CHARS = 500;
export const MAX_KNOWLEDGE_MAX_CHARS = 20_000;
/** O primeiro item que não cabe inteiro só entra cortado se sobrar pelo menos isto; senão sai. */
export const MIN_PARCIAL = 200;

export function knowledgeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AI_KNOWLEDGE_ENABLED === "1";
}

export function knowledgeContextEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AI_KNOWLEDGE_CONTEXT_ENABLED === "1";
}

/** AI_KNOWLEDGE_MAX_CHARS; fora da faixa (ou inválido) vale o padrão. */
export function readKnowledgeMaxChars(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.AI_KNOWLEDGE_MAX_CHARS;
  if (v === undefined || v.trim() === "") return DEFAULT_KNOWLEDGE_MAX_CHARS;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= MIN_KNOWLEDGE_MAX_CHARS && n <= MAX_KNOWLEDGE_MAX_CHARS ? n : DEFAULT_KNOWLEDGE_MAX_CHARS;
}

export function isKnowledgeKind(v: unknown): v is KnowledgeKind {
  return typeof v === "string" && (KNOWLEDGE_KINDS as readonly string[]).includes(v);
}

/** Item como o montador recebe (só ativos do cliente; a leitura filtra). */
export type KnowledgeForContext = { id: string; version: number; kind: string; title: string; content: string; createdAt: Date };

const kindRank = (k: string) => {
  const i = (KNOWLEDGE_KINDS as readonly string[]).indexOf(k);
  return i < 0 ? KNOWLEDGE_KINDS.length : i;
};

/** Ordem do montador: tipo (KNOWLEDGE_KINDS), created_at, id em ordem de bytes (= ORDER BY id COLLATE "C"). */
export function compareKnowledge(a: Pick<KnowledgeForContext, "kind" | "createdAt" | "id">, b: Pick<KnowledgeForContext, "kind" | "createdAt" | "id">): number {
  const k = kindRank(a.kind) - kindRank(b.kind);
  if (k) return k;
  const t = a.createdAt.getTime() - b.createdAt.getTime();
  if (t) return t;
  return Buffer.compare(Buffer.from(a.id, "utf8"), Buffer.from(b.id, "utf8"));
}

const cps = (s: string) => Array.from(s).length;

/** Texto do item: \r\n vira \n, tabulação vira espaço, espaços no fim das linhas e nas pontas saem. */
export function normalizarConteudo(s: string): string {
  return s.replace(/\r\n?/g, "\n").replace(/\t/g, " ").split("\n").map((l) => l.replace(/\s+$/u, "")).join("\n").trim();
}
const normalizarTitulo = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();

export type ItemEntrada = { title?: unknown; content?: unknown; kind?: unknown; isActive?: unknown };
export type ItemValido = { title?: string; content?: string; kind?: KnowledgeKind; isActive?: boolean };
export type Validacao = { ok: true; valor: ItemValido } | { ok: false; code: string; error: string };

/**
 * Valida o corpo de criação (`parcial` false: título e conteúdo obrigatórios) ou de edição (`parcial` true: pelo
 * menos um campo). Não corta nada em silêncio: acima do limite recusa.
 */
export function validarItem(o: ItemEntrada, parcial: boolean): Validacao {
  const v: ItemValido = {};
  if (o.title !== undefined || !parcial) {
    if (typeof o.title !== "string") return { ok: false, code: "INVALID_TITLE", error: "Escreva o título." };
    const t = normalizarTitulo(o.title);
    if (!t) return { ok: false, code: "INVALID_TITLE", error: "Escreva o título." };
    if (cps(t) > TITLE_MAX) return { ok: false, code: "INVALID_TITLE", error: `O título passa de ${TITLE_MAX} caracteres.` };
    v.title = t;
  }
  if (o.content !== undefined || !parcial) {
    if (typeof o.content !== "string") return { ok: false, code: "INVALID_CONTENT", error: "Escreva o conteúdo." };
    const c = normalizarConteudo(o.content);
    if (!c) return { ok: false, code: "INVALID_CONTENT", error: "Escreva o conteúdo." };
    if (cps(c) > CONTENT_MAX) return { ok: false, code: "INVALID_CONTENT", error: `O conteúdo passa de ${CONTENT_MAX} caracteres.` };
    v.content = c;
  }
  if (o.kind !== undefined) {
    if (!isKnowledgeKind(o.kind)) return { ok: false, code: "INVALID_KIND", error: "Tipo inválido." };
    v.kind = o.kind;
  }
  if (o.isActive !== undefined) {
    if (typeof o.isActive !== "boolean") return { ok: false, code: "INVALID_ACTIVE", error: "Ativo precisa ser verdadeiro ou falso." };
    v.isActive = o.isActive;
  }
  if (parcial && Object.keys(v).length === 0) return { ok: false, code: "EMPTY", error: "Nada para mudar." };
  return { ok: true, valor: v };
}
