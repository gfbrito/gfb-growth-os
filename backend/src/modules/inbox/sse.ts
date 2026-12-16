/**
 * GET /api/inbox/events: canal SSE da caixa de entrada.
 * O escopo vem só de req.user (EventSource não manda cabeçalho); cliente na query, cabeçalho ou cookie não conta.
 * Desligado sem INBOX_SSE_ENABLED=1.
 */
import type { Request, Response } from "express";
import type { AuthenticatedUser } from "../../middlewares/auth.js";
import { hasModule } from "../../middlewares/access.js";
import { isShuttingDown } from "../../utils/shutdown.js";
import { subscribe, type InboxEvent } from "./bus.js";

// Números provisórios (N18 aberta): total de L750; 5 por usuário cobre algumas abas.
/** Proxy corta conexão parada; o comentário a cada 20 s mantém o fluxo vivo. */
export const BATIMENTO_MS = 20_000;
export const TETO_POR_USUARIO = 5;
export const TETO_TOTAL = 200;
/** Cliente lento: passou disso esperando o drain, descarta e manda resync. */
export const FILA_MAX = 100;
/** Atraso máximo (ms) pedido na reconexão ao desligar, para espalhar os clientes. */
export const RECONNECT_MAX_MS = 5_000;

const RESYNC = "event: resync\ndata: {}\n\n";
const LIMITE = { error: "Muitas conexões abertas. Feche outras abas e tente de novo.", code: "SSE_LIMIT" };
const ENCERRANDO = { error: "Servidor reiniciando. Tente de novo em instantes.", code: "SHUTTING_DOWN" };

let total = 0;
const porUsuario = new Map<string, number>();
const conexoes = new Set<(retryMs: number) => void>();

export function conexoesAbertas(): number {
  return total;
}

/** Evento SSE que pede reconexão espalhada sem sobrescrever o Last-Event-ID. */
export function formatReconnect(retryMs: number): string {
  const ms = Math.max(0, Math.min(RECONNECT_MAX_MS, Math.round(retryMs)));
  return `retry: ${ms}\nevent: reconnect\ndata: ${JSON.stringify({ retryMs: ms })}\n\n`;
}

/** Avisa cada cliente para reconectar com atraso aleatório de 0 a 5 s e fecha o fluxo. */
export function closeSseConnections(random: () => number = Math.random): number {
  const ativas = [...conexoes];
  for (const encerrar of ativas) {
    const r = random();
    const clamped = Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0;
    const delayMs = Math.min(RECONNECT_MAX_MS, Math.floor(clamped * (RECONNECT_MAX_MS + 1)));
    encerrar(delayMs);
  }
  return ativas.length;
}

function liberar(userId: string): void {
  total = Math.max(0, total - 1);
  const n = (porUsuario.get(userId) ?? 0) - 1;
  if (n > 0) porUsuario.set(userId, n);
  else porUsuario.delete(userId);
}

export function inboxSseEnabled(): boolean {
  return process.env.INBOX_SSE_ENABLED === "1";
}

type Viewer = Pick<AuthenticatedUser, "organizationId" | "access">;

/** Mesma organização e (irrestrito ou com whatsapp no cliente do evento). */
export function podeReceber(user: Viewer | undefined, ev: InboxEvent): boolean {
  if (!user?.organizationId || ev.organizationId !== user.organizationId) return false;
  return user.access === null || hasModule(user, ev.clientId, ["whatsapp"]);
}

/** Um evento no formato SSE. O id perde quebras de linha para não abrir campo novo; id vazio sai sem `id:`. */
export function formatEvent(ev: InboxEvent): string {
  const { clientId: _ignorado, ...data } = ev.data;
  const id = String(ev.id).replace(/[\r\n]/g, "");
  const linhaId = id ? `id: ${id}\n` : "";
  return `${linhaId}event: ${ev.type}\ndata: ${JSON.stringify({ clientId: ev.clientId, ...data })}\n\n`;
}

export function inboxEvents(req: Request, res: Response): void {
  if (!inboxSseEnabled()) {
    res.status(404).json({ error: "Não encontrado", code: "NOT_FOUND" });
    return;
  }
  if (isShuttingDown()) {
    res.setHeader("Retry-After", "3");
    res.status(503).json(ENCERRANDO);
    return;
  }
  const user = req.user;
  if (!user) {
    res.status(401).json({ error: "Authentication required", code: "UNAUTHORIZED" });
    return;
  }

  if (total >= TETO_TOTAL || (porUsuario.get(user.id) ?? 0) >= TETO_POR_USUARIO) {
    res.setHeader("Retry-After", "30");
    res.status(429).json(LIMITE);
    return;
  }
  // O navegador pode ter fechado enquanto a autenticação esperava o banco: o close já passou e não volta
  if (req.socket?.destroyed || res.destroyed || res.writableEnded) return;
  total++;
  porUsuario.set(user.id, (porUsuario.get(user.id) ?? 0) + 1);

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  // Com write devolvendo false, espera o drain na fila; estourou, descarta e manda um resync só
  let closed = false;
  let cheio = false;
  let descartou = false;
  const fila: string[] = [];
  const escrever = (chunk: string) => {
    if (closed || res.writableEnded || res.destroyed) return;
    if (!cheio) {
      cheio = !res.write(chunk);
      return;
    }
    if (descartou) return;
    fila.push(chunk);
    if (fila.length > FILA_MAX) {
      fila.length = 0;
      descartou = true;
      res.write(RESYNC);
    }
  };
  res.on("drain", () => {
    if (closed) return;
    cheio = false;
    descartou = false;
    while (fila.length && !cheio) escrever(fila.shift()!);
  });

  escrever("retry: 5000\n\n");
  // Sem cursor gravado ainda (1.9/1), não dá para reenviar o intervalo: o navegador busca tudo de novo
  if (req.headers?.["last-event-id"]) escrever(RESYNC);

  const unsubscribe = subscribe((ev) => {
    if (podeReceber(user, ev)) escrever(formatEvent(ev));
  });
  const batimento = setInterval(() => {
    if (!cheio) escrever(": ping\n\n");
  }, BATIMENTO_MS);
  batimento.unref();

  // A conexão só fecha pelo navegador ou no desligamento; sem "finish", o log de requisição não sai
  const start = Date.now();
  const close = () => {
    if (closed) return;
    closed = true;
    conexoes.delete(encerrar);
    clearInterval(batimento);
    unsubscribe();
    fila.length = 0;
    liberar(user.id);
    req.log?.info({ method: req.method, path: req.path, durationMs: Date.now() - start, userId: user.id }, "Canal SSE fechado");
  };
  const encerrar = (retryMs: number) => {
    if (closed) return;
    close();
    if (!res.writableEnded && !res.destroyed) {
      try {
        res.write(formatReconnect(retryMs));
      } catch {
        // socket já caído ao desligar: não impede fechar as demais conexões
      }
      try {
        res.end();
      } catch {
        // idem
      }
    }
  };
  conexoes.add(encerrar);
  req.on("close", close);
  res.on("close", close);
}
