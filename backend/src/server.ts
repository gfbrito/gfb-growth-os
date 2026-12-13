import http from "node:http";
import { env } from "./config/env.js";
import { logger } from "./utils/logger.js";
import { prisma } from "./services/prisma.js";
import { publicIngestStatus } from "./middlewares/auth.js";
import { stopTrackedTimers } from "./utils/shutdown.js";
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

// Desligamento gracioso (SIGTERM do Docker/Easypanel e SIGINT do terminal):
// 1) para os agendadores (nenhum tick novo), 2) para de aceitar conexões e espera
// as requisições em voo, 3) só então fecha o banco. Se passar do limite, sai com 1
// antes do SIGKILL (o Docker espera 10 s por padrão).
const SHUTDOWN_DRAIN_MS = 7_000;
const SHUTDOWN_TIMEOUT_MS = 9_000;
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Sinal recebido; encerrando com segurança...");
  setTimeout(() => {
    logger.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, "Encerramento passou do limite; saindo à força");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  const timers = stopTrackedTimers();
  logger.info({ timers }, "Agendadores parados");

  await new Promise<void>((resolve) => {
    server.close((err) => {
      if (err) logger.warn({ err: err.message }, "server.close");
      resolve();
    });
    server.closeIdleConnections();
    // Conexões longas (keep-alive ocupado, streams) são cortadas depois do prazo de drenagem
    setTimeout(() => server.closeAllConnections(), SHUTDOWN_DRAIN_MS).unref();
  });
  logger.info("Server closed.");

  try {
    await prisma.$disconnect();
  } catch (err: any) {
    logger.warn({ err: err?.message }, "Falha ao desconectar do banco");
  }
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
