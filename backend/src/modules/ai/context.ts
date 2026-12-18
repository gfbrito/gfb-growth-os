/**
 * Montador do contexto enviado à IA (6.4, D34: sim à IA, SEM telefone).
 *
 * Lista FECHADA de campos permitidos: só sai do lead o que está em AI_CONTEXT_FIELDS, lido campo a campo.
 * Telefone, e-mail, CPF, endereço, data de nascimento e sobrenome não estão na lista e nunca saem; um campo
 * novo no lead também não sai até alguém o colocar na lista (e passar pela revisão LGPD).
 * Texto livre (mensagens e textos do anúncio) passa por máscara de e-mail, CPF e telefone, e do sobrenome do lead.
 * O lead vira um código (`lead_<hex>`): HMAC-SHA256 do id com chave derivada de APP_ENCRYPTION_KEY por HKDF,
 * estável por lead e irreversível sem a chave do servidor. Sem a chave, recusa (não cai para hash puro).
 * O resultado traz só os NOMES dos campos enviados, para a auditoria (log `ai=context`, sem valores).
 * Atrás de AI_CONTEXT_ENABLED=1, desligada por padrão. Pura, exceto a leitura da chave em `aiLeadRefKey`.
 */
import { createHmac, hkdfSync } from "node:crypto";
import { parseEncryptionKey } from "../../utils/crypto.js";
import type { AiRequest } from "./client.js";

export function aiContextEnabled(): boolean {
  return process.env.AI_CONTEXT_ENABLED === "1";
}

export class AiContextError extends Error {
  constructor(public readonly code: "DISABLED" | "NO_KEY" | "INPUT") {
    super(`contexto de IA: ${code}`);
  }
}

/**
 * Campos que podem sair do lead, com o nome usado no contexto. Mudar esta lista exige revisão LGPD (D34).
 * `firstName` é derivado de `name` (só o primeiro nome); o resto é lido com o mesmo nome no lead.
 */
export const AI_CONTEXT_FIELDS = {
  firstName: "primeiro_nome",
  temperature: "temperatura",
  stage: "etapa",
  origin: "origem",
  originType: "tipo_origem",
  adTitle: "titulo_anuncio",
  adBody: "texto_anuncio",
  utmSource: "utm_source",
  utmMedium: "utm_medium",
  utmCampaign: "utm_campaign",
  utmContent: "utm_content",
  utmTerm: "utm_term",
} as const;
export type AiContextField = keyof typeof AI_CONTEXT_FIELDS;
/** Campos de texto livre: passam pela máscara antes de sair. */
const FREE_TEXT: ReadonlySet<AiContextField> = new Set(["adTitle", "adBody", "utmCampaign", "utmContent", "utmTerm"]);
/** Teto por campo, para um campo grande não comer o espaço da conversa. */
export const MAX_FIELD_CHARS = 300;
export const DEFAULT_MAX_CHARS = 6000;
export const MIN_MAX_CHARS = 500;
export const MAX_MAX_CHARS = 50_000;

export type AiContextMessage = { from: "lead" | "empresa"; text: string };
export type AiContextInput = {
  clientId: string;
  /** O lead inteiro pode vir aqui: só os campos da lista são lidos. */
  lead: { id: string } & Record<string, unknown>;
  /** Mensagens em ordem cronológica (mais antiga primeiro). */
  messages?: readonly AiContextMessage[];
  /** Subconjunto da lista para esta chamada (ex.: a 6.5 sem nome, por viés). Ausente = toda a lista. */
  fields?: readonly AiContextField[];
  maxChars?: number;
};
export type AiContextMasked = { telefone: number; email: number; cpf: number; sobrenome: number };
export type AiContext = {
  leadRef: string;
  text: string;
  /** Só os nomes dos campos que saíram (auditoria). Inclui `lead_ref` e `mensagens` quando enviados. */
  sentFields: string[];
  truncated: boolean;
  omittedMessages: number;
  masked: AiContextMasked;
};

const HKDF_INFO = "growthos:ai-lead-ref";
let keyCache: { raw: string; key: Buffer } | null = null;

