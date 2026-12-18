/**
 * IG.9c: leituras da tela de contatos e do resumo dos últimos 7 dias. Só SELECT, sempre com o cliente e o escopo
 * (organização e clientes) na consulta. Nada daqui escreve nem devolve texto de mensagem.
 */
import type { EscopoFluxo, SqlSimulacao } from "./fluxoSimulacao.js";

/** Contatos por página e execuções por página do histórico. */
export const POR_PAGINA = 50;
/** Cada parte do CSV leva no máximo isto; a busca com mais contatos vira várias partes. */
export const CSV_LIMITE = 5000;
export const CAMPOS_MAX = 20;
export const CAMPO_TEXTO_MAX = 200;

export interface ContatoLista {
  id: string;
  usuario: string | null;
  nome: string | null;
  etiquetas: string[];
  campos: Record<string, string>;
  origem: { tipo: string | null; ref: string | null; em: string | null };
  ultimoContatoEm: string | null;
  criadoEm: string;
  disparos: number;
}

export interface PassoHistorico {
  passo: string;
  passagem: number;
  estado: string;
  simulado: boolean;
  resultado: string | null;
  feitoEm: string | null;
  whatsapp?: { janela: "aberta" | "fechada" | "modelo" | "nao_identificada"; modelo: string | null; idioma: string | null; motivo: string | null };
}

export interface ExecucaoHistorico {
  id: string;
  automacao: string;
  /** Como a execução entrou, só quando a própria execução prova (chave do gatilho). Nulo: origem não registrada. */
  gatilho: "comentario" | null;
  modo: string;
  estado: string;
  motivo: string | null;
  criadaEm: string;
  terminouEm: string | null;
  passos: PassoHistorico[];
}

export interface ResumoSemana {
  /** Dia de calendário de Brasília (AAAA-MM-DD) em que a contagem começa e o dia de hoje, nele incluído. */
  desdeDia: string;
  ateDia: string;
  disparos: number;
  concluidos: number;
  paradas: number;
  comPessoa: number;
  contatosNovos: number;
  passosFeitos: number;
}

const texto = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Campos coletados: só texto, número e sim/não; no máximo CAMPOS_MAX chaves e CAMPO_TEXTO_MAX caracteres por valor. */
export function camposSeguros(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= CAMPOS_MAX) break;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k.slice(0, 60)] = Array.from(String(v)).slice(0, CAMPO_TEXTO_MAX).join("");
    }
  }
  return out;
}

export interface Pagina<T> {
  itens: T[];
  total: number;
  pagina: number;
  porPagina: number;
}

const OFFSET_BRASILIA_MS = -3 * 3_600_000; // Brasília é UTC-3 o ano todo desde 2019

const dia = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Sete dias de calendário de Brasília, hoje incluído: começa à 00:00 de Brasília de 6 dias atrás. */
export function periodoDaSemana(agora: Date): { desde: Date; desdeDia: string; ateDia: string } {
  const local = agora.getTime() + OFFSET_BRASILIA_MS;
  const hoje = Date.UTC(new Date(local).getUTCFullYear(), new Date(local).getUTCMonth(), new Date(local).getUTCDate());
  const inicio = hoje - 6 * 86_400_000;
  return { desde: new Date(inicio - OFFSET_BRASILIA_MS), desdeDia: dia(inicio), ateDia: dia(hoje) };
}

export function paginaValida(raw: unknown): number {
  const n = typeof raw === "number" ? Math.trunc(raw) : Number.parseInt(typeof raw === "string" ? raw : "", 10);
  return Number.isFinite(n) && n >= 1 && n <= 100000 ? n : 1;
}

