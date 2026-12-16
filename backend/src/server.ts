import http from "node:http";
import { env } from "./config/env.js";
import { logger } from "./utils/logger.js";
import { prisma } from "./services/prisma.js";
import { publicIngestStatus } from "./middlewares/auth.js";
import { gracefulShutdown, type ShutdownDeps } from "./utils/shutdown.js";
import { closeSseConnections } from "./modules/inbox/sse.js";
import { waitInFlight } from "./modules/ops/heartbeat.js";
import { checkSecretsAtBoot } from "./modules/ops/secrets.boot.js";
import { ensureVapidKeys } from "./modules/push/push.vapid.js";
import { SCHEDULERS } from "./boot/schedulers.js";
import { bootModules } from "./boot/modules.js";
import { flag } from "./config/flags.js";
import { buildApp } from "./app.js";

// Rede de segurança: uma promessa rejeitada sem catch é logada e o processo segue.
// Exceção síncrona não tratada deixa o processo em estado incerto: loga e sai com 1
// para o orquestrador reiniciar.
process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason instanceof Error ? reason.message : String(reason), stack: reason instanceof Error ? reason.stack : undefined }, "Unhandled promise rejection");
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err: err.message, stack: err.stack }, "Uncaught exception; encerrando");
  process.exit(1);
});

const server = http.createServer(buildApp());

// Server boot. Antes de ouvir: a chave de criptografia precisa decifrar os segredos do banco (P1-14).
const PORT = env.PORT || 3001;
const secretsOk = await checkSecretsAtBoot();
if (!secretsOk) process.exit(1);
// Registro de módulos antes dos agendadores (boot/modules.ts).
bootModules();
server.listen(PORT, () => {
  logger.info(`GFB Growth OS Backend running on port ${PORT} [${env.NODE_ENV}]`);
  const ingest = publicIngestStatus();
  logger.info({ publicIngest: ingest.enabled }, "Rotas públicas de ingestão abertas (PUBLIC_INGEST_ENABLED)");
  if (ingest.unknown.length) logger.warn({ unknown: ingest.unknown }, "PUBLIC_INGEST_ENABLED com grupo desconhecido (ignorado)");
  if (ingest.deprecated.length) logger.warn({ deprecated: ingest.deprecated }, "PUBLIC_INGEST_ENABLED usa o nome antigo whatsapp_inbound; use whatsapp_click (libera só click-redirect, inbound-webhook segue fechada)");
  // Chaves VAPID do Web Push (geradas 1x em app_settings); não é agendador
  void ensureVapidKeys();
  const skipped: string[] = [];
  for (const s of SCHEDULERS) {
    if (flag(s.flag)) skipped.push(s.name);
    else s.start();
  }
  if (skipped.length) logger.warn({ skipped }, "Agendadores desligados por flag");
});

// Desligamento gracioso (SIGTERM do Docker/Easypanel e SIGINT do terminal): sequência em
// utils/shutdown.ts. Os prazos vêm do env; o Docker manda SIGKILL em 10 s por padrão.
const shutdownDeps: ShutdownDeps = {
  closeServer: () =>
    new Promise<void>((resolve) => {
      server.close((err) => {
        if (err) logger.warn({ err: err.message }, "server.close");
        resolve();
      });
      server.closeIdleConnections();
    }),
  closeAllConnections: () => server.closeAllConnections(),
  closeSse: () => closeSseConnections(),
  waitTicks: waitInFlight,
  disconnectDb: () => prisma.$disconnect(),
  exit: (code) => process.exit(code),
  log: logger,
  drainMs: env.SHUTDOWN_DRAIN_MS,
  timeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  waitTicksEnabled: env.SHUTDOWN_WAIT_TICKS === "1",
  sseEnabled: env.INBOX_SSE_ENABLED === "1",
};

process.on("SIGTERM", () => void gracefulShutdown("SIGTERM", shutdownDeps));
process.on("SIGINT", () => void gracefulShutdown("SIGINT", shutdownDeps));
