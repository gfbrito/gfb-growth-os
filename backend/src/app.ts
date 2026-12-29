import { rejectEncryptedInput } from "./middlewares/rejectEncryptedInput.js";
import { EncryptedInputError } from "./utils/crypto.js";
import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { env } from "./config/env.js";
import { flag } from "./config/flags.js";
import path from "node:path";
import fs from "node:fs";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { trackingRoutes } from "./modules/tracking/tracking.routes.js";
import { pixelRoutes } from "./modules/tracking/pixels.routes.js";
import { webhookRoutes } from "./modules/tracking/webhooks/webhook.routes.js";
import { clientRoutes } from "./modules/clients/clients.routes.js";
import { organicRoutes } from "./modules/organic/organic.routes.js";
import { trafficRoutes } from "./modules/traffic/traffic.routes.js";
import { trafficWriteRoutes } from "./modules/traffic/traffic.write.routes.js";
import { apiRoutes } from "./routes/api.routes.js";
import { userRoutes } from "./modules/users/users.routes.js";
import { chaveDoHubEpisodios, hubEpisodesRoutes } from "./routes/hubEpisodes.routes.js";
import { leadNotifyAdminRoutes } from "./modules/notifications/leadNotify.admin.routes.js";
import { clientResourceGuard } from "./middlewares/clientResourceGuard.js";
import { authUserMiddleware, requireApiAuth } from "./middlewares/auth.js";
import { enforceAccess } from "./middlewares/access.js";
import { healthLive, healthReady } from "./modules/ops/health.js";
import { publicReportRoutes } from "./modules/reports/report.public.js";
import { redactReportPath } from "./modules/reports/report.links.js";
import { pushRoutes } from "./modules/push/push.routes.js";
import { pushRulesRoutes } from "./modules/push/push.rules.routes.js";
import { inboxEvents } from "./modules/inbox/sse.js";
import { conexaoLigada } from "./modules/whatsapp/connectionStart.js";
import { parseTrustProxy } from "./middlewares/trustProxy.js";
import { requestIdMiddleware } from "./middlewares/requestId.js";
import { portaHubRegistry } from "./modules/hub/registry/registry.porta.js";
import { FORM_WEBHOOK_PATHS, LARGE_JSON_PATHS, META_WEBHOOK_BODY_LIMIT, META_WEBHOOK_PATHS, PUBLIC_INGEST_BODY_PATHS, TRACKING_INGEST_PATHS, keepRawBodyForWebhooks, rejectFormBodies } from "./middlewares/bodyPolicy.js";

// Global BigInt JSON serialization support
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

