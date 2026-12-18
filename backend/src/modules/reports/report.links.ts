/**
 * Links públicos do relatório (/r/<token>).
 * - token: 32 bytes aleatórios em base64url (43 caracteres); no banco só o sha256 (hex).
 * - a URL completa só aparece na resposta de quem criou o link (POST) ou na mensagem do envio.
 * - mes=null: o link mostra sempre o último mês fechado (e aceita ?mes até ele).
 * Funções puras aqui; rotas em report.routes.ts / report.public.ts.
 */
import { createHash, randomBytes } from "node:crypto";
import { UserRole } from "@prisma/client";
import { prisma } from "../../services/prisma.js";
import { REPORT_MONTH_RE, brtDay } from "../dashboard/dashboard.metrics.js";

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const MAX_EXPIRA_DIAS = 365;
export const MAX_LINKS_ATIVOS = 50;
export const ENVIO_LINK_DIAS = 90;

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Base pública do app: PUBLIC_BASE_URL, senão FRONTEND_URL (a mesma regra do link /l dos lançamentos). */
export function publicBaseUrl(env: Record<string, string | undefined> = process.env): string {
  return (env.PUBLIC_BASE_URL || env.FRONTEND_URL || "").replace(/\/+$/, "");
}

export function publicReportUrl(token: string, env: Record<string, string | undefined> = process.env): string {
  return `${publicBaseUrl(env)}/r/${token}`;
}

/** Tira o token de caminhos antes de logar. IG.7b/2: link rastreado /r/<token>/<execução>.<assinatura> inteiro. */
export function redactReportPath(path: string): string {
  return path.replace(/^(\/api\/public\/reports\/)[^/]+/i, "$1[token]")
    .replace(/^\/r\/[^/]+\/.*$/is, "/r/[token]/[ref]")
    .replace(/^(\/api\/webhooks\/whatsapp\/(?:evogo|evolution)\/[^/]+\/)[^/]+/i, "$1[sig]");
}

export function prevMonth(mes: string): string {
  const [y, m] = mes.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** Último mês fechado em BRT (o anterior ao corrente). */
export function lastClosedMonth(now: Date): string {
  return prevMonth(brtDay(now).month);
}

export interface LinkRow {
  id: string;
  clientId: string;
  mes: string | null;
  origem: string;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  viewCount: number;
  lastViewedAt: Date | null;
}

export function linkIsActive(l: Pick<LinkRow, "expiresAt" | "revokedAt">, now: Date): boolean {
  return !l.revokedAt && (!l.expiresAt || l.expiresAt.getTime() > now.getTime());
}

/**
 * Mês servido pelo link público. Link de mês fixo ignora ?mes; link "último fechado" aceita ?mes até o
 * último mês fechado. null = pedido inválido.
 */
export function resolvePublicMonth(linkMes: string | null, query: unknown, now: Date): string | null {
  if (linkMes) return linkMes;
  const last = lastClosedMonth(now);
  if (query === undefined || query === null || query === "") return last;
  if (typeof query !== "string" || !REPORT_MONTH_RE.test(query) || query > last) return null;
  return query;
}

/** Equipe da agência logada (não conta visualização). CLIENT logado conta como cliente. */
export function isTeamViewer(user: { role?: UserRole | string } | undefined | null): boolean {
  return !!user && !!user.role && user.role !== UserRole.CLIENT;
}

/** Corpo do POST /links. */
export function parseLinkInput(body: unknown, now: Date): { ok: true; mes: string | null; expiraDias: number | null } | { ok: false; error: string } {
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  let mes: string | null = null;
  if (b.mes !== undefined && b.mes !== null && b.mes !== "") {
    if (typeof b.mes !== "string" || !REPORT_MONTH_RE.test(b.mes)) return { ok: false, error: "Mês inválido (use AAAA-MM)." };
    if (b.mes > brtDay(now).month) return { ok: false, error: "Mês futuro: ainda não há relatório." };
    mes = b.mes;
  }
  let expiraDias: number | null = null;
  if (b.expira_dias !== undefined && b.expira_dias !== null) {
    if (!Number.isInteger(b.expira_dias) || (b.expira_dias as number) < 1 || (b.expira_dias as number) > MAX_EXPIRA_DIAS) {
      return { ok: false, error: `Validade deve ser de 1 a ${MAX_EXPIRA_DIAS} dias (ou sem validade).` };
    }
    expiraDias = b.expira_dias as number;
  }
  return { ok: true, mes, expiraDias };
}

export interface LinkDTO {
  id: string;
  mes: string | null;
  origem: string;
  criado_em: string;
  expira_em: string | null;
  revogado: boolean;
  ativo: boolean;
  visualizacoes: number;
  ultima_visualizacao: string | null;
  url?: string;
}

export function linkDTO(l: LinkRow, now: Date, url?: string): LinkDTO {
  return {
    id: l.id,
    mes: l.mes,
    origem: l.origem,
    criado_em: l.createdAt.toISOString(),
    expira_em: l.expiresAt ? l.expiresAt.toISOString() : null,
    revogado: !!l.revokedAt,
    ativo: linkIsActive(l, now),
    visualizacoes: l.viewCount,
    ultima_visualizacao: l.lastViewedAt ? l.lastViewedAt.toISOString() : null,
    ...(url ? { url } : {}),
  };
}

/** Cria o link e devolve a URL com o token (única vez que ele existe fora da memória). */
export async function createReportLink(input: {
  clientId: string;
  mes: string | null;
  expiraDias: number | null;
  origem: "manual" | "envio";
  createdBy: string | null;
  now?: Date;
}): Promise<{ row: LinkRow; url: string }> {
  const now = input.now ?? new Date();
  const token = newToken();
  const row = await prisma.clientReportLink.create({
    data: {
      clientId: input.clientId,
      tokenHash: hashToken(token),
      mes: input.mes,
      origem: input.origem,
      expiresAt: input.expiraDias ? new Date(now.getTime() + input.expiraDias * 86_400_000) : null,
      createdBy: input.createdBy,
    },
  });
  return { row, url: publicReportUrl(token) };
}

/** Deduplicador de visualização: mesma pessoa (IP) no mesmo link conta 1 vez a cada 30 min. */
export function createViewDeduper(windowMs = 30 * 60_000, maxKeys = 5000) {
  const seen = new Map<string, number>();
  return (key: string, now = Date.now()): boolean => {
    const t = seen.get(key);
    if (t != null && now - t < windowMs) return false;
    seen.set(key, now);
    if (seen.size > maxKeys) for (const [k, v] of seen) if (now - v >= windowMs) seen.delete(k);
    return true;
  };
}

/**
 * Conta a visualização? Só fora da equipe e uma vez por janela por IP. `take` (o deduplicador) só é
 * chamado para quem não é da equipe, para a visita da equipe não gastar a janela do cliente.
 */
export function shouldCountView(user: { role?: UserRole | string } | undefined | null, take: () => boolean): boolean {
  return !isTeamViewer(user) && take();
}