/** Busca do usuário vira padrão ILIKE com %, _ e \\ escapados. Vazio: sem filtro. */
export function padraoDeBusca(raw: unknown): string | null {
  const t = typeof raw === "string" ? raw.trim().slice(0, 100) : "";
  return t ? `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
}

interface LinhaContato {
  id: string;
  username: string | null;
  display_name: string | null;
  tags: string[] | null;
  custom_fields: unknown;
  origin_kind: string | null;
  origin_ref: string | null;
  origin_at: Date | null;
  last_inbound_at: Date | null;
  created_at: Date;
  disparos: bigint | number;
}

function mapearContato(l: LinhaContato): ContatoLista {
  return {
    id: l.id,
    usuario: l.username,
    nome: l.display_name,
    etiquetas: Array.isArray(l.tags) ? l.tags.filter((t) => typeof t === "string") : [],
    campos: camposSeguros(l.custom_fields),
    origem: { tipo: l.origin_kind, ref: l.origin_ref, em: iso(l.origin_at) },
    ultimoContatoEm: iso(l.last_inbound_at),
    criadoEm: iso(l.created_at) ?? "",
    disparos: Number(l.disparos),
  };
}

async function consultarContatos(
  db: SqlSimulacao,
  scope: EscopoFluxo,
  clientId: string,
  padrao: string | null,
  limite: number,
  deslocamento: number,
): Promise<{ linhas: LinhaContato[]; total: number }> {
  const orgId = scope.organizationId ?? null;
  const clientIds = scope.clientIds ?? null;
  const linhas = await db.$queryRaw<LinhaContato[]>`
    SELECT c.id, c.username, c.display_name, c.tags, c.custom_fields, c.origin_kind, c.origin_ref, c.origin_at,
      c.last_inbound_at, c.created_at,
      (SELECT count(*) FROM automation_runs r WHERE r.channel_contact_id = c.id AND r.client_id = c.client_id
         AND r.organization_id = c.organization_id AND r.mode = 'real') AS disparos
    FROM channel_contacts c
    WHERE c.client_id = ${clientId} AND c.channel = 'instagram'
      AND (${orgId}::text IS NULL OR c.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR c.client_id = ANY(${clientIds}::text[]))
      AND (${padrao}::text IS NULL OR c.username ILIKE ${padrao}::text OR c.display_name ILIKE ${padrao}::text
           OR array_to_string(c.tags, ' ') ILIKE ${padrao}::text OR c.custom_fields::text ILIKE ${padrao}::text)
    ORDER BY COALESCE(c.last_inbound_at, c.created_at) DESC, c.id
    LIMIT ${limite} OFFSET ${deslocamento}`;
  const [t] = await db.$queryRaw<Array<{ n: bigint | number }>>`
    SELECT count(*) AS n FROM channel_contacts c
    WHERE c.client_id = ${clientId} AND c.channel = 'instagram'
      AND (${orgId}::text IS NULL OR c.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR c.client_id = ANY(${clientIds}::text[]))
      AND (${padrao}::text IS NULL OR c.username ILIKE ${padrao}::text OR c.display_name ILIKE ${padrao}::text
           OR array_to_string(c.tags, ' ') ILIKE ${padrao}::text OR c.custom_fields::text ILIKE ${padrao}::text)`;
  return { linhas, total: Number(t?.n ?? 0) };
}

/** Uma página de contatos; a busca roda no banco, sobre todos os contatos do cliente. */
export async function listarContatos(
  db: SqlSimulacao,
  scope: EscopoFluxo,
  clientId: string,
  opcoes: { busca?: unknown; pagina?: unknown } = {},
): Promise<Pagina<ContatoLista>> {
  const pagina = paginaValida(opcoes.pagina);
  const { linhas, total } = await consultarContatos(db, scope, clientId, padraoDeBusca(opcoes.busca), POR_PAGINA, (pagina - 1) * POR_PAGINA);
  return { itens: linhas.map(mapearContato), total, pagina, porPagina: POR_PAGINA };
}

// ---- CSV (feito no servidor, sobre todos os contatos da busca, até CSV_LIMITE) ----

export const CSV_COLUNAS = ["Usuário", "Nome", "Etiquetas", "Campos", "Origem", "Última mensagem", "Disparos"] as const;

/** Célula: aspas dobradas e entre aspas com ;, aspas ou quebra de linha. Começo =, +, -, @, tab ou retorno ganha apóstrofo. */
export function celulaCsv(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function textoOrigem(o: ContatoLista["origem"]): string {
  if (!o.tipo) return "Origem não registrada";
  const base = o.tipo === "post" ? "Comentou em um post" : o.tipo === "ref" ? "Veio por um link" : o.tipo === "anuncio" ? "Veio de um anúncio" : "Origem registrada";
  return o.ref ? `${base}: ${o.ref}` : base;
}

/** Ponto e vírgula como separador (Excel em português) e BOM no início para os acentos. */
export function contatosParaCsv(lista: readonly ContatoLista[]): string {
  const linhas = [CSV_COLUNAS.map(celulaCsv).join(";")];
  for (const c of lista) {
    linhas.push(
      [c.usuario ?? "", c.nome ?? "", c.etiquetas.join(", "), Object.entries(c.campos).map(([k, v]) => `${k}: ${v}`).join(", "), textoOrigem(c.origem), c.ultimoContatoEm ?? "", c.disparos]
        .map(celulaCsv)
        .join(";"),
    );
  }
  return `\uFEFF${linhas.join("\r\n")}\r\n`;
}

export interface ExportacaoContatos {
  csv: string;
  total: number;
  exportados: number;
  /** Parte devolvida (a partir de 1) e quantas partes a busca tem; cada parte leva até `limite` contatos. */
  parte: number;
  partes: number;
  /** Primeiro e último contato da parte na ordem da lista (1 a total). */
  de: number;
  ate: number;
}

/** Uma parte do CSV: até CSV_LIMITE contatos da busca, na mesma ordem da lista. Partes seguintes pegam o restante. */
export async function exportarContatos(
  db: SqlSimulacao,
  scope: EscopoFluxo,
  clientId: string,
  busca: unknown,
  opcoes: { parte?: unknown; limite?: number } = {},
): Promise<ExportacaoContatos> {
  const limite = opcoes.limite ?? CSV_LIMITE;
  const parte = paginaValida(opcoes.parte);
  const { linhas, total } = await consultarContatos(db, scope, clientId, padraoDeBusca(busca), limite, (parte - 1) * limite);
  const contatos = linhas.map(mapearContato);
  const de = contatos.length === 0 ? 0 : (parte - 1) * limite + 1;
  return {
    csv: contatosParaCsv(contatos),
    total,
    exportados: contatos.length,
    parte,
    partes: Math.max(1, Math.ceil(total / limite)),
    de,
    ate: contatos.length === 0 ? 0 : de + contatos.length - 1,
  };
}

// ---- Histórico de um contato ----

interface LinhaExecucao {
  id: string;
  flow_name: string;
  mode: string;
  status: string;
  reason: string | null;
  trigger_key: string | null;
  created_at: Date;
  finished_at: Date | null;
}
interface LinhaPasso {
  run_id: string;
  node_id: string;
  passagem: number;
  state: string;
  simulated: boolean;
  outcome: string | null;
  done_at: Date | null;
  effect: unknown;
  whatsapp: boolean;
}

function detalheWhatsApp(p: LinhaPasso, run: Pick<LinhaExecucao, "reason">): PassoHistorico["whatsapp"] {
  if (!p.whatsapp) return undefined;
  const effect = p.effect && typeof p.effect === "object" && !Array.isArray(p.effect) ? p.effect as Record<string, unknown> : {};
  const modelo = effect.modelo && typeof effect.modelo === "object" && !Array.isArray(effect.modelo) ? effect.modelo as Record<string, unknown> : null;
  const outcome = p.outcome ?? "";
  let motivo = outcome.startsWith("pulado: ") ? outcome.slice(8) : outcome.startsWith("modelo não saiu:") ? outcome : null;
  motivo = motivo?.replace(/^(?:(?:pulado:\s*)?modelo não saiu:\s*)+/i, "") ?? null;
  if (p.state === "falhou" && modelo) motivo = texto(run.reason) ?? motivo;
  if (p.state === "aguardando") motivo = null;
  const janela = modelo ? "modelo" : motivo?.includes("janela de 24 h") ? "fechada" : effect.tipo === "enviar" ? "aberta" : "nao_identificada";
  if (janela === "nao_identificada") return undefined;
  return {
    janela,
    modelo: typeof modelo?.nome === "string" ? modelo.nome : null,
    idioma: typeof modelo?.idioma === "string" ? modelo.idioma : null,
    motivo,
  };
}

/** A chave do gatilho da execução só prova o comentário (`comment:<id>`); qualquer outra fica sem origem registrada. */
export function gatilhoDaChave(chave: string | null): "comentario" | null {
  return chave && chave.startsWith("comment:") ? "comentario" : null;
}

/** Uma página do histórico do contato. `null` quando o contato não existe nesse cliente e escopo. */
export async function historicoDoContato(
  db: SqlSimulacao,
  scope: EscopoFluxo,
  clientId: string,
  contactId: string,
  opcoes: { pagina?: unknown } = {},
): Promise<Pagina<ExecucaoHistorico> | null> {
  const orgId = scope.organizationId ?? null;
  const clientIds = scope.clientIds ?? null;
  const pagina = paginaValida(opcoes.pagina);
  const dono = await db.$queryRaw<Array<{ id: string }>>`
    SELECT c.id FROM channel_contacts c
    WHERE c.id = ${contactId} AND c.client_id = ${clientId}
      AND (${orgId}::text IS NULL OR c.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR c.client_id = ANY(${clientIds}::text[]))`;
  if (dono.length === 0) return null;
  const runs = await db.$queryRaw<LinhaExecucao[]>`
    SELECT r.id, f.name AS flow_name, r.mode, r.status, r.reason, r.trigger_key, r.created_at, r.finished_at
    FROM automation_runs r
    JOIN automation_flows f ON f.id = r.flow_id AND f.client_id = r.client_id
    WHERE r.channel_contact_id = ${contactId} AND r.client_id = ${clientId}
      AND (${orgId}::text IS NULL OR r.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR r.client_id = ANY(${clientIds}::text[]))
    ORDER BY r.created_at DESC, r.id
    LIMIT ${POR_PAGINA} OFFSET ${(pagina - 1) * POR_PAGINA}`;
  const [t] = await db.$queryRaw<Array<{ n: bigint | number }>>`
    SELECT count(*) AS n FROM automation_runs r
    WHERE r.channel_contact_id = ${contactId} AND r.client_id = ${clientId}
      AND (${orgId}::text IS NULL OR r.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR r.client_id = ANY(${clientIds}::text[]))`;
  const total = Number(t?.n ?? 0);
  if (runs.length === 0) return { itens: [], total, pagina, porPagina: POR_PAGINA };
  const ids = runs.map((r) => r.id);
  const passos = await db.$queryRaw<LinhaPasso[]>`
    SELECT s.run_id, s.node_id, s.passagem, s.state, s.simulated, s.outcome, s.done_at, s.effect,
      (ca.channel = 'whatsapp') AS whatsapp
    FROM automation_run_steps s
    JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
    JOIN channel_accounts ca ON ca.id = r.channel_account_id AND ca.client_id = r.client_id
    WHERE s.client_id = ${clientId} AND s.run_id = ANY(${ids}::text[])
      AND (${orgId}::text IS NULL OR s.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR s.client_id = ANY(${clientIds}::text[]))
    ORDER BY s.id`;
  const itens = runs.map((r) => ({
    id: r.id,
    automacao: r.flow_name,
    gatilho: gatilhoDaChave(r.trigger_key),
    modo: r.mode,
    estado: r.status,
    motivo: texto(r.reason),
    criadaEm: iso(r.created_at) ?? "",
    terminouEm: iso(r.finished_at),
    passos: passos
      .filter((p) => p.run_id === r.id)
      .map((p) => {
        const whatsapp = process.env.AUTOMATION_WHATSAPP_HISTORY_ENABLED === "1" ? detalheWhatsApp(p, r) : undefined;
        return { passo: p.node_id, passagem: Number(p.passagem), estado: p.state, simulado: p.simulated, resultado: p.outcome, feitoEm: iso(p.done_at), ...(whatsapp ? { whatsapp } : {}) };
      }),
  }));
  return { itens, total, pagina, porPagina: POR_PAGINA };
}

interface LinhaResumo {
  disparos: bigint | number;
  concluidos: bigint | number;
  paradas: bigint | number;
  com_pessoa: bigint | number;
}

/**
 * Contadores dos últimos 7 dias de calendário de Brasília (hoje incluído), só do Instagram e só envio real:
 * teste e simulação não entram. Só números e datas, nenhum dado de pessoa. `agora` entra de fora para o teste fixar o relógio.
 */
export async function resumoDaSemana(db: SqlSimulacao, scope: EscopoFluxo, clientId: string, agora: Date): Promise<ResumoSemana> {
  const orgId = scope.organizationId ?? null;
  const clientIds = scope.clientIds ?? null;
  const { desde, desdeDia, ateDia } = periodoDaSemana(agora);
  const [r] = await db.$queryRaw<LinhaResumo[]>`
    SELECT count(*) AS disparos,
      count(*) FILTER (WHERE r.status = 'concluida') AS concluidos,
      count(*) FILTER (WHERE r.status = 'parada') AS paradas,
      count(*) FILTER (WHERE r.status = 'humano') AS com_pessoa
    FROM automation_runs r
    JOIN channel_accounts a ON a.id = r.channel_account_id AND a.client_id = r.client_id
    WHERE r.client_id = ${clientId} AND r.mode = 'real' AND a.channel = 'instagram'
      AND r.created_at >= ${desde} AND r.created_at <= ${agora}
      AND (${orgId}::text IS NULL OR r.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR r.client_id = ANY(${clientIds}::text[]))`;
  const [c] = await db.$queryRaw<Array<{ n: bigint | number }>>`
    SELECT count(*) AS n FROM channel_contacts
    WHERE client_id = ${clientId} AND channel = 'instagram' AND created_at >= ${desde} AND created_at <= ${agora}
      AND (${orgId}::text IS NULL OR organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR client_id = ANY(${clientIds}::text[]))`;
  const [s] = await db.$queryRaw<Array<{ n: bigint | number }>>`
    SELECT count(*) AS n FROM automation_run_steps s
    JOIN automation_runs r ON r.id = s.run_id AND r.client_id = s.client_id
    JOIN channel_accounts a ON a.id = r.channel_account_id AND a.client_id = r.client_id
    WHERE s.client_id = ${clientId} AND s.state = 'feito' AND s.simulated = false
      AND r.mode = 'real' AND a.channel = 'instagram'
      AND s.done_at >= ${desde} AND s.done_at <= ${agora}
      AND (${orgId}::text IS NULL OR s.organization_id = ${orgId}::text)
      AND (${clientIds}::text[] IS NULL OR s.client_id = ANY(${clientIds}::text[]))`;
  return {
    desdeDia,
    ateDia,
    disparos: Number(r?.disparos ?? 0),
    concluidos: Number(r?.concluidos ?? 0),
    paradas: Number(r?.paradas ?? 0),
    comPessoa: Number(r?.com_pessoa ?? 0),
    contatosNovos: Number(c?.n ?? 0),
    passosFeitos: Number(s?.n ?? 0),
  };
}
