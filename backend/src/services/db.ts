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

/** Data pura "YYYY-MM-DD" (UTC). */
export function todayDate(): string {
  return new Date().toISOString().split("T")[0];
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
