import { PrismaClient } from "@prisma/client";
import { logger } from "../utils/logger.js";
import { env } from "../config/env.js";
import { poolUrl } from "./dbPool.js";
import { secretsQueryHook } from "./prisma.secrets.js";

declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient | undefined;
}

/**
 * Cliente SEM a extensão de segredos: devolve os valores como estão no banco ("enc:v1:...").
 * Só para a checagem de boot e para diagnósticos; o código da aplicação usa `prisma`.
 */
export const prismaBase =
  globalThis.prismaGlobal ??
  new PrismaClient({
    // Só troca a URL quando alguma variável do pool veio; sem elas fica como antes.
    ...(env.DB_CONNECTION_LIMIT !== undefined || env.DB_POOL_TIMEOUT !== undefined
      ? {
          datasourceUrl: poolUrl(env.DATABASE_URL, {
            connectionLimit: env.DB_CONNECTION_LIMIT,
            poolTimeout: env.DB_POOL_TIMEOUT,
          }),
        }
      : {}),
    log:
      env.NODE_ENV === "development"
        ? [
            { emit: "event", level: "query" },
            { emit: "event", level: "error" },
            { emit: "event", level: "warn" },
          ]
        : [{ emit: "event", level: "error" }],
  });

if (env.NODE_ENV !== "production") {
  globalThis.prismaGlobal = prismaBase;
}

/**
 * Cliente da aplicação: cifra segredos na escrita e decifra na leitura (services/prisma.secrets.ts,
 * P1-14). A extensão só acrescenta ganchos de consulta e não muda nenhum tipo, por isso o cliente
 * estendido continua tipado como PrismaClient (funções que recebem PrismaClient seguem iguais).
 * Transações interativas ($transaction(async (tx) => ...)) herdam a extensão.
 */
export const prisma = prismaBase.$extends({
  name: "secrets-at-rest",
  query: {
    $allModels: {
      $allOperations: ({ model, operation, args, query }) => secretsQueryHook({ model, operation, args, query }) as never,
    },
  },
}) as unknown as PrismaClient;

// Log slow queries or errors in development
if (env.NODE_ENV === "development") {
  // @ts-expect-error Prisma event typing
  prismaBase.$on("query", (e: { query: string; duration: number }) => {
    if (e.duration > 100) {
      logger.warn({ duration: e.duration, query: e.query }, "Slow database query detected");
    }
  });
}
