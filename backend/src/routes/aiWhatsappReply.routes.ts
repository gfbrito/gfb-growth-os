/**
 * 6.8/2: sugestão de resposta da IA no WhatsApp, pedida pela agência na conversa.
 *   POST /api/ai/whatsapp-replies   { clientId, conversationId }        gera a sugestão (PENDING em ai_suggestions)
 *   GET  /api/ai/whatsapp-replies?clientId=&conversationId=             estado: pode sugerir (com os motivos do portão)
 *                                                                      e as últimas sugestões, com o estado do envio
 * Aprovar, editar e rejeitar ficam nas rotas da 6.11 (/api/ai/suggestions), usadas pelo painel da conversa e pela tela
 * de aprovação; aprovar põe a mensagem na fila, uma vez só.
 *
 * Chave AI_WHATSAPP_SUGGEST_ENABLED (desligada por padrão): desligada, tudo responde 404 antes de qualquer checagem
 * (porta em app.ts). Gerar também exige as chaves da IA (409 NOT_READY com a lista, pelo portão). Papéis: OWNER, ADMIN e
 * GESTOR (cliente e módulo whatsapp liberados) e SUPER_ADMIN. Escopo: organização, cliente e conversa do cliente.
 */
import { Router, type Request, type Response } from "express";
import { UserRole } from "@prisma/client";
import { requireOrganization, scopedClient } from "../middlewares/orgScope.js";
import { requireRole } from "../middlewares/scope.js";
import { rateLimit } from "../middlewares/rateLimit.js";
import { hasModule } from "../middlewares/access.js";
import { readWhatsappReplyConfig } from "../modules/ai/whatsappReply.js";
import { estadoDaConversa, gerarSugestaoWhatsapp, type DepsGerar } from "../modules/ai/whatsappReply.store.js";
import type { AlvoConversa } from "../modules/ai/whatsappPortao.store.js";
import { versaoDe } from "../modules/ai/review.js";
import { runAi } from "../modules/ai/client.js";
import { aiLeadRefKey } from "../modules/ai/context.js";
import { prisma } from "../services/db.js";
import { wrapAsyncRouter } from "../utils/asyncHandler.js";
import { logger } from "../utils/logger.js";

const texto = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

async function alvoDoPedido(req: Request, res: Response, fonte: Record<string, unknown>): Promise<AlvoConversa | null> {
  if (!requireOrganization(req, res)) return null;
  const clientId = texto(fonte.clientId);
  const conversationId = texto(fonte.conversationId);
  if (!clientId || clientId.length > 64) { res.status(400).json({ error: "Informe o cliente.", code: "MISSING_CLIENT" }); return null; }
  if (!ID_RE.test(conversationId)) { res.status(400).json({ error: "Conversa inválida.", code: "INVALID_BODY" }); return null; }
  const cli = await scopedClient(req, clientId);
  if (!cli) { res.status(404).json({ error: "Cliente não encontrado", code: "NOT_FOUND" }); return null; }
  if (!hasModule(req.user, clientId, ["whatsapp"])) { res.status(403).json({ error: "Seu acesso a este cliente não inclui o WhatsApp.", code: "MODULE_DENIED" }); return null; }
  const conv = await prisma.chatConversation.findFirst({ where: { id: conversationId, clientId }, select: { id: true } });
  if (!conv) { res.status(404).json({ error: "Conversa não encontrada", code: "NOT_FOUND" }); return null; }
  return { organizationId: cli.organizationId, clientId, conversationId };
}

export function gerarHandler(deps: Partial<Pick<DepsGerar, "run" | "key">> = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    const alvo = await alvoDoPedido(req, res, (req.body ?? {}) as Record<string, unknown>);
    if (!alvo) return;
    let key: Buffer;
    try { key = deps.key ?? aiLeadRefKey(); }
    catch { res.status(409).json({ error: "A IA não está pronta: falta a chave do servidor.", code: "NOT_READY", faltando: ["APP_ENCRYPTION_KEY"] }); return; }
    const r = await gerarSugestaoWhatsapp(prisma, {
      run: deps.run ?? runAi, key, config: readWhatsappReplyConfig(),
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
    const e = await estadoDaConversa(prisma, alvo);
    if (!e) { res.status(404).json({ error: "Conversa não encontrada", code: "NOT_FOUND" }); return; }
    // A versão (6.11) vai só na pendente: é ela que o painel edita e aprova.
    res.json({ ...e, sugestoes: e.sugestoes.map((s) => (s.estado === "PENDING" ? { ...s, versao: versaoDe("PENDING", s.texto, s.textoEditado) } : s)) });
  };
}

const router = wrapAsyncRouter(Router());
const papeis = requireRole(UserRole.OWNER, UserRole.ADMIN, UserRole.GESTOR);
// Cada pedido é uma chamada paga: 10 por minuto por pessoa.
const limite = rateLimit({ windowMs: 60_000, max: 10, key: (req) => `ai-whatsapp-reply:${req.user?.id ?? ""}` });

router.post("/api/ai/whatsapp-replies", papeis, limite, gerarHandler());
router.get("/api/ai/whatsapp-replies", papeis, estadoHandler());

export const aiWhatsappReplyRoutes = router;
