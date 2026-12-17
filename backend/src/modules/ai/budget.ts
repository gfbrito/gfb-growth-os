/**
 * 6.3: teto mensal de IA por cliente e global, em US$ (a Anthropic cobra em dólar, C51/D81).
 * Atrás de AI_BUDGET_ENABLED=1; ausente, o cliente da 6.2 segue igual.
 *
 * Sem migração: a configuração fica em app_settings de `_system` (nunca na organização do cliente).
 * - `ai.budget` = { globalUsd, fxBrlPerUsd?, marginPct?, por, motivo, em }: teto global do mês e o câmbio
 *   digitado pelo OWNER com margem, que só serve para mostrar o valor em reais como estimativa.
 * - `ai.budget.client:<clientId>` = { capUsd, por, motivo, em }: teto do mês do cliente.
 * - `ai.paused.client:<clientId>` = { desligado, motivo, por, em }: suspensão do cliente ao bater o teto.
 * Teto ausente ou inválido = 0 = chamada recusada (nasce fechado, L580).
 *
 * Reserva (budget.store.ts): antes de cada tentativa grava o custo máximo estimado da tentativa como reserva
 * aberta em app_settings (`ai.reserva:<id>`), numa transação com trava consultiva única; ai_usage.cost_usd
 * recebe só o custo real do `usage`, na mesma transação que fecha a reserva. Tempo limite, falha de rede e
 * reserva órfã vencida viram possível cobrança num contador à parte (`ai.possivel:<cliente>:<AAAA-MM>`),
 * que conta no teto (R3 da 6.2).
 * Este arquivo é puro: sem banco, sem env global e sem logger.
 */
import { Prisma } from "@prisma/client";
import type { AiPrices } from "../../config/aiSchema.js";

export function aiBudgetEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AI_BUDGET_ENABLED === "1";
}

export const MAX_TOKENS_CAP_PADRAO = 4096;
/** R4: teto do maxTokens por chamada (AI_MAX_TOKENS_CAP, 1 a 64000, padrão 4096). Valor torto vale o padrão. */
export function maxTokensCap(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.AI_MAX_TOKENS_CAP);
  return env.AI_MAX_TOKENS_CAP && Number.isSafeInteger(n) && n >= 1 && n <= 64_000 ? n : MAX_TOKENS_CAP_PADRAO;
}

export const CHAVE_BUDGET = "ai.budget";
export const PREFIXO_TETO_CLIENTE = "ai.budget.client:";
export const PREFIXO_PAUSA_CLIENTE = "ai.paused.client:";
export const chaveTetoCliente = (clientId: string) => `${PREFIXO_TETO_CLIENTE}${clientId}`;
export const chavePausaCliente = (clientId: string) => `${PREFIXO_PAUSA_CLIENTE}${clientId}`;
/** Aviso ao operador quando o uso do mês cruza esta fração do teto. */
export const FRACAO_AVISO = 0.8;
/** Teto das esperas entre tentativas; Retry-After acima disso recusa a nova tentativa (R1). */
export const ESPERA_MAX_MS = 60_000;

export type BudgetGlobal = { globalUsd: Prisma.Decimal; fxBrlPerUsd: Prisma.Decimal | null; marginPct: Prisma.Decimal | null };

const dec = (v: unknown): Prisma.Decimal | null => {
  if (typeof v !== "number" && typeof v !== "string") return null;
  try {
    const d = new Prisma.Decimal(v);
    return d.isFinite() && !d.isNegative() ? d : null;
  } catch { return null; }
};
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** `ai.budget`; torto ou ausente = teto global 0. */
export function parseBudgetGlobal(v: unknown): BudgetGlobal {
  const o = obj(v);
  return { globalUsd: dec(o?.globalUsd) ?? new Prisma.Decimal(0), fxBrlPerUsd: dec(o?.fxBrlPerUsd), marginPct: dec(o?.marginPct) };
}
/** `ai.budget.client:<id>`; torto ou ausente = teto 0. */
export function parseTetoCliente(v: unknown): Prisma.Decimal {
  return dec(obj(v)?.capUsd) ?? new Prisma.Decimal(0);
}
/** Só `desligado === true` suspende; retomar é gravar `desligado: false` (ação humana). */
export function clientePausado(v: unknown): boolean {
  return obj(v)?.desligado === true;
}

/**
 * Custo máximo de uma tentativa, em US$: entrada limitada pelos bytes UTF-8 do pedido (o tokenizador não
 * gera mais tokens que bytes) mais 256 de folga, na tarifa de entrada mais cara (comum ou cache), e a saída
 * inteira em maxTokens. Por ser teto, a reserva nunca fica abaixo do custo real.
 */
export function estimateMaxCostUsd(payload: string, maxTokens: number, prices: AiPrices): Prisma.Decimal {
  const inputTokens = Buffer.byteLength(payload, "utf8") + 256;
  const inputRate = Prisma.Decimal.max(prices.input, prices.cacheRead, prices.cacheWrite);
  return new Prisma.Decimal(inputTokens).mul(inputRate)
    .plus(new Prisma.Decimal(maxTokens).mul(prices.output))
    .div(1_000_000).toDecimalPlaces(8, Prisma.Decimal.ROUND_UP);
}

