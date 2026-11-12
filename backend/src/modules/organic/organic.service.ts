import type { CommentCategory, ComentarioSinais, OrganicPreferences, OrganicThemeConfig } from "./organic.types.js";

// ==========================================
// Preferências padrão (sem temas: temas são por cliente)
// ==========================================
export const DEFAULT_PREFERENCES: OrganicPreferences = {
  temas: [],
  termosLead: [
    "quanto custa", "valor", "preco", "orcamento", "contato", "whatsapp", "zap", "telefone",
    "como faco", "quero saber", "tenho interesse", "me chama", "chama no direct", "direct",
    "atendem", "consulta", "entrega", "frete", "comprar", "pedido", "link", "parcela",
    "me ajuda", "preciso de ajuda", "informacao", "info", "tamanho", "disponivel",
    "aro", "gravacao", "gravar", "banho", "banhado", "925", "prata 925", "ouro 18k", "garantia",
    "pix", "cartao", "12x", "vlr", "qto", "onde compro", "loja fisica", "tem em", "disponivel em", "personaliz",
  ],
  termosCritica: [
    "golpe", "mentira", "pessimo", "horrivel", "nao funciona", "enganacao", "absurdo", "ruim", "fake", "picareta",
    "demora", "atraso", "defeito",
    "nao respondem", "nao responde", "sem resposta", "estornar", "reembolso", "quebrou", "escureceu",
  ],
  termosPergunta: [
    "?", "qual", "quais", "quando", "onde", "quanto", "pode", "posso", "sera que", "alguem sabe", "tem como", "enviam",
  ],
  termosElogio: [
    "parabens", "otimo", "excelente", "top", "show", "maravilh", "obrigad", "gratidao", "incrivel", "muito bom",
    "sensacional", "lindo", "linda", "perfeito", "perfeita", "amei", "apaixonada", "👏", "🙌", "❤", "🔥", "💪", "😍", "✨",
  ],
  metasSemanais: { feed: 2, reels: 3, carousel: 1, storiesPorDia: 3 },
  alcanceMinimoRanking: 100,
  referencias: [],
};

const LEGACY_DEFAULT_THEMES = ["Joias & Coleções", "Bastidores & Criação", "Dicas de Estilo & Cuidados", "Depoimentos & Clientes"];

function uniao(base: string[], extra: unknown): string[] {
  const out = [...base];
  if (Array.isArray(extra)) {
    for (const t of extra) if (typeof t === "string" && t.trim() && !out.includes(t)) out.push(t);
  }
  return out;
}

function numOr(v: unknown, d: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d;
}

/** Marcador gravado pelo PUT /preferencias/temas: temas salvos explicitamente nunca são descartados. */
export const TEMAS_SALVOS_EM = "temasSalvosEm";

function sanitizeTemas(raw: unknown, salvosExplicitamente: boolean): OrganicThemeConfig[] {
  if (!Array.isArray(raw)) return [];
  const temas = raw
    .filter((t): t is OrganicThemeConfig => !!t && typeof t.nome === "string" && Array.isArray(t.palavras))
    .map((t) => ({ nome: t.nome, palavras: t.palavras.filter((p): p is string => typeof p === "string") }));
  if (salvosExplicitamente) return temas;
  const nomes = temas.map((t) => t.nome).sort();
  const legacy = [...LEGACY_DEFAULT_THEMES].sort();
  if (nomes.length === legacy.length && nomes.every((n, i) => n === legacy[i])) return [];
  return temas;
}

export function resolvePreferences(stored: Partial<OrganicPreferences> | null | undefined): OrganicPreferences {
  const s = stored ?? {};
  const d = DEFAULT_PREFERENCES;
  const metas = (s.metasSemanais ?? {}) as Partial<OrganicPreferences["metasSemanais"]>;
  return {
    temas: sanitizeTemas(s.temas, typeof (s as Record<string, unknown>)[TEMAS_SALVOS_EM] === "string"),
    termosLead: uniao(d.termosLead, s.termosLead),
    termosCritica: uniao(d.termosCritica, s.termosCritica),
    termosPergunta: uniao(d.termosPergunta, s.termosPergunta),
    termosElogio: uniao(d.termosElogio, s.termosElogio),
    metasSemanais: {
      feed: numOr(metas.feed, d.metasSemanais.feed),
      reels: numOr(metas.reels, d.metasSemanais.reels),
      carousel: numOr(metas.carousel, d.metasSemanais.carousel),
      storiesPorDia: numOr(metas.storiesPorDia, d.metasSemanais.storiesPorDia),
    },
    alcanceMinimoRanking: numOr(s.alcanceMinimoRanking, d.alcanceMinimoRanking),
    referencias: Array.isArray(s.referencias) ? s.referencias.filter((r): r is string => typeof r === "string") : [],
  };
}

// ==========================================
// Classificação de comentários (sem IA)
// ==========================================
const MENCAO_RE = /@[\w.]+/g;

