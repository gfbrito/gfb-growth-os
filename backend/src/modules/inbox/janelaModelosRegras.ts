/**
 * 3.1c: funções puras da escolha de modelo na conversa do número oficial.
 * - modeloParaEscolha: transforma o modelo sincronizado em algo que a tela sabe preencher (ou null).
 * - montarComponentes: valores digitados viram componentes da Meta, conferidos pelo validateTemplateParams.
 * - renderizarCorpo: texto do corpo com as variáveis trocadas, para gravar na conversa.
 * Só entram modelos UTILITY aprovados e presentes, com variáveis de texto (a fila existente só envia esses).
 */
import type { TemplateComponent } from "../channels/cloudApiGateway.js";
import { templateVars, validateTemplateParams, type ParamSlot } from "../channels/templateParams.js";

export const LIMITE_VALOR_VARIAVEL = 500;

export function janelaModelosEnabled(): boolean {
  return process.env.INBOX_WINDOW_TEMPLATE_ENABLED === "1";
}

export interface VariavelModelo {
  componente: "header" | "body" | "button";
  indice?: string;
  nome?: string;
  /** posição (1, 2, ...) dentro do componente, só para o rótulo da tela */
  posicao: number;
}

export interface ModeloEscolha {
  name: string;
  language: string;
  category: string;
  corpo: string;
  variaveis: VariavelModelo[];
}

export interface ModeloLinha {
  name: string;
  language: string;
  category: string;
  status: string;
  missingSince: Date | null;
  components: unknown;
  parameterSpec: unknown;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Texto do corpo do modelo como a Meta devolve (componente BODY). */
export function corpoDoModelo(components: unknown): string {
  for (const c of Array.isArray(components) ? components : []) {
    const o = obj(c);
    if (o && String(o.type ?? "").toUpperCase() === "BODY" && typeof o.text === "string") return o.text;
  }
  return "";
}

/** Slots que pedem valor do atendente; null se o modelo tem algo que a tela não preenche (mídia, moeda, código). */
export function slotsPreenchiveis(spec: unknown): ParamSlot[] | null {
  if (!Array.isArray(spec)) return null;
  const out: ParamSlot[] = [];
  for (const raw of spec as ParamSlot[]) {
    if (raw.optional) continue; // resposta rápida: o payload é opcional e fica de fora
    if (raw.subType && raw.subType !== "url") return null;
    if (!raw.params.length || !raw.params.every((p) => p.accept.includes("text"))) return null;
    out.push(raw);
  }
  return out;
}

export function modeloParaEscolha(row: ModeloLinha): ModeloEscolha | null {
  if (row.status !== "APPROVED" || row.missingSince || row.category !== "UTILITY") return null;
  const slots = slotsPreenchiveis(row.parameterSpec);
  if (!slots) return null;
  const variaveis: VariavelModelo[] = [];
  for (const s of slots) {
    s.params.forEach((p, i) => variaveis.push({
      componente: s.component,
      ...(s.index !== undefined ? { indice: s.index } : {}),
      ...(p.name ? { nome: p.name } : {}),
      posicao: i + 1,
    }));
  }
  return { name: row.name, language: row.language, category: row.category, corpo: corpoDoModelo(row.components), variaveis };
}

/** Quebra de linha, tabulação e espaços repetidos saem (regra da Meta para variável). */
export function limparValor(raw: unknown): string {
  return String(raw ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
}

export type MontagemComponentes = { ok: true; components: TemplateComponent[]; valores: string[] } | { ok: false; motivo: string };

export function montarComponentes(parameterSpec: unknown, valoresBrutos: unknown): MontagemComponentes {
  const slots = slotsPreenchiveis(parameterSpec);
  if (!slots) return { ok: false, motivo: "modelo com campo que a caixa de entrada ainda não preenche" };
  if (!Array.isArray(valoresBrutos)) return { ok: false, motivo: "preencha as variáveis do modelo" };
  const total = slots.reduce((n, s) => n + s.params.length, 0);
  if (valoresBrutos.length !== total) return { ok: false, motivo: `o modelo tem ${total} variável(is), vieram ${valoresBrutos.length}` };
  if (valoresBrutos.some((v) => typeof v !== "string")) return { ok: false, motivo: "valor de variável inválido" };
  const valores = valoresBrutos.map(limparValor);
  if (valores.some((v) => !v)) return { ok: false, motivo: "preencha todas as variáveis do modelo" };
  if (valores.some((v) => v.length > LIMITE_VALOR_VARIAVEL)) return { ok: false, motivo: `cada variável aceita até ${LIMITE_VALOR_VARIAVEL} caracteres` };
  let i = 0;
  const components: TemplateComponent[] = slots.map((s) => ({
    type: s.component,
    ...(s.subType ? { sub_type: s.subType } : {}),
    ...(s.index !== undefined ? { index: s.index } : {}),
    parameters: s.params.map((p) => ({ type: "text" as const, text: valores[i++], ...(p.name ? { parameter_name: p.name } : {}) })),
  }));
  const check = validateTemplateParams(Array.isArray(parameterSpec) ? (parameterSpec as ParamSlot[]) : [], components);
  if (!check.ok) return { ok: false, motivo: check.erros.join("; ") };
  return { ok: true, components, valores };
}

/** Corpo com as variáveis do BODY trocadas pelos valores, para o texto da mensagem na conversa. */
export function renderizarCorpo(components: unknown, parameterSpec: unknown, valores: readonly string[]): string {
  const corpo = corpoDoModelo(components);
  const slots = slotsPreenchiveis(parameterSpec) ?? [];
  let offset = 0;
  const doCorpo: string[] = [];
  for (const s of slots) {
    if (s.component === "body") doCorpo.push(...valores.slice(offset, offset + s.params.length));
    offset += s.params.length;
  }
  const nomes = templateVars(corpo);
  return corpo.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_m, v: string) => doCorpo[nomes.indexOf(v)] ?? "");
}
