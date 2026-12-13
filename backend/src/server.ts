import express, { Request, Response, NextFunction } from "express";
import http from "node:http";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { env } from "./config/env.js";
import { logger } from "./utils/logger.js";
import { prisma } from "./services/prisma.js";
import path from "node:path";
import fs from "node:fs";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { trackingRoutes } from "./modules/tracking/tracking.routes.js";
import { pixelRoutes } from "./modules/tracking/pixels.routes.js";
import { startTrackingRetention } from "./modules/tracking/tracking.retention.js";
import { startMediaCleanup } from "./modules/media/media.cleanup.js";
import { webhookRoutes } from "./modules/tracking/webhooks/webhook.routes.js";
import { clientRoutes } from "./modules/clients/clients.routes.js";
import { organicRoutes } from "./modules/organic/organic.routes.js";
import { trafficRoutes } from "./modules/traffic/traffic.routes.js";
import { trafficWriteRoutes } from "./modules/traffic/traffic.write.routes.js";
import { apiRoutes } from "./routes/api.routes.js";
import { userRoutes } from "./modules/users/users.routes.js";
import { startOrganicSyncScheduler } from "./modules/organic/organic.sync.js";
import { startTrafficSyncScheduler } from "./modules/traffic/traffic.scheduler.js";
import { startLeadsMetaSender } from "./modules/traffic/traffic.leadsMeta.js";
import { startCapiOutboxSender } from "./modules/capi/capi.outbox.js";
import { startLeadNotifier } from "./modules/notifications/leadNotify.js";
import { startWhatsAppExecutor } from "./modules/whatsapp/outbox.executor.js";
import { leadNotifyAdminRoutes } from "./modules/notifications/leadNotify.admin.routes.js";
import { clientResourceGuard } from "./middlewares/clientResourceGuard.js";
import { authUserMiddleware, requireApiAuth, publicIngestStatus } from "./middlewares/auth.js";
import { enforceAccess } from "./middlewares/access.js";
import { stopTrackedTimers } from "./utils/shutdown.js";
import { checkSecretsAtBoot } from "./modules/ops/secrets.boot.js";
import { healthLive, healthReady } from "./modules/ops/health.js";
import { startOpsMonitor } from "./modules/ops/monitor.js";
import { publicReportRoutes } from "./modules/reports/report.public.js";
import { registerMonthlyReportsTask } from "./modules/reports/report.send.js";
import { redactReportPath } from "./modules/reports/report.links.js";
import { startChipStatusJob } from "./modules/whatsapp/chipStatus.job.js";
import { pushRoutes } from "./modules/push/push.routes.js";
import { pushRulesRoutes } from "./modules/push/push.rules.routes.js";
import { ensureVapidKeys } from "./modules/push/push.vapid.js";
import { startPushCampaignsScheduler } from "./modules/push/push.campaigns.js";
import { startPushRulesScheduler } from "./modules/push/push.rules.js";
import { registerBadMetricPushTask } from "./modules/push/push.metricJob.js";
import { parseTrustProxy } from "./middlewares/trustProxy.js";
import { requestIdMiddleware } from "./middlewares/requestId.js";
import { FORM_WEBHOOK_PATHS, LARGE_JSON_PATHS, META_WEBHOOK_BODY_LIMIT, META_WEBHOOK_PATHS, PUBLIC_INGEST_BODY_PATHS, TRACKING_INGEST_PATHS, keepRawBodyForWebhooks, rejectFormBodies } from "./middlewares/bodyPolicy.js";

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

// Global BigInt JSON serialization support
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

const app = express();
// Primeiro de todos: X-Request-Id (do nginx) em req.reqId/req.log, também nos erros de parsing
app.use(requestIdMiddleware);
// Atrás de Traefik (Easypanel) → nginx: confia no X-Forwarded-* para IP real e cookie secure.
// TRUST_PROXY (padrão 2 saltos); o primeiro login após o boot loga req.ip para conferir.
app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));
// Rotas case-sensitive: "/API/..." não pode casar com "/api/..." por fora do portão de auth
app.set("case sensitive routing", true);
const server = http.createServer(app);

