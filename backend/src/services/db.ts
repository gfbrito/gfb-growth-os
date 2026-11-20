/**
 * Helpers compartilhados da camada de persistência (Prisma).
 * Ver convenções no topo de prisma/schema.prisma.
 */
import { Prisma } from "@prisma/client";

export { prisma } from "./prisma.js";

/** Timestamp ISO-8601 no mesmo formato que o antigo mockDb gravava. */
export function nowIso(): string {
  return new Date().toISOString();
}

/** Instante do banco (timestamptz → Date) para o DTO da API: string ISO UTC ou null. */
export function isoOrNull(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

/**
 * Instante vindo do domínio/da API (ISO ou Date) → Date para gravar em coluna timestamptz.
 * null/undefined/"" → null; texto que não parseia também vira null (nunca Invalid Date).
 */
export function toDateOrNull(v: string | Date | null | undefined): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Fuso de negócio da agência: o "hoje" das tarefas vira à meia-noite de Brasília, não às 21h (UTC). */
export const BUSINESS_TIME_ZONE = "America/Sao_Paulo";
const businessDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Data pura "YYYY-MM-DD" no fuso de negócio (America/Sao_Paulo). */
export function todayDate(now: Date = new Date()): string {
  return businessDateFormat.format(now);
}

/** Gera um id com prefixo legível, no mesmo estilo dos ids do mock (ex: "task_..."). */
export function genId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * O cadastro de clientes usa ATIVO/PAUSADO/ONBOARDING/CANCELADO e o mock antigo
 * usava ACTIVE/PAUSED. Considera ativo qualquer um dos dois "ativos".
 */
export function isClientActive(status: string | null | undefined): boolean {
  return status === "ATIVO" || status === "ACTIVE";
}

/**
 * Converte um valor qualquer para algo aceito numa coluna Json do Prisma
 * (BigInt → Number, undefined removido). Use ao gravar arrays/objetos embutidos.
 */
export function toJson<T>(value: T): Prisma.InputJsonValue {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? Number(v) : v))
  ) as Prisma.InputJsonValue;
}

/** Lê uma coluna Json tipada (o Prisma devolve JsonValue). */
export function fromJson<T>(value: Prisma.JsonValue | null | undefined, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  return value as unknown as T;
}

/**
 * Remove chaves com valor `undefined` de um objeto antes de passar a data: do Prisma
 * (útil para PATCH parcial vindo de req.body).
 */
export function compact<T extends Record<string, any>>(obj: T): Partial<T> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as Partial<T>;
}
