/**
 * GT.6a (05 §8.2, GOV-04): helper único de escrita da trilha de ações sensíveis em `governance_events`.
 *
 * - `registrarEvento(tx, ev)` grava UMA linha com as colunas da GT.5 (`request_id`, `result`, `actor_role`)
 *   e o `motivo` condicional (obrigatório em switch, teto, fluxo, pausa, aprovacao, atribuicao e politica).
 *   Roda dentro da transação de quem chama quando a mudança é local (meta): se o insert falha, a
 *   transação inteira falha (fail-closed natural).
 * - Redaction por ALLOWLIST (não blocklist): para cada kind, só entram as chaves listadas em `CAMPOS`,
 *   cada uma com um validador de formato; valor que não passa no validador é descartado. Nunca entram
 *   token, segredo, telefone, e-mail, senha nem texto livre (o nome da campanha também fica fora).
 * - `motivo` (rev1): nos kinds meta, campanha_status e atribuicao (GT.8) só aceita um valor de `MOTIVOS` (lista
 *   fechada por kind); fora da lista vira null, com log (sem o valor). Kind futuro sem lista fechada passa por
 *   `redigirTexto` (e-mail, telefone, token, JWT e URL com query viram "[removido]"). Os 5 kinds antigos
 *   (switch, teto, fluxo, pausa, aprovacao) não passam por este helper: seus escritores gravam por SQL próprio.
 * - Chave `GOV_AUDIT_PERSIST_ENABLED` ("1" liga, desligada por padrão): desligada, `registrarEvento` não
 *   grava nada e os chamadores seguem o caminho de hoje, sem tocar no banco (teste "desligada = igual").
 *
 * Targets novos têm prefixo próprio (`trafego_meta:<conta>`, `trafego_status:<nivel>:<id>`): não colidem com
 * os leitores que filtram por target sem kind (instagram/igConnection.ts: target = id do fluxo;
 * whatsapp/descadastroConfirmacao.ts: target LIKE 'contact_suppression:%'; qrRiskAcceptance: 'qr_risco:%').
 *
 * Pausa/ativação de campanha (ação externa, Meta): ver traffic/traffic.write.ts. Com a chave ligada é
 * fail-closed (sem o evento `solicitado` gravado, a Meta não é chamada). O conflito com o princípio do hub
 * "pausa nunca barrada pela nossa prudência" (PLANO_HUB.md:2938, princípio 14) fica para a D-08 c; se o dono
 * escolher fail-open, só o passo 1 de traffic.write.ts muda ("tenta gravar, segue e alerta").
 */
import type { Prisma } from "@prisma/client";
import { logger } from "../../utils/logger.js";

export type KindEvento = "meta" | "campanha_status" | "atribuicao";
export type ResultadoEvento = "ok" | "falhou" | "negado" | "solicitado";

/** Quem pode gravar: o `prisma` ou o `tx` de uma transação interativa. */
export type TrilhaDb = Pick<Prisma.TransactionClient, "$queryRaw">;

export interface EventoSensivel {
  kind: KindEvento;
  organizationId: string | null | undefined;
  clientId?: string | null;
  /** null = sistema */
  actorUserId: string | null;
  actorRole: string | null | undefined;
  target: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  motivo?: string | null;
  result: ResultadoEvento;
  requestId: string | null | undefined;
}

export class TrilhaInvalidaError extends Error {
  constructor(msg: string) {
    super(`[trilha] ${msg}`);
    this.name = "TrilhaInvalidaError";
  }
}

/** `GOV_AUDIT_PERSIST_ENABLED` = "1" liga a gravação da trilha (05 §11). */
export function trilhaPersistenteLigada(): boolean {
  return process.env.GOV_AUDIT_PERSIST_ENABLED === "1";
}

