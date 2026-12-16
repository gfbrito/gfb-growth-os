/**
 * 3.2d: presença na conversa ("está vendo"), só em memória do processo. Nada vai ao banco.
 * Cada batida vale PRESENCA_TTL_MS; sem batida nova, some. Desligada sem INBOX_PRESENCE_ENABLED=1 e INBOX_SSE_ENABLED=1.
 * O evento sai pelo barramento da caixa (bus.ts) e o SSE entrega só a quem pode ver o cliente.
 * Vale para um processo só, como o barramento: com mais de uma réplica, cada uma vê só as batidas que recebe.
 *
 * D39 pendente. DECISAO PROVISÓRIA: só o tipo "vendo" (sem "digitando") e só para a mesma
 * organização e o mesmo cliente da conversa. Para ligar "digitando", somar o tipo em TIPOS_PERMITIDOS.
 */
import { fixedWindowCounter, type FixedWindowCounter } from "../../middlewares/rateLimit.js";
import { publish } from "./bus.js";

export const PRESENCA_TTL_MS = 30_000;
/** Batida repetida dentro disso não gera evento novo (a tela já mostra). */
export const PRESENCA_REPUBLICA_MS = 10_000;
/** Teto de batidas por usuário por minuto (a tela bate a cada 10 s). */
export const PRESENCA_MAX_POR_MIN = 20;
/** Teto de entradas guardadas no processo; cheio, a batida nova não entra. */
export const PRESENCA_MAX_ENTRADAS = 10_000;

export const TIPOS_PERMITIDOS = ["vendo"] as const;
export type PresencaTipo = (typeof TIPOS_PERMITIDOS)[number];

/** Liga só com as duas chaves: sem o canal SSE (INBOX_SSE_ENABLED=1) o evento não chegaria a ninguém. */
export function presencaEnabled(): boolean {
  return process.env.INBOX_PRESENCE_ENABLED === "1" && process.env.INBOX_SSE_ENABLED === "1";
}

export function tipoValido(t: unknown): t is PresencaTipo {
  return typeof t === "string" && (TIPOS_PERMITIDOS as readonly string[]).includes(t);
}

type Entrada = {
  organizationId: string;
  clientId: string;
  conversationId: string;
  userId: string;
  tipo: PresencaTipo;
  expiraEm: number;
  publicadoEm: number;
};

const mapa = new Map<string, Entrada>();
let limite: FixedWindowCounter = fixedWindowCounter({ windowMs: 60_000, max: PRESENCA_MAX_POR_MIN });

const chave = (clientId: string, conversationId: string, userId: string) => `${clientId}\u0000${conversationId}\u0000${userId}`;

function varrer(now: number): void {
  for (const [k, e] of mapa) if (e.expiraEm <= now) mapa.delete(k);
}

/** Conta a batida do usuário; devolve os segundos de espera quando passou do teto, ou null. */
export function passouDoLimite(userId: string, now = Date.now()): number | null {
  const r = limite.hit(userId, now);
  return r.limited ? r.retryAfterS : null;
}

/**
 * Anota a batida e publica o evento (só ids e tipo) quando é nova, mudou de tipo ou a última
 * publicação passou de PRESENCA_REPUBLICA_MS. Devolve true se publicou.
 */
export function anotarPresenca(
  p: { organizationId: string; clientId: string; conversationId: string; userId: string; tipo: PresencaTipo },
  now = Date.now(),
): boolean {
  varrer(now);
  const k = chave(p.clientId, p.conversationId, p.userId);
  const antes = mapa.get(k);
  if (!antes && mapa.size >= PRESENCA_MAX_ENTRADAS) return false;
  const publicar = !antes || antes.organizationId !== p.organizationId || antes.tipo !== p.tipo || now - antes.publicadoEm >= PRESENCA_REPUBLICA_MS;
  mapa.set(k, { ...p, expiraEm: now + PRESENCA_TTL_MS, publicadoEm: publicar ? now : antes!.publicadoEm });
  if (publicar) {
    // Sem id: o evento de presença não mexe no Last-Event-ID (cursor das mensagens)
    publish({
      id: "",
      type: "presence",
      organizationId: p.organizationId,
      clientId: p.clientId,
      data: { conversationId: p.conversationId, userId: p.userId, tipo: p.tipo, ttlMs: PRESENCA_TTL_MS },
    });
  }
  return publicar;
}

/** Quem está na conversa agora (ids), sem os expirados. */
export function presencasAtivas(clientId: string, conversationId: string, now = Date.now()): { userId: string; tipo: PresencaTipo }[] {
  varrer(now);
  const out: { userId: string; tipo: PresencaTipo }[] = [];
  for (const e of mapa.values()) if (e.clientId === clientId && e.conversationId === conversationId) out.push({ userId: e.userId, tipo: e.tipo });
  return out;
}

export function totalPresencas(): number {
  return mapa.size;
}

export function resetPresencaParaTeste(): void {
  mapa.clear();
  limite = fixedWindowCounter({ windowMs: 60_000, max: PRESENCA_MAX_POR_MIN });
}
