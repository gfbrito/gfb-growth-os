import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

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
  META_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/, "use o formato v22.0").default("v22.0"),
  // Orgânico: separa alcance/views pagos (breakdown=media_product_type) dos orgânicos. Desligado por padrão.
  ORGANIC_SPLIT_PAID: z.string().default("0").transform((v) => v === "1" || v.toLowerCase() === "true"),
  // Orgânico: maior janela (dias) pedida à Meta para alcance único. A Meta recusa mais de 30.
  ORGANIC_MAX_WINDOW_DAYS: z.string().default("30").transform(Number).pipe(z.number().int().min(1).max(366)),
  STORAGE_LOCAL_PATH: z.string().default("./data/uploads"),
  // "1": aviso de lead (WhatsApp e e-mail) só sai das 08h às 21h (BRT); lido em leadNotify.ts.
  LEAD_NOTIFY_HOURS_ENABLED: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌ Invalid environment variables:", parsed.error.format());
  process.exit(1);
}

export const env = parsed.data;