// ---------------------------------------------------------------------------
// Redaction (allowlist por kind)
// ---------------------------------------------------------------------------
type Validador = (v: unknown) => boolean;
const numero: Validador = (v) => v === null || (typeof v === "number" && Number.isFinite(v));
const booleano: Validador = (v) => typeof v === "boolean";
/** Status da Meta e afins: só maiúsculas e sublinhado (ACTIVE, PAUSED, CAMPAIGN_PAUSED...). */
const statusMeta: Validador = (v) => v === null || (typeof v === "string" && /^[A-Z_]{1,40}$/.test(v));
const idNumerico: Validador = (v) => typeof v === "string" && /^\d{1,30}$/.test(v);
const contaAds: Validador = (v) => typeof v === "string" && /^act_\d{3,25}$/.test(v);
const nivel: Validador = (v) => v === "campanha" || v === "conjunto" || v === "anuncio";
const tipoResultado: Validador = (v) => typeof v === "string" && /^[a-z_]{1,20}$/.test(v);
/** Código de erro nosso (META_INDISPONIVEL, TOKEN_INVALIDO...), nunca a mensagem da Meta. */
const codigo: Validador = (v) => typeof v === "string" && /^[A-Z_]{1,40}$/.test(v);
/** Id de linha do banco (cuid e ids de teste com prefixo): só letras, dígitos, hífen e sublinhado. */
const idLinha: Validador = (v) => v === null || (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v));
const papelAtribuicao: Validador = (v) => v === "TITULAR" || v === "SUBSTITUTO" || v === "APOIO";
const operacaoAtribuicao: Validador = (v) =>
  v === "atribuir" || v === "transferir" || v === "encerrar" || v === "substituto";
/** Instante ISO-8601 UTC com ms (Date.toISOString), ou null (vigência sem fim). */
const instante: Validador = (v) => v === null || (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v));
/** Chaves de módulo do AccessMap (minúsculas): lista curta, sem texto livre. */
const modulos: Validador = (v) =>
  Array.isArray(v) && v.length <= 40 && v.every((m) => typeof m === "string" && /^[a-z_]{1,30}(:[a-z_]{1,30})?$/.test(m));

const CAMPOS: Record<KindEvento, Record<string, Validador>> = {
  // 05 §8.2: "para meta, os números da meta" (+ reset e a conta, que não é dado pessoal)
  meta: {
    conta: contaAds,
    reset: booleano,
    tipoResultado,
    custoMeta: numero,
    verbaMes: numero,
    metaResultadosMes: numero,
  },
  // 05 §8.2: {nivel, id, de, para, efetivo} (os campos que traffic.write.ts já manda ao log), + status/código
  campanha_status: {
    conta: contaAds,
    nivel,
    id: idNumerico,
    de: statusMeta,
    para: statusMeta,
    efetivo: statusMeta,
    status: statusMeta,
    code: codigo,
  },
  // GT.8 (05 §8.2: atribuição): ids, papel, vigência e módulos. Nome, e-mail e texto livre do usuário nunca entram.
  atribuicao: {
    operacao: operacaoAtribuicao,
    assignmentId: idLinha,
    encerradaId: idLinha,
    role: papelAtribuicao,
    userId: idLinha,
    validFrom: instante,
    validUntil: instante,
    modules: modulos,
  },
};

