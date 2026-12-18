/** Ponto único de acesso à API Messages da Anthropic. Sem ferramentas ou envio automático. */
import { Prisma } from "@prisma/client";
import { aiClientEnabled, readAiConfig, type AiConfig, type AiPrices } from "../../config/aiSchema.js";
import {
  aiBudgetEnabled, estimateMaxCostUsd, maxTokensCap, parseRetryAfter, retryDelayMs,
  type AiBudgetStore, type BudgetIdentity,
} from "./budget.js";
import { isBuiltContextRequest, type AiContextAudit } from "./context.js";

export type AiUsage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
export type AiRequest = {
  organizationId: string;
  clientId: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  maxTokens: number;
  system?: string;
  /** 6.4: auditoria do contexto montado (só nomes de campos); o cliente registra `ai=context` a cada chamada. Não vai ao provedor. */
  contextAudit?: AiContextAudit;
  /** 6.4 (R4): lead cujo dado vai na chamada. Com leadId ou contextAudit, o pedido tem de vir de `toAiRequest`. */
  leadId?: string;
  /** 6.5/1: modelo desta chamada (ex.: o barato da qualificação); precisa de tarifa em AI_MODEL_PRICES_JSON. Ausente = AI_MODEL. */
  model?: string;
  /**
   * 6.5/1 (R1 da revisão): teto de novas tentativas DESTE pedido, nunca acima de AI_MAX_RETRIES. A qualificação manda 0:
   * cada HTTP passa pelo teto por lead e por lote da fila, e tempo limite ou rede não são repetidos (resultado incerto).
   */
  maxRetries?: number;
};
export interface AiDb {
  client: { findFirst(args: { where: { id: string; organizationId: string }; select: { id: true } }): Promise<{ id: string } | null> };
  aiUsage: { upsert(args: Prisma.AiUsageUpsertArgs): Promise<unknown> };
}
export class AiError extends Error {
  /** R1: espera pedida pelo provedor (Retry-After), em ms. */
  public retryAfterMs: number | null = null;
  constructor(
    public readonly code: "DISABLED" | "PAUSED" | "CLIENT" | "TIMEOUT" | "NETWORK" | "HTTP" | "RESPONSE" | "BUDGET",
    public readonly status?: number,
    /** 6.3: motivo legível (teto atingido, cliente suspenso, sem teto). */
    public readonly motivo?: string,
  ) {
    super(`IA: ${code}${status ? ` (${status})` : ""}${motivo ? ` - ${motivo}` : ""}`);
  }
}
/** Log estruturado injetável (6.3); em produção vai para o logger. */
export type AiLog = (level: "info" | "warn" | "error", fields: Record<string, unknown>, msg: string) => void;

/** Decimal evita erro de ponto flutuante antes do arredondamento da coluna (8 casas). */
export function calculateAiCost(usage: AiUsage, prices: AiPrices): Prisma.Decimal {
  return new Prisma.Decimal(usage.inputTokens).mul(prices.input)
    .plus(new Prisma.Decimal(usage.outputTokens).mul(prices.output))
    .plus(new Prisma.Decimal(usage.cacheReadTokens).mul(prices.cacheRead))
    .plus(new Prisma.Decimal(usage.cacheWriteTokens).mul(prices.cacheWrite))
    .div(1_000_000).toDecimalPlaces(8);
}

function parseResponse(value: unknown): { text: string; usage: AiUsage } {
  const body = value as { content?: Array<{ type?: string; text?: string }>; usage?: Record<string, unknown> } | null;
  if (!body || !Array.isArray(body.content) || !body.usage) throw new AiError("RESPONSE");
  const tokens = (key: string, optional = false): number => {
    const n = body.usage![key] ?? (optional ? 0 : undefined);
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new AiError("RESPONSE");
    return n;
  };
  const usage = {
    inputTokens: tokens("input_tokens"), outputTokens: tokens("output_tokens"),
    cacheReadTokens: tokens("cache_read_input_tokens", true), cacheWriteTokens: tokens("cache_creation_input_tokens", true),
  };
  return { text: body.content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join(""), usage };
}