/** Monta o Express (middlewares e routers). Sem listen, agendadores, segredos nem process.on. */
export function buildApp(): express.Express {
  const app = express();
  // Primeiro de todos: X-Request-Id (do nginx) em req.reqId/req.log, também nos erros de parsing
  app.use(requestIdMiddleware);
  // Atrás de Traefik (Easypanel) → nginx: confia no X-Forwarded-* para IP real e cookie secure.
  // TRUST_PROXY (padrão 2 saltos); o primeiro login após o boot loga req.ip para conferir.
  app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));
  // Rotas case-sensitive: "/API/..." não pode casar com "/api/..." por fora do portão de auth
  app.set("case sensitive routing", true);
  // 6.11: porta da aprovação de sugestões de IA, antes de helmet, CORS, parsers e login. Chave desligada: 404 para tudo
  // (inclusive preflight e corpo inválido). Só o requestId vem antes, para o 404 sair correlacionável no log.
  app.use("/api/ai/suggestions", (req: Request, res: Response, next: NextFunction) => {
    if (process.env.AI_SUGGESTIONS_REVIEW_ENABLED === "1") return next();
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
  });
  // 6.5/2: mesma porta para o disparo da qualificação por IA (AI_LEAD_QUALIFY_UI_ENABLED desligada: 404 para tudo).
  app.use("/api/ai/qualification", (req: Request, res: Response, next: NextFunction) => {
    if (process.env.AI_LEAD_QUALIFY_UI_ENABLED === "1") return next();
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
  });
  // 6.6/1: mesma porta para a base de conhecimento por cliente (AI_KNOWLEDGE_ENABLED desligada: 404 para tudo).
  app.use("/api/ai/knowledge", (req: Request, res: Response, next: NextFunction) => {
    if (process.env.AI_KNOWLEDGE_ENABLED === "1") return next();
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
  });
  // HUB.20: mesma porta para o registro de episódio do hub (HUB_BASELINE_ENABLED desligada ou HUB_DISABLED=1: 404).
  app.use("/api/hub/episodes", chaveDoHubEpisodios);
  // 6.7: mesma porta para a sugestão de resposta a comentário do Instagram (AI_COMMENT_REPLY_ENABLED desligada: 404).
  app.use("/api/ai/comment-replies", (req: Request, res: Response, next: NextFunction) => {
    if (process.env.AI_COMMENT_REPLY_ENABLED === "1") return next();
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
  });
  // 1C.3: mesma porta para o código de uso único da conexão do WhatsApp oficial (WHATSAPP_CONNECTION_START_ENABLED desligada: 404).
  app.use("/api/whatsapp/connection", (req: Request, res: Response, next: NextFunction) => {
    if (conexaoLigada()) return next();
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
  });
  // 6.8/2: mesma porta para a sugestão de resposta da IA no WhatsApp (AI_WHATSAPP_SUGGEST_ENABLED desligada: 404).
  app.use("/api/ai/whatsapp-replies", (req: Request, res: Response, next: NextFunction) => {
    if (process.env.AI_WHATSAPP_SUGGEST_ENABLED === "1") return next();
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
  });
  // HUB.14: mesma porta para o cadastro do hub (HUB_REGISTRY_ENABLED desligada ou HUB_DISABLED: 404).
  app.use("/api/hub/registry", portaHubRegistry);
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
  // Formulário (urlencoded) só nos webhooks de venda (Kiwify/Hotmart/Eduzz) e no deauthorize da Meta (signed_request).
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
  app.all("/api/webhooks/whatsapp/meta/:orgId", (_req, res) => res.sendStatus(404));
  app.use(authUserMiddleware);
  // Link público do relatório (/api/public/reports/:token): sem login, mas depois do authUserMiddleware
  // para a visita da equipe logada não contar como visualização (report.public.ts).
  app.use(publicReportRoutes);
  app.use(requireApiAuth);
  // O guard de recurso roda antes: ele define o cliente-alvo quando o id do recurso vem na URL
  app.use(clientResourceGuard);
  app.use(enforceAccess);
  app.use(rejectEncryptedInput);

  // Health: /health é liveness público (só {ok}, sem tocar no banco: um soluço do Postgres não recicla
  // o container); /health/ready tem banco, heartbeats e última sync, protegido por HEALTH_TOKEN (P1-01).
  app.get("/health", healthLive);
  app.get("/health/ready", healthReady);
  // Canal SSE da caixa de entrada (desligado sem INBOX_SSE_ENABLED=1); escopo por evento no handler
  app.get("/api/inbox/events", inboxEvents);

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
  app.use(hubEpisodesRoutes);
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
    globalErrorHandler(err, req, res, next);
  });

  return app;
}

/** Tratamento global de erros do Express (exportado para testes sem acessar a pilha interna). */
export function globalErrorHandler(err: any, req: Request, res: Response, next: NextFunction): void {
  if (err instanceof EncryptedInputError) {
    req.log.warn(
      {
        status: 400,
        err: err.message,
        path: redactReportPath(req.path),
        method: req.method,
      },
      "Requisição recusada"
    );
    if (res.headersSent) return next(err);
    res.status(400).json({ error: "valor inválido" });
    return;
  }
  // 4xx (validação, conflito) não é falha do servidor: warn, para não poluir os alertas de erro.
  const httpStatus = Number(err?.status || err?.statusCode || 500);
  // JSON malformado: a mensagem do JSON.parse cita um trecho do corpo (código de uso único, senha); no log vai só o tipo.
  const corpoMalformado = err?.type === "entity.parse.failed";
  req.log[httpStatus < 500 ? "warn" : "error"](
    {
      status: httpStatus,
      err: corpoMalformado ? "entity.parse.failed" : err.message,
      stack: env.NODE_ENV === "development" && !corpoMalformado ? err.stack : undefined,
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
}
