/**
 * 6.11: rotas da tela de aprovação das sugestões de IA.
 *   GET  /api/ai/suggestions?clientId=   pendentes do cliente
 *   PATCH /api/ai/suggestions/:id        edita o texto (só pendente)
 *   POST /api/ai/suggestions/:id/approve | /reject
 *
 * Chave AI_SUGGESTIONS_REVIEW_ENABLED (desligada por padrão): desligada, tudo responde 404 antes de qualquer checagem.
 * Papéis: OWNER, ADMIN e GESTOR (D35, quem aprova no dia a dia, ainda sem resposta: começa só na agência).
 * Aprovar não envia nada, exceto a resposta a comentário do Instagram (6.7, AI_COMMENT_REPLY_ENABLED): aprovar publica
 * pela rota do Orgânico, uma vez só ({ versao, confirmarJaRespondido? }); e a resposta no WhatsApp (6.8/2,
 * AI_WHATSAPP_SUGGEST_ENABLED): aprovar confere o portão de novo e põe a mensagem na fila, uma vez só. Escopo: organização e clientes liberados ao usuário.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { clientWhere, requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import { aprovar, editarTexto, lerVersao, listarPendentes, rejeitar, validarTexto, type Falha, type Pode, type Resultado } from "../modules/ai/review.js";
import { TIPO_COMENTARIO } from "../modules/ai/commentReply.js";
import { TIPO_WHATSAPP } from "../modules/ai/whatsappPortao.js";
import { hasModule, hasOrganicCommentsAccess } from "../middlewares/access.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import { logger } from "../utils/logger.js";
import type { Enviar } from "../modules/ai/commentReply.store.js";

export const aiSuggestionsReviewEnabled = (): boolean => process.env.AI_SUGGESTIONS_REVIEW_ENABLED === "1";

function chaveLigada(_req: Request, res: Response, next: NextFunction): void {
  if (!aiSuggestionsReviewEnabled()) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  next();
}

function responder<T>(res: Response, r: Resultado<T>): void {
  if (r.ok) res.json(r.valor);
  else {
    const f = r as Falha;
    res.status(f.status).json({ ...(f.extra ?? {}), error: f.error, code: f.code, ...(f.atual ? { atual: f.atual } : {}) });
  }
}

const idDe = (req: Request): string => String(req.params.id ?? "").trim();

/**
 * R2 da revisão: módulos no cliente da sugestão, não no cliente ativo. Automações em todo tipo; a resposta a comentário
 * também pede o Orgânico com a aba Comentários (ela mostra o comentário e publica no Instagram).
 */
export const podeDe = (req: Request): Pode => (clientId, tipo) =>
  hasModule(req.user, clientId, ["automacoes"]) && (tipo !== TIPO_COMENTARIO || hasOrganicCommentsAccess(req.user, clientId))
  // 6.8/2: a resposta no WhatsApp mostra a conversa e envia por ela: pede também o módulo whatsapp.
  && (tipo !== TIPO_WHATSAPP || hasModule(req.user, clientId, ["whatsapp"]));

export interface AiReviewDeps {
  now?: () => Date;
  /** 6.7: envio da resposta a comentário (padrão: replyToComment, uma tentativa). */
  enviarComentario?: Enviar;
}

export function listHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    if (!requireOrganization(req, res)) return;
    const clientId = typeof req.query.clientId === "string" ? req.query.clientId.trim() : "";
    if (!clientId) {
      res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" });
      return;
    }
    if (!(await scopedClient(req, clientId))) {
      res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" });
      return;
    }
    res.json({ sugestoes: await listarPendentes(prisma, clientWhere(req), clientId, podeDe(req)) });
  };
}

export function editHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    if (!requireOrganization(req, res)) return;
    const corpo = (req.body ?? {}) as { texto?: unknown; versao?: unknown };
    const t = validarTexto(corpo.texto);
    if (!t.ok) return responder(res, t);
    const v = lerVersao(corpo.versao);
    if (!v.ok) return responder(res, v);
    responder(res, await editarTexto(prisma, clientWhere(req), idDe(req), t.valor, v.valor, podeDe(req)));
  };
}

export function decideHandler(acao: "approve" | "reject", deps: AiReviewDeps = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!requireOrganization(req, res)) return;
    const agora = (deps.now ?? (() => new Date()))();
    let r;
    if (acao === "approve") {
      const corpo = (req.body ?? {}) as { versao?: unknown; confirmarJaRespondido?: unknown };
      const v = lerVersao(corpo.versao);
      if (!v.ok) return responder(res, v);
      r = await aprovar(prisma, clientWhere(req), idDe(req), req.user!.id, agora, v.valor, {
        confirmarJaRespondido: corpo.confirmarJaRespondido === true,
        enviarComentario: deps.enviarComentario,
        pode: podeDe(req),
        log: (level, fields, msg) => logger[level](fields, msg),
      });
    } else r = await rejeitar(prisma, clientWhere(req), idDe(req), req.user!.id, agora, podeDe(req));
    responder<unknown>(res, r);
  };
}

const router = wrapAsyncRouter(Router());
const papeis = requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR);

router.get("/api/ai/suggestions", chaveLigada, papeis, listHandler());
router.patch("/api/ai/suggestions/:id", chaveLigada, papeis, editHandler());
router.post("/api/ai/suggestions/:id/approve", chaveLigada, papeis, decideHandler("approve"));
router.post("/api/ai/suggestions/:id/reject", chaveLigada, papeis, decideHandler("reject"));

export const aiSuggestionsRoutes = router;
