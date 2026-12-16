/**
 * 3.2d: POST /api/whatsapp/presence { clientId, conversationId, tipo } (desligada sem INBOX_PRESENCE_ENABLED=1 e INBOX_SSE_ENABLED=1: 404).
 * Escopo: cliente da organização do usuário (orgScope.scopedClient), módulo whatsapp nele e conversa desse cliente.
 * Responde 204; nada gravado no banco (presence.ts).
 */
import type { Request, Response } from "express";
import { hasModule } from "../../middlewares/access.js";
import { scopedClient } from "../../middlewares/orgScope.js";
import { prisma } from "../../services/db.js";
import { anotarPresenca, passouDoLimite, presencaEnabled, tipoValido } from "./presence.js";

const NAO_ENCONTRADO = { error: "Não encontrado", code: "NOT_FOUND" };
const ID_MAX = 64;

const idOk = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= ID_MAX;

export async function postPresence(req: Request, res: Response): Promise<void> {
  if (!presencaEnabled()) { res.status(404).json(NAO_ENCONTRADO); return; }
  const user = req.user;
  if (!user) { res.status(401).json({ error: "Authentication required", code: "UNAUTHORIZED" }); return; }
  const { clientId, conversationId, tipo } = (req.body ?? {}) as Record<string, unknown>;
  if (!idOk(clientId) || !idOk(conversationId) || !tipoValido(tipo)) {
    res.status(400).json({ error: "Pedido inválido", code: "PRESENCA_INVALIDA" });
    return;
  }
  // Limite antes do banco: batida demais não custa consulta
  const espera = passouDoLimite(user.id);
  if (espera !== null) {
    res.setHeader("Retry-After", String(espera));
    res.status(429).json({ error: "Muitos avisos seguidos. Tente de novo em instantes.", code: "RATE_LIMITED", retryAfterS: espera });
    return;
  }
  const client = await scopedClient(req, clientId);
  if (!client || !hasModule(user, clientId, ["whatsapp"])) { res.status(404).json(NAO_ENCONTRADO); return; }
  const conversa = await prisma.chatConversation.findFirst({ where: { id: conversationId, clientId }, select: { id: true } });
  if (!conversa) { res.status(404).json(NAO_ENCONTRADO); return; }
  anotarPresenca({ organizationId: client.organizationId, clientId, conversationId, userId: user.id, tipo });
  res.status(204).end();
}