/** Retry-After em segundos ou data HTTP (R1). Ausente ou torto = null. */
export function parseRetryAfter(header: string | null | undefined, now: Date): number | null {
  if (!header) return null;
  const v = header.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.ceil(Number(v) * 1000);
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, t - now.getTime());
}

/**
 * Espera antes da tentativa `attempt + 1` (R1): exponencial com teto, metade fixa e metade aleatória,
 * nunca menor que o Retry-After. Retry-After acima do teto = null (não tenta de novo).
 */
export function retryDelayMs(attempt: number, baseMs: number, retryAfterMs: number | null, random: () => number): number | null {
  if (retryAfterMs != null && retryAfterMs > ESPERA_MAX_MS) return null;
  const exp = Math.min(baseMs * 2 ** attempt, ESPERA_MAX_MS);
  const jittered = Math.round(exp / 2 + random() * (exp / 2));
  return Math.min(ESPERA_MAX_MS, Math.max(jittered, retryAfterMs ?? 0));
}

/** "US$ 12,34" (2 casas, arredonda para cima para não esconder centavo gasto). */
export const usd = (d: Prisma.Decimal) => `US$ ${d.toDecimalPlaces(2, Prisma.Decimal.ROUND_UP).toFixed(2).replace(".", ",")}`;
/** Estimativa em reais pelo câmbio e margem do OWNER; sem câmbio gravado, vazio. */
export function brlEstimate(d: Prisma.Decimal, g: Pick<BudgetGlobal, "fxBrlPerUsd" | "marginPct">): string {
  if (!g.fxBrlPerUsd) return "";
  const brl = d.mul(g.fxBrlPerUsd).mul(new Prisma.Decimal(1).plus((g.marginPct ?? new Prisma.Decimal(0)).div(100)));
  return ` (cerca de R$ ${brl.toDecimalPlaces(2, Prisma.Decimal.ROUND_UP).toFixed(2).replace(".", ",")}, estimativa)`;
}

export type BudgetIdentity = { organizationId: string; clientId: string; month: Date };
export type BudgetDenial = {
  /** NAO_CABE: a chamada não cabe no saldo, mas o uso registrado ainda não chegou ao teto (nada é pausado). */
  motivo: "SEM_TETO" | "CLIENTE_PAUSADO" | "TETO_CLIENTE" | "TETO_GLOBAL" | "NAO_CABE";
  /** Texto legível que vai no erro e no log. */
  texto: string;
  /** O que a recusa pausou agora (null = nada novo). */
  pausou: "cliente" | "global" | null;
  /** Mensagem para OPS_ALERT quando pausou algo (ou primeira recusa NAO_CABE do mês, ver budget.store.ts). */
  alerta?: { chave: string; mensagem: string };
  /** NAO_CABE: qual saldo faltou. */
  escopo?: "global" | "cliente";
};
export type BudgetAviso = { chave: string; mensagem: string };
export type ReserveResult =
  | { ok: true; avisos: BudgetAviso[]; reservaId: string }
  | { ok: false; denial: BudgetDenial };
export type Decisao = { ok: true; avisos: BudgetAviso[] } | { ok: false; denial: BudgetDenial };

/**
 * Persistência da reserva (versão com banco em budget.store.ts). A reserva fica fora de ai_usage:
 * ai_usage.cost_usd guarda só o custo real lido do `usage`.
 */
export interface AiBudgetStore {
  reserve(identity: BudgetIdentity, estimateUsd: Prisma.Decimal): Promise<ReserveResult>;
  /** Fecha a reserva e grava o custo real e os tokens em ai_usage, juntos. */
  settle(reservaId: string, identity: BudgetIdentity, costUsd: Prisma.Decimal, tokens: { inputTokens: bigint; outputTokens: bigint }): Promise<void>;
  /** Fecha a reserva sem custo (o provedor recusou com status HTTP). */
  release(reservaId: string, identity: BudgetIdentity): Promise<void>;
  /** Fecha a reserva e soma o valor ao contador de possível cobrança (tempo limite, rede, resposta ilegível). */
  keepAsPossibleCharge(reservaId: string, identity: BudgetIdentity): Promise<void>;
}

/** Reserva aberta há mais que isso é órfã (processo caiu): vira possível cobrança. Uma tentativa dura no máximo 120 s. */
export const RESERVA_PRAZO_MS = 10 * 60_000;

export const mesDe = (m: Date) => m.toISOString().slice(0, 7);

/**
 * Decide a reserva com os números lidos sob a trava.
 * - registrado = custo real (ai_usage) + possível cobrança; abertas = reservas ainda não fechadas.
 * - Pausa (global `ai.run` ou do cliente) só quando o REGISTRADO já chegou a 100% do teto.
 * - Antes disso, se registrado + abertas + estimativa não cabe, recusa só esta chamada (NAO_CABE), sem pausar.
 * Ordem: suspensão do cliente, teto ausente, teto global, teto do cliente, saldo global, saldo do cliente.
 */