/** Chave do pseudônimo, derivada de APP_ENCRYPTION_KEY (sem segredo novo). Sem chave, lança. */
export function aiLeadRefKey(raw: string | undefined = process.env.APP_ENCRYPTION_KEY): Buffer {
  const v = (raw ?? "").trim();
  if (keyCache && keyCache.raw === v) return keyCache.key;
  const master = parseEncryptionKey(v);
  if (!master) throw new AiContextError("NO_KEY");
  const key = Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), HKDF_INFO, 32));
  keyCache = { raw: v, key };
  return key;
}

/** Código estável do lead; o cliente entra no HMAC para o mesmo id não casar entre clientes. */
export function aiLeadRef(clientId: string, leadId: string, key: Buffer): string {
  return `lead_${createHmac("sha256", key).update(`ai-lead:${clientId}:${leadId}`, "utf8").digest("hex").slice(0, 20)}`;
}

// E-mail, inclusive com espaço em volta de @ e do ponto ("ana @ gmail.com", "ana@gmail. com").
const TLD = "(?:com|net|org|edu|gov|info|biz|io|me|co|app|dev|br|pt|us|uk|ar|mx|es)";
const EMAIL = new RegExp(
  `[\\p{L}\\p{N}_%+-]+(?:\\s*\\.\\s*[\\p{L}\\p{N}_%+-]+)*\\s*@\\s*[\\p{L}\\p{N}-]+(?:\\.[\\p{L}\\p{N}-]+|\\s*\\.\\s*${TLD}(?![\\p{L}\\p{N}]))+`, "giu");
