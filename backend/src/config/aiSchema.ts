import { z } from "zod";

// USD por milhão de tokens. Nenhuma tarifa ou modelo tem valor padrão.
const rate = z.number().finite().nonnegative();
const prices = z.object({
  input: rate,
  output: rate,
  cacheRead: rate,
  cacheWrite: rate,
}).strict();
const schema = z.object({
  apiKey: z.string().trim().min(1),
  model: z.string().trim().min(1),
  timeoutMs: z.coerce.number().int().min(1).max(120_000).default(30_000),
  maxRetries: z.coerce.number().int().min(0).max(5).default(2),
  retryBaseMs: z.coerce.number().int().min(1).max(60_000).default(500),
  prices: z.record(prices),
}).superRefine((config, ctx) => {
  if (!Object.hasOwn(config.prices, config.model)) {
    ctx.addIssue({ code: "custom", path: ["prices"], message: "Modelo sem tarifa configurada" });
  }
});
export type AiConfig = z.infer<typeof schema>;
export type AiPrices = z.infer<typeof prices>;

/** Leitura por operação: importar o módulo não exige segredo nem habilita chamadas. */
export function readAiConfig(): AiConfig {
  let configuredPrices: unknown;
  try { configuredPrices = JSON.parse(process.env.AI_MODEL_PRICES_JSON ?? "{}"); }
  catch { throw new Error("AI_MODEL_PRICES_JSON inválido"); }
  const parsed = schema.safeParse({
    apiKey: process.env.ANTHROPIC_API_KEY,
    model: process.env.AI_MODEL,
    timeoutMs: process.env.AI_TIMEOUT_MS,
    maxRetries: process.env.AI_MAX_RETRIES,
    retryBaseMs: process.env.AI_RETRY_BASE_MS,
    prices: configuredPrices,
  });
  // Não propaga o conteúdo da configuração (contém a credencial).
  if (!parsed.success) throw new Error("Configuração de IA inválida ou modelo sem tarifa");
  return parsed.data;
}

export function aiClientEnabled(): boolean {
  return process.env.AI_CLIENT_ENABLED === "1";
}
