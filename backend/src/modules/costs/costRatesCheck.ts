/**
 * V3.17 (C8): rotina sob demanda que confere as tarifas da Meta em cost_rates
 * e marca as categorias vencidas ou ausentes via tarefa de sistema.
 * - Sem agendador ligado no boot; chamada explícita sob demanda.
 * - Atrás da chave COST_RATES_CHECK_ENABLED (desligada por padrão = nada muda).
 * - Nunca inventa preço; usa SQL cru em cost_rates (cliente Prisma pode não ter o model).
 */
import { logger } from "../../utils/logger.js";
import type { EnsureSystemTaskParams } from "../tasks/systemTasks.service.js";
import { rateAt, type CostRate } from "./costRates.js";

export const META_WHATSAPP_PROVIDER = "meta_whatsapp";
export const META_WHATSAPP_CATEGORIES = ["marketing", "utility", "authentication", "service"] as const;
export const DEFAULT_RATE_COUNTRY = "BR";
export const DEFAULT_RATE_CURRENCY = "BRL";
export const DEFAULT_MAX_RATE_AGE_DAYS = 90;
export const COST_RATES_TASK_TITLE = "Conferir tarifas da Meta (cost_rates)";

export type RateAuditStatus = "vigente" | "vencido" | "ausente";

export interface CategoryRateAudit {
  category: string;
  status: RateAuditStatus;
  validFrom: string | null;
  readAt: string | null;
  motivo: string | null;
}

export interface CostRatesAuditResult {
  provider: string;
  country: string;
  currency: string;
  at: string;
  items: CategoryRateAudit[];
  vigentes: string[];
  vencidos: string[];
  ausentes: string[];
  ok: boolean;
}

type QueryDb = {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
};

export interface CostRatesCheckOptions {
  at?: string;
  provider?: string;
  country?: string;
  currency?: string;
  categories?: readonly string[];
  maxAgeDays?: number;
  organizationId?: string | null;
  db?: QueryDb;
  ensure?: (params: EnsureSystemTaskParams) => Promise<unknown>;
  resolve?: (sourceRef: string) => Promise<unknown>;
}

