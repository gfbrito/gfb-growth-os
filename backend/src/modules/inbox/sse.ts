/**
 * GET /api/inbox/events: canal SSE da caixa de entrada.
 * O escopo vem só de req.user (EventSource não manda cabeçalho); cliente na query, cabeçalho ou cookie não conta.
 * Desligado sem INBOX_SSE_ENABLED=1. Sinal de vida, tetos e fila por conexão ficam para a 3.2a2.
 */
import type { Request, Response } from "express";
import type { AuthenticatedUser } from "../../middlewares/auth.js";
import { hasModule } from "../../middlewares/access.js";
import { subscribe, type InboxEvent } from "./bus.js";

export function inboxSseEnabled(): boolean {
  return process.env.INBOX_SSE_ENABLED === "1";
}

type Viewer = Pick<AuthenticatedUser, "organizationId" | "access">;

/** Mesma organização e (irrestrito ou com whatsapp no cliente do evento). */
export function podeReceber(user: Viewer | undefined, ev: InboxEvent): boolean {
  if (!user?.organizationId || ev.organizationId !== user.organizationId) return false;
  return user.access === null || hasModule(user, ev.clientId, ["whatsapp"]);
}

/** Um evento no formato SSE. O id perde quebras de linha para não abrir campo novo. */
export function formatEvent(ev: InboxEvent): string {
  const { clientId: _ignorado, ...data } = ev.data;
  const id = String(ev.id).replace(/[\r\n]/g, "");
  return `id: ${id}\nevent: ${ev.type}\ndata: ${JSON.stringify({ clientId: ev.clientId, ...data })}\n\n`;
}

export function inboxEvents(req: Request, res: Response): void {
  if (!inboxSseEnabled()) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  const user = req.user;
  if (!user) {
    res.status(401).json({ error: "Authentication required", code: "UNAUTHORIZED" });
    return;
  }

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  res.write("retry: 5000\n\n");

  const unsubscribe = subscribe((ev) => {
    if (res.writableEnded || res.destroyed || !podeReceber(user, ev)) return;
    res.write(formatEvent(ev));
  });

  // A conexão só fecha pelo navegador: sem "finish", o log de requisição não sai; loga aqui, uma vez
  const start = Date.now();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    req.log?.info({ method: req.method, path: req.path, durationMs: Date.now() - start, userId: user.id }, "Canal SSE fechado");
  };
  req.on("close", close);
  res.on("close", close);
}
