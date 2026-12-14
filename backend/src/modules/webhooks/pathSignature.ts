/**
 * Assinatura da URL da porta EvoGo (L593): /api/webhooks/whatsapp/evogo/:numberId/:sig,
 * com sig = HMAC-SHA256(WEBHOOK_PATH_KEY, numberId) em base64url sem "=".
 * Sem banco: recusa antes de qualquer consulta. Rotação com chave atual e anterior.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const CHAVE_MIN = 32;
const NUMBER_ID_MAX = 64;
const SIG_RE = /^[A-Za-z0-9_-]{43}$/;

export interface ChavesCaminho {
  atual: string | null;
  anterior: string | null;
}

export function assinarCaminho(numberId: string, chave: string): string {
  return createHmac("sha256", chave).update(numberId, "utf8").digest("base64url");
}

function chaveValida(v: unknown): string | null {
  return typeof v === "string" && v.length >= CHAVE_MIN ? v : null;
}

export function chavesDoAmbiente(env: Record<string, string | undefined> = process.env): ChavesCaminho {
  return { atual: chaveValida(env.WEBHOOK_PATH_KEY), anterior: chaveValida(env.WEBHOOK_PATH_KEY_PREV) };
}

/** Sem chave atual recusa tudo, mesmo com a anterior (falha fechada). */
export function confereAssinatura(numberId: string, sig: string, chaves: ChavesCaminho): boolean {
  if (typeof numberId !== "string" || !numberId || numberId.length > NUMBER_ID_MAX) return false;
  if (typeof sig !== "string" || !SIG_RE.test(sig)) return false;
  const atual = chaveValida(chaves?.atual);
  if (!atual) return false;
  const anterior = chaveValida(chaves?.anterior);
  const recebida = Buffer.from(sig, "utf8");
  // As duas comparações rodam sempre; sem chave anterior compara com a atual e descarta.
  const okAtual = timingSafeEqual(Buffer.from(assinarCaminho(numberId, atual), "utf8"), recebida);
  const okAnterior = timingSafeEqual(Buffer.from(assinarCaminho(numberId, anterior ?? atual), "utf8"), recebida);
  return okAtual || (anterior !== null && okAnterior);
}
