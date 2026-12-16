import { z } from "zod";
import dotenv from "dotenv";
import { DEFAULT_META_GRAPH_API_VERSION } from "./metaGraph.js";

dotenv.config();

const optInt = (min: number, max: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? undefined : Number(v)))
    .pipe(z.number().int().min(min).max(max).optional());

const envSchema = z.object({
  PORT: z.string().default("3001").transform(Number),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  API_BASE_URL: z.string().url().default("http://localhost:3001"),
  FRONTEND_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  COOKIE_SECRET: z.string().min(16),
  EVOLUTION_API_URL: z.string().url().optional(),
  EVOLUTION_API_KEY: z.string().optional(),
  META_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/, "use o formato v<major>.<minor>").default(DEFAULT_META_GRAPH_API_VERSION),
  // Orgânico: separa alcance/views pagos (breakdown=media_product_type) dos orgânicos. Desligado por padrão.
  ORGANIC_SPLIT_PAID: z.string().default("0").transform((v) => v === "1" || v.toLowerCase() === "true"),
  // Orgânico: maior janela (dias) pedida à Meta para alcance único. A Meta recusa mais de 30.
  ORGANIC_MAX_WINDOW_DAYS: z.string().default("30").transform(Number).pipe(z.number().int().min(1).max(366)),
  STORAGE_LOCAL_PATH: z.string().default("./data/uploads"),
  // "1": aviso de lead (WhatsApp e e-mail) só sai das 08h às 21h (BRT); lido em leadNotify.ts.
  LEAD_NOTIFY_HOURS_ENABLED: z.string().optional(),
  // Desligamento: prazo (ms) para as requisições em voo antes de cortar as conexões.
  SHUTDOWN_DRAIN_MS: z.string().default("7000").transform(Number).pipe(z.number().int().positive()),
  // Desligamento: prazo (ms) total; passou, sai com 1. Tem que ser maior que a drenagem.
  SHUTDOWN_TIMEOUT_MS: z.string().default("9000").transform(Number).pipe(z.number().int().positive()),
  // "1": no desligamento, espera os ciclos de runTick em andamento (dentro da drenagem) antes de fechar o banco.
  SHUTDOWN_WAIT_TICKS: z.string().optional(),
  // Pool do Prisma: teto de conexões e espera (s) por uma livre. Sem valor, vale o padrão do Prisma.
  DB_CONNECTION_LIMIT: optInt(1, 100),
  DB_POOL_TIMEOUT: optInt(1, 120),
  // "1": no /health/ready, meta estourada (fila, heap, loop, disco, pool) responde 503. Sem ela, as metas só aparecem no corpo (D56).
  HEALTH_READY_METAS_503: z.string().optional(),
  // "1" liga GET /api/inbox/events (canal SSE da caixa de entrada).
  INBOX_SSE_ENABLED: z.string().optional(),
  // "1" grava last_login_at no login e conta aberturas de aba por dia (POST /api/usage/tab-open).
  USAGE_COUNT_ENABLED: z.string().optional(),
});

const checkedSchema = envSchema.refine((e) => e.SHUTDOWN_DRAIN_MS < e.SHUTDOWN_TIMEOUT_MS, {
  message: "SHUTDOWN_DRAIN_MS tem que ser menor que SHUTDOWN_TIMEOUT_MS",
  path: ["SHUTDOWN_DRAIN_MS"],
});

const parsed = checkedSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌ Invalid environment variables:", parsed.error.format());
  process.exit(1);
}

export const env = parsed.data;
