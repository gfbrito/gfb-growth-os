/**
 * Métrica principal do cliente (carteira): tipo de resultado principal e produtos.
 * Validação pura dos campos `mainResultType` e `goalProducts` do cadastro.
 */
import { randomBytes } from "node:crypto";
import { isResultType } from "../traffic/traffic.metrics.js";
import type { ResultType } from "../traffic/traffic.types.js";

/** Produto do infoprodutor: campanhas cujo nome contém `match` (sem acento/maiúsculas). */
export interface GoalProduct {
  id: string;
  name: string;
  match: string;
  /** Custo-meta por resultado em centavos (alcance: por mil); null = sem meta */
  targetCostCents: number | null;
}

export const MAX_GOAL_PRODUCTS = 10;
const MAX_TEXT = 60;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Objetivos do cliente: os tipos de resultado de anúncios + faturamento (ROAS) e seguidores (orgânico). */
export type ClientObjective = ResultType | "faturamento" | "seguidores";
export const CLIENT_OBJECTIVES: readonly ClientObjective[] = ["leads", "mensagens", "compras", "cadastros", "cliques", "alcance", "faturamento", "seguidores"];
export function isClientObjective(x: unknown): x is ClientObjective {
  return typeof x === "string" && (CLIENT_OBJECTIVES as readonly string[]).includes(x);
}

/** Tipo de resultado de anúncios do objetivo: faturamento → compras; seguidores → null (não forçar). */
export function objectiveResultType(o: unknown): ResultType | null {
  if (o === "faturamento") return "compras";
  return isResultType(o) ? o : null;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** null/""/ausente → null; tipo válido → ele; qualquer outro valor → erro. */
export function parseMainResultType(v: unknown): Parsed<ClientObjective | null> {
  if (v === null || v === undefined || v === "") return { ok: true, value: null };
  if (isClientObjective(v)) return { ok: true, value: v };
  return { ok: false, error: "Objetivo principal inválido (use leads, mensagens, compras, cadastros, cliques, alcance, faturamento ou seguidores)" };
}

function newProductId(): string {
  return `prd_${randomBytes(6).toString("hex")}`;
}

/** Valida e normaliza a lista de produtos (null/ausente → []). */
export function parseGoalProducts(v: unknown): Parsed<GoalProduct[]> {
  if (v === null || v === undefined) return { ok: true, value: [] };
  if (!Array.isArray(v)) return { ok: false, error: "Produtos devem ser uma lista" };
  if (v.length > MAX_GOAL_PRODUCTS) return { ok: false, error: `No máximo ${MAX_GOAL_PRODUCTS} produtos por cliente` };
  const out: GoalProduct[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    const p = v[i];
    const n = i + 1;
    if (!p || typeof p !== "object" || Array.isArray(p)) return { ok: false, error: `Produto ${n} inválido` };
    const o = p as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (name.length < 1 || name.length > MAX_TEXT) return { ok: false, error: `Produto ${n}: nome deve ter de 1 a ${MAX_TEXT} caracteres` };
    const match = typeof o.match === "string" ? o.match.trim() : "";
    if (match.length < 1 || match.length > MAX_TEXT) return { ok: false, error: `Produto ${n}: trecho do nome da campanha deve ter de 1 a ${MAX_TEXT} caracteres` };
    let targetCostCents: number | null = null;
    const t = o.targetCostCents;
    if (t !== null && t !== undefined && t !== "") {
      const num = typeof t === "string" ? Number(t) : t;
      if (typeof num !== "number" || !Number.isInteger(num) || num < 0) {
        return { ok: false, error: `Produto ${n}: custo-meta deve ser um valor em centavos inteiro e não negativo` };
      }
      targetCostCents = num;
    }
    let id = typeof o.id === "string" ? o.id.trim() : "";
    if (id && !ID_RE.test(id)) return { ok: false, error: `Produto ${n}: identificador inválido` };
    if (!id || ids.has(id)) id = newProductId();
    ids.add(id);
    out.push({ id, name, match, targetCostCents });
  }
  return { ok: true, value: out };
}

/** Lê o JSON salvo (tolerante: ignora itens malformados). */
export function readGoalProducts(v: unknown): GoalProduct[] {
  if (!Array.isArray(v)) return [];
  const out: GoalProduct[] = [];
  for (const p of v) {
    if (!p || typeof p !== "object") continue;
    const o = p as Record<string, unknown>;
    if (typeof o.name !== "string" || typeof o.match !== "string" || !o.match.trim()) continue;
    const t = o.targetCostCents;
    out.push({
      id: typeof o.id === "string" && o.id ? o.id : o.name,
      name: o.name,
      match: o.match,
      targetCostCents: typeof t === "number" && Number.isFinite(t) && t >= 0 ? t : null,
    });
  }
  return out;
}
