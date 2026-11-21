/**
 * Configuração do relatório por cliente (seções visíveis, layout do construtor e envio automático)
 * e validação dos modelos de relatório. Tudo puro (sem banco): testado em report.config.test.ts.
 */
import { normalizePhone } from "../notifications/leadNotify.js";
import { SECOES, type BlockTipo, type ReportBlock, type ReportConfig, type ReportLayout, type SecaoKey } from "./report.types.js";

export type Envio = ReportConfig["envio"];
export type Canal = Envio["canais"][number];

export const CANAIS: Canal[] = ["whatsapp", "email"];
export const MAX_WHATSAPP = 5;
export const MAX_EMAILS = 10;
export const MAX_BLOCOS = 80;
export const MAX_TEXTO = 2000;
export const MAX_TITULO = 200;
export const MAX_NOME_MODELO = 80;
export const MAX_DESCRICAO_MODELO = 300;

export const DEFAULT_ENVIO: Envio = { ativo: false, dia: 5, hora: 9, canais: [], whatsapp: [], emails: [], ultimo_envio_mes: null };

export function defaultConfig(): ReportConfig {
  return { secoes_visiveis: [...SECOES], layout: null, envio: { ...DEFAULT_ENVIO, canais: [], whatsapp: [], emails: [] } };
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const isSecao = (v: unknown): v is SecaoKey => typeof v === "string" && (SECOES as string[]).includes(v);
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[A-Za-z]{2,}$/;

/** Ordena e tira repetidas, na ordem canônica de SECOES. */
function orderSecoes(list: SecaoKey[]): SecaoKey[] {
  const set = new Set(list);
  return SECOES.filter((s) => set.has(s));
}

// ---------------------------------------------------------------------------
// Leitura do que está gravado (tolerante: dado ruim vira padrão, nunca lança)
// ---------------------------------------------------------------------------

export interface StoredConfigRow {
  secoesVisiveis: string[];
  layout: unknown;
  envio: unknown;
  ultimoEnvioMes: string | null;
}

export function configFromRow(row: StoredConfigRow | null | undefined): ReportConfig {
  const cfg = defaultConfig();
  if (!row) return cfg;
  cfg.secoes_visiveis = orderSecoes((row.secoesVisiveis ?? []).filter(isSecao));
  const lay = row.layout == null ? null : parseLayout(row.layout);
  cfg.layout = lay && lay.ok ? lay.value : null;
  const e = isObj(row.envio) ? row.envio : {};
  const intIn = (v: unknown, lo: number, hi: number, d: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : d);
  cfg.envio = {
    ativo: e.ativo === true,
    dia: intIn(e.dia, 1, 28, DEFAULT_ENVIO.dia),
    hora: intIn(e.hora, 0, 23, DEFAULT_ENVIO.hora),
    canais: CANAIS.filter((c) => Array.isArray(e.canais) && e.canais.includes(c)),
    whatsapp: Array.isArray(e.whatsapp) ? e.whatsapp.filter((x): x is string => typeof x === "string").slice(0, MAX_WHATSAPP) : [],
    emails: Array.isArray(e.emails) ? e.emails.filter((x): x is string => typeof x === "string").slice(0, MAX_EMAILS) : [],
    ultimo_envio_mes: row.ultimoEnvioMes ?? null,
  };
  return cfg;
}

/** O que vai para a coluna envio (sem ultimo_envio_mes, que tem coluna própria). */
export function envioToJson(e: Envio): Record<string, unknown> {
  return { ativo: e.ativo, dia: e.dia, hora: e.hora, canais: e.canais, whatsapp: e.whatsapp, emails: e.emails };
}

// ---------------------------------------------------------------------------
// Validação do PUT /config (parcial: o que não vier fica como está)
// ---------------------------------------------------------------------------

export function validateEnvio(raw: unknown, atual: Envio): Result<Envio> {
  if (!isObj(raw)) return fail("Envio inválido.");
  const out: Envio = { ...atual, canais: [...atual.canais], whatsapp: [...atual.whatsapp], emails: [...atual.emails] };
  if ("ativo" in raw) {
    if (typeof raw.ativo !== "boolean") return fail("Envio: 'ativo' deve ser verdadeiro ou falso.");
    out.ativo = raw.ativo;
  }
  if ("dia" in raw) {
    if (!Number.isInteger(raw.dia) || (raw.dia as number) < 1 || (raw.dia as number) > 28) return fail("Dia do envio deve ser de 1 a 28.");
    out.dia = raw.dia as number;
  }
  if ("hora" in raw) {
    if (!Number.isInteger(raw.hora) || (raw.hora as number) < 0 || (raw.hora as number) > 23) return fail("Hora do envio deve ser de 0 a 23.");
    out.hora = raw.hora as number;
  }
  if ("canais" in raw) {
    if (!Array.isArray(raw.canais) || raw.canais.some((c) => !CANAIS.includes(c as Canal))) return fail("Canais válidos: whatsapp e email.");
    out.canais = CANAIS.filter((c) => (raw.canais as unknown[]).includes(c));
  }
  if ("whatsapp" in raw) {
    if (!Array.isArray(raw.whatsapp)) return fail("WhatsApp: informe uma lista de números.");
    if (raw.whatsapp.length > MAX_WHATSAPP) return fail(`No máximo ${MAX_WHATSAPP} números de WhatsApp.`);
    const nums: string[] = [];
    for (const n of raw.whatsapp) {
      const d = typeof n === "string" && n.length <= 30 ? normalizePhone(n) : null;
      if (!d || d.length < 11 || d.length > 15) return fail(`Número de WhatsApp inválido: ${String(n).slice(0, 30)}`);
      if (!nums.includes(d)) nums.push(d);
    }
    out.whatsapp = nums;
  }
  if ("emails" in raw) {
    if (!Array.isArray(raw.emails)) return fail("E-mails: informe uma lista.");
    if (raw.emails.length > MAX_EMAILS) return fail(`No máximo ${MAX_EMAILS} e-mails.`);
    const list: string[] = [];
    for (const e of raw.emails) {
      const v = typeof e === "string" ? e.trim().toLowerCase() : "";
      if (!v || v.length > 254 || !EMAIL_RE.test(v)) return fail(`E-mail inválido: ${String(e).slice(0, 60)}`);
      if (!list.includes(v)) list.push(v);
    }
    out.emails = list;
  }
  if (out.ativo) {
    if (!out.canais.length) return fail("Para ligar o envio automático, escolha ao menos um canal.");
    if (out.canais.includes("whatsapp") && !out.whatsapp.length) return fail("Informe ao menos um número de WhatsApp.");
    if (out.canais.includes("email") && !out.emails.length) return fail("Informe ao menos um e-mail.");
  }
  return { ok: true, value: out };
}

export function validateConfigInput(body: unknown, atual: ReportConfig): Result<ReportConfig> {
  if (!isObj(body)) return fail("Corpo inválido.");
  const out: ReportConfig = { ...atual };
  if ("secoes_visiveis" in body) {
    const s = body.secoes_visiveis;
    if (!Array.isArray(s) || s.length > SECOES.length * 2 || s.some((x) => !isSecao(x))) return fail("Seções inválidas.");
    out.secoes_visiveis = orderSecoes(s as SecaoKey[]);
  }
  if ("layout" in body) {
    if (body.layout === null) out.layout = null;
    else {
      const l = parseLayout(body.layout);
      if (!l.ok) return l;
      out.layout = l.value;
    }
  }
  if ("envio" in body) {
    const e = validateEnvio(body.envio, atual.envio);
    if (!e.ok) return e;
    out.envio = e.value;
  }
  return { ok: true, value: out };
}

// ---------------------------------------------------------------------------
// Layout do construtor
// ---------------------------------------------------------------------------

export const BLOCK_TIPOS: BlockTipo[] = ["secao", "metrica", "grafico", "tabela", "funil", "metas", "destaques", "linha_do_tempo", "entregas", "instagram", "nota", "titulo", "texto"];
export const GRAFICO_REFS = ["trafego.diario", "vendas.diario", "instagram.seguidores"];
export const TABELA_REFS = ["trafego.campanhas", "trafego.criativos", "vendas.top_produtos"];
const METRICA_REF_RE = /^(resumo|vendas|trafego)\.[A-Za-z0-9_]{1,60}$/;
const IG_REF_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const BLOCK_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

/** Regra de ref por tipo: string = obrigatória e validada; "opcional"; null = não aceita ref. */
function checkRef(tipo: BlockTipo, ref: unknown): Result<string | undefined> {
  const has = ref !== undefined && ref !== null && ref !== "";
  if (has && typeof ref !== "string") return fail("Referência do bloco inválida.");
  const r = has ? (ref as string) : undefined;
  switch (tipo) {
    case "secao":
      return isSecao(r) ? { ok: true, value: r } : fail("Bloco 'secao' precisa de uma seção válida.");
    case "nota":
      return r === "geral" || isSecao(r) ? { ok: true, value: r } : fail("Bloco 'nota' precisa de uma seção válida ou 'geral'.");
    case "metrica":
      return r && METRICA_REF_RE.test(r) ? { ok: true, value: r } : fail("Bloco 'metrica' precisa de ref resumo|vendas|trafego.<chave>.");
    case "grafico":
      return r && GRAFICO_REFS.includes(r) ? { ok: true, value: r } : fail(`Bloco 'grafico' aceita: ${GRAFICO_REFS.join(", ")}.`);
    case "tabela":
      return r && TABELA_REFS.includes(r) ? { ok: true, value: r } : fail(`Bloco 'tabela' aceita: ${TABELA_REFS.join(", ")}.`);
    case "instagram":
      if (!r) return { ok: true, value: undefined };
      return IG_REF_RE.test(r) ? { ok: true, value: r } : fail("Conta do Instagram inválida no bloco.");
    default:
      return r ? fail(`Bloco '${tipo}' não usa referência.`) : { ok: true, value: undefined };
  }
}

function cleanText(v: unknown, max: number, what: string): Result<string | undefined> {
  if (v === undefined || v === null) return { ok: true, value: undefined };
  if (typeof v !== "string") return fail(`${what} inválido.`);
  const t = v.replace(/\r\n/g, "\n").trim();
  if (t.length > max) return fail(`${what} passa de ${max} caracteres.`);
  return { ok: true, value: t || undefined };
}

/** Valida e reconstrói o layout (campos desconhecidos são descartados). */
export function parseLayout(raw: unknown): Result<ReportLayout> {
  if (!isObj(raw)) return fail("Layout inválido.");
  if (raw.versao !== 1) return fail("Versão do layout não suportada.");
  if (!Array.isArray(raw.blocos)) return fail("Layout sem lista de blocos.");
  if (raw.blocos.length > MAX_BLOCOS) return fail(`O layout passa de ${MAX_BLOCOS} blocos.`);
  const ids = new Set<string>();
  const blocos: ReportBlock[] = [];
  for (const [i, b] of raw.blocos.entries()) {
    const pos = `Bloco ${i + 1}`;
    if (!isObj(b)) return fail(`${pos} inválido.`);
    if (typeof b.id !== "string" || !BLOCK_ID_RE.test(b.id)) return fail(`${pos}: id inválido.`);
    if (ids.has(b.id)) return fail(`${pos}: id repetido (${b.id}).`);
    ids.add(b.id);
    if (!BLOCK_TIPOS.includes(b.tipo as BlockTipo)) return fail(`${pos}: tipo desconhecido.`);
    const tipo = b.tipo as BlockTipo;
    if (![1, 2, 3, 4].includes(b.largura as number)) return fail(`${pos}: largura deve ser 1, 2, 3 ou 4.`);
    const ref = checkRef(tipo, b.ref);
    if (!ref.ok) return fail(`${pos}: ${ref.error}`);
    const titulo = cleanText(b.titulo, MAX_TITULO, `${pos}: título`);
    if (!titulo.ok) return titulo;
    const texto = cleanText(b.texto, MAX_TEXTO, `${pos}: texto`);
    if (!texto.ok) return texto;
    if ((tipo === "titulo" || tipo === "texto") && !texto.value) return fail(`${pos}: bloco '${tipo}' precisa de texto.`);
    if (tipo !== "titulo" && tipo !== "texto" && texto.value) return fail(`${pos}: bloco '${tipo}' não usa texto.`);
    const out: ReportBlock = { id: b.id, tipo, largura: b.largura as ReportBlock["largura"] };
    if (ref.value) out.ref = ref.value;
    if (texto.value) out.texto = texto.value;
    if (titulo.value) out.titulo = titulo.value;
    blocos.push(out);
  }
  return { ok: true, value: { versao: 1, blocos } };
}

/** Seções cujo dado um layout usa (para não mandar ao público o que o layout não mostra). */
export function secoesDoLayout(layout: ReportLayout): Set<SecaoKey> {
  const s = new Set<SecaoKey>();
  for (const b of layout.blocos) {
    const pre = b.ref?.split(".")[0];
    switch (b.tipo) {
      case "secao":
        if (isSecao(b.ref)) s.add(b.ref);
        break;
      case "metrica":
      case "grafico":
      case "tabela":
        if (isSecao(pre)) s.add(pre);
        break;
      case "destaques":
        s.add("resumo");
        break;
      case "funil":
      case "metas":
      case "linha_do_tempo":
      case "entregas":
      case "instagram":
        s.add(b.tipo);
        break;
    }
  }
  return s;
}

/** Notas que um layout mostra (blocos 'nota' e as seções inteiras, que trazem o próprio comentário). */
export function notasDoLayout(layout: ReportLayout): Set<SecaoKey | "geral"> {
  const s = new Set<SecaoKey | "geral">();
  for (const b of layout.blocos) {
    if (b.tipo === "nota" && (b.ref === "geral" || isSecao(b.ref))) s.add(b.ref as SecaoKey | "geral");
    if (b.tipo === "secao" && isSecao(b.ref)) s.add(b.ref);
  }
  return s;
}

// ---------------------------------------------------------------------------
// Modelos de relatório
// ---------------------------------------------------------------------------

export interface TemplateInput {
  nome: string;
  descricao: string | null;
  layout: ReportLayout;
}

/** POST (completo) ou PUT (parcial, sobre o atual). */
export function validateTemplateInput(body: unknown, atual?: TemplateInput): Result<TemplateInput> {
  if (!isObj(body)) return fail("Corpo inválido.");
  const out: Partial<TemplateInput> = atual ? { ...atual } : {};
  if ("nome" in body || !atual) {
    const n = typeof body.nome === "string" ? body.nome.trim().replace(/\s+/g, " ") : "";
    if (!n) return fail("Dê um nome ao modelo.");
    if (n.length > MAX_NOME_MODELO) return fail(`O nome passa de ${MAX_NOME_MODELO} caracteres.`);
    out.nome = n;
  }
  if ("descricao" in body) {
    const d = cleanText(body.descricao, MAX_DESCRICAO_MODELO, "Descrição");
    if (!d.ok) return d;
    out.descricao = d.value ?? null;
  } else if (!atual) out.descricao = null;
  if ("layout" in body || !atual) {
    const l = parseLayout(body.layout);
    if (!l.ok) return l;
    if (!l.value.blocos.length) return fail("O modelo precisa de ao menos um bloco.");
    out.layout = l.value;
  }
  return { ok: true, value: out as TemplateInput };
}

/** Modelos iniciais criados uma vez por organização (só referências estáveis: seções, gráficos e tabelas). */
export function defaultTemplates(): TemplateInput[] {
  let n = 0;
  const b = (tipo: BlockTipo, largura: ReportBlock["largura"], extra: Partial<ReportBlock> = {}): ReportBlock => ({ id: `b${++n}`, tipo, largura, ...extra });
  const completo: ReportLayout = {
    versao: 1,
    blocos: [b("nota", 4, { ref: "geral" }), ...SECOES.map((s) => b("secao", 4, { ref: s }))],
  };
  n = 0;
  const trafego: ReportLayout = {
    versao: 1,
    blocos: [
      b("nota", 4, { ref: "geral" }),
      b("destaques", 4),
      b("secao", 4, { ref: "trafego" }),
      b("grafico", 4, { ref: "trafego.diario", titulo: "Investimento e resultados por dia" }),
      b("tabela", 2, { ref: "trafego.campanhas", titulo: "Campanhas" }),
      b("tabela", 2, { ref: "trafego.criativos", titulo: "Criativos" }),
      b("funil", 4),
      b("metas", 4),
      b("linha_do_tempo", 4),
    ],
  };
  n = 0;
  const social: ReportLayout = {
    versao: 1,
    blocos: [
      b("nota", 4, { ref: "geral" }),
      b("destaques", 4),
      b("grafico", 4, { ref: "instagram.seguidores", titulo: "Seguidores" }),
      b("instagram", 4),
      b("entregas", 2),
      b("linha_do_tempo", 2),
    ],
  };
  n = 0;
  const ecommerce: ReportLayout = {
    versao: 1,
    blocos: [
      b("nota", 4, { ref: "geral" }),
      b("secao", 4, { ref: "resumo" }),
      b("secao", 4, { ref: "vendas" }),
      b("grafico", 4, { ref: "vendas.diario", titulo: "Faturamento por dia" }),
      b("tabela", 2, { ref: "vendas.top_produtos", titulo: "Produtos mais vendidos" }),
      b("metas", 2),
      b("funil", 4),
      b("secao", 4, { ref: "trafego" }),
    ],
  };
  return [
    { nome: "Completo", descricao: "Todas as seções do relatório, na ordem padrão.", layout: completo },
    { nome: "Tráfego", descricao: "Foco em anúncios: números, gráfico diário, campanhas, criativos e funil.", layout: trafego },
    { nome: "Social", descricao: "Foco no Instagram: seguidores, boletim e entregas do mês.", layout: social },
    { nome: "E-commerce", descricao: "Foco em vendas: faturamento, produtos, metas e funil até a venda.", layout: ecommerce },
  ];
}