export function normalizarTexto(txt: string): string {
  return txt
    .replace(MENCAO_RE, "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function contemTermo(textoNorm: string, textoOriginal: string, termo: string): boolean {
  const termoNorm = normalizarTexto(termo);
  if (!termoNorm) return false;
  // Termo sem letras/dígitos (emoji, "?"): procura no texto original
  if (!/[a-z0-9]/i.test(termoNorm)) return textoOriginal.includes(termo);
  // Termos curtos de uma palavra (≤ 5 caracteres: aro, info, top, pix, valor…) só casam como palavra inteira
  // (aceita plural): "aroma", "informal", "topo", "valorizar" não casam.
  if (!termoNorm.includes(" ") && termoNorm.length <= 5) {
    return new RegExp(`(^|[^a-z0-9])${escapeRe(termoNorm)}(e?s)?(?![a-z0-9])`, "i").test(textoNorm);
  }
  // Demais termos: início de palavra (radicais como "personaliz", "maravilh")
  return new RegExp(`(^|[^a-z0-9])${escapeRe(termoNorm)}`, "i").test(textoNorm);
}

/** "como" só é pergunta com "?" ou no início seguido de palavra interrogativa. */
const COMO_PERGUNTA_RE = /^como (faco|faz|fazer|compro|comprar|funciona|e que|eu|posso|pode|consigo|fica|usa|uso|encomendo|pago|pagar|adquiro|peco|pedir|chego|vejo|sei)\b/;

function ehPergunta(norm: string, texto: string, prefs: OrganicPreferences): boolean {
  if (texto.includes("?")) return true;
  if (COMO_PERGUNTA_RE.test(norm)) return true;
  return prefs.termosPergunta.some((p) => {
    const pNorm = normalizarTexto(p);
    if (!pNorm || !/[a-z0-9]/.test(pNorm) || pNorm === "como") return false;
    return new RegExp(`^${escapeRe(pNorm)}(?![a-z0-9])`).test(norm);
  });
}

function marcouAlguem(texto: string): boolean {
  const mencoes = texto.match(MENCAO_RE);
  if (!mencoes || mencoes.length === 0) return false;
  const resto = texto.replace(MENCAO_RE, "");
  return !/[\p{L}\p{N}]/u.test(resto);
}

export function detectarSinais(texto: string, prefs: OrganicPreferences): ComentarioSinais {
  const norm = normalizarTexto(texto);
  const termosLead = prefs.termosLead.filter((t) => contemTermo(norm, texto, t));
  const critica = prefs.termosCritica.some((t) => contemTermo(norm, texto, t));
  return { lead: termosLead.length > 0, termosLead, critica, marcouAlguem: marcouAlguem(texto) };
}

/** Ordem: crítica → lead → pergunta → marcou_alguem → elogio → outros. */
export function classificarComentario(texto: string, prefs: OrganicPreferences = DEFAULT_PREFERENCES): CommentCategory {
  const norm = normalizarTexto(texto);
  if (prefs.termosCritica.some((t) => contemTermo(norm, texto, t))) return "critica";
  if (prefs.termosLead.some((t) => contemTermo(norm, texto, t))) return "possivel_lead";
  if (ehPergunta(norm, texto, prefs)) return "pergunta";
  if (marcouAlguem(texto)) return "marcou_alguem";
  if (prefs.termosElogio.some((t) => contemTermo(norm, texto, t))) return "elogio";
  return "outros";
}

// ==========================================
// Tema automático (leitura): primeiro tema cuja palavra casa como prefixo de palavra
// ==========================================
export function temaAutomatico(legenda: string, temas: OrganicThemeConfig[]): string | null {
  if (!temas.length || !legenda) return null;
  const norm = normalizarTexto(legenda);
  for (const t of temas) {
    for (const p of t.palavras) {
      const pn = normalizarTexto(p);
      if (pn && new RegExp(`(^|[^a-z0-9])${escapeRe(pn)}`).test(norm)) return t.nome;
    }
  }
  return null;
}

// ==========================================
// Verificação de português de Portugal
// ==========================================
const PT_PT_WORDS: Record<string, string> = {
  facto: "fato",
  equipa: "equipe",
  contacto: "contato",
  contactar: "contatar",
  telemovel: "celular",
  ecra: "tela",
  registo: "registro",
  rececao: "recepção",
  autocarro: "ônibus",
  rapariga: "moça",
  accao: "ação",
  projecto: "projeto",
  optimo: "ótimo",
};

export function verificarPtPt(legenda: string): string[] {
  const avisos: string[] = [];
  const limpa = legenda
    .replace(/#\w+/g, "")
    .replace(MENCAO_RE, "")
    .replace(/https?:\/\/\S+/g, "");
  const norm = normalizarTexto(limpa);

  for (const [ptPt, br] of Object.entries(PT_PT_WORDS)) {
    if (new RegExp(`\\b${ptPt}\\b`, "i").test(norm)) avisos.push(`"${ptPt}" → use "${br}"`);
  }

  // "estar/andar + a + infinitivo" (ex: "está a preparar")
  const regexInfinitivo = /\b(esta|estao|estamos|estava|estavam|anda|andam|andava)\s+a\s+([a-z]+(?:ar|er|ir))\b/gi;
  let match: RegExpExecArray | null;
  while ((match = regexInfinitivo.exec(norm)) !== null) {
    const verbo = match[1];
    const inf = match[2];
    if (inf !== "par" && inf !== "favor") {
      avisos.push(`"${match[0]}" → prefira gerúndio brasileiro ("${verbo} ${inf.slice(0, -2)}ando/endo")`);
    }
  }
  return avisos;
}