// Middleware stack
app.use(
  helmet({
    contentSecurityPolicy: false, // SPA: CSP no nginx; /l/:slug: CSP própria com nonce
  })
);
// O snippet /s/<pixel>.js é carregado por <script> no site do cliente (outra origem)
app.use("/s", (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  next();
});

// localhost só fora de produção (dev do Vite)
const CORS_ORIGINS = env.NODE_ENV === "production" ? [env.FRONTEND_URL] : [env.FRONTEND_URL, "http://localhost:3000"];

// Coleta do snippet (/api/events e /api/checkout-intent): roda no site do cliente, então aceita
// qualquer origem, SEM credenciais (cookie do painel nunca vale ali) (TRK-2). Responde o preflight
// aqui e não passa pelo CORS do painel.
const trackingCors = cors({ origin: "*", credentials: false, methods: ["POST", "OPTIONS"], allowedHeaders: ["Content-Type"], maxAge: 86400 });
const panelCors = cors({
  origin: CORS_ORIGINS,
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "X-Client-Id"],
});
app.use((req: Request, res: Response, next: NextFunction) =>
  TRACKING_INGEST_PATHS.includes(req.path) ? trackingCors(req, res, next) : panelCors(req, res, next)
);

app.use(cookieParser(env.COOKIE_SECRET));
// Corpo JSON: 1 MB no geral, 10 MB só nas importações, 2 MB nos webhooks da Meta, 100 KB
// nas rotas públicas de ingestão. O primeiro parser que casa consome o corpo; os seguintes o ignoram.
app.use(LARGE_JSON_PATHS, express.json({ limit: "10mb" }));
// Com verify, o corpo cru fica em req.rawBody nas rotas /api/webhooks/* (HMAC sobre os bytes
// recebidos). O parser genérico de 1 MB não guarda. O da Meta vem antes do de 100 KB.
app.use(META_WEBHOOK_PATHS, express.json({ limit: META_WEBHOOK_BODY_LIMIT, verify: keepRawBodyForWebhooks }));
app.use(PUBLIC_INGEST_BODY_PATHS, express.json({ limit: "100kb", verify: keepRawBodyForWebhooks }));
// Formulário (urlencoded) só nos webhooks de venda (Hotmart/Eduzz podem mandar assim).
// Em qualquer outra rota /api, corpo de formulário é recusado (CSRF por <form>).
// sendBeacon do snippet manda text/plain (sem preflight); o controller faz o JSON.parse.
app.use(TRACKING_INGEST_PATHS, express.text({ type: "text/plain", limit: "100kb" }));
app.use(FORM_WEBHOOK_PATHS, express.urlencoded({ extended: false, limit: "100kb", verify: keepRawBodyForWebhooks }));
app.use(express.json({ limit: "1mb" }));
app.use(rejectFormBodies);
// Routers criados com Router() não herdam "case sensitive routing": prefixo /api com
// caixa diferente (ex.: "/API/organic/...") é recusado antes de chegar a qualquer router.
app.use((req: Request, res: Response, next: NextFunction) => {
  const head = req.path.slice(0, 5);
  if (head.toLowerCase() === "/api/" || req.path.toLowerCase() === "/api") {
    if (!req.path.startsWith("/api")) {
      res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
      return;
    }
  }
  next();
});
// Request logging: antes dos portões de acesso, para os 401/403/404 deles aparecerem.
// userId é lido no fim (req.user é preenchido pelo authUserMiddleware).
// req.log já traz reqId (vinculado pelo requestIdMiddleware), então o log sai correlacionável.
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    if (req.path === "/health" || req.path === "/health/ready") return;
    req.log.info(
      {
        method: req.method,
        path: redactReportPath(req.path),
        status: res.statusCode,
        durationMs: Date.now() - start,
        userId: req.user?.id,
      },
      "HTTP Request"
    );
  });
  next();
});
app.use(authUserMiddleware);
// Link público do relatório (/api/public/reports/:token): sem login, mas depois do authUserMiddleware
// para a visita da equipe logada não contar como visualização (report.public.ts).
app.use(publicReportRoutes);
app.use(requireApiAuth);
// O guard de recurso roda antes: ele define o cliente-alvo quando o id do recurso vem na URL
app.use(clientResourceGuard);
app.use(enforceAccess);