export interface CostRatesCheckRunResult {
  executado: boolean;
  audit: CostRatesAuditResult | null;
  tarefaAberta: boolean;
  tarefaResolvida: boolean;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function costRatesCheckEnabled(): boolean {
  return process.env.COST_RATES_CHECK_ENABLED === "1";
}

function parseUtcDateMs(dateStr: string): number {
  if (!DATE_RE.test(dateStr)) throw new Error(`data inválida (esperado AAAA-MM-DD): ${dateStr}`);
  const [y, m, d] = dateStr.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Início do trimestre da data AAAA-MM-DD (01-01, 04-01, 07-01 ou 10-01). */
export function quarterStart(dateStr: string): string {
  if (!DATE_RE.test(dateStr)) throw new Error(`data inválida (esperado AAAA-MM-DD): ${dateStr}`);
  const [year, monthStr] = dateStr.split("-");
  const month = Number(monthStr);
  const qMonth = month <= 3 ? "01" : month <= 6 ? "04" : month <= 9 ? "07" : "10";
  return `${year}-${qMonth}-01`;
}

/** Diferença em dias inteiros entre duas datas AAAA-MM-DD (toDate - fromDate). */
export function daysBetween(fromDate: string, toDate: string): number {
  return Math.floor((parseUtcDateMs(toDate) - parseUtcDateMs(fromDate)) / 86_400_000);
}

/**
 * Classificação pura das categorias esperadas da Meta na data `at` (AAAA-MM-DD):
 * - ausente: nenhuma linha vigente (validFrom <= at)
 * - vencido: leitura com mais de maxAgeDays dias OU anterior à virada do trimestre sem vigência no trimestre atual
 * - vigente: dentro da vigência e do trimestre/prazo de conferência
 */
export function checkMetaCostRates(
  rates: readonly CostRate[],
  opts: {
    at: string;
    provider?: string;
    country?: string;
    currency?: string;
    categories?: readonly string[];
    maxAgeDays?: number;
  },
): CostRatesAuditResult {
  const provider = opts.provider ?? META_WHATSAPP_PROVIDER;
  const country = opts.country ?? DEFAULT_RATE_COUNTRY;
  const currency = opts.currency ?? DEFAULT_RATE_CURRENCY;
  const categories = opts.categories ?? META_WHATSAPP_CATEGORIES;
  const maxAgeDays = opts.maxAgeDays ?? DEFAULT_MAX_RATE_AGE_DAYS;
  const qStart = quarterStart(opts.at);

  const items: CategoryRateAudit[] = [];
  const vigentes: string[] = [];
  const vencidos: string[] = [];
  const ausentes: string[] = [];

  for (const category of categories) {
    const rate = rateAt(rates, { provider, category, country, currency, at: opts.at });
    if (!rate) {
      ausentes.push(category);
      items.push({ category, status: "ausente", validFrom: null, readAt: null, motivo: "sem tarifa vigente na data" });
      continue;
    }

    const age = daysBetween(rate.readAt, opts.at);
    if (age > maxAgeDays) {
      vencidos.push(category);
      items.push({
        category,
        status: "vencido",
        validFrom: rate.validFrom,
        readAt: rate.readAt,
        motivo: `leitura com mais de ${maxAgeDays} dias`,
      });
      continue;
    }

    if (rate.readAt < qStart && rate.validFrom < qStart) {
      vencidos.push(category);
      items.push({
        category,
        status: "vencido",
        validFrom: rate.validFrom,
        readAt: rate.readAt,
        motivo: `leitura anterior à virada do trimestre (${qStart})`,
      });
      continue;
    }

    vigentes.push(category);
    items.push({ category, status: "vigente", validFrom: rate.validFrom, readAt: rate.readAt, motivo: null });
  }

  return {
    provider,
    country,
    currency,
    at: opts.at,
    items,
    vigentes,
    vencidos,
    ausentes,
    ok: vencidos.length === 0 && ausentes.length === 0,
  };
}

type CostRateSqlRow = {
  provider: string;
  category: string;
  country: string;
  currency: string;
  amount: string;
  valid_from: string;
  read_at: string;
  source_url: string;
};

/** Lê as tarifas gravadas em cost_rates para o provedor (SQL cru). */
export async function loadMetaCostRates(
  db?: QueryDb,
  provider = META_WHATSAPP_PROVIDER,
): Promise<CostRate[]> {
  const client = db ?? (await import("../../services/db.js")).prisma;
  const rows = await client.$queryRaw<CostRateSqlRow[]>`
    SELECT provider, category, country, currency, amount::text AS amount,
      to_char(valid_from, 'YYYY-MM-DD') AS valid_from,
      to_char(read_at, 'YYYY-MM-DD') AS read_at,
      source_url
    FROM cost_rates
    WHERE provider = ${provider}`;
  return rows.map((r) => ({
    provider: r.provider,
    category: r.category,
    country: r.country,
    currency: r.currency,
    amount: r.amount,
    validFrom: r.valid_from,
    readAt: r.read_at,
    sourceUrl: r.source_url,
  }));
}

function formatCostRatesTaskDesc(audit: CostRatesAuditResult): string {
  const partes: string[] = [
    `Conferência de tarifas (${audit.provider}, ${audit.country}/${audit.currency}) na data ${audit.at}.`,
  ];
  if (audit.ausentes.length > 0) {
    partes.push(`Categorias ausentes: ${audit.ausentes.join(", ")}.`);
  }
  if (audit.vencidos.length > 0) {
    partes.push(`Categorias vencidas: ${audit.vencidos.join(", ")}.`);
  }
  partes.push("Atualize as tarifas em cost_rates com a planilha da Meta e confira docs/VENCIMENTOS.md.");
  return partes.join(" ");
}

function todayUtcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Rotina sob demanda da C8: confere cost_rates e abre/resolve a tarefa de sistema correspondente.
 * Não possui agendador ligado. Com COST_RATES_CHECK_ENABLED desligada, retorna sem consultar o banco.
 */
export async function runCostRatesCheck(opts: CostRatesCheckOptions = {}): Promise<CostRatesCheckRunResult> {
  if (!costRatesCheckEnabled()) {
    return { executado: false, audit: null, tarefaAberta: false, tarefaResolvida: false };
  }

  const provider = opts.provider ?? META_WHATSAPP_PROVIDER;
  const country = opts.country ?? DEFAULT_RATE_COUNTRY;
  const currency = opts.currency ?? DEFAULT_RATE_CURRENCY;
  const at = opts.at ?? todayUtcDate();
  const db = opts.db ?? (await import("../../services/db.js")).prisma;

  const rates = await loadMetaCostRates(db, provider);
  const audit = checkMetaCostRates(rates, {
    at,
    provider,
    country,
    currency,
    categories: opts.categories,
    maxAgeDays: opts.maxAgeDays,
  });

  const sourceRef = `cost-rates-review:${provider}:${country}:${currency}`;
  let tarefaAberta = false;
  let tarefaResolvida = false;

  if (!audit.ok) {
    const ensure = opts.ensure ?? (await import("../tasks/systemTasks.service.js")).ensureSystemTask;
    await ensure({
      clientId: null,
      organizationId: opts.organizationId ?? null,
      sourceRef,
      title: COST_RATES_TASK_TITLE,
      descriptionMarkdown: formatCostRatesTaskDesc(audit),
      area: "WHATSAPP",
      priority: audit.ausentes.length > 0 ? "HIGH" : "NORMAL",
      link: "whatsapp",
    });
    tarefaAberta = true;
  } else {
    const resolve = opts.resolve ?? (await import("../tasks/systemTasks.service.js")).resolveSystemTask;
    await resolve(sourceRef);
    tarefaResolvida = true;
  }

  logger.info(
    {
      provider,
      country,
      currency,
      at,
      vigentes: audit.vigentes.length,
      vencidos: audit.vencidos.length,
      ausentes: audit.ausentes.length,
    },
    "Conferência de tarifas cost_rates concluída",
  );

  return { executado: true, audit, tarefaAberta, tarefaResolvida };
}