export function decideReserve(a: {
  identity: BudgetIdentity;
  estimateUsd: Prisma.Decimal;
  global: BudgetGlobal;
  tetoCliente: Prisma.Decimal;
  pausado: boolean;
  registradoGlobal: Prisma.Decimal;
  abertasGlobal: Prisma.Decimal;
  registradoCliente: Prisma.Decimal;
  abertasCliente: Prisma.Decimal;
}): Decisao {
  const { identity: id, estimateUsd: est, global: g } = a;
  const m = mesDe(id.month);
  if (a.pausado) {
    return { ok: false, denial: { motivo: "CLIENTE_PAUSADO", pausou: null,
      texto: `IA do cliente ${id.clientId} suspensa pelo teto do mês; retomar é ação humana (subir o teto e liberar o cliente)` } };
  }
  if (g.globalUsd.lte(0) || a.tetoCliente.lte(0)) {
    return { ok: false, denial: { motivo: "SEM_TETO", pausou: null,
      texto: `sem teto de IA gravado (${g.globalUsd.lte(0) ? "global" : `cliente ${id.clientId}`}); o teto nasce 0 e só a agência grava o primeiro valor` } };
  }
  if (a.registradoGlobal.gte(g.globalUsd)) {
    const texto = `teto global de IA do mês ${m} atingido: ${usd(a.registradoGlobal)} registrados de ${usd(g.globalUsd)}${brlEstimate(g.globalUsd, g)}`;
    return { ok: false, denial: { motivo: "TETO_GLOBAL", pausou: "global", texto,
      alerta: { chave: `ai.budget.global.100:${m}`, mensagem: `IA: ${texto}. Toda chamada de IA foi pausada (chave ai.run). Para retomar: subir o teto em ai.budget e religar ai.run pelo runbook.` } } };
  }
  if (a.registradoCliente.gte(a.tetoCliente)) {
    const texto = `teto de IA do cliente ${id.clientId} no mês ${m} atingido: ${usd(a.registradoCliente)} registrados de ${usd(a.tetoCliente)}${brlEstimate(a.tetoCliente, g)}`;
    return { ok: false, denial: { motivo: "TETO_CLIENTE", pausou: "cliente", texto,
      alerta: { chave: `ai.budget.client.100:${id.clientId}:${m}`, mensagem: `IA: ${texto}. A IA deste cliente foi suspensa (${chavePausaCliente(id.clientId)}). Para retomar: subir o teto do cliente e liberar o cliente pelo runbook.` } } };
  }
  const usoGlobal = a.registradoGlobal.plus(a.abertasGlobal);
  const usoCliente = a.registradoCliente.plus(a.abertasCliente);
  const aposGlobal = usoGlobal.plus(est);
  const aposCliente = usoCliente.plus(est);
  if (aposGlobal.gt(g.globalUsd)) {
    return { ok: false, denial: { motivo: "NAO_CABE", pausou: null, escopo: "global",
      texto: `esta chamada não cabe no saldo global de IA do mês ${m}: reservaria até ${usd(est)}, com ${usd(usoGlobal)} já registrados ou reservados de ${usd(g.globalUsd)}; nada foi pausado` } };
  }
  if (aposCliente.gt(a.tetoCliente)) {
    return { ok: false, denial: { motivo: "NAO_CABE", pausou: null, escopo: "cliente",
      texto: `esta chamada não cabe no saldo de IA do cliente ${id.clientId} no mês ${m}: reservaria até ${usd(est)}, com ${usd(usoCliente)} já registrados ou reservados de ${usd(a.tetoCliente)}; nada foi pausado` } };
  }
  const avisos: BudgetAviso[] = [];
  const cruzou = (antes: Prisma.Decimal, depois: Prisma.Decimal, teto: Prisma.Decimal) =>
    antes.lt(teto.mul(FRACAO_AVISO)) && depois.gte(teto.mul(FRACAO_AVISO));
  if (cruzou(usoGlobal, aposGlobal, g.globalUsd)) {
    avisos.push({ chave: `ai.budget.global.80:${m}`,
      mensagem: `IA: 80% do teto global do mês ${m} (${usd(aposGlobal)} de ${usd(g.globalUsd)}${brlEstimate(g.globalUsd, g)}, com reservas em andamento). Em 100% toda chamada de IA para. Se precisar, suba o teto em ai.budget.` });
  }
  if (cruzou(usoCliente, aposCliente, a.tetoCliente)) {
    avisos.push({ chave: `ai.budget.client.80:${id.clientId}:${m}`,
      mensagem: `IA: cliente ${id.clientId} em 80% do teto do mês ${m} (${usd(aposCliente)} de ${usd(a.tetoCliente)}${brlEstimate(a.tetoCliente, g)}, com reservas em andamento). Em 100% a IA do cliente é suspensa. Se precisar, suba o teto do cliente.` });
  }
  return { ok: true, avisos };
}
