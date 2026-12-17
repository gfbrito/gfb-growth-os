/** Ponto único de acesso à API Messages da Anthropic. Sem ferramentas ou envio automático. */
import { Prisma } from "@prisma/client";
import { aiClientEnabled, readAiConfig, type AiConfig, type AiPrices } from "../../config/aiSchema.js";

export type AiUsage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
export type AiRequest = {
  organizationId: string;
  clientId: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  maxTokens: number;
  system?: string;
};
export interface AiDb {
  client: { findFirst(args: { where: { id: string; organizationId: string }; select: { id: true } }): Promise<{ id: string } | null> };
  aiUsage: { upsert(args: Prisma.AiUsageUpsertArgs): Promise<unknown> };
}
export class AiError extends Error {
  constructor(public readonly code: "DISABLED" | "PAUSED" | "CLIENT" | "TIMEOUT" | "NETWORK" | "HTTP" | "RESPONSE", public readonly status?: number) {
    super(`IA: ${code}${status ? ` (${status})` : ""}`);
  }
}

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
    if (!await deps.db.client.findFirst({ where: { id: request.clientId, organizationId: request.organizationId }, select: { id: true } })) {
      throw new AiError("CLIENT");
    }
    const payload = JSON.stringify({ model: config.model, max_tokens: request.maxTokens, messages: request.messages, system: request.system });
    for (let attempt = 0; ; attempt++) {
      if (!(deps.enabled ?? aiClientEnabled)()) throw new AiError("DISABLED");
      if (!await deps.allowed()) throw new AiError("PAUSED");
      const startedAt = (deps.now ?? (() => new Date()))();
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
            throw new AiError("HTTP", res.status);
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
        if (!transient || attempt >= config.maxRetries) throw error;
        // Limpa antes da espera para não abortar uma tentativa já encerrada.
        clearTimeout(timer);
        await sleep(Math.min(config.retryBaseMs * 2 ** attempt, 60_000));
        continue;
      } finally { clearTimeout(timer); }
      const { usage } = response;
      const costUsd = calculateAiCost(usage, config.prices[config.model]);
      const month = new Date(Date.UTC(startedAt.getUTCFullYear(), startedAt.getUTCMonth(), 1));
      // O schema 6.1 não tem colunas de cache: entrada soma tokens normais + cache.
      const inputTokens = BigInt(usage.inputTokens) + BigInt(usage.cacheReadTokens) + BigInt(usage.cacheWriteTokens);
      const outputTokens = BigInt(usage.outputTokens);
      const identity = { organizationId: request.organizationId, clientId: request.clientId, month };
      // Upsert/increment atômico; erro de persistência nunca repete a chamada paga.
      await deps.db.aiUsage.upsert({
        where: { organizationId_clientId_month: identity },
        create: { ...identity, inputTokens, outputTokens, costUsd },
        update: { inputTokens: { increment: inputTokens }, outputTokens: { increment: outputTokens }, costUsd: { increment: costUsd } },
      });
      return { ...response, model: config.model, costUsd, currency: "USD" as const };
    }
  };
}

/** Entrada de produção; imports tardios permitem testes sem banco nem env global. */
export async function runAi(request: AiRequest) {
  if (!aiClientEnabled()) throw new AiError("DISABLED");
  const [{ prisma }, { aiRunAllowed }] = await Promise.all([
    import("../../services/db.js"), import("../channels/sendAllowed.js"),
  ]);
  return createAiClient({ db: prisma, allowed: () => aiRunAllowed(prisma) })(request);
}