// Health: /health é liveness público (só {ok}, sem tocar no banco: um soluço do Postgres não recicla
// o container); /health/ready tem banco, heartbeats e última sync, protegido por HEALTH_TOKEN (P1-01).
app.get("/health", healthLive);
app.get("/health/ready", healthReady);

// API Routes
app.use("/api/auth", authRoutes);
app.use(trackingRoutes);
app.use(webhookRoutes);
app.use(pixelRoutes);
app.use(clientRoutes);
app.use(organicRoutes);
app.use(trafficRoutes);
// Depois de trafficRoutes: depende do middleware de cliente dele (res.locals.traffic)
app.use(trafficWriteRoutes);
app.use(userRoutes);
app.use(leadNotifyAdminRoutes);
// Web Push (PWA): aparelhos, preferências, mensagens e regras de alerta
app.use(pushRoutes);
app.use(pushRulesRoutes);
app.use(apiRoutes);

// Static frontend serving fallback (both ports 3000 and 3001 work seamlessly)
const frontendDist = path.resolve(process.cwd(), "../frontend/dist");
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get("*", (req: Request, res: Response, next: NextFunction) => {
    if (
      req.path.startsWith("/api") ||
      req.path.startsWith("/s") ||
      req.path.startsWith("/l") ||
      req.path.startsWith("/health")
    ) {
      return next();
    }
    res.sendFile(path.join(frontendDist, "index.html"));
  });
}

// Global Error Handler
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  // 4xx (validação, conflito) não é falha do servidor: warn, para não poluir os alertas de erro.
  const httpStatus = Number(err?.status || err?.statusCode || 500);
  req.log[httpStatus < 500 ? "warn" : "error"](
    {
      status: httpStatus,
      err: err.message,
      stack: env.NODE_ENV === "development" ? err.stack : undefined,
      path: redactReportPath(req.path),
      method: req.method,
    },
    httpStatus < 500 ? "Requisição recusada" : "Unhandled Exception"
  );

  // Handler que já respondeu (ex.: webhook que dá 200 antes de processar): só loga
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  res.status(status).json({
    // Erros 4xx são de validação e podem ser mostrados; 5xx não vazam detalhes em produção
    error: status < 500 || env.NODE_ENV !== "production" ? err.message : "Internal server error",
    code: err.code || "INTERNAL_SERVER_ERROR",
  });
});

// Server boot. Antes de ouvir: a chave de criptografia precisa decifrar os segredos do banco (P1-14).
const PORT = env.PORT || 3001;
const secretsOk = await checkSecretsAtBoot();
if (!secretsOk) process.exit(1);
server.listen(PORT, () => {
  logger.info(`🚀 GFB Growth OS Backend running on port ${PORT} [${env.NODE_ENV}]`);
  const ingest = publicIngestStatus();
  logger.info({ publicIngest: ingest.enabled }, "Rotas públicas de ingestão abertas (PUBLIC_INGEST_ENABLED)");
  if (ingest.unknown.length) logger.warn({ unknown: ingest.unknown }, "PUBLIC_INGEST_ENABLED com grupo desconhecido (ignorado)");
  if (ingest.deprecated.length) logger.warn({ deprecated: ingest.deprecated }, "PUBLIC_INGEST_ENABLED usa o nome antigo whatsapp_inbound; use whatsapp_click (libera só click-redirect, inbound-webhook segue fechada)");
  // Sincronização periódica do Instagram (a cada 6h)
  startOrganicSyncScheduler();
  startTrafficSyncScheduler();
  startLeadsMetaSender();
  startCapiOutboxSender();
  startLeadNotifier();
  registerMonthlyReportsTask();
  startOpsMonitor();
  startWhatsAppExecutor();
  startChipStatusJob();
  startTrackingRetention();
  startMediaCleanup();
  // Web Push: chaves VAPID (geradas 1x em app_settings), mensagens agendadas, regras e métrica ruim das 09:00
  void ensureVapidKeys();
  startPushCampaignsScheduler();
  startPushRulesScheduler();
  registerBadMetricPushTask();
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
