import express, { Request, Response, NextFunction } from "express";
import http from "node:http";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { Server as SocketIOServer } from "socket.io";
import { env } from "./config/env.js";
import { logger } from "./utils/logger.js";
import { prisma } from "./services/prisma.js";
import path from "node:path";
import fs from "node:fs";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { trackingRoutes } from "./modules/tracking/tracking.routes.js";
import { webhookRoutes } from "./modules/tracking/webhooks/webhook.routes.js";
import { clientRoutes } from "./modules/clients/clients.routes.js";
import { organicRoutes } from "./modules/organic/organic.routes.js";
import { trafficRoutes } from "./modules/traffic/traffic.routes.js";
import { apiRoutes } from "./routes/api.routes.js";
import { userRoutes } from "./modules/users/users.routes.js";
import { startOrganicSyncScheduler } from "./modules/organic/organic.sync.js";
import { startTrafficSyncScheduler } from "./modules/traffic/traffic.scheduler.js";
import { startLeadsMetaSender } from "./modules/traffic/traffic.leadsMeta.js";
import { startLeadNotifier } from "./modules/notifications/leadNotify.js";
import { leadNotifyAdminRoutes } from "./modules/notifications/leadNotify.admin.routes.js";
import jwt from "jsonwebtoken";
import { clientResourceGuard } from "./middlewares/clientResourceGuard.js";
import { authUserMiddleware, requireApiAuth, loadAuthenticatedUser, ACCESS_COOKIE, JWT_ALGORITHMS, publicIngestStatus } from "./middlewares/auth.js";
import { enforceAccess, canAccessClient } from "./middlewares/access.js";
import { stopTrackedTimers } from "./utils/shutdown.js";
import { parseTrustProxy } from "./middlewares/trustProxy.js";
import { FORM_WEBHOOK_PATHS, LARGE_JSON_PATHS, PUBLIC_INGEST_BODY_PATHS, rejectFormBodies } from "./middlewares/bodyPolicy.js";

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
// Atrás de Traefik (Easypanel) → nginx: confia no X-Forwarded-* para IP real e cookie secure.
// TRUST_PROXY (padrão 2 saltos); o primeiro login após o boot loga req.ip para conferir.
app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));
// Rotas case-sensitive: "/API/..." não pode casar com "/api/..." por fora do portão de auth
app.set("case sensitive routing", true);
const server = http.createServer(app);

// Realtime Socket.IO configuration
export const io = new SocketIOServer(server, {
  cors: {
    origin: env.NODE_ENV === "production" ? [env.FRONTEND_URL] : [env.FRONTEND_URL, "http://localhost:3000"],
    credentials: true,
  },
});

// Socket.IO só aceita conexões autenticadas (cookie access_token)
function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

io.use(async (socket, next) => {
  try {
    // Só o cookie httpOnly (nenhum cliente usa handshake.auth.token)
    const token = readCookie(socket.handshake.headers.cookie, ACCESS_COOKIE);
    if (!token) return next(new Error("UNAUTHORIZED"));
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: JWT_ALGORITHMS }) as { sub: string; sv?: unknown };
    const user = await loadAuthenticatedUser(decoded.sub, undefined, typeof decoded.sv === "number" ? decoded.sv : 0);
    if (!user) return next(new Error("UNAUTHORIZED"));
    socket.data.user = user;
    next();
  } catch {
    next(new Error("UNAUTHORIZED"));
  }
});

io.on("connection", (socket) => {
  logger.info({ socketId: socket.id }, "Client connected to realtime socket");

  socket.on("join:client", (clientId: string) => {
    const u = socket.data.user;
    // Usuário restrito só entra na sala dos clientes que pode ver
    if (typeof clientId !== "string" || !canAccessClient(u, clientId)) return;
    socket.join(`client:${clientId}`);
    logger.debug({ socketId: socket.id, clientId }, "Socket joined client room");
  });

  socket.on("join:org", (orgId: string) => {
    if (socket.data.user?.organizationId !== orgId) return;
    socket.join(`org:${orgId}`);
    logger.debug({ socketId: socket.id, orgId }, "Socket joined org room");
  });

  socket.on("disconnect", () => {
    logger.info({ socketId: socket.id }, "Client disconnected from socket");
  });
});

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

app.use(
  cors({
    origin: CORS_ORIGINS,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "X-Client-Id"],
  })
);

app.use(cookieParser(env.COOKIE_SECRET));
// Corpo JSON: 1 MB no geral, 10 MB só nas importações, 100 KB nas rotas públicas de
// ingestão. O primeiro parser que casa consome o corpo; os seguintes o ignoram.
app.use(LARGE_JSON_PATHS, express.json({ limit: "10mb" }));
app.use(PUBLIC_INGEST_BODY_PATHS, express.json({ limit: "100kb" }));
// Formulário (urlencoded) só nos webhooks de venda (Hotmart/Eduzz podem mandar assim).
// Em qualquer outra rota /api, corpo de formulário é recusado (CSRF por <form>).
app.use(FORM_WEBHOOK_PATHS, express.urlencoded({ extended: false, limit: "100kb" }));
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
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    if (req.path === "/health") return;
    logger.info(
      {
        method: req.method,
        path: req.path,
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
app.use(requireApiAuth);
// O guard de recurso roda antes: ele define o cliente-alvo quando o id do recurso vem na URL
app.use(clientResourceGuard);
app.use(enforceAccess);

// Health check endpoint
app.get("/health", async (_req: Request, res: Response) => {
  let dbStatus = "unknown";
  let dbLatency = 0;

  try {
    const dbStart = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    dbLatency = Date.now() - dbStart;
    dbStatus = "connected";
  } catch (e: any) {
    dbStatus = "error";
  }

  res.status(dbStatus === "connected" ? 200 : 503).json({
    status: dbStatus === "connected" ? "healthy" : "degraded",
    service: "gfb-growth-os-backend",
    version: "1.0.0",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    database: {
      status: dbStatus,
      latencyMs: dbLatency,
    },
    memory: {
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
    },
  });
});

// API Routes
app.use("/api/auth", authRoutes);
app.use(trackingRoutes);
app.use(webhookRoutes);
app.use(clientRoutes);
app.use(organicRoutes);
app.use(trafficRoutes);
app.use(userRoutes);
app.use(leadNotifyAdminRoutes);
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
      req.path === "/health"
    ) {
      return next();
    }
    res.sendFile(path.join(frontendDist, "index.html"));
  });
}

// Global Error Handler
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  logger.error(
    {
      err: err.message,
      stack: env.NODE_ENV === "development" ? err.stack : undefined,
      path: req.path,
      method: req.method,
    },
    "Unhandled Exception"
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

// Server boot
const PORT = env.PORT || 3001;
server.listen(PORT, () => {
  logger.info(`🚀 GFB Growth OS Backend running on port ${PORT} [${env.NODE_ENV}]`);
  const ingest = publicIngestStatus();
  logger.info({ publicIngest: ingest.enabled }, "Rotas públicas de ingestão abertas (PUBLIC_INGEST_ENABLED)");
  if (ingest.unknown.length) logger.warn({ unknown: ingest.unknown }, "PUBLIC_INGEST_ENABLED com grupo desconhecido (ignorado)");
  // Sincronização periódica do Instagram (a cada 6h)
  startOrganicSyncScheduler();
  startTrafficSyncScheduler();
  startLeadsMetaSender();
  startLeadNotifier();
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
  io.disconnectSockets(true);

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
