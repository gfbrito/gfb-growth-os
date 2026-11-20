/**
 * Mensagem de lançamento com mídia (pura). Só sai pela Evolution API (gateway.sendMedia);
 * a EvoGo recusa com EVOGO_NO_MEDIA. POLL continua fora.
 *
 * A URL é buscada pelo servidor da Evolution, então só aceita https com nome de domínio público:
 * nada de IP literal, localhost, nome sem ponto (serviço interno do Docker) ou .local/.internal.
 */
import { isMediaKind, type MediaKind } from "../whatsapp/gateway.js";

export const MEDIA_URL_MAX = 2000;
export const CAPTION_MAX = 1024;

export function isPublicHttpsUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".")) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) return false;
  if (/(^|\.)(localhost|local|internal|lan|home|localdomain)$/.test(host)) return false;
  return true;
}

export type LaunchMediaResult =
  | { ok: true; kind: "TEXT"; text: string }
  | { ok: true; kind: MediaKind; url: string; caption: string }
  | { ok: false; status: number; code: string; error: string };

/** Valida tipo, texto/legenda e URL da mídia de uma mensagem de lançamento. */
export function parseLaunchMessageBody(type: string, content: unknown, mediaUrl: unknown): LaunchMediaResult {
  const text = typeof content === "string" ? content.trim() : "";
  if (type === "TEXT") {
    if (!text || text.length > 4096) return { ok: false, status: 400, code: "INVALID_CONTENT", error: "Escreva o texto da mensagem (até 4096 caracteres)." };
    return { ok: true, kind: "TEXT", text };
  }
  if (!isMediaKind(type)) {
    return { ok: false, status: 422, code: "TYPE_NOT_SUPPORTED", error: "Tipo de mensagem não enviado pelo WhatsApp (aceitos: texto, imagem, vídeo, áudio e documento)." };
  }
  const url = typeof mediaUrl === "string" ? mediaUrl.trim() : "";
  if (!url || url.length > MEDIA_URL_MAX || !isPublicHttpsUrl(url)) {
    return { ok: false, status: 400, code: "INVALID_MEDIA_URL", error: "Informe o link público (https) do arquivo da mídia." };
  }
  if (text.length > CAPTION_MAX) return { ok: false, status: 400, code: "INVALID_CONTENT", error: `A legenda vai até ${CAPTION_MAX} caracteres.` };
  // Áudio não tem legenda no WhatsApp
  return { ok: true, kind: type, url, caption: type === "AUDIO" ? "" : text };
}
