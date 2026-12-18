/**
 * 6.7: sugestão de resposta a comentário do Instagram, pedida pela agência.
 *   POST /api/ai/comment-replies   { clientId, ig, commentId }   gera a sugestão (PENDING em ai_suggestions)
 *   GET  /api/ai/comment-replies?clientId=&ig=&commentId=        estado: base do cliente e sugestões do comentário
 * Aprovar, editar e rejeitar ficam na tela da 6.11 (/api/ai/suggestions); aprovar publica a resposta, uma vez só.
 *
 * Chave AI_COMMENT_REPLY_ENABLED (desligada por padrão): desligada, tudo responde 404 antes de qualquer checagem (porta em
 * app.ts). Gerar também exige AI_CLIENT_ENABLED, AI_CONTEXT_ENABLED, AI_BUDGET_ENABLED, AI_KNOWLEDGE_CONTEXT_ENABLED e
 * AI_SUGGESTIONS_REVIEW_ENABLED (409 NOT_READY com a lista). Papéis: OWNER, ADMIN e GESTOR (clientes e módulo organic
 * liberados) e SUPER_ADMIN. Escopo: organização e cliente em toda consulta.
 */
import { Router, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import { rateLimit } from "../middlewares/rateLimit.js";
import { hasOrganicCommentsAccess } from "../middlewares/access.js";
import { commentReplyPrereqsFaltando, readCommentReplyConfig } from "../modules/ai/commentReply.js";
import { alvoValido, estadoDoComentario, gerarSugestaoComentario, type Alvo, type DepsGerar } from "../modules/ai/commentReply.store.js";
import { runAi } from "../modules/ai/client.js";
import { aiLeadRefKey } from "../modules/ai/context.js";
import { readOrganicData } from "../modules/organic/organic.store.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import { logger } from "../utils/logger.js";

const texto = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

async function alvoDoPedido(req: Request, res: Response, fonte: Record<string, unknown>): Promise<Alvo | null> {
  if (!requireOrganization(req, res)) return null;
  const clientId = texto(fonte.clientId);
  const igUserId = texto(fonte.ig);
  const commentId = texto(fonte.commentId);
  if (!clientId || clientId.length > 64) { res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" }); return null; }
  if (!alvoValido(igUserId, commentId)) { res.status(400).json({ error: "Conta do Instagram ou comentário inválido.", code: "INVALID_BODY" }); return null; }
  const cli = await scopedClient(req, clientId);
  if (!cli) { res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" }); return null; }
  // R2 da revisão: quem tem só algumas abas do Orgânico precisa da aba Comentários (o portão por aba não vê este caminho).
  if (!hasOrganicCommentsAccess(req.user, clientId)) { res.status(403).json({ error: "Seu acesso a este cliente não inclui a aba Comentários.", code: "TAB_DENIED" }); return null; }
  return { organizationId: cli.organizationId, clientId, igUserId, commentId };
}

async function legendaDe(clientId: string, igUserId: string, mediaId: string): Promise<string | null> {
  const data = await readOrganicData(clientId, igUserId);
  const m = (data?.midias ?? []).find((x) => x.id === mediaId);
  return m && typeof m.legenda === "string" && m.legenda.trim() ? m.legenda : null;
}

export function gerarHandler(deps: Partial<Pick<DepsGerar, "run" | "key">> = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    const alvo = await alvoDoPedido(req, res, (req.body ?? {}) as Record<string, unknown>);
    if (!alvo) return;
    const faltando = commentReplyPrereqsFaltando();
    if (faltando.length) {
      res.status(409).json({ error: "A sugestão por IA ainda não está pronta para uso: faltam chaves ligadas.", code: "NOT_READY", faltando });
      return;
    }
    let key: Buffer;
    try { key = deps.key ?? aiLeadRefKey(); }
    catch { res.status(409).json({ error: "A IA não está pronta: falta a chave do servidor.", code: "NOT_READY", faltando: ["APP_ENCRYPTION_KEY"] }); return; }
    const r = await gerarSugestaoComentario(prisma, {
      run: deps.run ?? runAi, key, config: readCommentReplyConfig(), legenda: legendaDe,
      log: (level, fields, msg) => logger[level](fields, msg),
    }, alvo);
    if (r.ok) { res.status(201).json({ sugestao: r.sugestao }); return; }
    res.status(r.status).json({ ...(r.extra ?? {}), error: r.error, code: r.code });
  };
}

export function estadoHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const alvo = await alvoDoPedido(req, res, req.query as Record<string, unknown>);
    if (!alvo) return;
    res.json({ ...(await estadoDoComentario(prisma, alvo)), faltando: commentReplyPrereqsFaltando() });
  };
}

const router = wrapAsyncRouter(Router());
const papeis = requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR);
// Cada pedido é uma chamada paga: 10 por minuto por pessoa.
const limite = rateLimit({ windowMs: 60_000, max: 10, key: (req) => `ai-comment-reply:${req.user?.id ?? ""}` });

router.post("/api/ai/comment-replies", papeis, limite, gerarHandler());
router.get("/api/ai/comment-replies", papeis, estadoHandler());

export const aiCommentReplyRoutes = router;