/** Só as chaves permitidas para o kind, com valor no formato esperado. Todo o resto é descartado. */
export function redigir(kind: KindEvento, v: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (v === null || v === undefined || typeof v !== "object" || Array.isArray(v)) return null;
  const permitidos = CAMPOS[kind];
  if (!permitidos) throw new TrilhaInvalidaError(`kind sem allowlist: ${kind}`);
  const out: Record<string, unknown> = {};
  for (const [k, ok] of Object.entries(permitidos)) {
    if (Object.prototype.hasOwnProperty.call(v, k) && ok(v[k])) out[k] = v[k];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Motivo: lista fechada por kind; texto livre (kinds futuros) com redaction
// ---------------------------------------------------------------------------
/**
 * GT.8: motivos de atribuição (lista fechada; o rótulo para pessoa fica na tela, GT.27b). `backfill` é só do
 * script da GT.10b.
 */
export const MOTIVOS_ATRIBUICAO = [
  "inicio_atendimento",
  "transferencia_carteira",
  "reorganizacao_equipe",
  "desligamento",
  "ferias",
  "licenca",
  "cobertura_temporaria",
  "fim_cobertura",
  "cliente_encerrado",
  "correcao_cadastro",
  "backfill",
] as const;
export type MotivoAtribuicao = (typeof MOTIVOS_ATRIBUICAO)[number];

/** Motivos aceitos por kind. Kind aqui listado nunca grava texto livre no motivo. */
export const MOTIVOS: Partial<Record<string, readonly string[]>> = {
  meta: ["ajuste_meta", "reset"],
  campanha_status: ["pausa_manual", "ativacao_manual"],
  // GT.8: o mesmo código vai para gov_assignments.motivo/end_motivo (o serviço recusa fora da lista: 422).
  atribuicao: MOTIVOS_ATRIBUICAO,
};

const REMOVIDO = "[removido]";
const PADROES_TEXTO: RegExp[] = [
  // URL com query (pode levar token ou dado pessoal)
  /\bhttps?:\/\/[^\s?#]*\?[^\s]*/gi,
  // JWT
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g,
  // Bearer <token>
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  // access_token=..., token: ..., senha=..., secret=...
  /\b(?:access_token|token|senha|password|secret|api_key|apikey)\s*[=:]\s*[^\s&;,]+/gi,
  // token da Meta
  /\bEAA[A-Za-z0-9]{8,}/g,
  // e-mail
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g,
  // telefone E.164 e BR: +55 (11) 98765-4321, 11987654321, (11) 3456-7890, +14155552671
  /(?:\+?\d{1,3}[\s.-]?)?\(?\d{2,3}\)?[\s.-]?9?[\s.-]?\d{4}[\s.-]?\d{4}\b/g,
  /\+\d{8,15}\b/g,
];

/** Troca por "[removido]" e-mail, telefone (BR e E.164), token (EAA…, access_token=, Bearer, JWT) e URL com query. */
export function redigirTexto(texto: string): string {
  let out = texto;
  for (const re of PADROES_TEXTO) out = out.replace(re, REMOVIDO);
  return out;
}

/** Motivo que pode ir para o banco (null = sem motivo). */
export function motivoGravavel(kind: string, motivo: string | null | undefined): string | null {
  if (typeof motivo !== "string" || !motivo.trim()) return null;
  const m = motivo.trim();
  const lista = MOTIVOS[kind];
  if (lista) {
    if (lista.includes(m)) return m;
    logger.warn({ kind, tamanho: m.length }, "[trilha] motivo fora da lista fechada descartado");
    return null;
  }
  const r = redigirTexto(m).trim().slice(0, 500);
  return r || null;
}

// ---------------------------------------------------------------------------
// Escrita
// ---------------------------------------------------------------------------
const KINDS = new Set<string>(Object.keys(CAMPOS));
const MOTIVO_OBRIGATORIO = new Set(["switch", "teto", "fluxo", "pausa", "aprovacao", "atribuicao", "politica"]);
const RESULTADOS = new Set<string>(["ok", "falhou", "negado", "solicitado"]);
const REQUEST_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const PAPEL_RE = /^[A-Z_]{1,32}(:[A-Z_]{1,32})?$/;
const TARGET_RE = /^(?:(?:trafego_meta|trafego_status):[A-Za-z0-9_:]{1,120}|atribuicao:[A-Za-z0-9_-]{1,64})$/;

/**
 * Grava o evento (com a chave ligada) e devolve o id; com a chave desligada não grava e devolve null.
 * Lança se o evento for inválido ou se o insert falhar: o chamador decide (fail-closed).
 */
export async function registrarEvento(tx: TrilhaDb, ev: EventoSensivel): Promise<bigint | null> {
  if (!trilhaPersistenteLigada()) return null;
  if (!KINDS.has(ev.kind)) throw new TrilhaInvalidaError(`kind não suportado: ${String(ev.kind)}`);
  if (!ev.organizationId) throw new TrilhaInvalidaError("organização obrigatória nos kinds novos");
  if (!RESULTADOS.has(ev.result)) throw new TrilhaInvalidaError("result inválido");
  if (!TARGET_RE.test(ev.target)) throw new TrilhaInvalidaError("target fora do padrão");
  const motivo = motivoGravavel(ev.kind, ev.motivo);
  if (!motivo && MOTIVO_OBRIGATORIO.has(ev.kind)) throw new TrilhaInvalidaError("motivo obrigatório");
  const requestId = ev.requestId && REQUEST_ID_RE.test(ev.requestId) ? ev.requestId : null;
  const actorRole = ev.actorRole && PAPEL_RE.test(ev.actorRole) ? ev.actorRole : null;
  const before = redigir(ev.kind, ev.before);
  const after = redigir(ev.kind, ev.after);
  const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO governance_events
      (organization_id, client_id, actor_user_id, kind, target, before, after, motivo, result, request_id, actor_role)
    VALUES (${ev.organizationId}, ${ev.clientId ?? null}, ${ev.actorUserId}, ${ev.kind}, ${ev.target},
            ${before === null ? null : JSON.stringify(before)}::jsonb, ${after === null ? null : JSON.stringify(after)}::jsonb,
            ${motivo}, ${ev.result}, ${requestId}, ${actorRole})
    RETURNING id`;
  return rows[0]?.id ?? null;
}

export const alvoMeta = (conta: string): string => `trafego_meta:${conta}`;
export const alvoStatus = (nivelAlvo: string, id: string): string => `trafego_status:${nivelAlvo}:${id}`;
/** GT.8: alvo do evento de atribuição = o cliente. */
export const alvoAtribuicao = (clientId: string): string => `atribuicao:${clientId}`;