// E-mail escrito: "fulano arroba gmail ponto com", "ana(arroba)gmail.com", "ana [at] gmail [dot] com", "ana at gmail dot com".
const AT = String.raw`(?:\(\s*(?:at|arroba)\s*\)|\[\s*(?:at|arroba)\s*\]|\barroba\b|\bat\b)`;
const DOT = String.raw`(?:\(\s*(?:dot|ponto)\s*\)|\[\s*(?:dot|ponto)\s*\]|\bdot\b|\bponto\b|\.)`;
const EMAIL_FALADO = new RegExp(`[\\p{L}\\p{N}._%+-]+\\s*${AT}\\s*[\\p{L}\\p{N}-]+(?:\\s*${DOT}\\s*[\\p{L}\\p{N}-]+)+`, "giu");
// CPF com pontuação (000.000.000-00, 000 000 000 00).
const CPF = /(?<![\p{N}])\d{3}[.\s]?\d{3}[.\s]?\d{3}[-.\s]?\d{2}(?![\p{N}])/gu;
// Sequência de 8+ dígitos com até 3 separadores entre eles (+ ( ) espaço ponto vírgula barra sublinhado e hífens,
// inclusive meia-risca e travessão): telefone em qualquer formato (+55, com e sem DDD, "11 98765 - 4321").
// CEP e números longos também somem, de propósito. Datas comuns são protegidas antes (DATA).
const NUMERO = /(?:\+\s*)?\(?\d(?:[\s.,()/_\-‐‑‒–—−]{0,3}\d){7,}\)?/g;
// Datas úteis para qualificar: dd/mm, dd/mm/aa, dd/mm/aaaa e aaaa-mm-dd. Não viram [telefone].
const DATA = /(?<!\d)(?:(?:0?[1-9]|[12]\d|3[01])\/(?:0?[1-9]|1[0-2])(?:\/(?:\d{4}|\d{2}))?|(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?![\d/-])/g;
const PH_OPEN = "\uE000";
const PH_CLOSE = "\uE001";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Máscara de dado pessoal em texto livre. `surnames`: sobrenomes do lead, mascarados como palavra inteira. */
export function maskFreeText(input: string, surnames: readonly string[] = [], counts?: AiContextMasked): string {
  const c = counts ?? { telefone: 0, email: 0, cpf: 0, sobrenome: 0 };
  // NFKC: dígitos de largura total e similares viram ASCII antes das máscaras. Marcadores privados do texto saem.
  let s = input.normalize("NFKC").replace(/[\uE000-\uE0FF]/g, "")
    .replace(EMAIL, () => { c.email++; return "[email]"; })
    .replace(EMAIL_FALADO, () => { c.email++; return "[email]"; });
  const datas: string[] = [];
  s = s.replace(DATA, (m) => { if (datas.length >= 0xef) return m; datas.push(m); return `${PH_OPEN}${String.fromCharCode(0xe010 + datas.length - 1)}${PH_CLOSE}`; });
  s = s.replace(CPF, (m) => {
      // 11 dígitos puros sem pontuação podem ser telefone com DDD: só vira [cpf] quando tem a forma do CPF.
      if (/^\d{11}$/.test(m)) return m;
      c.cpf++; return "[cpf]";
    })
    .replace(NUMERO, (m) => {
      const digits = m.replace(/\D/g, "").length;
      if (digits < 8) return m;
      c.telefone++; return "[telefone]";
    });
  if (datas.length) s = s.replace(/\uE000([\uE010-\uE0FF])\uE001/g, (_, ch: string) => datas[ch.charCodeAt(0) - 0xe010] ?? "");
  for (const sn of surnames) {
    if (sn.length < 3) continue;
    s = s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(sn)}(?![\\p{L}\\p{N}])`, "giu"), () => { c.sobrenome++; return "[sobrenome]"; });
  }
  return s;
}

/** Primeiro nome: primeira palavra com letra, só letras, hífen e apóstrofo; o resto do nome nunca sai. */
export function firstNameOf(name: unknown): { first: string | null; surnames: string[] } {
  if (typeof name !== "string") return { first: null, surnames: [] };
  const words = name.normalize("NFC").trim().split(/\s+/).filter(Boolean);
  const first = words[0] && /^[\p{L}][\p{L}'’-]*$/u.test(words[0]) ? words[0].slice(0, 40) : null;
  const surnames = words.slice(1).map((w) => w.replace(/[^\p{L}'’-]/gu, "")).filter((w) => w.length >= 3);
  return { first, surnames };
}

/** Corta em code points (não parte emoji) e marca o corte. */
function cut(s: string, max: number): string {
  const cps = Array.from(s);
  return cps.length <= max ? s : `${cps.slice(0, Math.max(0, max - 1)).join("")}…`;
}
const len = (s: string) => Array.from(s).length;
const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();

/**
 * Monta o contexto. Ordem fixa: cabeçalho com o código do lead e os campos (ordem da lista), depois a conversa.
 * Corte previsível: os campos ficam sempre (cada um até MAX_FIELD_CHARS); da conversa entram as mensagens mais
 * recentes que couberem inteiras, e a mais recente que não couber sozinha é cortada no fim. As mais antigas saem
 * primeiro, com a linha "[N mensagens anteriores omitidas]".
 */
export function buildAiContext(input: AiContextInput, deps: { key: Buffer; enabled?: () => boolean }): AiContext {
  if (!(deps.enabled ?? aiContextEnabled)()) throw new AiContextError("DISABLED");
  const leadId = input.lead?.id;
  if (typeof input.clientId !== "string" || !input.clientId || typeof leadId !== "string" || !leadId) throw new AiContextError("INPUT");
  const maxChars = input.maxChars ?? DEFAULT_MAX_CHARS;
  if (!Number.isSafeInteger(maxChars) || maxChars < MIN_MAX_CHARS || maxChars > MAX_MAX_CHARS) throw new AiContextError("INPUT");
  const wanted = new Set<AiContextField>(input.fields ?? (Object.keys(AI_CONTEXT_FIELDS) as AiContextField[]));
  for (const f of wanted) if (!Object.prototype.hasOwnProperty.call(AI_CONTEXT_FIELDS, f)) throw new AiContextError("INPUT");

  const masked: AiContextMasked = { telefone: 0, email: 0, cpf: 0, sobrenome: 0 };
  const { first, surnames } = firstNameOf(input.lead.name);
  const leadRef = aiLeadRef(input.clientId, leadId, deps.key);
  const lines = [`lead_ref: ${leadRef}`];
  const sentFields = ["lead_ref"];
  for (const field of Object.keys(AI_CONTEXT_FIELDS) as AiContextField[]) {
    if (!wanted.has(field)) continue;
    const raw = field === "firstName" ? first : input.lead[field];
    if (typeof raw !== "string") continue;
    let value = oneLine(raw);
    // Todo campo passa pela máscara (um "nome" que é telefone vira [telefone] e é descartado abaixo).
    value = maskFreeText(value, surnames, masked);
    if (field === "firstName" && !/^[\p{L}]/u.test(value)) continue;
    if (!FREE_TEXT.has(field)) value = value.slice(0, 60);
    value = cut(value, MAX_FIELD_CHARS);
    if (!value) continue;
    lines.push(`${AI_CONTEXT_FIELDS[field]}: ${value}`);
    sentFields.push(AI_CONTEXT_FIELDS[field]);
  }
  let text = lines.join("\n");
  if (len(text) > maxChars) text = cut(text, maxChars); // só com maxChars mínimo e campos no teto

  const msgs = (input.messages ?? []).filter((m) => m && typeof m.text === "string" && (m.from === "lead" || m.from === "empresa"))
    .map((m) => `[${m.from}] ${maskFreeText(oneLine(m.text), surnames, masked)}`)
    .filter((l) => !/^\[\w+\] $/.test(l));
  let truncated = false;
  let omitted = 0;
  if (msgs.length) {
    const head = "\nconversa:";
    const note = (n: number) => `\n[${n} mensagens anteriores omitidas]`;
    // Espaço da conversa já descontando o cabeçalho e a maior nota de omissão possível.
    let room = maxChars - len(text) - len(head) - len(note(msgs.length));
    const kept: string[] = [];
    let firstKept = msgs.length;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const l = `\n${msgs[i]}`;
      if (len(l) <= room) { kept.unshift(l); room -= len(l); firstKept = i; continue; }
      // Só a mais recente pode sair cortada; as demais saem inteiras ou não saem.
      if (!kept.length && room > 20) { kept.unshift(cut(l, room)); truncated = true; firstKept = i; }
      break;
    }
    omitted = firstKept;
    if (omitted > 0) truncated = true;
    if (kept.length) {
      text += head + (omitted ? note(omitted) : "") + kept.join("");
      sentFields.push("mensagens");
    }
  }
  const ctx: AiContext = { leadRef, text, sentFields, truncated, omittedMessages: omitted, masked };
  built.set(ctx, { leadId, surnames });
  return ctx;
}

/** Linha de auditoria: só nomes de campos e contagens, nunca valores. */
export type AiContextAudit = { leadRef: string; campos: string[]; truncado: boolean; omitidas: number; mascarados: AiContextMasked };
export function contextAudit(ctx: AiContext): AiContextAudit {
  return { leadRef: ctx.leadRef, campos: [...ctx.sentFields], truncado: ctx.truncated, omitidas: ctx.omittedMessages, mascarados: { ...ctx.masked } };
}

const built = new WeakMap<AiContext, { leadId: string; surnames: string[] }>();
const fromBuilder = new WeakSet<object>();

/** O pedido veio de `toAiRequest` sobre um contexto do montador (objeto congelado, não alterável depois). */
export function isBuiltContextRequest(request: object): boolean {
  return fromBuilder.has(request);
}

/**
 * Ponto de integração com o cliente da 6.2: o contexto vai como única mensagem do usuário, a instrução no `system`
 * (também mascarada). O pedido sai congelado e marcado; o cliente recusa pedido com dado de lead (leadId ou
 * contextAudit) que não tenha vindo daqui. A auditoria segue junto e o cliente registra `ai=context` (só nomes).
 * Ninguém chama ainda (6.5).
 */
export function toAiRequest(ctx: AiContext, args: { organizationId: string; clientId: string; system: string; maxTokens: number; model?: string; maxRetries?: number }): AiRequest {
  const meta = built.get(ctx);
  if (!meta) throw new AiContextError("INPUT");
  const message = Object.freeze({ role: "user" as const, content: ctx.text });
  const audit = contextAudit(ctx);
  Object.freeze(audit.campos); Object.freeze(audit.mascarados); Object.freeze(audit);
  const request: AiRequest = Object.freeze({
    organizationId: args.organizationId, clientId: args.clientId, maxTokens: args.maxTokens, leadId: meta.leadId,
    system: maskFreeText(args.system, meta.surnames),
    messages: Object.freeze([message]) as unknown as AiRequest["messages"],
    contextAudit: audit,
    ...(args.model !== undefined ? { model: args.model } : {}),
    ...(args.maxRetries !== undefined ? { maxRetries: args.maxRetries } : {}),
  });
  fromBuilder.add(request);
  return request;
}
