/**
 * 3.2: GET /api/whatsapp/changes?clientId=&cursor=&limit= (desligada sem CHAT_CURSOR_ENABLED=1: 404).
 * Sem agendador no servidor: a tela consulta. Protocolo do cursor em chatCursor.ts.
 * Escopo: cliente da organização do usuário (orgScope.scopedClient) e módulo whatsapp nele.
 */
import type { Request, Response } from "express";
import { hasModule } from "../../middlewares/access.js";
import { scopedClient } from "../../middlewares/orgScope.js";
import { chatCursorEnabled, decodificar, lerMudancas, LIMITE_MAX, LIMITE_PADRAO } from "./chatCursor.js";

function codigoPg(e: unknown): string | undefined {
  const x = e as { code?: string; meta?: { code?: string }; message?: string };
  return x?.meta?.code ?? (typeof x?.message === "string" && x.message.includes("55P03") ? "55P03" : x?.code);
}

export async function listChatChanges(req: Request, res: Response): Promise<void> {
  if (!chatCursorEnabled()) { res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" }); return; }
  const clientId = typeof req.query.clientId === "string" ? req.query.clientId : "";
  if (!clientId) { res.status(400).json({ error: "clientId é obrigatório" }); return; }
  if (!(await scopedClient(req, clientId)) || !hasModule(req.user, clientId, ["whatsapp"])) {
    res.status(404).json({ error: "Cliente não encontrado" });
    return;
  }
  const rawLimit = req.query.limit === undefined ? LIMITE_PADRAO : Number(req.query.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1) { res.status(400).json({ error: "limit inválido" }); return; }
  const limite = Math.min(rawLimit, LIMITE_MAX);
  const raw = req.query.cursor;
  let cursor = null;
  if (raw !== undefined && raw !== "") {
    cursor = typeof raw === "string" ? decodificar(raw, clientId) : null;
    if (!cursor) { res.status(400).json({ error: "Cursor inválido", code: "CURSOR_INVALIDO" }); return; }
  }
  try {
    res.json(await lerMudancas(clientId, cursor, limite));
  } catch (e) {
    // Trava do ponto estável não veio no prazo: a tela tenta de novo com recuo
    if (codigoPg(e) === "55P03") { res.status(503).json({ error: "Ocupado, tente de novo", code: "RETRY" }); return; }
    throw e;
  }
}