export function createAiClient(deps: {
  db: AiDb;
  allowed: () => Promise<boolean>;
  fetch?: typeof globalThis.fetch;
  enabled?: () => boolean;
  config?: () => AiConfig;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** 6.3, todos atrás de AI_BUDGET_ENABLED. */
  budgetEnabled?: () => boolean;
  budget?: AiBudgetStore;
  maxTokensCap?: () => number;
  random?: () => number;
  alert?: (chave: string, mensagem: string) => void;
  log?: AiLog;
}) {
  const fetcher = deps.fetch ?? globalThis.fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return async (request: AiRequest) => {
    if (!(deps.enabled ?? aiClientEnabled)()) throw new AiError("DISABLED");
    const config = (deps.config ?? readAiConfig)();
    if (!request.organizationId || !request.clientId || !Number.isSafeInteger(request.maxTokens) || request.maxTokens < 1
      || !request.messages.length || request.messages.some((m) => !["user", "assistant"].includes(m.role) || typeof m.content !== "string")) {
      throw new AiError("CLIENT");
    }
    // R4 da 6.4: dado de lead só sai pelo montador de contexto (lista fechada e máscara).
    if ((request.leadId !== undefined || request.contextAudit !== undefined) && !isBuiltContextRequest(request)) throw new AiError("CLIENT");
    const model = request.model ?? config.model;
    if (typeof model !== "string" || !model || !Object.hasOwn(config.prices, model)) throw new AiError("CLIENT");
    const prices = config.prices[model];
    if (request.maxRetries !== undefined && (!Number.isSafeInteger(request.maxRetries) || request.maxRetries < 0)) throw new AiError("CLIENT");
    const maxRetries = Math.min(config.maxRetries, request.maxRetries ?? config.maxRetries);
    if (!await deps.db.client.findFirst({ where: { id: request.clientId, organizationId: request.organizationId }, select: { id: true } })) {
      throw new AiError("CLIENT");
    }
    const budgetOn = (deps.budgetEnabled ?? aiBudgetEnabled)();
    if (budgetOn) {
      if (!deps.budget) throw new AiError("DISABLED");
      // R4: maxTokens tem teto; acima dele a chamada é recusada antes de qualquer reserva.
      if (request.maxTokens > (deps.maxTokensCap ?? maxTokensCap)()) throw new AiError("CLIENT");
    }
    const payload = JSON.stringify({ model, max_tokens: request.maxTokens, messages: request.messages, system: request.system });
    const log: AiLog = deps.log ?? (() => undefined);
    if (request.contextAudit) {
      const a = request.contextAudit;
      // Auditoria LGPD (6.4): só os nomes dos campos e contagens, nunca valores.
      log("info", { ai: "context", clientId: request.clientId, organizationId: request.organizationId, leadRef: a.leadRef,
        campos: a.campos, truncado: a.truncado, omitidas: a.omitidas, mascarados: a.mascarados,
        ...(a.baseItens !== undefined ? { baseItens: a.baseItens } : {}) }, "IA: campos enviados no contexto");
    }
    for (let attempt = 0; ; attempt++) {
      if (!(deps.enabled ?? aiClientEnabled)()) throw new AiError("DISABLED");
      if (!await deps.allowed()) throw new AiError("PAUSED");
      const startedAt = (deps.now ?? (() => new Date()))();
      let reserva: Reserva | null = null;
      if (budgetOn) {
        const identity = { organizationId: request.organizationId, clientId: request.clientId, month: monthOf(startedAt) };
        const estimateUsd = estimateMaxCostUsd(payload, request.maxTokens, prices);
        const r = await deps.budget!.reserve(identity, estimateUsd);
        if (!r.ok) {
          log("warn", { ai: "budget_denied", motivo: r.denial.motivo, pausou: r.denial.pausou, clientId: identity.clientId, organizationId: identity.organizationId },
            `IA recusada: ${r.denial.texto}`);
          if (r.denial.alerta) deps.alert?.(r.denial.alerta.chave, r.denial.alerta.mensagem);
          throw new AiError("BUDGET", undefined, r.denial.texto);
        }
        for (const a of r.avisos) deps.alert?.(a.chave, a.mensagem);
        reserva = { id: r.reservaId, identity, estimateUsd };
      }
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let response: { text: string; usage: AiUsage };
      try {
        const operation = async () => {
          let res: Response;
          try {
            res = await fetcher("https://api.anthropic.com/v1/messages", {
              method: "POST", signal: controller.signal, redirect: "error",
              headers: { "content-type": "application/json", "x-api-key": config.apiKey, "anthropic-version": "2023-06-01" },
              body: payload,
            });
          } catch (error) {
            if (error instanceof TypeError) throw new AiError("NETWORK");
            throw error;
          }
          if (!res.ok) {
            // Falha ao descartar o corpo não pode transformar 4xx em erro repetível.
            void res.body?.cancel().catch(() => undefined);
            const e = new AiError("HTTP", res.status);
            if (budgetOn) e.retryAfterMs = parseRetryAfter(res.headers?.get("retry-after"), startedAt);
            throw e;
          }
          // O tempo limite cobre também a leitura do corpo.
          try { return parseResponse(await res.json()); }
          catch (error) {
            if (error instanceof TypeError) throw new AiError("NETWORK");
            throw new AiError("RESPONSE");
          }
        };
        response = await Promise.race([
          operation(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => { reject(new AiError("TIMEOUT")); controller.abort(); }, config.timeoutMs);
          }),
        ]);
      } catch (error) {
        const transient = error instanceof AiError && (error.code === "NETWORK" || error.code === "TIMEOUT"
          || (error.code === "HTTP" && (error.status === 429 || (error.status! >= 500 && error.status! <= 599))));
        if (reserva) await releaseOrKeep(reserva, error, deps.budget!, log, sleep);
        if (!transient || attempt >= maxRetries) throw error;
        // Limpa antes da espera para não abortar uma tentativa já encerrada.
        clearTimeout(timer);
        if (budgetOn) {
          // R1: Retry-After, variação e teto; Retry-After acima do teto não tenta de novo.
          const wait = retryDelayMs(attempt, config.retryBaseMs, (error as AiError).retryAfterMs, deps.random ?? Math.random);
          if (wait == null) throw error;
          await sleep(wait);
        } else {
          await sleep(Math.min(config.retryBaseMs * 2 ** attempt, 60_000));
        }
        continue;
      } finally { clearTimeout(timer); }
      const { usage } = response;
      const costUsd = calculateAiCost(usage, prices);
      const month = monthOf(startedAt);
      // O schema 6.1 não tem colunas de cache: entrada soma tokens normais + cache.
      const inputTokens = BigInt(usage.inputTokens) + BigInt(usage.cacheReadTokens) + BigInt(usage.cacheWriteTokens);
      const outputTokens = BigInt(usage.outputTokens);
      const identity = { organizationId: request.organizationId, clientId: request.clientId, month };
      if (reserva) {
        // Fecha a reserva e grava o custo real numa transação. R2 da 6.2: falhou, a reserva segue aberta até
        // vencer e virar possível cobrança; o custo real vai para o log; a resposta paga não é descartada.
        const rv = reserva;
        await withRetries(() => deps.budget!.settle(rv.id, rv.identity, costUsd, { inputTokens, outputTokens }), sleep).catch((err) => {
          log("error", { ai: "settle_pending", reservaId: rv.id, ...rv.identity, month: rv.identity.month.toISOString().slice(0, 10),
            costUsd: costUsd.toString(), inputTokens: inputTokens.toString(), outputTokens: outputTokens.toString(), err: (err as Error)?.message },
          "IA: acerto do custo pendente; a reserva vence e conta como possível cobrança");
          deps.alert?.(`ai.settle_pending:${request.clientId}`, `IA: custo real não gravado do cliente ${request.clientId} (${costUsd.toString()} US$). A reserva conta no teto como possível cobrança; lançar o custo em ai_usage pelo log ai=settle_pending.`);
        });
        return { ...response, model, costUsd, currency: "USD" as const };
      }
      // Upsert/increment atômico; erro de persistência nunca repete a chamada paga.
      await deps.db.aiUsage.upsert({
        where: { organizationId_clientId_month: identity },
        create: { ...identity, inputTokens, outputTokens, costUsd },
        update: { inputTokens: { increment: inputTokens }, outputTokens: { increment: outputTokens }, costUsd: { increment: costUsd } },
      });
      return { ...response, model, costUsd, currency: "USD" as const };
    }
  };
}

const monthOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

/** Até 3 tentativas com espera curta (gravação local, não chamada paga). */
async function withRetries(fn: () => Promise<void>, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (err) { if (i >= 2) throw err; await sleep(100 * (i + 1)); }
  }
}

type Reserva = { id: string; identity: BudgetIdentity; estimateUsd: Prisma.Decimal };

/**
 * Depois de uma tentativa sem resposta válida. HTTP com status é recusa do provedor, sem cobrança: fecha a
 * reserva sem custo. Tempo limite, rede ou resposta ilegível podem ter sido processados e cobrados: a reserva
 * vira possível cobrança, inclusive em dobro com a nova tentativa (R3 da 6.2). Falha ao gravar: a reserva
 * segue aberta e vira possível cobrança ao vencer.
 */
async function releaseOrKeep(reserva: Reserva, error: unknown, budget: AiBudgetStore, log: AiLog, sleep: (ms: number) => Promise<void>): Promise<void> {
  const fields = { reservaId: reserva.id, clientId: reserva.identity.clientId, organizationId: reserva.identity.organizationId, estimateUsd: reserva.estimateUsd.toString() };
  if (error instanceof AiError && error.code === "HTTP") {
    await withRetries(() => budget.release(reserva.id, reserva.identity), sleep).catch((err) =>
      log("warn", { ai: "release_failed", ...fields, err: (err as Error)?.message }, "IA: devolução da reserva falhou; ela vence e conta como possível cobrança"));
    return;
  }
  log("warn", { ai: "possible_charge", ...fields, code: error instanceof AiError ? error.code : "UNKNOWN" },
    "IA: tentativa sem resposta; reserva contada como possível cobrança");
  await withRetries(() => budget.keepAsPossibleCharge(reserva.id, reserva.identity), sleep).catch((err) =>
    log("warn", { ai: "possible_charge_failed", ...fields, err: (err as Error)?.message }, "IA: reserva segue aberta até vencer"));
}

/** Entrada de produção; imports tardios permitem testes sem banco nem env global. */
export async function runAi(request: AiRequest) {
  if (!aiClientEnabled()) throw new AiError("DISABLED");
  const [{ prisma }, { aiRunAllowed }] = await Promise.all([
    import("../../services/db.js"), import("../channels/sendAllowed.js"),
  ]);
  if (!aiBudgetEnabled()) {
    if (!request.contextAudit) return createAiClient({ db: prisma, allowed: () => aiRunAllowed(prisma) })(request);
    const { logger } = await import("../../utils/logger.js");
    return createAiClient({ db: prisma, allowed: () => aiRunAllowed(prisma), log: (level, fields, msg) => logger[level](fields, msg) })(request);
  }
  const [{ createPrismaBudgetStore }, { alertOps }, { logger }] = await Promise.all([
    import("./budget.store.js"), import("../ops/alertOps.js"), import("../../utils/logger.js"),
  ]);
  return createAiClient({
    db: prisma, allowed: () => aiRunAllowed(prisma), budget: createPrismaBudgetStore(prisma),
    alert: (chave, mensagem) => { void alertOps(chave, mensagem); },
    log: (level, fields, msg) => logger[level](fields, msg),
  })(request);
}
